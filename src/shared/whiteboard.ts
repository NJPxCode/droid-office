import { advanced, isAuthor, isObject, OpFail, parseStatePathKey, Tx } from './whiteboard-model/tx.js';
export { isContentPath, isServerOnly, jsonEqual, parseStatePath, parseStatePathKey, pickState, pinged, pruneTombstones, readPoint, stateAt, statePathKey, utf8Length, type Op, type OpName } from './whiteboard-model/tx.js';
export const CANONICAL_WIDTH = 1280;
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const KB = 1024;
export const MB = 1024 * KB;
export const MAX_CARDS = 200;
export const MAX_TITLE_LENGTH = 120;
export const MAX_HTML_BYTES = 2 * MB;
export const MAX_ASSET_BYTES = 100 * MB;
export const MAX_CARD_BYTES = 100 * MB;
export const MAX_FLOOR_BYTES = 1024 * MB;
export const MAX_FILES_PER_CARD = 500;
export const MAX_STATE_BYTES = 256 * KB;
export const MAX_STATE_DEPTH = 32;
export const MAX_STATE_KEY_LENGTH = 200;
export const MAX_ACTION_NAME_LENGTH = 100;
export const MAX_PING_TEXT_LENGTH = 4_000;
export const MAX_PING_LABEL_LENGTH = 120;
export const MAX_COMMENT_LENGTH = 10_000;
export const MAX_STICKY_TEXT_LENGTH = 2_000;
export const MAX_THREADS_PER_CARD = 300;
export const MAX_MESSAGES_PER_THREAD = 200;
export const MAX_STICKIES_PER_CARD = 300;
export const MAX_PICTURES_PER_CARD = 100;
export const MAX_OPS_PER_BATCH = 1000;
export const MAX_COORD = 1_000_000;
export const MIN_MARK_SIZE = 16;
export const MAX_MARK_SIZE = 8192;
export const STICKY_COLORS = { yellow: '#ffd866', pink: '#ff9fc6', blue: '#8fd3ff', green: '#a6e3a1', orange: '#ffb070', purple: '#cdb4ff' } as const;
export type StickyColor = keyof typeof STICKY_COLORS;
export const STICKY_SIZE = { w: 200, h: 160 } as const;
export const PICTURE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const IMAGE_CARD_MIMES = [...PICTURE_MIMES, 'image/svg+xml'] as const;
export const VIDEO_MIMES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'] as const;
export const ARTIFACT_FORMATS = ['html', 'markdown', 'video', 'image', 'app'] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];
export const ACTIONS_KEY = 'actions';
export const PINGED_KEY = 'pinged';
export type ActionPing = { text: string; label?: string };
export type ReaderId = string;
export const OWNER: ReaderId = 'owner';
export type Author = { kind: 'owner' } | { kind: 'worker'; id: string; name: string; color: string };
export const OWNER_AUTHOR: Author = { kind: 'owner' };
export const readerOf = (author: Author): ReaderId => (author.kind === 'owner' ? OWNER : author.id);
export type Stamp = { rev: number; author: Author };
export type Point = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
export type PointAnchor = { kind: 'point'; point: Point };
export type ElementAnchor = { kind: 'element'; wbId?: string; selector?: string; quote?: string; offset: Point; point: Point };
export type Anchor = PointAnchor | ElementAnchor;
export type FileRef = { hash: string; size: number; mime: string };
export type CardContent = { entry: string; files: Record<string, FileRef>; format?: ArtifactFormat; missing?: { ref: string; reason: string }[] };
export type LinkRender = { caption?: string; poster?: string; theme?: 'dark' | 'light' };
export const BUILD_STATES = ['installing', 'building', 'ok', 'failed', 'off'] as const;
export type BuildState = (typeof BUILD_STATES)[number];
export const MAX_BUILD_LOG = 4 * KB;
export type BuildStatus = { state: BuildState; at: number; log?: string };
export type AppLink = { builtSig?: string; build?: BuildStatus };
export type CardLink = { path: string; dir?: boolean; status: 'ok' | 'broken'; reason?: string; author: Author; render?: LinkRender; app?: AppLink };
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type StateObject = { [key: string]: Json };
export type Message = { id: string; author: Author; text: string; at: number; stamp: Stamp };
export type Thread = { id: string; anchor: Anchor; detached?: boolean; resolved: boolean; messages: Message[]; stamps: { resolved: Stamp; anchor: Stamp } };
export type Sticky = { id: string; text: string; color: StickyColor; anchor: Anchor; box: Box; detached?: boolean; stamps: { text: Stamp; color: Stamp; box: Stamp; anchor: Stamp } };
export type Picture = { id: string; file: FileRef; anchor: Anchor; box: Box; detached?: boolean; stamps: { file: Stamp; box: Stamp; anchor: Stamp } };
export type CardView = { x: number; y: number; w: number; h: number };
export type CardKind = 'html' | 'canvas';
export type CardFormat = CardKind | ArtifactFormat;
export function cardFormat(card: Pick<Card, 'kind' | 'content'>): CardFormat {
  if (card.kind === 'canvas') return 'canvas';
  const c = card.content;
  if (!c) return 'html';
  if (c.format) return c.format;
  const names = Object.keys(c.files);
  if (Object.hasOwn(c.files, 'document.md')) return 'markdown';
  if (names.length <= 4 && names.some((n) => /^video\//i.test(c.files[n].mime))) return 'video';
  if (names.length === 2 && c.entry === 'index.html') {
    const other = names.find((n) => n !== 'index.html');
    if (other && /^image\./i.test(other) && /^image\//i.test(c.files[other].mime)) return 'image';
  }
  return 'html';
}
export type Card = {
  id: string;
  kind: CardKind;
  title: string;
  author: Author;
  createdAt: number;
  updatedAt: number;
  content?: CardContent;
  link?: CardLink;
  state: StateObject;
  view?: CardView;
  threads: Thread[];
  stickies: Sticky[];
  pictures: Picture[];
  stamps: { title: Stamp; content?: Stamp; state: Record<string, Stamp> };
  revs: { content: number; state: number; marks: number };
};
export type Selection = { kind: 'grid' } | { kind: 'card'; id: string };
export type PieceKind = 'card' | 'thread' | 'message' | 'sticky' | 'picture' | 'state';
export type Tombstone = { kind: PieceKind; id: string; card: string; parent?: string; rev: number; author: Author; at: number };
export type Board = { v: 1; rev: number; cards: Card[]; selection: Selection; reads: Record<ReaderId, Record<string, number>>; tombstones: Tombstone[] };
export const emptyBoard = (): Board => ({ v: 1, rev: 0, cards: [], selection: { kind: 'grid' }, reads: {}, tombstones: [] });
export const findCard = (board: Board, id: string): Card | undefined => board.cards.find((c) => c.id === id);
export const cardsNewestFirst = (board: Board): Card[] =>
  board.cards
    .slice()
    .reverse()
    .sort((a, b) => b.createdAt - a.createdAt);
export type OpError = { index: number; op?: string; reason: string; message: string };
export type ApplyResult = { ok: true; board: Board } | { ok: false; error: OpError };
export function applyOps(board: Board, ops: readonly import('./whiteboard-model/tx.js').Op[], actor: Author, rev: number, now: number): ApplyResult {
  const batch = (reason: string): ApplyResult => ({ ok: false, error: { index: -1, reason, message: reason } });
  if (!isAuthor(actor)) return batch('The actor must be the owner or a worker with an id, a name and a color');
  if (!Number.isSafeInteger(rev) || rev <= board.rev) return batch(`Revision ${rev} must be after the board's revision ${board.rev}`);
  if (!Number.isFinite(now)) return batch('The batch needs the time it was accepted');
  if (!Array.isArray(ops) || ops.length === 0) return batch('There are no operations to apply');
  if (ops.length > MAX_OPS_PER_BATCH) return batch(`A batch holds at most ${MAX_OPS_PER_BATCH} operations (got ${ops.length})`);
  const tx = new Tx(board, actor, rev, now);
  for (let i = 0; i < ops.length; i++)
    try {
      tx.apply(ops[i]);
    } catch (e) {
      if (!(e instanceof OpFail)) throw e;
      const name = isObject(ops[i]) && typeof ops[i].op === 'string' ? ops[i].op : undefined;
      return { ok: false, error: { index: i, op: name, reason: e.message, message: `Operation ${i}${name ? ` (${name})` : ''} failed: ${e.message}. Nothing was changed.` } };
    }
  return { ok: true, board: tx.finish() };
}
export const applyPatch = (board: Board, patch: BoardPatch): ApplyResult => applyOps(board, patch.ops, patch.actor, patch.rev, patch.at);
const CARD_FILE = /(?:^|[\\/])\.droid-office[\\/]cards[\\/][^\\/.][^\\/]*[\\/][^\\/]/;
export const canEditLinkedMarkdown = (card: Pick<Card, 'link' | 'content'>): boolean =>
  card.content?.format === 'markdown' && card.link?.status === 'ok' && !card.link.dir && /\.(?:md|markdown)$/i.test(card.link.path) && CARD_FILE.test(card.link.path);
export type PieceRef =
  | { kind: 'title' }
  | { kind: 'content' }
  | { kind: 'state'; path: string[] }
  | { kind: 'thread'; id: string; field: 'resolved' | 'anchor' }
  | { kind: 'message'; thread: string; id: string }
  | { kind: 'sticky'; id: string; field: 'text' | 'color' | 'box' | 'anchor' }
  | { kind: 'picture'; id: string; field: 'file' | 'box' | 'anchor' };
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
const isChanged = (stamp: Pick<Stamp, 'rev' | 'author'>, reader: ReaderId, since: number) => stamp.rev > since && readerOf(stamp.author) !== reader;
export type CardChanges = { changed: boolean; pieces: PieceRef[]; removed: Tombstone[] };
export function changesFor(board: Board, reader: ReaderId, cardId: string): CardChanges {
  const since = readPoint(board, reader, cardId);
  const card = findCard(board, cardId);
  const pieces = card ? cardPieces(card).filter((p) => isChanged(p.stamp, reader, since)) : [];
  const removed = board.tombstones.filter((t) => t.card === cardId && isChanged(t, reader, since));
  return { changed: pieces.length > 0 || removed.length > 0, pieces: pieces.map((p) => p.ref), removed };
}
export const cardChanged = (board: Board, reader: ReaderId, cardId: string): boolean => changesFor(board, reader, cardId).changed;
export function boardChanges(board: Board, reader: ReaderId): { cards: string[]; removed: Tombstone[] } {
  const cards = board.cards.filter((c) => cardChanged(board, reader, c.id)).map((c) => c.id);
  const removed = board.tombstones.filter((t) => t.kind === 'card' && isChanged(t, reader, readPoint(board, reader, t.card)));
  return { cards, removed };
}
export const advanceReads = (board: Board, reader: ReaderId, cardIds: readonly string[], rev: number): Board => ({ ...board, reads: advanced(board, board.reads, reader, cardIds, rev) });
import { readPoint } from './whiteboard-model/tx.js';
export type BoardPatch = { rev: number; at: number; actor: Author; ops: import('./whiteboard-model/tx.js').Op[] };
export type OpEnvelope = { epoch: string; seq: number; ops: import('./whiteboard-model/tx.js').Op[] };
export type WhiteboardUpdate =
  | { kind: 'snapshot'; board: Board; epoch: string }
  | { kind: 'patch'; patch: BoardPatch }
  | { kind: 'ack'; epoch: string; seq: number; rev: number }
  | { kind: 'rejected'; epoch: string; seq: number; reason: 'invalid'; error: OpError }
  | { kind: 'rejected'; epoch: string; seq: number; reason: 'expired' };
export function parseEnvelope(v: unknown): OpEnvelope | string {
  if (!isObject(v)) return 'The envelope must be an object';
  if (typeof v.epoch !== 'string' || !v.epoch || v.epoch.length > 100) return 'The envelope needs its epoch';
  if (!Number.isSafeInteger(v.seq) || (v.seq as number) < 1) return 'The envelope needs a sequence number from 1';
  return !Array.isArray(v.ops) ? 'The envelope needs a list of operations' : { epoch: v.epoch, seq: v.seq as number, ops: v.ops };
}
