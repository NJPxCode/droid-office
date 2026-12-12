// A floor's Whiteboard store (docs/whiteboard.md): the board as it is now, in the floor checkout's
// .droid-office/whiteboard/, every change applied with the shared reducer (applyOps) and broadcast as
// the same batch, so a window that replays it with applyPatch lands on exactly this board.
//
// On disk:
//   board.json       { v: 1, board, record } — the board, and the operation record of each recent
//                    client epoch's highest applied sequence number, committed in the same write.
//   blobs/<sha256>   every file the board holds (a card's HTML and assets, each picture), written once
//                    and never overwritten.
//   key              this floor's secret for epochs and card capabilities (mode 600).
//
// A commit writes its new blobs and fsyncs them and blobs/, then board.json through a temp file, an
// fsync and a rename, then fsyncs the folder. A crash anywhere leaves the old board or the new one,
// each with every file it references. A batch is acknowledged only after that.
//
// URLs (served by server.ts):
//
//   GET|HEAD /whiteboard/c/<cap>/<path>
//       A card's files. <cap> is the card's capability (`cardCap`, sent to the window as `caps` on the
//       `whiteboard` message), or a pinned snapshot's (`PinnedCard.entryUrl`, for the renderer). It is
//       the only credential: no office token, no hook token, and no other route accepts it. The page
//       is <entry> (content.entry), served from the card's folder so relative references work; the
//       office's SDK script is injected into it. Every answer carries CARD_HEADERS: a CSP sandbox with
//       the iframe's flags, nosniff, no referrer, and Access-Control-Allow-Origin: * (no credentials).
//       A capability reaches its own card's files only.
//       The window's frame: `<iframe sandbox="${CARD_SANDBOX}" allow="${CARD_ALLOW}" src="/whiteboard/c/<cap>/<entry>#wb=<nonce>">`
//       (CARD_FRAME, in shared/whiteboard-bridge.ts: CARD_ALLOW grants clipboard writes and full screen only).
//
//   GET /api/whiteboard/render?floor=<floor>&card=<card>[&size=full|thumb][&tile=<n>]
//       The card's latest render as image/png, with x-whiteboard-rev (the board revision it shows),
//       x-whiteboard-rendered-at (ms), x-whiteboard-age-ms, x-whiteboard-current (1 when it matches the
//       card as it is now) and x-whiteboard-tiles. 503 + JSON { available: false, reason } without a
//       renderer; 404 + JSON { error, status } when there is no image yet. The office's normal auth.
//   GET /api/whiteboard/render/status?floor=<floor>&card=<card>
//       JSON RenderStatus: whether renders are available (and why not), the latest image's revision,
//       time, age, size and whether it's current, and the last error.
//   GET /api/whiteboard/file?floor=<floor>&card=<card>&hash=<sha256>
//       A file a card holds (a picture, say) for the window to show, by hash. The office's normal auth.
//   POST /api/whiteboard/blob?floor=<floor>&mime=<type>
//       The office's own page uploads a file (a picture, an uploaded folder's files) before the batch
//       that uses it; answers with its FileRef. Held for STAGE_TTL_MS for that batch.
//
//   The Office MCP's whiteboard_* tools on the hook server (see office-mcp/whiteboard.ts): read, apply.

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

/** How long a file the window uploaded waits for the batch that uses it. */
const STAGE_TTL_MS = 60 * 60 * 1000;

