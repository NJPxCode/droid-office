/** The layout width every artifact is laid out at, and the coordinate system its marks use (CSS px). */
export const CANONICAL_WIDTH = 1280;

/** A tombstone goes after this long even if a reader never saw it. */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const KB = 1024;
export const MB = 1024 * KB;

// Limits. A write over one is refused, naming the limit.
export const MAX_CARDS = 200;
export const MAX_TITLE_LENGTH = 120;
/** A card's entry HTML file. */
export const MAX_HTML_BYTES = 2 * MB;
/** Any other file: an asset of a card's content, or a picture. */
export const MAX_ASSET_BYTES = 100 * MB;
/** Everything one card holds: its content's files and its pictures, each distinct file counted once. */
export const MAX_CARD_BYTES = 100 * MB;
/** Every distinct file on the floor's board. */
export const MAX_FLOOR_BYTES = 1024 * MB;
export const MAX_FILES_PER_CARD = 500;
/** A card's state, as UTF-8 JSON. */
export const MAX_STATE_BYTES = 256 * KB;
/** How deep a card's state may nest, and so the longest state path. */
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
/** How far from the page's origin a point or box may be, in canonical px. */
export const MAX_COORD = 1_000_000;
/** The smallest and largest side of a sticky or picture, in canonical px. */
export const MIN_MARK_SIZE = 16;
export const MAX_MARK_SIZE = 8192;

/** The colors a sticky comes in, by name; the board stores the name. */
export const STICKY_COLORS = {
  yellow: '#ffd866',
  pink: '#ff9fc6',
  blue: '#8fd3ff',
  green: '#a6e3a1',
  orange: '#ffb070',
  purple: '#cdb4ff',
} as const;
export type StickyColor = keyof typeof STICKY_COLORS;
export const STICKY_SIZE = { w: 200, h: 160 } as const;

export const PICTURE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const IMAGE_CARD_MIMES = [...PICTURE_MIMES, 'image/svg+xml'] as const;
export const VIDEO_MIMES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'] as const;
export const ARTIFACT_FORMATS = ['html', 'markdown', 'video', 'image', 'app'] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];

/** Where `whiteboard.action(name, data)` records the last press of each action, by name. */
export const ACTIONS_KEY = 'actions';
/**
 * Where a `data-wb-ping` button's press is recorded, by action name: `{ text, label?, at }`. Its button
 * stays disabled while the entry is there; the worker deletes it to re-arm the button.
 */
export const PINGED_KEY = 'pinged';

/** What a `data-wb-ping` button tells the worker who last edited its card's page: its message, and the button's own words. */
export interface ActionPing {
  text: string;
  label?: string;
}

/** A reader is the owner or a worker, by worker id. */
export type ReaderId = string;
export const OWNER: ReaderId = 'owner';

/** Who did something, as they were when they did it, so a dismissed worker's work still says whose it is. */
export type Author = { kind: 'owner' } | { kind: 'worker'; id: string; name: string; color: string };
export const OWNER_AUTHOR: Author = { kind: 'owner' };

export function readerOf(author: Author): ReaderId {
  return author.kind === 'owner' ? OWNER : author.id;
}

/** The revision and the author of a piece's last change. */
export interface Stamp {
  rev: number;
  author: Author;
}

export interface Point {
  x: number;
  y: number;
}

/** A sticky's or picture's top-left, as an offset from its anchor's point, and its size (canonical px). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where a mark is attached. On a canvas card, always a point. On an artifact, usually an element: its
 * `data-wb-id` when it has one, else a CSS selector plus a quote of its text to find it again after
 * the page changes, with the mark's offset from the element's top-left. `point` is the canonical page
 * coordinate the mark was placed at, which a mark falls back to when its element can't be found.
 */
export type Anchor = PointAnchor | ElementAnchor;
export interface PointAnchor {
  kind: 'point';
  point: Point;
}
export interface ElementAnchor {
  kind: 'element';
  wbId?: string;
  selector?: string;
  quote?: string;
  offset: Point;
  point: Point;
}

/** A file the board holds: a content-addressed blob in the floor's store (`blobs/<hash>`). */
export interface FileRef {
  /** sha256 of the bytes, lowercase hex. */
  hash: string;
  size: number;
  mime: string;
}

/** An artifact's files: its entry page, and every file by its path relative to the card's folder. */
export interface CardContent {
  entry: string;
  files: Record<string, FileRef>;
  /** How the artifact was authored when the office generated its wrapper page. */
  format?: ArtifactFormat;
  /** References in the page that couldn't be collected (outside the folder, too large, missing). */
  missing?: { ref: string; reason: string }[];
}

