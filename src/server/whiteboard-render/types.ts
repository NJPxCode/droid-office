import type { Browser } from 'playwright-core';
import type { WhiteboardRendererStatus } from '../../shared/protocol.js';
import { CANONICAL_WIDTH, type Point } from '../../shared/whiteboard.js';
import { BrowserError, type BrowserStatus, type EnsureOptions } from '../whiteboard-browser.js';
import type { CardRenders, DrawnMark, PinnedCard, RenderImage, RenderKey, WhiteboardRenderer } from '../whiteboard.js';

/** Each PNG tile's height (px). A tile is CANONICAL_WIDTH wide. */
export const TILE_HEIGHT = 2048;
/** The most tiles a render captures: a page taller than TILE_HEIGHT × MAX_TILES is cut off there. */
export const MAX_TILES = 8;
/** The frame's height while the page first lays out (a laptop window); it then grows to the page. */
export const FRAME_HEIGHT = 800;
/** The thumbnail shows the top THUMB_SOURCE region of a page, scaled down to THUMB_WIDTH wide. */
export const THUMB_SOURCE = { w: CANONICAL_WIDTH, h: 800 } as const;
export const THUMB_WIDTH = 640;
/** Space around a canvas card's marks. */
export const CANVAS_MARGIN = 48;
/** A canvas wider than this is scaled down to it. */
export const MAX_CANVAS_WIDTH = 4096;
/** A comment pin's diameter (px), centered on its point. */
export const PIN_SIZE = 28;

export const NET_QUIET_MS = 500;
export const DOM_QUIET_MS = 300;
/** A request in flight longer than this is long-lived (a stream, a long poll) and doesn't hold settling up. */
export const LONG_REQUEST_MS = 5000;

/** The harness page's origin: answered by route interception only, never resolved or reached. */
export const HARNESS_ORIGIN = 'https://render.droid-office.invalid';
export const HARNESS_HOST = new URL(HARNESS_ORIGIN).host;

/** Maximum bytes returned in one open-ended Range answer for video/audio inside headless Chromium, avoiding huge CDP buffers. */
export const RENDER_MEDIA_CHUNK_BYTES = 2 * 1024 * 1024;

/** What one capture produced, before it becomes a RenderImage. */
export interface Capture {
  width: number;
  height: number;
  tiles: Buffer[];
  tileHeight: number;
  capped?: { capPx: number };
  thumb?: Buffer;
  origin?: Point;
  scale?: number;
  marks: DrawnMark[];
  /** Which element-anchored marks `locate` could place, for `marks.resolve`. */
  verdicts: { id: string; detached: boolean }[];
}

export interface CaptureOptions {
  signal: AbortSignal;
  settleMs: number;
  tileHeight: number;
  maxTiles: number;
  /** Requests the card must never reach (the office's own addresses). */
  blocked?: (url: URL) => boolean;
}

/** Per floor: who hears about renders, and where detached verdicts go. */
export interface FloorHooks {
  /** A card got a new latest image, or a failed render was recorded. */
  onRendered?: (cardId: string) => void;
  /** A render found marks whose anchors it could (or couldn't) place, unlike their flags (see WhiteboardStore.resolveMarks). */
  resolveMarks?: (cardId: string, key: RenderKey, marks: { id: string; detached: boolean }[]) => void;
}

/** What makes per-floor renderers: the office's RenderEngine, shared by every floor. */
export interface WhiteboardRenderers {
  floor(floorId: string, hooks?: FloorHooks): WhiteboardRenderer;
}

export interface RenderEngineOptions {
  /** The renderer became available or not, or a download moved on. */
  onStatus?: (status: WhiteboardRendererStatus) => void;
  /** Download Chromium on the first render when it's missing (the office's backstop). Default true. */
  download?: boolean;
  /** The office's own addresses, which a card's requests never reach from the renderer. */
  office?: () => { hosts: string[]; ports: number[] };
  debounceMs?: number;
  concurrency?: number;
  maxQueue?: number;
  timeoutMs?: number;
  settleMs?: number;
  tileHeight?: number;
  maxTiles?: number;
  now?: () => number;
  /** Tests: stand-ins for the browser module. */
  browserStatus?: () => Pick<BrowserStatus, 'installed' | 'path' | 'revision'>;
  ensure?: (o: EnsureOptions) => Promise<unknown>;
  launch?: () => Promise<Browser>;
  /** Tests: a capture that needs no browser at all. */
  capture?: (pin: PinnedCard, o: CaptureOptions) => Promise<Capture>;
}

export interface Failure {
  kind: string;
  summary: string;
  fix: string;
  at: number;
}

export interface Slot {
  id: string;
  image?: RenderImage;
  error?: CardRenders['error'];
  /** The key the card last changed to, and how to pin it. */
  wanted?: RenderKey;
  pin?: () => PinnedCard | undefined;
  timer?: NodeJS.Timeout;
  queued: boolean;
  running: boolean;
  /** It changed again while its background render ran. */
  dirty: boolean;
}

/** What the harness draws for a mark, in the harness page's px. */
export interface Draw {
  id: string;
  kind: 'thread' | 'sticky' | 'picture';
  x: number;
  y: number;
  w: number;
  h: number;
  detached: boolean;
  color?: string;
  text?: string;
  src?: string;
  n?: number;
  resolved?: boolean;
}

export interface CanvasPlan {
  /** The bounds' top-left in canonical px, and their size with the margin. */
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
  /** The marks, relative to the bounds' top-left. */
  marks: (Draw & { id: string })[];
}

export type Harness = {
  state(): { ready: boolean; loaded: boolean; scheme: string | null; height: number };
  reveal(): void;
  locate(a: unknown): Promise<unknown>;
  setHeight(h: number): void;
  draw(marks: Draw[], padTo: number): void;
  images(): Promise<unknown>;
  scrollTo(y: number): Promise<boolean>;
  shrink(b64: string, w: number, h: number): Promise<string>;
};

export type HarnessWindow = { __wb: Harness };

export const TIMEOUT = Symbol('timeout');

/** `p`, or TIMEOUT if it takes longer than `ms`. A rejection still rejects. */
export function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), Math.max(0, ms));
  });
  p.catch(() => {});
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export function seconds(ms: number) {
  return `${Math.round(ms / 100) / 10} s`;
}

export function failureText(f: Failure): string {
  return [f.summary, f.fix].filter(Boolean).join(' ');
}

export function errorText(err: unknown): string {
  if (err instanceof BrowserError) return [err.summary, err.fix].filter(Boolean).join(' ') || err.message;
  return err instanceof Error ? err.message : String(err);
}