export interface WhiteboardOptions {
  /** The readers that count for pruning tombstones: the owner and the floor's workers. Default: everyone with a read point. */
  readers?: () => ReaderId[];
  /** A committed batch, for the floor's windows; `origin` is the envelope it came in, `caps` the new cards' capabilities. */
  onPatch?: (patch: BoardPatch, info: { origin?: { epoch: string; seq: number }; caps: Record<string, string> }) => void;
  renderer?: WhiteboardRenderer;
  now?: () => number;
  epochTtlMs?: number;
  epochMax?: number;
  linkPollMs?: number;
  linkDebounceMs?: number;
  /** App cards' installs and builds (whiteboard-apps.ts). */
  apps?: AppBuildOptions;
  /** Tests: called at each commit point, where throwing simulates the office dying there. */
  crash?: (point: CrashPoint) => void;
}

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
  /** The floor's app cards, built after every settled save. */
  readonly apps: AppBuilds;
  private stopped = false;
  readonly renderer: WhiteboardRenderer;
  private readonly now: () => number;

  /** `checkout` is the floor's checkout; the store lives in its .droid-office/whiteboard. */
  constructor(
    checkout: string,
    private readonly opts: WhiteboardOptions = {},
  ) {
    this.dir = path.join(checkout, '.droid-office', 'whiteboard');
    this.blobDir = path.join(this.dir, 'blobs');
    this.file = path.join(this.dir, 'board.json');
    this.now = opts.now ?? Date.now;
    this.renderer = opts.renderer ?? new NoRenderer();
    mkdirSync(this.blobDir, { recursive: true, mode: 0o700 });
    this.secret = loadOrCreateKey(this.dir);
    const saved = loadSavedBoard(this.file);
    this.current = saved.board;
    this.record = saved.record;
    this.indexCaps();
    cleanupTempFiles(this.file, this.blobDir);
    collectUnusedBlobs(this.blobDir, this.current, this.leases, this.now());
    this.apps = new AppBuilds({ getBoard: () => this.current, applyOffice: (ops, actor, blobs) => this.applyOffice(ops, actor, blobs) }, { now: this.now, ...opts.apps });
    this.linkWatcher = new LinkWatcher({
      getBoard: () => this.current,
      applyOffice: (ops, actor, blobs) => this.applyOffice(ops, actor, blobs),
      linkPollMs: opts.linkPollMs,
      linkDebounceMs: opts.linkDebounceMs,
      appChanged: (card, force) => this.apps.changed(card, force),
    });
  }

  /** The board as it is now. Never change it: every change is a batch. */
  get board(): Board {
    return this.current;
  }

  /**
   * Starts the links' watchers (which pick up what changed while the office was down) and prunes
   * tombstones every reader has seen. Called once the floor's workers are back at their desks.
   */
  start() {
    if (this.stopped) return;
    this.linkWatcher.sync(true);
    this.prune();
    // Images live in memory only: every card is rendered again after a restart.
    for (const card of this.current.cards) this.renderer.changed(card.id, renderKey(card), () => this.pin(card.id));
  }

  /** The floor closed: watchers, timers and renders stop. Nothing is deleted. */
  stop() {
    this.stopped = true;
    this.linkWatcher.stop();
    this.apps.stop();
    this.renderer.stop();
  }

  /**
   * A render's verdict on which marks' anchors it could place (`marks.resolve`, which stamps nothing).
   * Applied only while the card still renders as `key` did, since a verdict on older content says
   * nothing about the card as it is now; marks whose flag already says the same are left out.
   */
  resolveMarks(cardId: string, key: RenderKey, marks: { id: string; detached: boolean }[]): ApplyOutcome | undefined {
    if (this.stopped) return undefined;
    const card = findCard(this.current, cardId);
    if (!card || !sameKey(renderKey(card, key.width), key)) return undefined;
    const all = [...card.threads, ...card.stickies, ...card.pictures];
    const changed = marks.filter((m) => {
      const mark = all.find((x) => x.id === m.id);
      return !!mark && !!mark.detached !== m.detached;
    });
    if (!changed.length) return undefined;
    return this.applyOffice([{ op: 'marks.resolve', card: cardId, marks: changed }]);
  }

  // ---- Epochs ----

  /** A new epoch for a client (an office tab's connection, or one Office MCP tool call). Nothing is written. */
  issueEpoch(): string {
    return issueSignedEpoch(this.secret, this.now());
  }

  // ---- Capabilities ----

  /** The card's capability for its routes (`/whiteboard/c/<cap>/…`): unguessable, and the same across restarts. */
  cardCap(cardId: string): string {
    return `k${macText(this.secret, `card:${cardId}`).slice(0, 40)}`;
  }

  /** Every card's capability, by card id. */
  allCaps(): Record<string, string> {
    return Object.fromEntries(this.current.cards.map((c) => [c.id, this.cardCap(c.id)]));
  }

  /** What a card route answers for a capability of this store, or undefined when it isn't one of its. */
  serve(cap: string, rel: string, opts: CardRequest = {}): CardResponse | undefined {
    const held = this.held(cap);
    if (!held) return undefined;
    return cardResponse(held.content, rel, (h) => this.readBlob(h), opts);
  }

  /**
   * What a card route answers. A range of a file sent unchanged is read at that offset; everything
   * else matches `serve`, including a request with no range, which is the whole file.
   */
  readCard(cap: string, rel: string, opts: CardRequest = {}): Promise<CardResponse | undefined> {
    const held = this.held(cap);
    if (!held) return Promise.resolve(undefined);
    return this.answer(held.content, rel, opts);
  }

  /** A capability this store serves, or undefined when it isn't one of its. A canvas card's content is absent on purpose. */
  private held(cap: string): { content: Card['content'] } | undefined {
    const pinned = this.snapshots.get(cap);
    if (pinned) return { content: pinned.card.content };
    const id = this.caps.get(cap);
    if (!id) return undefined;
    const card = findCard(this.current, id);
    if (!card) return undefined;
    return { content: card.content };
  }

  private answer(content: Card['content'], rel: string, opts: CardRequest): Promise<CardResponse> {
    let leaseId: number | undefined;
    return respondCard(
      content,
      rel,
      (h) => this.readBlob(h),
      opts,
      (h, start, length) => readBlobRange(this.blobDir, h, start, length),
      (h) => {
        // A linked save can collect the old blob between the size check and the range read.
        leaseId = this.lease([h]).id;
        return statBlob(this.blobDir, h);
      },
    ).finally(() => {
      if (leaseId !== undefined) this.leases.delete(leaseId);
    });
  }

  /** A file a card holds (content or picture), by hash, for the window. */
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

  // ---- Snapshots and leases ----

  /** Pins a card as it is now (or as it is in `board`), with a lease on its files, until `release()`. */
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
        released = true;
        this.snapshots.delete(cap);
        this.leases.delete(lease.id);
      },
    };
    this.snapshots.set(cap, pinned);
    return pinned;
  }

  private lease(hashes: string[], until?: number): Lease & { id: number } {
    const id = ++this.leaseSeq;
    const l = { hashes, ...(until ? { until } : {}) };
    this.leases.set(id, l);
    return { ...l, id };
  }

  /**
   * Keeps a file the window uploaded for the batch that will use it (a picture, an uploaded folder's
   * file). It's written now, and held for STAGE_TTL_MS.
   */
  stage(bytes: Buffer, mime: string): FileRef {
    const ref = fileRef(bytes, mime);
    writeBlobs(this.blobDir, new Map([[ref.hash, bytes]]));
    this.lease([ref.hash], this.now() + STAGE_TTL_MS);
    return ref;
  }

  // ---- Applying ----

  /**
   * Applies a client's batch, once. A retry of a batch the record holds is acknowledged again without
   * applying it; one whose epoch the record no longer holds is rejected as expired, never reapplied.
   * An agent's batch may load content and pictures from files (`{ load }`) and link cards. Throws only
   * when the commit can't be written; the board is then as it was.
   */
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
    // An expanded batch can be longer than the one sent: name the operation the agent wrote.
    if (out.kind === 'rejected' && out.reason === 'invalid' && out.error.index >= 0) {
      const i = expanded.from[out.error.index] ?? out.error.index;
      const sent = env.ops[i] as unknown;
      const name = sent && typeof sent === 'object' && typeof (sent as Op).op === 'string' ? (sent as Op).op : out.error.op;
      return invalidOutcome(i, name, out.error.reason);
    }
    return out;
  }

  /** The office's own change (a link's update, pruning, a dismissed reader): applied now, no envelope. */
  applyOffice(ops: Op[], actor: Author = OWNER_AUTHOR, blobs = new Map<string, Buffer>()): ApplyOutcome {
    return this.commitBatch(ops, actor, blobs);
  }

  /** Forgets a dismissed worker's read points, so it no longer holds tombstones. */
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
    commitBoard({ dir: this.dir, blobDir: this.blobDir, file: this.file }, result.board, record, blobs, this.opts.crash);
    this.current = result.board;
    this.record = record;
    const fresh = result.board.cards.filter((c) => !findCard(before, c.id)).map((c) => c.id);
    if (fresh.length || result.board.cards.length !== before.cards.length) this.indexCaps();
    this.opts.onPatch?.({ rev, at: now, actor, ops }, { ...(origin ? { origin: { epoch: origin.epoch, seq: origin.seq } } : {}), caps: Object.fromEntries(fresh.map((id) => [id, this.cardCap(id)])) });
    this.afterCommit(before, ops, linked);
    return { kind: 'ack', rev };
  }

  /** After a commit: links follow the board, renders hear about changed cards, and what nobody needs goes. */
  private afterCommit(before: Board, ops: Op[], linked?: ReadonlyMap<string, InitialLinkState>) {
    if (ops.some((o) => o.op === 'card.link' || o.op === 'card.rm' || o.op === 'card.create')) this.linkWatcher.sync(false, linked);
    // A generated page (Markdown, image, video) bakes its title in: a rename reads its file again.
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

  /** Drops tombstones every reader has read past (or past their TTL), as a batch of its own when there are any. */
  prune() {
    const readers = this.opts.readers?.();
    const pruned = pruneTombstones(this.current, this.now(), readers);
    if (pruned.tombstones.length === this.current.tombstones.length && jsonEqual(pruned.reads, this.current.reads)) return;
    this.applyOffice([readers ? { op: 'prune', readers } : { op: 'prune' }]);
  }

  /** A blob's bytes, or undefined when the store doesn't have it. */
  readBlob(hash: string): Buffer | undefined {
    return readBlobFile(this.blobDir, hash);
  }

  /** Where a blob is on disk, for an agent to open (a picture, say). */
  blobFile(hash: string): string {
    return blobPath(this.blobDir, hash);
  }

  // ---- Card files ----

  /**
   * Gives `actor` an editable file for a card (docs/whiteboard.md, "Checkout"): its stored content
   * exported into a fresh folder in `folder` (the caller's card folder) and the card linked to it.
   * A healthy link already in `folder`, or the actor's own, is left as it is. Who may take over another
   * worker's link is the caller's check.
   */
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
          mkdirSync(path.dirname(abs), { recursive: true });
          writeFileSync(abs, body);
        }
        if (plan.dir) {
          // The folder loader skips hidden files and node_modules: an export it would read short is refused.
          const kept = new Set(Object.keys(loadPackage(staging, plan.entry).content.files));
          const dropped = plan.files.map((f) => f.rel).filter((rel) => !kept.has(rel));
          if (dropped.length) throw new CheckoutRefusal(`Checkout would drop files a folder card can't follow (${dropped.slice(0, 20).join(', ')}${dropped.length > 20 ? ', …' : ''}). The card is unchanged.`);
        }
        renameSync(staging, dest);
      } catch (e) {
        rmSync(staging, { recursive: true, force: true });
        return { ok: false, error: e instanceof CheckoutRefusal || e instanceof LoadError ? e.message : `Checkout couldn't write the export: ${(e as Error).message}` };
      }
      const target = plan.target ? path.join(dest, ...plan.target.split('/')) : dest;
      const now = findCard(this.current, cardId);
      if (!now || now.revs.content !== pinned.card.revs.content || !jsonEqual(now.link ?? null, pinned.card.link ?? null)) {
        rmSync(dest, { recursive: true, force: true });
        return { ok: false, error: `Card "${cardId}" changed while it was being exported. Read it and check it out again.` };
      }
      const render = plan.render && { ...plan.render, ...(plan.render.poster ? { poster: path.join(dest, plan.render.poster) } : {}) };
      const op = { op: 'card.linkTo', card: cardId, path: target, ...(plan.dir ? { dir: true, entry: plan.entry } : {}), ...render } as unknown as Op;
      // A commit that throws may have landed: the export stays, so the link it may hold never dangles.
      const out = this.apply({ epoch: this.issueEpoch(), seq: 1, ops: [op] }, opts.actor, 'agent');
      if (out.kind !== 'ack') {
        rmSync(dest, { recursive: true, force: true });
        return { ok: false, error: out.reason === 'invalid' ? out.error.message : 'The batch expired. Try again.' };
      }
      return { ok: true, path: target, rev: out.rev, notes: plan.notes };
    } finally {
      pinned.release();
    }
  }

  /**
   * The owner's Edit Markdown on a card that follows a Markdown file in a card folder (docs/whiteboard.md,
   * "Editing an agent's Markdown"): the file is replaced only when the card would take the new text and
   * nobody changed the file or the link since the dialog opened, and the card's content is committed as
   * the owner's. `bases` are the working folders whose card folders count.
   */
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
      // Loaded beside the original, as the watcher will load it after the rename, so assets resolve the same.
      const loaded = loadMarkdownFile(staged, card.title);
      ops = [{ op: 'card.content', card: card.id, content: loaded.content, viaLink: true }];
      blobs = loaded.blobs;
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

export interface LinkedMarkdownOutcome {
  status: number;
  rev?: number;
  error?: string;
  /** The file or link changed since the dialog opened: keep the draft and offer to reload. */
  stale?: boolean;
  /** The file was replaced, but the board's commit isn't confirmed. */
  saved?: boolean;
}

class CheckoutRefusal extends Error {}
