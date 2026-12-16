import { CANONICAL_WIDTH, OWNER, cardChanged, cardFormat, cardsNewestFirst, readPoint, type Author, type Board, type Box, type Card, type CardFormat, type CardView, type Op, type Point } from '../../shared/whiteboard';
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4] as const;
export const CANVAS_MARGIN = 80;
export type Size = { w: number; h: number };
export type ZoomMode = { fit: true } | { fit: false; zoom: number };
export const clampZoom = (z: number): number => (!Number.isFinite(z) || z <= 0 ? 1 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)));
export const fitZoom = (viewportW: number, contentW = CANONICAL_WIDTH): number => (!(viewportW > 0) || !(contentW > 0) ? 1 : clampZoom(viewportW / contentW));
export function stepZoom(z: number, dir: 1 | -1): number {
  const eps = 0.005;
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z + eps) ?? ZOOM_MAX;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < z - eps) return ZOOM_STEPS[i];
  return ZOOM_MIN;
}
export const zoomLabel = (z: number): string => `${Math.round(z * 100)}%`;
export function wheelNavigation(dx: number, dy: number, deltaMode: number, shift: boolean, zoom: boolean, viewportH: number): { x: number; y: number; factor: number } {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? viewportH : 1;
  return zoom ? { x: 0, y: 0, factor: Math.exp(-Math.max(-240, Math.min(240, dy * unit)) * 0.01) } : { x: (shift && !dx ? dy : dx) * unit, y: (shift && !dx ? 0 : dy) * unit, factor: 1 };
}
export type ArtifactView = { width: number; zoom: number; panX: number; scrollY: number };
export function artifactLayout(viewport: Size, { width, zoom, panX }: ArtifactView): { frameH: number; left: number; panX: number } {
  const shown = width * zoom;
  const frameH = Math.max(1, Math.ceil(viewport.h / zoom));
  if (shown <= viewport.w) return { frameH, left: (viewport.w - shown) / 2, panX: 0 };
  const max = width - viewport.w / zoom;
  const x = Math.min(max, Math.max(0, panX));
  return { frameH, left: -x * zoom, panX: x };
}
export function zoomArtifact(v: ArtifactView, viewport: Size, zoom: number, at: Point = { x: viewport.w / 2, y: viewport.h / 2 }): ArtifactView {
  const next = clampZoom(zoom);
  const before = artifactLayout(viewport, v);
  const pageX = (at.x - before.left) / v.zoom;
  const pageY = v.scrollY + at.y / v.zoom;
  const view = { width: v.width, zoom: next, panX: pageX - at.x / next, scrollY: Math.max(0, pageY - at.y / next) };
  return (view.panX = artifactLayout(viewport, view).panX), view;
}
export function artifactCardView(viewport: Size, v: ArtifactView, pageH?: number): CardView {
  const lay = artifactLayout(viewport, v);
  const w = Math.min(v.width, viewport.w / v.zoom);
  const h = viewport.h / v.zoom;
  const y = pageH !== undefined ? Math.max(0, Math.min(v.scrollY, Math.max(0, pageH - h))) : Math.max(0, v.scrollY);
  return roundView({ x: lay.panX, y, w, h });
}
export function artifactFromCardView(viewport: Size, cv: CardView): { mode: ZoomMode; view: ArtifactView } {
  const fit = fitZoom(viewport.w);
  const zoom = cv.w >= CANONICAL_WIDTH - 1 ? fit : clampZoom(viewport.w / cv.w);
  const mode: ZoomMode = Math.abs(zoom - fit) < 0.01 ? { fit: true } : { fit: false, zoom };
  const view = { width: CANONICAL_WIDTH, zoom, panX: cv.x, scrollY: Math.max(0, cv.y) };
  return (view.panX = artifactLayout(viewport, view).panX), { mode, view };
}
export type CanvasView = { zoom: number; x: number; y: number };
export function canvasFit(bounds: Box, viewport: Size): CanvasView {
  const zoom = clampZoom(Math.min(1, viewport.w / bounds.w, viewport.h / bounds.h));
  return { zoom, x: bounds.x + bounds.w / 2 - viewport.w / zoom / 2, y: bounds.y + bounds.h / 2 - viewport.h / zoom / 2 };
}
export function zoomCanvas(v: CanvasView, zoom: number, at: Point): CanvasView {
  const next = clampZoom(zoom);
  const px = v.x + at.x / v.zoom;
  const py = v.y + at.y / v.zoom;
  return { zoom: next, x: px - at.x / next, y: py - at.y / next };
}
export const canvasCardView = (viewport: Size, v: CanvasView): CardView => roundView({ x: v.x, y: v.y, w: viewport.w / v.zoom, h: viewport.h / v.zoom });
export function canvasFromCardView(viewport: Size, cv: CardView): CanvasView {
  const zoom = clampZoom(Math.min(viewport.w / cv.w, viewport.h / cv.h));
  return { zoom, x: cv.x + cv.w / 2 - viewport.w / zoom / 2, y: cv.y + cv.h / 2 - viewport.h / zoom / 2 };
}
export const viewMoved = (a: CardView | undefined, b: CardView): boolean => (!a ? true : Math.abs(a.x - b.x) > 2 || Math.abs(a.y - b.y) > 2 || Math.abs(a.w - b.w) > 2 || Math.abs(a.h - b.h) > 2);
function roundView(v: CardView): CardView {
  return { x: Math.round(v.x), y: Math.round(v.y), w: Math.max(1, Math.round(v.w)), h: Math.max(1, Math.round(v.h)) };
}
export const authorName = (a: Author): string => (a.kind === 'owner' ? 'You' : a.name);
export const authorColor = (a: Author): string => (a.kind === 'owner' ? '#eeeeee' : a.color);
// Optimistic reads produce a different board with the same committed revision.
const unreadCounts = new WeakMap<Board, number>();
export function changedCount(board: Board | null): number {
  if (!board) return 0;
  const cached = unreadCounts.get(board);
  if (cached !== undefined) return cached;
  const count = board.cards.filter((c) => cardChanged(board, OWNER, c.id)).length;
  unreadCounts.set(board, count);
  return count;
}
export const ownerReadPoint = (board: Board, cardId: string): number => readPoint(board, OWNER, cardId);
export const selectedOnBoard = (board: Board, ids: ReadonlySet<string>): string[] => cardsNewestFirst(board).flatMap((c) => (ids.has(c.id) ? [c.id] : []));
export const deleteOps = (ids: readonly string[]): Op[] => ids.map((card) => ({ op: 'card.rm', card }));
export function deleteConfirmText(titles: readonly string[], shown = 5): { title: string; lead: string; more: string[] } {
  if (titles.length === 1) return { title: 'Delete this card?', lead: `“${titles[0]}” goes from the board with its comments, stickies and pictures. Workers see it as removed.`, more: [] };
  const list = titles.slice(0, shown).map((t) => `“${t}”`);
  if (titles.length > shown) list.push(`and ${titles.length - shown} more`);
  return { title: `Delete ${titles.length} cards?`, lead: `These ${titles.length} cards go from the board with their comments, stickies and pictures. Workers see them as removed.`, more: list };
}
export type GridFilter = 'all' | 'changed' | 'open_comments' | 'markdown' | 'video' | 'html' | 'image' | 'canvas';
export const GRID_FILTERS: readonly { id: GridFilter; label: string; always?: boolean }[] = [
  { id: 'all', label: 'All', always: true },
  { id: 'changed', label: 'Changed' },
  { id: 'open_comments', label: 'Open comments' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'video', label: 'Video' },
  { id: 'html', label: 'HTML' },
  { id: 'image', label: 'Images' },
  { id: 'canvas', label: 'Canvas' },
];
export function cardFormatBadge(format: CardFormat): string {
  switch (format) {
    case 'markdown':
      return 'MD';
    case 'video':
      return 'VIDEO';
    case 'image':
      return 'IMG';
    case 'canvas':
      return 'CANVAS';
    case 'html':
      return 'HTML';
    case 'app':
      return 'APP';
  }
}
export function buildLabel(card: Card): string {
  switch (card.link?.app?.build?.state) {
    case 'installing':
      return 'Installing…';
    case 'building':
      return 'Building…';
    case 'failed':
      return 'Build failed';
    case 'off':
      return 'Builds off';
    default:
      return '';
  }
}
function chipFormat(card: Card): Exclude<CardFormat, 'app'> {
  const fmt = cardFormat(card);
  return fmt === 'app' ? 'html' : fmt;
}
function cardMatchesFilter(board: Board, card: Card, filter: GridFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'changed':
      return cardChanged(board, OWNER, card.id);
    case 'open_comments':
      return card.threads.some((t) => !t.resolved);
    default:
      return chipFormat(card) === filter;
  }
}
export function filterCards(board: Board, opts: { query?: string; filter?: GridFilter } = {}): Card[] {
  const filter = opts.filter ?? 'all';
  const q = (opts.query ?? '').trim().toLowerCase();
  return cardsNewestFirst(board).filter((card) => {
    if (!cardMatchesFilter(board, card, filter)) return false;
    if (!q) return true;
    const fmt = cardFormat(card);
    if (card.title.toLowerCase().includes(q) || card.id.toLowerCase().includes(q) || authorName(card.author).toLowerCase().includes(q) || fmt.includes(q)) return true;
    return card.threads.some((t) => t.messages.some((m) => m.text.toLowerCase().includes(q))) ? true : card.stickies.some((s) => s.text.toLowerCase().includes(q)) ? true : false;
  });
}
export function filterCounts(board: Board): Record<GridFilter, number> {
  const counts: Record<GridFilter, number> = { all: board.cards.length, changed: 0, open_comments: 0, markdown: 0, video: 0, html: 0, image: 0, canvas: 0 };
  for (const card of board.cards) {
    if (cardChanged(board, OWNER, card.id)) counts.changed++;
    if (card.threads.some((t) => !t.resolved)) counts.open_comments++;
    counts[chipFormat(card)]++;
  }
  return counts;
}
export function cardNeighbors(cards: readonly Pick<Card, 'id'>[], currentId: string): { index: number; total: number; prev?: string; next?: string } | undefined {
  const idx = cards.findIndex((c) => c.id === currentId);
  return idx < 0 ? undefined : { index: idx + 1, total: cards.length, ...(idx > 0 ? { prev: cards[idx - 1].id } : {}), ...(idx + 1 < cards.length ? { next: cards[idx + 1].id } : {}) };
}
export function copyForAgent(card: Pick<Card, 'id' | 'title' | 'kind'> & { content?: Card['content'] }): string {
  const title = card.title.replace(/\s+/g, ' ').trim();
  const fmt = card.kind === 'canvas' ? 'canvas' : cardFormat({ kind: card.kind, content: card.content });
  const label = fmt === 'canvas' ? 'canvas' : fmt === 'html' ? 'artifact' : `${fmt} artifact`;
  return `Whiteboard card ${card.id} “${title}” (${label}): call \`whiteboard_read\` with cards: ["${card.id}"] to see it with my marks.`;
}
export function newId(prefix: string, rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(rand() * 36)];
  return `${prefix}-${s}`;
}
