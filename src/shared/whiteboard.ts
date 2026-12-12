// The Whiteboard's model (docs/whiteboard.md): one board per floor, its cards and their marks, the
// operations that change it, and the one pure reducer the server and the client both run. The server
// applies every accepted batch with `applyOps` and sends the same batch to the windows as a patch, so
// a window that applies it to the board it has lands on exactly the server's board.
//
// Only the current state is kept. "Changed since you last looked" comes from stamps: each
// independently editable piece carries the revision and the author of its last change, each reader
// has a read point per card, and removals leave a tombstone until every reader has seen them.

import { type Author, type Board, type Card, findCard, MAX_OPS_PER_BATCH, type ReaderId, readerOf, type Stamp, type Tombstone } from './whiteboard-model/model.js';
import type { Op } from './whiteboard-model/operations.js';
import { advanced, readPoint } from './whiteboard-model/read-points.js';
import { parseStatePathKey } from './whiteboard-model/state.js';
import { Tx } from './whiteboard-model/transaction.js';
import { isAuthor, isObject, OpFail } from './whiteboard-model/validation.js';

export { isContentPath } from './whiteboard-model/card-content.js';
export {
  ACTIONS_KEY,
  type ActionPing,
  type Anchor,
  type AppLink,
  type ArtifactFormat,
  BUILD_STATES,
  type BuildState,
  type BuildStatus,
  type Author,
  type Board,
  type Box,
  CANONICAL_WIDTH,
  type Card,
  type CardContent,
  type CardFormat,
  type CardKind,
  type CardLink,
  type CardView,
  cardFormat,
  type LinkRender,
  cardsNewestFirst,
  type ElementAnchor,
  emptyBoard,
  type FileRef,
  findCard,
  IMAGE_CARD_MIMES,
  type Json,
  MAX_ASSET_BYTES,
  MAX_BUILD_LOG,
  MAX_CARD_BYTES,
  MAX_CARDS,
  MAX_COMMENT_LENGTH,
  MAX_FILES_PER_CARD,
  MAX_FLOOR_BYTES,
  MAX_HTML_BYTES,
  MAX_PING_LABEL_LENGTH,
  MAX_PING_TEXT_LENGTH,
  MAX_STATE_BYTES,
  MAX_STICKY_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  type Message,
  OWNER,
  OWNER_AUTHOR,
  type Picture,
  PICTURE_MIMES,
  type PieceKind,
  PINGED_KEY,
  type Point,
  type PointAnchor,
  type ReaderId,
  readerOf,
  type Selection,
  type Stamp,
  type StateObject,
  type Sticky,
  type StickyColor,
  STICKY_COLORS,
  STICKY_SIZE,
  type Thread,
  type Tombstone,
  TOMBSTONE_TTL_MS,
  VIDEO_MIMES,
} from './whiteboard-model/model.js';
export { isServerOnly, type Op, type OpName } from './whiteboard-model/operations.js';
export { pruneTombstones, readPoint } from './whiteboard-model/read-points.js';
export { jsonEqual, parseStatePath, parseStatePathKey, pickState, pinged, stateAt, statePathKey, utf8Length } from './whiteboard-model/state.js';

export interface OpError {
  /** The failing operation's index in the batch, or -1 when the batch as a whole was refused. */
  index: number;
  op?: string;
  /** Why, on its own. */
  reason: string;
  /** Which operation failed and why, for people and agents. */
  message: string;
}

export type ApplyResult = { ok: true; board: Board } | { ok: false; error: OpError };

/**
 * Applies a batch, all of it or none of it. The whole batch is one revision: every piece it changes is
 * stamped `{ rev, author: actor }`, and the board's revision becomes `rev`, which must be after the
 * board's. `now` is the time the server accepted it (ms), for times on cards, messages, actions and
 * tombstones, so replaying a patch gives the same board. A failure names the operation and changes
 * nothing. The board passed in is never modified.
 */
