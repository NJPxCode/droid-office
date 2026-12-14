import type { ClientMsg, ServerMsg, WhiteboardRenderInfo, WhiteboardRendererStatus } from '../shared/protocol';
import { OWNER_AUTHOR, applyOps, applyPatch, findCard, type Board, type Op, type OpError } from '../shared/whiteboard';
export type ApplyResult = { ok: true; rev: number } | { ok: false; reason: 'invalid'; error: OpError } | { ok: false; reason: 'expired' };
export type PendingBatch = { epoch: string; seq: number; ops: Op[]; committed?: number; done: (r: ApplyResult) => void };
export type Draft = { id: number; ops: Op[]; at: number };
export type FloorBoard = {
  floor: string;
  committed: Board | null;
  epoch: string | null;
  seqs: Map<string, number>;
  pending: PendingBatch[];
  drafts: Draft[];
  caps: Record<string, string>;
  renderer: WhiteboardRendererStatus;
  renders: Record<string, WhiteboardRenderInfo>;
  live: boolean;
  lastError?: OpError;
};
export type SyncState = 'live' | 'offline' | 'syncing';
export class WhiteboardSync {
  private floors = new Map<string, FloorBoard>();
  private subs = new Set<(floor: string) => void>();
  private draftSeq = 0;
  current: string | null = null;
  up = false;
  constructor(
    private send: (msg: ClientMsg) => boolean,
    private now: () => number = Date.now,
  ) {}
  subscribe(fn: (floor: string) => void): () => void {
    return this.subs.add(fn), () => this.subs.delete(fn);
  }
  floor(id: string): FloorBoard {
    let f = this.floors.get(id);
    if (!f) void ((f = { floor: id, committed: null, epoch: null, seqs: new Map(), pending: [], drafts: [], caps: {}, renderer: { available: false }, renders: {}, live: false }), this.floors.set(id, f));
    return f;
  }
  board(id: string): Board | null {
    const f = this.floors.get(id);
    if (!f?.committed) return null;
    let b = f.committed;
    for (const p of f.pending) {
      if (p.committed !== undefined && p.committed <= f.committed.rev) continue;
      const r = applyOps(b, p.ops, OWNER_AUTHOR, b.rev + 1, this.now());
      if (r.ok) b = { ...r.board, rev: b.rev };
    }
    return b;
  }
  state(id: string): SyncState {
    const f = this.floors.get(id);
    return !this.up ? 'offline' : f?.live ? 'live' : 'syncing';
  }
  apply(floorId: string, ops: Op[]): Promise<ApplyResult> {
    const f = this.floor(floorId);
    const view = this.board(floorId);
    if (view) {
      const check = applyOps(view, ops, OWNER_AUTHOR, view.rev + 1, this.now());
      if (!check.ok) return Promise.resolve({ ok: false, reason: 'invalid', error: check.error });
    }
    return new Promise<ApplyResult>((resolve) => {
      const epoch = f.epoch;
      if (!epoch) {
        void (f.pending.push({ epoch: '', seq: 0, ops, done: resolve }), this.sync(f), this.changed(floorId));
        return;
      }
      const seq = this.nextSeq(f, epoch);
      const p: PendingBatch = { epoch, seq, ops, done: resolve };
      f.pending.push(p);
      if (f.live) this.sendBatch(f, p);
      this.changed(floorId);
    });
  }
  async reapplyDraft(floorId: string, draftId: number): Promise<ApplyResult | undefined> {
    const f = this.floor(floorId);
    const d = f.drafts.find((x) => x.id === draftId);
    if (!d) return undefined;
    void ((f.drafts = f.drafts.filter((x) => x !== d)), this.changed(floorId));
    const r = await this.apply(floorId, d.ops);
    if (!r.ok) void (f.drafts.push(d), this.changed(floorId));
    return r;
  }
  discardDraft(floorId: string, draftId: number) {
    const f = this.floor(floorId);
    void ((f.drafts = f.drafts.filter((x) => x.id !== draftId)), this.changed(floorId));
  }
  status(up: boolean) {
    this.up = up;
    for (const f of this.floors.values()) void ((f.live = false), this.changed(f.floor));
  }
  handle(msg: ServerMsg) {
    if (msg.t === 'welcome' || msg.t === 'floor.enter') {
      const was = this.current;
      this.current = msg.floor;
      if (msg.t === 'welcome') for (const f of this.floors.values()) f.epoch = null;
      if (was && was !== msg.floor) {
        const old = this.floors.get(was);
        if (old) void ((old.live = false), this.changed(was));
      }
      for (const f of this.floors.values()) if (f.floor !== msg.floor && f.pending.length) this.sync(f);
      return;
    }
    if (msg.t === 'whiteboard.renderer') {
      for (const f of this.floors.values()) void ((f.renderer = msg.status), this.changed(f.floor));
      return;
    }
    if (msg.t === 'whiteboard.rendered') {
      const f = this.floor(msg.floor);
      void ((f.renders = { ...f.renders, [msg.card]: msg.info }), this.changed(f.floor));
      return;
    }
    if (msg.t !== 'whiteboard') return;
    const f = this.floor(msg.floor);
    const u = msg.update;
    switch (u.kind) {
      case 'snapshot':
        this.snapshot(f, u.board, u.epoch, msg.caps ?? {}, msg.renderer);
        break;
      case 'patch': {
        if (!f.committed || !f.live) break;
        if (u.patch.rev <= f.committed.rev) break;
        const r = u.patch.rev === f.committed.rev + 1 ? applyPatch(f.committed, u.patch) : undefined;
        if (!r?.ok) {
          void ((f.live = false), this.send({ t: 'whiteboard.sync', floor: f.floor }), this.changed(f.floor));
          break;
        }
        f.committed = r.board;
        if (msg.caps) f.caps = { ...f.caps, ...msg.caps };
        if (msg.origin) {
          const p = f.pending.find((x) => x.epoch === msg.origin!.epoch && x.seq === msg.origin!.seq);
          if (p) p.committed = u.patch.rev;
        }
        this.changed(f.floor);
        break;
      }
      case 'ack':
        this.settle(f, u.epoch, u.seq, { ok: true, rev: u.rev });
        break;
      case 'rejected': {
        const p = this.settle(f, u.epoch, u.seq, u.reason === 'invalid' ? { ok: false, reason: 'invalid', error: u.error } : { ok: false, reason: 'expired' });
        if (u.reason === 'invalid') f.lastError = u.error;
        else if (p) f.drafts.push({ id: ++this.draftSeq, ops: p.ops, at: this.now() });
        this.changed(f.floor);
        break;
      }
    }
  }
  cardUrl(floorId: string, cardId: string, nonce: string): string | undefined {
    const f = this.floors.get(floorId);
    const card = f?.committed && findCard(f.committed, cardId);
    const cap = f?.caps[cardId];
    return !card?.content || !cap ? undefined : `/whiteboard/c/${cap}/${card.content.entry.split('/').map(encodeURIComponent).join('/')}#wb=${encodeURIComponent(nonce)}`;
  }
  renderUrl(floorId: string, cardId: string, opts: { size?: 'thumb' | 'full'; tile?: number } = {}): string | undefined {
    const info = this.floors.get(floorId)?.renders[cardId];
    if (info?.at === undefined) return undefined;
    const q = new URLSearchParams({ floor: floorId, card: cardId, size: opts.size ?? 'full', v: String(info.at) });
    if (opts.tile !== undefined) q.set('tile', String(opts.tile));
    return `/api/whiteboard/render?${q}`;
  }
  private snapshot(f: FloorBoard, board: Board, epoch: string, caps: Record<string, string>, renderer?: WhiteboardRendererStatus) {
    void ((f.committed = board), (f.epoch = epoch), (f.caps = caps));
    if (renderer) f.renderer = renderer;
    f.live = this.current === f.floor;
    for (const p of [...f.pending]) {
      if (!p.epoch) void ((p.epoch = epoch), (p.seq = this.nextSeq(f, epoch)));
      this.sendBatch(f, p);
    }
    this.changed(f.floor);
  }
  private settle(f: FloorBoard, epoch: string, seq: number, r: ApplyResult): PendingBatch | undefined {
    const i = f.pending.findIndex((x) => x.epoch === epoch && x.seq === seq);
    if (i < 0) return undefined;
    const [p] = f.pending.splice(i, 1);
    return p.done(r), this.changed(f.floor), p;
  }
  private nextSeq(f: FloorBoard, epoch: string): number {
    const n = (f.seqs.get(epoch) ?? 0) + 1;
    return f.seqs.set(epoch, n), n;
  }
  private sendBatch(f: FloorBoard, p: PendingBatch) {
    this.send({ t: 'whiteboard.apply', floor: f.floor, envelope: { epoch: p.epoch, seq: p.seq, ops: p.ops } });
  }
  private sync(f: FloorBoard) {
    if (this.up) this.send({ t: 'whiteboard.sync', floor: f.floor });
  }
  private changed(floor: string) {
    for (const fn of this.subs) fn(floor);
  }
}
