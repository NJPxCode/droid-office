import type { WhiteboardRenderInfo, WhiteboardRendererStatus } from '../../shared/protocol.js';
import type { Card, FileRef, Point } from '../../shared/whiteboard.js';
import type { CardRequest, CardResponse } from './http.js';

/** What a render shows: a card's content, state and marks revisions, at a layout width. Equal keys, same image. */
export interface RenderKey {
  card: string;
  content: number;
  state: number;
  marks: number;
  width: number;
}

/**
 * A card frozen at one board revision, with a lease on every file it names: while it's held, those
 * blobs stay on disk and `entryUrl` serves exactly these files, whatever happens to the live card
 * (an update, a deletion). Whoever pins one calls `release()` once done with it.
 */
export interface PinnedCard {
  /** The card as of `rev`: its title, kind, content, state, threads, stickies and pictures. Don't change it. */
  readonly card: Card;
  /** The board revision this snapshot was taken at. */
  readonly rev: number;
  readonly key: RenderKey;
  /** The content's path-to-blob map; empty for a canvas card. */
  readonly files: Readonly<Record<string, FileRef>>;
  /** The page's URL path on the office's own address, serving this snapshot's files; undefined for a canvas. */
  readonly entryUrl?: string;
  /** What the card route answers for `rel` in this snapshot, byte for byte. A range of an unchanged file is read at that offset. */
  serve(rel: string, opts?: CardRequest): Promise<CardResponse>;
  /** A blob this snapshot holds (a picture's file, say), by hash. */
  blob(hash: string): Buffer | undefined;
  release(): void;
}

/** One finished render: the full page as PNG tiles, top to bottom, and the revision it shows. */
export interface RenderImage {
  key: RenderKey;
  /** The board revision of the snapshot it was rendered from. */
  rev: number;
  /** When it finished (ms). */
  at: number;
  /** The page's size in canonical px, and how much of it the tiles cover (tall pages are capped). */
  width: number;
  height: number;
  tiles: Buffer[];
  tileHeight: number;
  /** The page was taller than the renderer's cap; `capPx` says where it stopped. */
  capped?: { capPx: number };
  /** A small PNG of the top of the page, for grid thumbnails. */
  thumb?: Buffer;
  /** The canonical point at the image's top-left (a canvas card's bounds start anywhere); absent is 0,0. */
  origin?: Point;
  /** Image px per canonical px (a very wide canvas is scaled down); absent is 1. */
  scale?: number;
  /** Where each mark was drawn, in canonical px: what the window and the wall line up with. */
  marks?: DrawnMark[];
}

/** A mark as a render drew it: a pin's point (its center), or a sticky's or picture's box. */
export interface DrawnMark {
  id: string;
  kind: 'thread' | 'sticky' | 'picture';
  x: number;
  y: number;
  w?: number;
  h?: number;
  /** Its anchor couldn't be placed, so it's at its fallback point. */
  detached: boolean;
}

export type RenderOutcome = { ok: true; image: RenderImage } | { ok: false; error: string };

/** A card's latest good image and last error, kept by the renderer until `forget`. */
export interface CardRenders {
  image?: RenderImage;
  error?: { message: string; at: number; rev: number };
}

/**
 * Turns cards into images (docs/whiteboard.md, "Rendering"). The store calls it; it never changes the
 * board. One renderer serves every floor's store.
 *
 * Contract:
 * - `status()` says whether renders can happen at all, and why not (no browser, missing libraries…),
 *   in words the board shows as is.
 * - `render(card)` renders exactly that pinned snapshot (a read's `--png`), within `timeoutMs`: its
 *   page from `card.entryUrl` (or `card.serve`), its state and its marks drawn on top, at the key's
 *   width, full page. It resolves, never rejects. A success also becomes the card's latest image if
 *   nothing newer finished first; a failure is recorded as the card's last error, keeping the last
 *   good image. The store releases `card` after.
 * - `changed(cardId, key, pin)` says the card now renders differently: re-render in the background,
 *   debounced, through a bounded queue. `pin()` gives a fresh snapshot when it's time (undefined when
 *   the card is gone); the renderer releases what it pins.
 * - `latest(cardId)` is the last good image and the last error. A slow old render never overwrites a
 *   newer image (compare `image.rev`).
 * - `forget(cardId)` drops a deleted card's images; `stop()` stops everything (a floor closing).
 */