export function applyOps(board: Board, ops: readonly Op[], actor: Author, rev: number, now: number): ApplyResult {
  const batch = (reason: string): ApplyResult => ({ ok: false, error: { index: -1, reason, message: reason } });
  if (!isAuthor(actor)) return batch('The actor must be the owner or a worker with an id, a name and a color');
  if (!Number.isSafeInteger(rev) || rev <= board.rev) return batch(`Revision ${rev} must be after the board's revision ${board.rev}`);
  if (!Number.isFinite(now)) return batch('The batch needs the time it was accepted');
  if (!Array.isArray(ops) || ops.length === 0) return batch('There are no operations to apply');
  if (ops.length > MAX_OPS_PER_BATCH) return batch(`A batch holds at most ${MAX_OPS_PER_BATCH} operations (got ${ops.length})`);
  const tx = new Tx(board, actor, rev, now);
  for (let i = 0; i < ops.length; i++) {
    try {
      tx.apply(ops[i]);
    } catch (e) {
      if (!(e instanceof OpFail)) throw e;
      const name = isObject(ops[i]) && typeof ops[i].op === 'string' ? ops[i].op : undefined;
      return { ok: false, error: { index: i, op: name, reason: e.message, message: `Operation ${i}${name ? ` (${name})` : ''} failed: ${e.message}. Nothing was changed.` } };
    }
  }
  return { ok: true, board: tx.finish() };
}

/** Applies a patch the server sent: the same batch, actor, revision and time the server applied. */
export function applyPatch(board: Board, patch: BoardPatch): ApplyResult {
  return applyOps(board, patch.ops, patch.actor, patch.rev, patch.at);
}

/** A card file path's shape: `…/.droid-office/cards/<worker>/…` (the server checks the folder it's in). */
const CARD_FILE = /(?:^|[\\/])\.droid-office[\\/]cards[\\/][^\\/.][^\\/]*[\\/][^\\/]/;

/**
 * Whether the owner's window offers Edit Markdown on a linked card: a Markdown card following a file in
 * a card folder, with a healthy link. The write-back route makes the real decision.
 */
export function canEditLinkedMarkdown(card: Pick<Card, 'link' | 'content'>): boolean {
  return card.content?.format === 'markdown' && card.link?.status === 'ok' && !card.link.dir && /\.(?:md|markdown)$/i.test(card.link.path) && CARD_FILE.test(card.link.path);
}

// ---- Reading: changed marks ----

export type PieceRef =
  | { kind: 'title' }
  | { kind: 'content' }
  | { kind: 'state'; path: string[] }
  | { kind: 'thread'; id: string; field: 'resolved' | 'anchor' }
  | { kind: 'message'; thread: string; id: string }
  | { kind: 'sticky'; id: string; field: 'text' | 'color' | 'box' | 'anchor' }
  | { kind: 'picture'; id: string; field: 'file' | 'box' | 'anchor' };

/** Every stamped piece of a card. */
function cardPieces(card: Card): { ref: PieceRef; stamp: Stamp }[] {
  const out: { ref: PieceRef; stamp: Stamp }[] = [{ ref: { kind: 'title' }, stamp: card.stamps.title }];
  if (card.stamps.content) out.push({ ref: { kind: 'content' }, stamp: card.stamps.content });
  for (const [key, stamp] of Object.entries(card.stamps.state)) out.push({ ref: { kind: 'state', path: parseStatePathKey(key) }, stamp });
  for (const t of card.threads) {
    out.push({ ref: { kind: 'thread', id: t.id, field: 'resolved' }, stamp: t.stamps.resolved }, { ref: { kind: 'thread', id: t.id, field: 'anchor' }, stamp: t.stamps.anchor });
    for (const m of t.messages) out.push({ ref: { kind: 'message', thread: t.id, id: m.id }, stamp: m.stamp });
  }
  for (const s of card.stickies) for (const field of ['text', 'color', 'box', 'anchor'] as const) out.push({ ref: { kind: 'sticky', id: s.id, field }, stamp: s.stamps[field] });
  for (const p of card.pictures) for (const field of ['file', 'box', 'anchor'] as const) out.push({ ref: { kind: 'picture', id: p.id, field }, stamp: p.stamps[field] });
  return out;
}

