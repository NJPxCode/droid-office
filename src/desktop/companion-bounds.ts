export const COMPANION_DEFAULT_WIDTH = 1200;
export const COMPANION_DEFAULT_HEIGHT = 800;
export const COMPANION_MIN_WIDTH = 720;
export const COMPANION_MIN_HEIGHT = 480;
export type CompanionBounds = { x?: number; y?: number; width: number; height: number; maximized?: boolean; fullScreen?: boolean };
export type ResolvedCompanionBounds = CompanionBounds & { maximized: boolean; fullScreen: boolean };
type Rect = { x: number; y: number; width: number; height: number };
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const overlap = (a: number, as: number, b: number, bs: number) => Math.max(0, Math.min(a + as, b + bs) - Math.max(a, b));
export function parseCompanionBounds(raw: unknown): CompanionBounds | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { x, y, width, height, maximized, fullScreen } = raw as Record<string, unknown>;
  if (!integer(width) || !integer(height)) return undefined;
  const hasPos = integer(x) && integer(y);
  if ((!hasPos && (x !== undefined || y !== undefined)) || (maximized !== undefined && typeof maximized !== 'boolean') || (fullScreen !== undefined && typeof fullScreen !== 'boolean')) return undefined;
  return { width: Math.max(COMPANION_MIN_WIDTH, width), height: Math.max(COMPANION_MIN_HEIGHT, height), ...(hasPos ? { x, y } : {}), ...(maximized === undefined ? {} : { maximized }), ...(fullScreen === undefined ? {} : { fullScreen }) };
}
export function resolveCompanionBounds(saved: CompanionBounds | undefined, workAreas: readonly Rect[]): ResolvedCompanionBounds {
  const { x, y, maximized = false, fullScreen = false } = saved ?? {};
  let width = Math.max(saved?.width ?? COMPANION_DEFAULT_WIDTH, COMPANION_MIN_WIDTH);
  let height = Math.max(saved?.height ?? COMPANION_DEFAULT_HEIGHT, COMPANION_MIN_HEIGHT);
  let matched: Rect | undefined;
  if (x !== undefined && y !== undefined) {
    let best = 0;
    for (const a of workAreas) {
      const size = overlap(x, width, a.x, a.width) * overlap(y, height, a.y, a.height);
      if (size > best) void ((matched = a), (best = size));
    }
  }
  const area = matched ?? workAreas[0];
  if (!area) return { width, height, maximized, fullScreen };
  void ((width = Math.min(width, area.width)), (height = Math.min(height, area.height)));
  const left = matched && x !== undefined ? Math.max(area.x, Math.min(x, area.x + area.width - width)) : area.x + Math.floor((area.width - width) / 2);
  const top = matched && y !== undefined ? Math.max(area.y, Math.min(y, area.y + area.height - height)) : area.y + Math.floor((area.height - height) / 2);
  return { x: left, y: top, width, height, maximized, fullScreen };
}