export interface WhiteboardRenderer {
  status(): WhiteboardRendererStatus;
  render(card: PinnedCard, opts: { timeoutMs: number }): Promise<RenderOutcome>;
  changed(cardId: string, key: RenderKey, pin: () => PinnedCard | undefined): void;
  latest(cardId: string): CardRenders;
  forget(cardId: string): void;
  stop(): void;
}

/** What `/api/whiteboard/render/status` and a read's renders say about a card's images. */
export interface RenderStatus extends WhiteboardRendererStatus {
  /**
   * The latest image: its page size in canonical px, its tiles (each `tileHeight` canonical px tall but
   * the last), and for a canvas the canonical point at its top-left and its image px per canonical px.
   */
  image?: { rev: number; at: number; ageMs: number; width: number; height: number; tiles: number; tileHeight: number; current: boolean; capped?: { capPx: number }; origin?: Point; scale?: number };
  error?: { message: string; at: number; rev: number };
}

const NO_RENDERER_REASON = 'Cards are not rendered to images in this office yet: it has no renderer (a headless Chromium) set up, so there are no PNGs, thumbnails or wall images. Everything else on the board works.';

/** The renderer an office has until a real one is plugged in: renders are unavailable, and it says why. */
export class NoRenderer implements WhiteboardRenderer {
  constructor(private reason = NO_RENDERER_REASON) {}
  status(): WhiteboardRendererStatus {
    return { available: false, reason: this.reason };
  }
  async render(): Promise<RenderOutcome> {
    return { ok: false, error: this.reason };
  }
  changed() {}
  latest(): CardRenders {
    return {};
  }
  forget() {}
  stop() {}
}

export function renderKey(card: Card, width = 1280): RenderKey {
  return { card: card.id, content: card.revs.content, state: card.revs.state, marks: card.revs.marks, width };
}

export function sameKey(a: RenderKey, b: RenderKey): boolean {
  return a.card === b.card && a.content === b.content && a.state === b.state && a.marks === b.marks && a.width === b.width;
}

/** A card's render status for the window, the wall and a read. */
export function renderStatus(renderer: WhiteboardRenderer, card: Card | undefined, cardId: string, now = Date.now()): RenderStatus {
  const s = renderer.status();
  const out: RenderStatus = { ...s };
  const last = renderer.latest(cardId);
  if (last.image) {
    const i = last.image;
    out.image = {
      rev: i.rev,
      at: i.at,
      ageMs: Math.max(0, now - i.at),
      width: i.width,
      height: i.height,
      tiles: i.tiles.length,
      tileHeight: i.tileHeight,
      current: !!card && sameKey(i.key, renderKey(card, i.key.width)),
      ...(i.capped ? { capped: i.capped } : {}),
      ...(i.origin ? { origin: i.origin } : {}),
      ...(i.scale !== undefined ? { scale: i.scale } : {}),
    };
  }
  if (last.error) out.error = last.error;
  return out;
}

/** What a `whiteboard.rendered` message says about a card's renders; undefined while it has none. */
export function renderInfo(renderer: WhiteboardRenderer, card: Card | undefined, cardId: string): WhiteboardRenderInfo | undefined {
  const { image, error } = renderer.latest(cardId);
  if (!image && !error) return undefined;
  return {
    ...(image ? { rev: image.rev, at: image.at } : {}),
    current: !!card && !!image && sameKey(image.key, renderKey(card, image.key.width)),
    ...(error ? { error: error.message } : {}),
  };
}