/** Changed for a reader: after their read point, by someone else. */
function isChanged(stamp: Pick<Stamp, 'rev' | 'author'>, reader: ReaderId, since: number): boolean {
  return stamp.rev > since && readerOf(stamp.author) !== reader;
}

export interface CardChanges {
  changed: boolean;
  pieces: PieceRef[];
  /** Removals the reader hasn't seen; for a removed card, its own tombstone. */
  removed: Tombstone[];
}

/** What changed on a card (or a removed card) for a reader since they last read it. */
export function changesFor(board: Board, reader: ReaderId, cardId: string): CardChanges {
  const since = readPoint(board, reader, cardId);
  const card = findCard(board, cardId);
  const pieces = card ? cardPieces(card).filter((p) => isChanged(p.stamp, reader, since)) : [];
  const removed = board.tombstones.filter((t) => t.card === cardId && isChanged(t, reader, since));
  return { changed: pieces.length > 0 || removed.length > 0, pieces: pieces.map((p) => p.ref), removed };
}

export function cardChanged(board: Board, reader: ReaderId, cardId: string): boolean {
  return changesFor(board, reader, cardId).changed;
}

/** The board's changes for a reader: the cards on it that changed, and the cards removed since they last read them. */
export function boardChanges(board: Board, reader: ReaderId): { cards: string[]; removed: Tombstone[] } {
  const cards = board.cards.filter((c) => cardChanged(board, reader, c.id)).map((c) => c.id);
  const removed = board.tombstones.filter((t) => t.kind === 'card' && isChanged(t, reader, readPoint(board, reader, t.card)));
  return { cards, removed };
}

/**
 * Moves a reader's read point for each of these cards to `rev` (a snapshot revision no later than the
 * board's), never backwards. Cards neither on the board nor tombstoned are skipped. The board passed in
 * is never modified; the revision doesn't change. The `read` operation does the same inside a batch.
 */
export function advanceReads(board: Board, reader: ReaderId, cardIds: readonly string[], rev: number): Board {
  return { ...board, reads: advanced(board, board.reads, reader, cardIds, rev) };
}

// ---- Wire types (wrapped by the `whiteboard` messages in protocol.ts) ----

/** A batch the server applied, sent to every window so it can apply the same batch with `applyPatch`. */
export interface BoardPatch {
  rev: number;
  at: number;
  actor: Author;
  ops: Op[];
}

/**
 * What a client (an office tab or Office MCP tool call) sends: its server-issued epoch and the
 * batch's sequence number in that epoch, which make a retry recognisable and applied once.
 */
export interface OpEnvelope {
  epoch: string;
  seq: number;
  ops: Op[];
}

export type WhiteboardUpdate =
  /** The whole board, on connect and on resync, with the epoch this connection numbers its batches in. */
  | { kind: 'snapshot'; board: Board; epoch: string }
  | { kind: 'patch'; patch: BoardPatch }
  /** The batch is committed, at this revision (also sent for a retry that was already applied). */
  | { kind: 'ack'; epoch: string; seq: number; rev: number }
  /** The batch failed validation and changed nothing. */
  | { kind: 'rejected'; epoch: string; seq: number; reason: 'invalid'; error: OpError }
  /** The epoch is no longer in the server's record, so the batch can't be proved new: keep it as a draft. */
  | { kind: 'rejected'; epoch: string; seq: number; reason: 'expired' };

/** An envelope from untrusted input, or why it isn't one. The operations themselves are checked by `applyOps`. */
export function parseEnvelope(v: unknown): OpEnvelope | string {
  if (!isObject(v)) return 'The envelope must be an object';
  if (typeof v.epoch !== 'string' || !v.epoch || v.epoch.length > 100) return 'The envelope needs its epoch';
  if (!Number.isSafeInteger(v.seq) || (v.seq as number) < 1) return 'The envelope needs a sequence number from 1';
  if (!Array.isArray(v.ops)) return 'The envelope needs a list of operations';
  return { epoch: v.epoch, seq: v.seq as number, ops: v.ops };
}
