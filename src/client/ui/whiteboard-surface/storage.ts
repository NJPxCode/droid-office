import type { WhiteboardRenderInfo } from '../../../shared/protocol';
import type { BridgeMode, FocusedField, FrameColorScheme } from '../../../shared/whiteboard-bridge';
import { CANONICAL_WIDTH, cardFormat, type ActionPing, type Anchor, type Card, type CardView, type FileRef, type Op, type Picture, type Point, type Sticky, type Thread } from '../../../shared/whiteboard';
import type { ButtonTarget } from '../../../shared/whiteboard-ping';
import { withToken } from '../../token';
import { canvasBounds } from '../../../shared/whiteboard-marks';
import { CANVAS_MARGIN, artifactFromCardView, canvasFit, canvasFromCardView, clampZoom, fitZoom, type ArtifactView, type CanvasView, type Size, type ZoomMode } from '../whiteboard-view';
export type MarkKind = 'thread' | 'sticky' | 'picture';
export type Mode = BridgeMode;
export type SurfaceHost = {
  floor: string;
  readOnly?: boolean;
  apply(ops: Op[], what?: string): Promise<boolean>;
  notify(text: string): void;
  acted(name: string, ping?: ActionPing): void;
  buttons(card: Card): ButtonTarget;
  cardUrl(nonce: string): string | undefined;
  fileUrl(hash: string): string;
  live(): boolean;
  selectMark(kind: MarkKind, id: string): void;
  changed(): void;
  located(): void;
  view(view: CardView): void;
  changedMarks(): Set<string>;
  render(): WhiteboardRenderInfo | undefined;
  navigate?(dir: -1 | 1): void;
  ephemeralView?: boolean;
  presented?: boolean;
  onInteract?(kind: 'engage' | 'wheel' | 'pan'): void;
};
export type Slot = {
  iframe: HTMLIFrameElement;
  nonce: string;
  contentRev: number;
  ready: boolean;
  layout?: { width: number; height: number; scrollX: number; scrollY: number; seq?: number };
  scrollSeq?: number;
  indexViewport?: { x: number; width: number; height: number; zoom: number };
  restore?: Point;
  loadedAt: number;
  focus?: FocusedField | null;
  typedAt: number;
  sendFocus?: FocusedField;
  buttons?: string;
  scheme?: FrameColorScheme;
  swapReady?: boolean;
};
export type Located = { point: Point; detached: boolean; key: string };
export type Saved = { fit: boolean; zoom: number; a?: number; b?: number };
const VIEW_KEY = 'droid-office.wb-view';
export const TYPING_IDLE_MS = 1000;
export const LOCATE_DEBOUNCE_MS = 150;
export const RESOLVE_SETTLE_MS = 800;
export const VIEW_DEBOUNCE_MS = 900;
export const DRAG_PX = 5;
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
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete all[k];
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: the view is only remembered for this page.
  }
}
export async function uploadBlob(floor: string, body: Blob, mime: string): Promise<FileRef> {
  const q = new URLSearchParams({ floor, mime });
  const r = await fetch(withToken(`/api/whiteboard/blob?${q}`), { method: 'POST', headers: { 'content-type': mime }, body });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error ?? `The upload failed (HTTP ${r.status})`);
  return j as FileRef;
}
export const imageSize = (file: Blob): Promise<Size> =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    void ((img.onload = () => void (resolve({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 }), URL.revokeObjectURL(url))), (img.onerror = () => void (resolve({ w: 320, h: 240 }), URL.revokeObjectURL(url))));
    img.src = url;
  });
export const anchorKey = (a: Anchor) => JSON.stringify(a);
export function placeEl(el: HTMLElement, x: number, y: number, w?: number, hgt?: number) {
  void ((el.style.left = `${x}px`), (el.style.top = `${y}px`));
  if (w !== undefined) el.style.width = `${w}px`;
  if (hgt !== undefined) el.style.height = `${hgt}px`;
}
export const allCardMarks = (card: Card): { kind: MarkKind; mark: Thread | Sticky | Picture }[] => [
  ...card.threads.map((mark) => ({ kind: 'thread' as const, mark })),
  ...card.stickies.map((mark) => ({ kind: 'sticky' as const, mark })),
  ...card.pictures.map((mark) => ({ kind: 'picture' as const, mark })),
];
export function findCardMark(card: Card, kind: MarkKind, id: string): Thread | Sticky | Picture | undefined {
  const list: (Thread | Sticky | Picture)[] = kind === 'thread' ? card.threads : kind === 'sticky' ? card.stickies : card.pictures;
  return list.find((m) => m.id === id);
}
export function fitArtifact(host: SurfaceHost, card: Card, viewport: Size, scrollY: number): ArtifactView {
  const format = cardFormat(card);
  const reflow = host.ephemeralView && (format === 'markdown' || format === 'app');
  const width = reflow ? Math.min(viewport.w, CANONICAL_WIDTH) : CANONICAL_WIDTH;
  return { width, zoom: fitZoom(viewport.w, width), panX: 0, scrollY };
}
export function resolveInitialView(host: SurfaceHost, card: Card, viewport: Size, art: ArtifactView, canvas: CanvasView): { zoomMode: ZoomMode; art: ArtifactView; canvas: CanvasView } {
  const saved = host.ephemeralView ? undefined : loadSaved(host.floor, card.id);
  const cv = host.ephemeralView ? undefined : card.view;
  if (card.kind === 'canvas') {
    if (saved)
      return { zoomMode: saved.fit ? { fit: true } : { fit: false, zoom: saved.zoom }, art, canvas: saved.fit ? canvasFit(canvasBounds(card, CANVAS_MARGIN), viewport) : { zoom: clampZoom(saved.zoom), x: saved.a ?? 0, y: saved.b ?? 0 } };
    if (cv) {
      const next = canvasFromCardView(viewport, cv);
      return { zoomMode: { fit: false, zoom: next.zoom }, art, canvas: next };
    }
    return { zoomMode: { fit: true }, art, canvas: canvasFit(canvasBounds(card, CANVAS_MARGIN), viewport) };
  }
  if (saved)
    return { zoomMode: saved.fit ? { fit: true } : { fit: false, zoom: saved.zoom }, art: { width: CANONICAL_WIDTH, zoom: saved.fit ? fitZoom(viewport.w) : clampZoom(saved.zoom), panX: saved.a ?? 0, scrollY: saved.b ?? 0 }, canvas };
  if (cv) {
    const r = artifactFromCardView(viewport, cv);
    return { zoomMode: r.mode, art: r.view, canvas };
  }
  return { zoomMode: { fit: true }, art: fitArtifact(host, card, viewport, 0), canvas };
}