/**
 * A card linked to a file in a worktree, which the office watches. Server-owned metadata: setting it
 * is never a change anyone reads as one. `author` is who linked it, and authors the content updates
 * the watcher makes.
 */
export interface CardLink {
  path: string;
  /** A folder package (`--dir`), not a single file. */
  dir?: boolean;
  status: 'ok' | 'broken';
  reason?: string;
  author: Author;
  /** How an image or video card renders its file, kept for every reload; `poster` is an absolute path. */
  render?: LinkRender;
  /** An app card made by `whiteboard_card { action: "init", template: "app" }`: the office builds the folder instead of loading it. */
  app?: AppLink;
}

export interface LinkRender {
  caption?: string;
  poster?: string;
  theme?: 'dark' | 'light';
}

export const BUILD_STATES = ['installing', 'building', 'ok', 'failed', 'off'] as const;
export type BuildState = (typeof BUILD_STATES)[number];
/** The longest build log a card keeps (its tail). */
export const MAX_BUILD_LOG = 4 * KB;

/** Where an app card's install and build are: `log` is the tail of a failed job's output. */
export interface BuildStatus {
  state: BuildState;
  at: number;
  log?: string;
}

export interface AppLink {
  /** The source signature of the last build the card shows. */
  builtSig?: string;
  build?: BuildStatus;
}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type StateObject = { [key: string]: Json };

export interface Message {
  id: string;
  /** Who wrote it. */
  author: Author;
  text: string;
  at: number;
  stamp: Stamp;
}

export interface Thread {
  id: string;
  anchor: Anchor;
  /** Set by anchor resolution when the anchor can't be placed on the page as it is now. */
  detached?: boolean;
  resolved: boolean;
  messages: Message[];
  stamps: { resolved: Stamp; anchor: Stamp };
}

export interface Sticky {
  id: string;
  text: string;
  color: StickyColor;
  anchor: Anchor;
  box: Box;
  detached?: boolean;
  stamps: { text: Stamp; color: Stamp; box: Stamp; anchor: Stamp };
}

export interface Picture {
  id: string;
  file: FileRef;
  anchor: Anchor;
  box: Box;
  detached?: boolean;
  stamps: { file: Stamp; box: Stamp; anchor: Stamp };
}

/** The region of a card the owner last looked at in the window (canonical px), which the wall shows. */
export interface CardView {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CardKind = 'html' | 'canvas';
export type CardFormat = CardKind | ArtifactFormat;

/** What kind of artifact a card shows, inferring older generated media/markdown cards from their files. */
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

export interface Card {
  id: string;
  kind: CardKind;
  title: string;
  /** Who made it. */
  author: Author;
  createdAt: number;
  /** When a stamped piece of it last changed or was removed. */
  updatedAt: number;
  /** An html card's files; a canvas card has none. */
  content?: CardContent;
  link?: CardLink;
  state: StateObject;
  view?: CardView;
  threads: Thread[];
  stickies: Sticky[];
  pictures: Picture[];
  /** `state` has one stamp per leaf, keyed by `statePathKey` of the leaf's path. */
  stamps: { title: Stamp; content?: Stamp; state: Record<string, Stamp> };
  /** The last revision each part of the render changed at (pieces, removals and detached flags), the render cache's key. */
  revs: { content: number; state: number; marks: number };
}

/** What the wall shows: the grid, or one card. */
export type Selection = { kind: 'grid' } | { kind: 'card'; id: string };

export type PieceKind = 'card' | 'thread' | 'message' | 'sticky' | 'picture' | 'state';

/** A removed piece, with no content, so its removal still reads as a change. */
export interface Tombstone {
  kind: PieceKind;
  /** The piece's id; a state leaf's `statePathKey`. */
  id: string;
  /** The card it was on (a removed card's own id). */
  card: string;
  /** A message's thread. */
  parent?: string;
  rev: number;
  author: Author;
  at: number;
}

export interface Board {
  v: 1;
  rev: number;
  /** In the order they were made. */
  cards: Card[];
  selection: Selection;
  /** Each reader's read point per card: they have seen every change up to that revision. */
  reads: Record<ReaderId, Record<string, number>>;
  tombstones: Tombstone[];
}

export function emptyBoard(): Board {
  return { v: 1, rev: 0, cards: [], selection: { kind: 'grid' }, reads: {}, tombstones: [] };
}

export function findCard(board: Board, id: string): Card | undefined {
  return board.cards.find((c) => c.id === id);
}

export function cardsNewestFirst(board: Board): Card[] {
  // Reversed first, so the stable sort puts the later of two cards made in the same millisecond first.
  return board.cards
    .slice()
    .reverse()
    .sort((a, b) => b.createdAt - a.createdAt);
}
