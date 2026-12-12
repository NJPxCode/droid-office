import type { WhiteboardRenderInfo } from '../../../shared/protocol';
import type { BridgeMode, FocusedField, FrameColorScheme } from '../../../shared/whiteboard-bridge';
import { CANONICAL_WIDTH, cardFormat, type ActionPing, type Anchor, type Card, type CardView, type FileRef, type Op, type Picture, type Point, type Sticky, type Thread } from '../../../shared/whiteboard';
import type { ButtonTarget } from '../../../shared/whiteboard-ping';
import { withToken } from '../../token';
import { canvasBounds } from '../../../shared/whiteboard-marks';
import { CANVAS_MARGIN, artifactFromCardView, canvasFit, canvasFromCardView, clampZoom, fitZoom, type ArtifactView, type CanvasView, type Size, type ZoomMode } from '../whiteboard-view';

export type MarkKind = 'thread' | 'sticky' | 'picture';
export type Mode = BridgeMode;

export interface SurfaceHost {
  floor: string;
  /** Watch only: no Mark up, and no sticky, picture or comment changes. */
  readOnly?: boolean;
  /** Applies the owner's batch (the window shows what went wrong). */
  apply(ops: Op[], what?: string): Promise<boolean>;
  /** Says something went wrong that isn't a batch: an upload, a file that isn't a picture. */
  notify(text: string): void;
  /**
   * The card recorded a press of one of its actions (a `data-wb-action` button or `whiteboard.action`),
   * with `ping` when it was a `data-wb-ping` button's first press, which the office sends on.
   */
  acted(name: string, ping?: ActionPing): void;
  /** Who the card's `data-wb-ping` buttons tell now, or why nobody. */
  buttons(card: Card): ButtonTarget;
  /** The frame URL for a load with this nonce; undefined until the card's capability is known. */
  cardUrl(nonce: string): string | undefined;
  /** A card file's URL (a picture), by hash. */
  fileUrl(hash: string): string;
  /** Whether batches reach the office now (marks.resolve waits until they do). */
  live(): boolean;
  /** A comment pin was clicked, or a new thread was made. */
  selectMark(kind: MarkKind, id: string): void;
  /** The view, zoom or mode changed: the toolbar repaints. */
  changed(): void;
  /** The frame placed the marks again: the panel's detached list repaints. */
  located(): void;
  /** The region the owner looks at, settled, for `card.view`. */
  view(view: CardView): void;
  /** Marks someone else changed since the owner last looked, to highlight. */
  changedMarks(): Set<string>;
  /** The latest render, for a placeholder while the frame loads. */
  render(): WhiteboardRenderInfo | undefined;
  /** Switches to the previous (-1) or next (+1) card when `[` or `]` is pressed inside the frame. */
  navigate?(dir: -1 | 1): void;
  /** Opens at Fit without reading or writing the window's remembered view or `card.view`; pinch and ⌘-scroll still zoom locally. */
  ephemeralView?: boolean;
  /** Opened by a worker present: gates write, saveTyped and action until the owner engages the iframe. */
  presented?: boolean;
  /** Called when the owner engages, wheels, or pans the iframe. */
  onInteract?(kind: 'engage' | 'wheel' | 'pan'): void;
}

export interface Slot {
  iframe: HTMLIFrameElement;
  nonce: string;
  contentRev: number;
  ready: boolean;
  layout?: { width: number; height: number; scrollX: number; scrollY: number; seq?: number };
  scrollSeq?: number;
  indexViewport?: { x: number; width: number; height: number; zoom: number };
  restore?: Point;
  loadedAt: number;
  /** What has focus in the frame, as it last said. */
  focus?: FocusedField | null;
  /** When the owner last typed (or composed) in it: the unsaved value or the composition changed. */
  typedAt: number;
  /** Focus to put back once the frame is ready, when it was swapped in before it was. */
  sendFocus?: FocusedField;
  /** The `buttons` message it was last sent, as JSON. */
  buttons?: string;
  /** Document color-scheme reported by the SDK; undefined until reported or timed out. */
  scheme?: FrameColorScheme;
  /** True once a swap's scroll-restore wait has finished and only `scheme` is pending. */
  swapReady?: boolean;
}

export interface Located {
  point: Point;
  detached: boolean;
  /** The anchor it was located for: a changed anchor shows at its own point until it's located again. */
  key: string;
}

export type Saved = { fit: boolean; zoom: number; a?: number; b?: number };

const VIEW_KEY = 'droid-office.wb-view';
/** The pause in typing a content reload waits for: the SDK saves a field after the same second. */
export const TYPING_IDLE_MS = 1000;
export const LOCATE_DEBOUNCE_MS = 150;
export const RESOLVE_SETTLE_MS = 800;
export const VIEW_DEBOUNCE_MS = 900;
export const DRAG_PX = 5;

