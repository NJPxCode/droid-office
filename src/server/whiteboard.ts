import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  MAX_HTML_BYTES,
  OWNER,
  OWNER_AUTHOR,
  applyOps,
  findCard,
  isServerOnly,
  jsonEqual,
  pruneTombstones,
  type Author,
  type Board,
  type BoardPatch,
  type Card,
  type FileRef,
  type Op,
  type OpEnvelope,
  type ReaderId,
} from '../shared/whiteboard.js';
import { AppBuilds, type AppBuildOptions } from './whiteboard-apps.js';
import { LoadError, fileRef, loadMarkdownFile, loadPackage } from './whiteboard-assets.js';
import { cardRootOf } from './whiteboard/card-files.js';
import { exportName, exportPlan, isInside } from './whiteboard/checkout.js';
import { ExpandError, expandAgentOps, invalidOutcome, type LoadSpec } from './whiteboard/expand.js';
import { CARD_HEADERS, CARD_ROUTE, CARD_SANDBOX, byteRange, cardResponse, encodePath, injectSdk, respondCard, type CardRequest, type CardResponse } from './whiteboard/http.js';
import { LinkWatcher, type InitialLinkState } from './whiteboard/links.js';
import {
  NoRenderer,
  renderInfo,
  renderKey,
  renderStatus,
  sameKey,
  type CardRenders,
  type DrawnMark,
  type PinnedCard,
  type RenderImage,
  type RenderKey,
  type RenderOutcome,
  type RenderStatus,
  type WhiteboardRenderer,
} from './whiteboard/render-contract.js';
import {
  blobPath,
  blobSize,
  checkBatchFiles,
  cleanupTempFiles,
  collectUnusedBlobs,
  commitBoard,
  issueSignedEpoch,
  loadOrCreateKey,
  loadSavedBoard,
  macText,
  nextOpRecord,
  readBlobFile,
  readBlobRange,
  statBlob,
  verifyEpochIssued,
  writeBlobs,
  type ApplyOutcome,
  type ApplySource,
  type CrashPoint,
  type Lease,
  type OpRecord,
} from './whiteboard/storage.js';
export {
  CARD_HEADERS,
  CARD_ROUTE,
  CARD_SANDBOX,
  NoRenderer,
  byteRange,
  cardResponse,
  respondCard,
  injectSdk,
  renderInfo,
  renderKey,
  renderStatus,
  sameKey,
  type ApplyOutcome,
  type ApplySource,
  type CardRequest,
  type CardRenders,
  type CardResponse,
  type CrashPoint,
  type DrawnMark,
  type LoadSpec,
  type PinnedCard,
  type RenderImage,
  type RenderKey,
  type RenderOutcome,
  type RenderStatus,
  type WhiteboardRenderer,
};
const STAGE_TTL_MS = 60 * 60 * 1000;
export type WhiteboardOptions = {
  readers?: () => ReaderId[];
  onPatch?: (patch: BoardPatch, info: { origin?: { epoch: string; seq: number }; caps: Record<string, string> }) => void;
  renderer?: WhiteboardRenderer;
  now?: () => number;
  epochTtlMs?: number;
  epochMax?: number;
  linkPollMs?: number;
  linkDebounceMs?: number;
  apps?: AppBuildOptions;
  crash?: (point: CrashPoint) => void;
};
export class WhiteboardStore {
  readonly dir: string;
  private readonly blobDir: string;
  private readonly file: string;
  private readonly secret: Buffer;
  private current: Board;
  private record: OpRecord;
  private readonly leases = new Map<number, Lease>();
  private leaseSeq = 0;
  private readonly snapshots = new Map<string, PinnedCard>();
  private caps = new Map<string, string>();
  private readonly linkWatcher: LinkWatcher;
  readonly apps: AppBuilds;
  private stopped = false;
  readonly renderer: WhiteboardRenderer;
  private readonly now: () => number;
  constructor(
    checkout: string,
    private readonly opts: WhiteboardOptions = {},
  ) {
    void ((this.dir = path.join(checkout, '.droid-office', 'whiteboard')), (this.blobDir = path.join(this.dir, 'blobs')), (this.file = path.join(this.dir, 'board.json')), (this.now = opts.now ?? Date.now));
    void ((this.renderer = opts.renderer ?? new NoRenderer()), mkdirSync(this.blobDir, { recursive: true, mode: 0o700 }), (this.secret = loadOrCreateKey(this.dir)));
    const saved = loadSavedBoard(this.file);
    void ((this.current = saved.board), (this.record = saved.record), this.indexCaps(), cleanupTempFiles(this.file, this.blobDir), collectUnusedBlobs(this.blobDir, this.current, this.leases, this.now()));
    this.apps = new AppBuilds({ getBoard: () => this.current, applyOffice: (ops, actor, blobs) => this.applyOffice(ops, actor, blobs) }, { now: this.now, ...opts.apps });
    this.linkWatcher = new LinkWatcher({
      getBoard: () => this.current,
      applyOffice: (ops, actor, blobs) => this.applyOffice(ops, actor, blobs),
      linkPollMs: opts.linkPollMs,
      linkDebounceMs: opts.linkDebounceMs,
      appChanged: (card, force) => this.apps.changed(card, force),
    });
  }
  get board(): Board {
    return this.current;
  }
  get linkPolling(): boolean {
    return this.linkWatcher.polling;
  }
  start() {
    if (this.stopped) return;
    void (this.linkWatcher.sync(true), this.prune(), this.renderer.prune?.(new Set(this.current.cards.map((c) => c.id))));
    for (const card of this.current.cards) this.renderer.changed(card.id, renderKey(card), () => this.pin(card.id));
  }
  stop() {
    void ((this.stopped = true), this.linkWatcher.stop(), this.apps.stop(), this.renderer.stop());
  }
  resolveMarks(cardId: string, key: RenderKey, marks: { id: string; detached: boolean }[]): ApplyOutcome | undefined {
    if (this.stopped) return undefined;
    const card = findCard(this.current, cardId);
    if (!card || !sameKey(renderKey(card, key.width), key)) return undefined;
    const all = [...card.threads, ...card.stickies, ...card.pictures];
    const changed = marks.filter((m) => {
      const mark = all.find((x) => x.id === m.id);
      return !!mark && !!mark.detached !== m.detached;
    });
    return !changed.length ? undefined : this.applyOffice([{ op: 'marks.resolve', card: cardId, marks: changed }]);
  }
  issueEpoch(): string {
    return issueSignedEpoch(this.secret, this.now());
  }
  cardCap(cardId: string): string {
    return `k${macText(this.secret, `card:${cardId}`).slice(0, 40)}`;
  }
  allCaps(): Record<string, string> {
    return Object.fromEntries(this.current.cards.map((c) => [c.id, this.cardCap(c.id)]));
  }
  serve(cap: string, rel: string, opts: CardRequest = {}): CardResponse | undefined {
    const held = this.held(cap);
    return !held ? undefined : cardResponse(held.content, rel, (h) => this.readBlob(h), opts);
  }
  readCard(cap: string, rel: string, opts: CardRequest = {}): Promise<CardResponse | undefined> {
    const held = this.held(cap);
    return !held ? Promise.resolve(undefined) : this.answer(held.content, rel, opts);
  }
  private held(cap: string): { content: Card['content'] } | undefined {
    const pinned = this.snapshots.get(cap);
    if (pinned) return { content: pinned.card.content };
    const id = this.caps.get(cap);
    if (!id) return undefined;
    const card = findCard(this.current, id);
    return !card ? undefined : { content: card.content };
  }
  private answer(content: Card['content'], rel: string, opts: CardRequest): Promise<CardResponse> {
    let leaseId: number | undefined;
    return respondCard(
      content,
      rel,
      (h) => this.readBlob(h),
      opts,
      (h, start, length) => readBlobRange(this.blobDir, h, start, length),
      (h) => ((leaseId = this.lease([h]).id), statBlob(this.blobDir, h)),
    ).finally(() => {
      if (leaseId !== undefined) this.leases.delete(leaseId);
    });
  }
  cardFile(cardId: string, hash: string): { ref: FileRef; body: Buffer } | undefined {
    const card = findCard(this.current, cardId);
    if (!card) return undefined;
    const ref = [...Object.values(card.content?.files ?? {}), ...card.pictures.map((p) => p.file)].find((f) => f.hash === hash);
    const body = ref && this.readBlob(ref.hash);
    return ref && body ? { ref, body } : undefined;
  }
  private indexCaps() {
    this.caps = new Map(this.current.cards.map((c) => [this.cardCap(c.id), c.id]));
  }
  pin(cardId: string, board: Board = this.current): PinnedCard | undefined {
    const card = findCard(board, cardId);
    if (!card) return undefined;
    const frozen: Card = JSON.parse(JSON.stringify(card));
    const files = frozen.content?.files ?? {};
    const lease = this.lease([...Object.values(files), ...frozen.pictures.map((p) => p.file)].map((f) => f.hash));
    const cap = `s${randomBytes(24).toString('base64url')}`;
    let released = false;
    const pinned: PinnedCard = {
      card: frozen,
      rev: board.rev,
      key: renderKey(frozen),
      files,
      ...(frozen.content ? { entryUrl: `${CARD_ROUTE}${cap}/${encodePath(frozen.content.entry)}` } : {}),
      serve: (rel, o) => this.answer(frozen.content, rel, o ?? {}),
      blob: (hash) => (lease.hashes.includes(hash) ? this.readBlob(hash) : undefined),
      release: () => {
        if (released) return;
        void ((released = true), this.snapshots.delete(cap), this.leases.delete(lease.id));
      },
    };
    return this.snapshots.set(cap, pinned), pinned;
  }
  private lease(hashes: string[], until?: number): Lease & { id: number } {
    const id = ++this.leaseSeq;
    const l = { hashes, ...(until ? { until } : {}) };
    return this.leases.set(id, l), { ...l, id };
  }
  stage(bytes: Buffer, mime: string): FileRef {
    const ref = fileRef(bytes, mime);
    return writeBlobs(this.blobDir, new Map([[ref.hash, bytes]])), this.lease([ref.hash], this.now() + STAGE_TTL_MS), ref;
  }
  apply(env: OpEnvelope, actor: Author, source: Exclude<ApplySource, 'office'>): ApplyOutcome {
    const issued = verifyEpochIssued(this.secret, env.epoch);
    if (issued === undefined) return { kind: 'rejected', reason: 'expired' };
    const known = Object.hasOwn(this.record.epochs, env.epoch) ? this.record.epochs[env.epoch] : undefined;
    if (known && env.seq <= known.seq) return { kind: 'ack', rev: known.rev, duplicate: true };
    if (!known && issued <= this.record.horizon) return { kind: 'rejected', reason: 'expired' };
    if (!Array.isArray(env.ops)) return invalidOutcome(-1, undefined, 'The envelope needs a list of operations');
    for (let i = 0; i < env.ops.length; i++) {
      const op = env.ops[i] as unknown;
      if (op && typeof op === 'object' && !Array.isArray(op) && isServerOnly(op as Op)) return invalidOutcome(i, (op as Op).op, "only the office itself makes this change (it's how links, pruning and dismissed workers are kept)");
    }
    if (source !== 'agent') return this.commitBatch(env.ops, actor, new Map(), { epoch: env.epoch, seq: env.seq, issued });
    let expanded: ReturnType<typeof expandAgentOps>;
    try {
      expanded = expandAgentOps(this.current, env.ops, actor);
    } catch (e) {
      if (e instanceof ExpandError) return invalidOutcome(e.index, e.op, e.message);
      throw e;
    }
    const out = this.commitBatch(expanded.ops, actor, expanded.blobs, { epoch: env.epoch, seq: env.seq, issued }, expanded.linked);
    if (out.kind === 'rejected' && out.reason === 'invalid' && out.error.index >= 0) {
      const i = expanded.from[out.error.index] ?? out.error.index;
      const sent = env.ops[i] as unknown;
      const name = sent && typeof sent === 'object' && typeof (sent as Op).op === 'string' ? (sent as Op).op : out.error.op;
      return invalidOutcome(i, name, out.error.reason);
    }
    return out;
  }
  applyOffice(ops: Op[], actor: Author = OWNER_AUTHOR, blobs = new Map<string, Buffer>()): ApplyOutcome {
    return this.commitBatch(ops, actor, blobs);
  }
  forgetReader(reader: ReaderId) {
    if (reader === OWNER || !Object.hasOwn(this.current.reads, reader)) return;
    this.applyOffice([{ op: 'reader.forget', reader }]);
  }
  private commitBatch(ops: Op[], actor: Author, blobs: Map<string, Buffer>, origin?: { epoch: string; seq: number; issued: number }, linked?: ReadonlyMap<string, InitialLinkState>): ApplyOutcome {
    if (this.stopped) return { kind: 'rejected', reason: 'expired' };
    const bad = checkBatchFiles(ops, blobs, (h) => blobSize(this.blobDir, h));
    if (bad) return { kind: 'rejected', reason: 'invalid', error: bad };
    const now = this.now();
    const rev = this.current.rev + 1;
    const result = applyOps(this.current, ops, actor, rev, now);
    if (!result.ok) return { kind: 'rejected', reason: 'invalid', error: result.error };
    const record = nextOpRecord(this.record, now, this.opts, origin && { ...origin, rev });
    const before = this.current;
    void (commitBoard({ dir: this.dir, blobDir: this.blobDir, file: this.file }, result.board, record, blobs, this.opts.crash), (this.current = result.board), (this.record = record));
    const fresh = result.board.cards.filter((c) => !findCard(before, c.id)).map((c) => c.id);
    if (fresh.length || result.board.cards.length !== before.cards.length) this.indexCaps();
    this.opts.onPatch?.({ rev, at: now, actor, ops }, { ...(origin ? { origin: { epoch: origin.epoch, seq: origin.seq } } : {}), caps: Object.fromEntries(fresh.map((id) => [id, this.cardCap(id)])) });
    return this.afterCommit(before, ops, linked), { kind: 'ack', rev };
  }
  private afterCommit(before: Board, ops: Op[], linked?: ReadonlyMap<string, InitialLinkState>) {
    if (ops.some((o) => o.op === 'card.link' || o.op === 'card.rm' || o.op === 'card.create')) this.linkWatcher.sync(false, linked);
    for (const o of ops) {
      if (o.op !== 'card.title') continue;
      const card = findCard(this.current, o.card);
      const format = card?.content?.format;
      if (card?.link && (format === 'markdown' || format === 'image' || format === 'video') && findCard(before, o.card)?.title !== card.title) this.linkWatcher.recheck(card.id);
    }
    if (ops.some((o) => o.op === 'card.link' || o.op === 'card.rm')) this.apps.sync();
    for (const card of this.current.cards) {
      const was = findCard(before, card.id);
      if (was && was.revs.content === card.revs.content && was.revs.state === card.revs.state && was.revs.marks === card.revs.marks) continue;
      this.renderer.changed(card.id, renderKey(card), () => this.pin(card.id));
    }
    for (const card of before.cards) if (!findCard(this.current, card.id)) this.renderer.forget(card.id);
    if (!ops.every((o) => o.op === 'prune')) this.prune();
    collectUnusedBlobs(this.blobDir, this.current, this.leases, this.now());
  }
  prune() {
    const readers = this.opts.readers?.();
    const pruned = pruneTombstones(this.current, this.now(), readers);
    if (pruned.tombstones.length === this.current.tombstones.length && jsonEqual(pruned.reads, this.current.reads)) return;
    this.applyOffice([readers ? { op: 'prune', readers } : { op: 'prune' }]);
  }
  readBlob(hash: string): Buffer | undefined {
    return readBlobFile(this.blobDir, hash);
  }
  blobFile(hash: string): string {
    return blobPath(this.blobDir, hash);
  }
  checkout(cardId: string, opts: { folder: string; actor: Author }): CheckoutOutcome {
    const card = findCard(this.current, cardId);
    if (!card) return { ok: false, error: `No card "${cardId}" on this board. whiteboard_read lists cards.` };
    const link = card.link;
    const mine = link?.author.kind === 'worker' && opts.actor.kind === 'worker' && link.author.id === opts.actor.id;
    if (link?.status === 'ok' && (isInside(link.path, opts.folder) || mine)) return { ok: true, path: link.path, noop: true, notes: [] };
    const pinned = this.pin(cardId);
    if (!pinned) return { ok: false, error: `No card "${cardId}" on this board.` };
    try {
      const plan = exportPlan(pinned.card, (h) => pinned.blob(h)?.toString('utf8'));
      if (typeof plan === 'string') return { ok: false, error: plan };
      mkdirSync(opts.folder, { recursive: true });
      const name = exportName((n) => existsSync(path.join(opts.folder, n)), cardId);
      const dest = path.join(opts.folder, name);
      const staging = path.join(opts.folder, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
      try {
        for (const f of plan.files) {
          const body = pinned.blob(f.hash);
          if (!body) throw new Error(`the stored file ${f.rel} is missing`);
          const abs = path.join(staging, ...f.rel.split('/'));
          void (mkdirSync(path.dirname(abs), { recursive: true }), writeFileSync(abs, body));
        }
        if (plan.dir) {
          const kept = new Set(Object.keys(loadPackage(staging, plan.entry).content.files));
          const dropped = plan.files.map((f) => f.rel).filter((rel) => !kept.has(rel));
          if (dropped.length) throw new CheckoutRefusal(`Checkout would drop files a folder card can't follow (${dropped.slice(0, 20).join(', ')}${dropped.length > 20 ? ', …' : ''}). The card is unchanged.`);
        }
        renameSync(staging, dest);
      } catch (e) {
        return rmSync(staging, { recursive: true, force: true }), { ok: false, error: e instanceof CheckoutRefusal || e instanceof LoadError ? e.message : `Checkout couldn't write the export: ${(e as Error).message}` };
      }
      const target = plan.target ? path.join(dest, ...plan.target.split('/')) : dest;
      const now = findCard(this.current, cardId);
      if (!now || now.revs.content !== pinned.card.revs.content || !jsonEqual(now.link ?? null, pinned.card.link ?? null))
        return rmSync(dest, { recursive: true, force: true }), { ok: false, error: `Card "${cardId}" changed while it was being exported. Read it and check it out again.` };
      const render = plan.render && { ...plan.render, ...(plan.render.poster ? { poster: path.join(dest, plan.render.poster) } : {}) };
      const op = { op: 'card.linkTo', card: cardId, path: target, ...(plan.dir ? { dir: true, entry: plan.entry } : {}), ...render } as unknown as Op;
      const out = this.apply({ epoch: this.issueEpoch(), seq: 1, ops: [op] }, opts.actor, 'agent');
      if (out.kind !== 'ack') return rmSync(dest, { recursive: true, force: true }), { ok: false, error: out.reason === 'invalid' ? out.error.message : 'The batch expired. Try again.' };
      return { ok: true, path: target, rev: out.rev, notes: plan.notes };
    } finally {
      pinned.release();
    }
  }
  writeLinkedMarkdown(req: { card: string; baseLink: { path: string; author: Author }; baseHash: string; markdown: string }, bases: readonly string[]): LinkedMarkdownOutcome {
    const card = findCard(this.current, req.card);
    const link = card?.link;
    if (!card || !link) return { status: 404, error: 'That card no longer follows a file.' };
    if (link.path !== req.baseLink.path || !jsonEqual(link.author, req.baseLink.author)) return { status: 409, error: 'The card was linked to another file since you opened it.', stale: true };
    if (link.status !== 'ok') return { status: 409, error: `The card's link is broken: ${link.reason ?? 'its file is gone'}.` };
    if (link.dir || card.content?.format !== 'markdown') return { status: 400, error: 'Only a card that follows a Markdown file can be edited here.' };
    const file = cardRootOf(link.path, bases)?.real;
    if (!file) return { status: 403, error: "This card follows a file outside a card folder; edit it in the worker's checkout." };
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(file);
    } catch {
      return { status: 409, error: 'The file is gone.' };
    }
    if (!st.isFile()) return { status: 400, error: 'The card follows something that is not a regular file.' };
    const bytes = Buffer.from(req.markdown, 'utf8');
    if (!req.markdown.trim()) return { status: 400, error: 'The Markdown is empty.' };
    if (bytes.length > MAX_HTML_BYTES) return { status: 413, error: `The Markdown is over the ${MAX_HTML_BYTES / 1024 / 1024} MB a card takes.` };
    const onDisk = () => createHash('sha256').update(readFileSync(file)).digest('hex');
    if (onDisk() !== req.baseHash) return { status: 409, error: 'The file changed since you opened it.', stale: true };
    const staged = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString('hex')}.tmp`);
    let ops: Op[];
    let blobs: Map<string, Buffer>;
    try {
      writeFileSync(staged, bytes);
      const loaded = loadMarkdownFile(staged, card.title);
      void ((ops = [{ op: 'card.content', card: card.id, content: loaded.content, viaLink: true }]), (blobs = loaded.blobs));
      const bad =
        checkBatchFiles(ops, blobs, (h) => blobs.get(h)?.length ?? blobSize(this.blobDir, h)) ??
        (() => {
          const tried = applyOps(this.current, ops, OWNER_AUTHOR, this.current.rev + 1, this.now());
          return tried.ok ? undefined : tried.error;
        })();
      if (bad) throw new CheckoutRefusal(`The card can't take this text: ${bad.reason}`);
      if (onDisk() !== req.baseHash) throw new CheckoutRefusal('The file changed since you opened it.');
      renameSync(staged, file);
    } catch (e) {
      rmSync(staged, { force: true });
      if (e instanceof CheckoutRefusal) return { status: 409, error: e.message, ...(e.message.startsWith('The file changed') ? { stale: true } : {}) };
      return { status: 400, error: e instanceof LoadError ? e.message : `The file couldn't be saved: ${(e as Error).message}` };
    }
    try {
      const out = this.applyOffice(ops, OWNER_AUTHOR, blobs);
      return out.kind === 'ack' ? { status: 200, rev: out.rev } : { status: 500, error: 'The file was saved, but the board refused the change; the card picks the file up by itself.', saved: true };
    } catch (e) {
      return { status: 500, error: `The file was saved, but the board save isn't confirmed (${(e as Error).message}); the card picks the file up by itself.`, saved: true };
    }
  }
}
export type CheckoutOutcome = { ok: true; path: string; rev?: number; noop?: boolean; notes: string[] } | { ok: false; error: string };
export type LinkedMarkdownOutcome = { status: number; rev?: number; error?: string; stale?: boolean; saved?: boolean };
class CheckoutRefusal extends Error {}
