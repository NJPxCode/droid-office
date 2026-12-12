// The Whiteboard as an agent reads it: the board as of one snapshot revision, as one worker sees it,
// with each card's files, marks, changed pieces and, when asked, a render. The Office MCP's
// whiteboard_read (office-mcp/whiteboard.ts) returns it.

import type { WorkerInfo } from '../shared/protocol.js';
import type { PreviewReport } from './whiteboard/preview.js';
import { OWNER, cardFormat, changesFor, findCard, pickState, readPoint, type ArtifactFormat, type Author, type Board, type Card, type CardFormat, type FileRef, type PieceRef, type Tombstone } from '../shared/whiteboard.js';
import { type PinnedCard, type RenderImage, type RenderStatus, type WhiteboardStore, renderKey, renderStatus, sameKey } from './whiteboard.js';

/** How long a read with PNGs waits on each card's render by default. */
const READ_RENDER_TIMEOUT_MS = 30_000;
/** How many of a read's cards render at once. */
const READ_RENDERS_AT_ONCE = 3;
/** The page is sent as text in a read when it is HTML of at most this many bytes; otherwise read its file. */
const HTML_INLINE_MAX = 2 * 1024 * 1024;

export function workerAuthor(w: WorkerInfo): Author {
  return { kind: 'worker', id: w.id, name: w.name, color: w.color };
}

/** A file in a read: its ref and where its blob is on this machine, to open as is (never write to it). */
export type FileOut = FileRef & { file: string };

/** A rendered card in a read: PNG tiles as base64, top to bottom, and how fresh the image is. */
export type PngOut =
  | { ok: true; rev: number; at: number; ageMs: number; current: boolean; width: number; height: number; tileHeight: number; tiles: string[]; capped?: { capPx: number }; cached: boolean }
  | { ok: false; error: string; last?: RenderStatus['image'] };

export interface CardOut {
  id: string;
  kind: Card['kind'];
  format: CardFormat;
  title: string;
  author: Author;
  createdAt: number;
  updatedAt: number;
  /** This agent's read point for the card before this read. */
  since: number;
  changed: boolean;
  /** The pieces someone else changed since `since`, and what they removed. */
  changes: PieceRef[];
  removed: Tombstone[];
  content?: { entry: string; format?: ArtifactFormat; html?: string; markdown?: string; files: Record<string, FileOut>; missing?: { ref: string; reason: string }[] };
  link?: Card['link'];
  state: Card['state'];
  view?: Card['view'];
  threads: Card['threads'];
  stickies: Card['stickies'];
  pictures: (Omit<Card['pictures'][number], 'file'> & { file: FileOut })[];
  render: RenderStatus;
  preview?: PreviewReport;
  png?: PngOut;
}

export interface ReadOut {
  rev: number;
  floor: { id: string; name: string };
  selection: Board['selection'];
  renderer: ReturnType<WhiteboardStore['renderer']['status']>;
  /** Total cards currently on the board (even when `onlyChanged` filters `cards`). */
  totalCards: number;
  cards: CardOut[];
  /** Cards removed since this agent last read them (or the named ones that were removed). */
  removed: Tombstone[];
  /** Named cards that are neither on the board nor removed recently. */
  unknown: string[];
  /** Every card id the read returned, on the board or removed: what the `read` operation moves. */
  returned: string[];
}

/**
 * The board as one reader sees it at one snapshot revision. With `png`, every card returned is
 * rendered from that same snapshot (pinned, so later changes can't reach it), or the read says why not.
 */