/** A random nonce for one load of a frame, in the alphabet `nonceFromHash` takes. */
export function makeNonce(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function loadSaved(floor: string, card: string): Saved | undefined {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}');
    const v = all?.[`${floor}/${card}`];
    return v && typeof v.zoom === 'number' ? v : undefined;
  } catch {
    return undefined;
  }
}

export function save(floor: string, card: string, v: Saved) {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') ?? {};
    all[`${floor}/${card}`] = v;
    // Only the most recent cards: the rest go.
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete all[k];
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: the view is only remembered for this page.
  }
}

/** Uploads a file the board will hold (a picture, a page, an asset) and answers with its FileRef. */
export async function uploadBlob(floor: string, body: Blob, mime: string): Promise<FileRef> {
  const q = new URLSearchParams({ floor, mime });
  const r = await fetch(withToken(`/api/whiteboard/blob?${q}`), { method: 'POST', headers: { 'content-type': mime }, body });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ?? `The upload failed (HTTP ${r.status})`);
  return j as FileRef;
}

export function imageSize(file: Blob): Promise<Size> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve({ w: 320, h: 240 });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

export const anchorKey = (a: Anchor) => JSON.stringify(a);

export function placeEl(el: HTMLElement, x: number, y: number, w?: number, hgt?: number) {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  if (w !== undefined) el.style.width = `${w}px`;
  if (hgt !== undefined) el.style.height = `${hgt}px`;
}

export function allCardMarks(card: Card): { kind: MarkKind; mark: Thread | Sticky | Picture }[] {
  return [...card.threads.map((mark) => ({ kind: 'thread' as const, mark })), ...card.stickies.map((mark) => ({ kind: 'sticky' as const, mark })), ...card.pictures.map((mark) => ({ kind: 'picture' as const, mark }))];
}

export function findCardMark(card: Card, kind: MarkKind, id: string): Thread | Sticky | Picture | undefined {
  const list: (Thread | Sticky | Picture)[] = kind === 'thread' ? card.threads : kind === 'sticky' ? card.stickies : card.pictures;
  return list.find((m) => m.id === id);
}

/** Only the Board pane can reflow a card: it has no artifact marks or shared view coordinates. */
export function fitArtifact(host: SurfaceHost, card: Card, viewport: Size, scrollY: number): ArtifactView {
  const format = cardFormat(card);
  const reflow = host.ephemeralView && (format === 'markdown' || format === 'app');
  const width = reflow ? Math.min(viewport.w, CANONICAL_WIDTH) : CANONICAL_WIDTH;
  return { width, zoom: fitZoom(viewport.w, width), panX: 0, scrollY };
}

/** Resolves the initial view to open a card at: remembered view, else card.view, else Fit at the top. */
export function resolveInitialView(host: SurfaceHost, card: Card, viewport: Size, art: ArtifactView, canvas: CanvasView): { zoomMode: ZoomMode; art: ArtifactView; canvas: CanvasView } {
  const saved = host.ephemeralView ? undefined : loadSaved(host.floor, card.id);
  const cv = host.ephemeralView ? undefined : card.view;
  if (card.kind === 'canvas') {
    if (saved) {
      return {
        zoomMode: saved.fit ? { fit: true } : { fit: false, zoom: saved.zoom },
        art,
        canvas: saved.fit ? canvasFit(canvasBounds(card, CANVAS_MARGIN), viewport) : { zoom: clampZoom(saved.zoom), x: saved.a ?? 0, y: saved.b ?? 0 },
      };
    }
    if (cv) {
      const next = canvasFromCardView(viewport, cv);
      return { zoomMode: { fit: false, zoom: next.zoom }, art, canvas: next };
    }
    return { zoomMode: { fit: true }, art, canvas: canvasFit(canvasBounds(card, CANVAS_MARGIN), viewport) };
  }
  if (saved) {
    return {
      zoomMode: saved.fit ? { fit: true } : { fit: false, zoom: saved.zoom },
      art: { width: CANONICAL_WIDTH, zoom: saved.fit ? fitZoom(viewport.w) : clampZoom(saved.zoom), panX: saved.a ?? 0, scrollY: saved.b ?? 0 },
      canvas,
    };
  }
  if (cv) {
    const r = artifactFromCardView(viewport, cv);
    return { zoomMode: r.mode, art: r.view, canvas };
  }
  return { zoomMode: { fit: true }, art: fitArtifact(host, card, viewport, 0), canvas };
}