export async function readBoard(
  store: WhiteboardStore,
  reader: string,
  floor: { id: string; name: string },
  opts: { cards?: string[]; onlyChanged?: boolean; feedbackOnly?: boolean; png?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ReadOut> {
  const board = store.board;
  const wanted = opts.cards ? [...new Set(opts.cards)] : undefined;
  const allRemoved = board.tombstones.filter((t) => t.kind === 'card');
  const candidates = wanted ? wanted.flatMap((id) => findCard(board, id) ?? []) : board.cards;
  const onBoard = opts.onlyChanged ? candidates.filter((c) => changesFor(board, reader, c.id).changed) : candidates;
  const removedCards = allRemoved.filter((t) => (wanted ? wanted.includes(t.id) && (!opts.onlyChanged || changesFor(board, reader, t.card).changed) : changesFor(board, reader, t.card).changed));
  const unknown = wanted ? wanted.filter((id) => !findCard(board, id) && !allRemoved.some((t) => t.id === id)) : [];
  const pins = opts.png ? new Map(onBoard.map((c) => [c.id, store.pin(c.id, board)])) : undefined;
  try {
    // Every card is pinned to the same snapshot, so a few render side by side, and slow cards don't
    // each add their whole timeout to the read. A read's renders skip the renderer's queue, so the
    // pool here is what bounds the browser pages open at once.
    const cards: CardOut[] = onBoard.map((card) => cardOut(store, board, reader, card, opts.feedbackOnly));
    let next = 0;
    const renderNext = async () => {
      for (let i = next++; i < onBoard.length && !opts.signal?.aborted; i = next++) {
        const pin = pins?.get(onBoard[i].id);
        if (pin) cards[i].png = await png(store, pin, opts.timeoutMs ?? READ_RENDER_TIMEOUT_MS);
      }
    };
    if (pins) await Promise.all(Array.from({ length: Math.min(READ_RENDERS_AT_ONCE, onBoard.length) }, renderNext));
    return {
      rev: board.rev,
      floor,
      selection: board.selection,
      renderer: store.renderer.status(),
      totalCards: board.cards.length,
      cards,
      removed: removedCards,
      unknown,
      returned: [...onBoard.map((c) => c.id), ...removedCards.map((t) => t.id)],
    };
  } finally {
    for (const p of pins?.values() ?? []) p?.release();
  }
}

function feedback(card: Card, changes: PieceRef[]) {
  // Mark and message ids are unique within a card. A reply still needs its thread's anchor.
  const ids = new Set(changes.flatMap((piece) => ('id' in piece ? [piece.id] : [])));
  return {
    state: pickState(
      card.state,
      changes.flatMap((piece) => (piece.kind === 'state' ? [piece.path] : [])),
    ),
    threads: card.threads.flatMap((thread) => {
      const messages = thread.messages.filter((m) => ids.has(m.id));
      return messages.length || ids.has(thread.id) ? [{ ...thread, messages }] : [];
    }),
    stickies: card.stickies.filter((s) => ids.has(s.id)),
    pictures: card.pictures.filter((p) => ids.has(p.id)),
  };
}

function cardOut(store: WhiteboardStore, board: Board, reader: string, card: Card, feedbackOnly = false): CardOut {
  const ch = changesFor(board, reader, card.id);
  const format = cardFormat(card);
  const marks = feedbackOnly ? feedback(card, ch.pieces) : card;
  const file = (ref: FileRef): FileOut => ({ ...ref, file: store.blobFile(ref.hash) });
  let content: CardOut['content'];
  if (card.content && !feedbackOnly) {
    const entry = card.content.files[card.content.entry];
    const page = entry && /^text\/html\b/i.test(entry.mime) && entry.size <= HTML_INLINE_MAX ? store.readBlob(entry.hash)?.toString('utf8') : undefined;
    const mdRef = Object.hasOwn(card.content.files, 'document.md') ? card.content.files['document.md'] : undefined;
    const markdown = mdRef && mdRef.size <= HTML_INLINE_MAX ? store.readBlob(mdRef.hash)?.toString('utf8') : undefined;
    content = {
      entry: card.content.entry,
      ...(card.content.format ? { format: card.content.format } : {}),
      ...(page !== undefined ? { html: page } : {}),
      ...(markdown !== undefined ? { markdown } : {}),
      files: Object.fromEntries(Object.entries(card.content.files).map(([p, ref]) => [p, file(ref)])),
      ...(card.content.missing?.length ? { missing: card.content.missing } : {}),
    };
  }
  return {
    id: card.id,
    kind: card.kind,
    format,
    title: card.title,
    author: card.author,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    since: readPoint(board, reader, card.id),
    changed: ch.changed,
    changes: ch.pieces,
    removed: ch.removed,
    ...(content ? { content } : {}),
    ...(card.link && !feedbackOnly ? { link: card.link } : {}),
    state: marks.state,
    ...(card.view ? { view: card.view } : {}),
    threads: marks.threads,
    stickies: marks.stickies,
    pictures: marks.pictures.map((p) => ({ ...p, file: file(p.file) })),
    render: renderStatus(store.renderer, card, card.id),
  };
}

/** The snapshot's image: the renderer's latest when it shows exactly this snapshot, else a render of it now. */
async function png(store: WhiteboardStore, pin: PinnedCard, timeoutMs: number): Promise<PngOut> {
  const r = store.renderer;
  const status = r.status();
  const last = renderStatus(r, pin.card, pin.card.id).image;
  if (!status.available) return { ok: false, error: status.reason ?? 'Cards are not rendered to images in this office', ...(last ? { last } : {}) };
  // Whether the card still looks like the snapshot once the image is in hand.
  const current = () => {
    const now = findCard(store.board, pin.card.id);
    return !!now && sameKey(renderKey(now, pin.key.width), pin.key);
  };
  const latest = r.latest(pin.card.id).image;
  if (latest && sameKey(latest.key, pin.key)) return pngOf(latest, true, current());
  const out = await r.render(pin, { timeoutMs });
  if (!out.ok) return { ok: false, error: out.error, ...(last ? { last } : {}) };
  if (!sameKey(out.image.key, pin.key)) return { ok: false, error: "The renderer returned an image of a different revision than this read's", ...(last ? { last } : {}) };
  return pngOf(out.image, false, current());
}

function pngOf(i: RenderImage, cached: boolean, current: boolean): PngOut {
  return {
    ok: true,
    rev: i.rev,
    at: i.at,
    ageMs: Math.max(0, Date.now() - i.at),
    current,
    width: i.width,
    height: i.height,
    tileHeight: i.tileHeight,
    tiles: i.tiles.map((t) => t.toString('base64')),
    ...(i.capped ? { capped: i.capped } : {}),
    cached,
  };
}

/** Whose read points count for pruning: the owner and the floor's own workers. */
export function boardReaders(workers: WorkerInfo[]): string[] {
  return [OWNER, ...workers.map((w) => w.id)];
}
