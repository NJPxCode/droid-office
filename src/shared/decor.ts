import { FLOOR, LOFT, WALL_HEIGHT } from './layout.js';
export type WallId = 'north' | 'south' | 'east' | 'west';
export type DecorPlacement = { url: string; title?: string; wall: WallId; u: number; y: number; w: number; h: number; frame: number };
export type Decoration = DecorPlacement & { id: string; by: string; at: number };
export const FRAMES = [
  { name: 'Wood', color: '#c98b5a' },
  { name: 'Black', color: '#2b2d42' },
  { name: 'White', color: '#fffaf3' },
  { name: 'Gold', color: '#e9b949' },
  { name: 'Coral', color: '#ff8a5b' },
  { name: 'Teal', color: '#2a9d8f' },
] as const;
export const FRAME_BORDER = 0.07;
export const PICTURE_MIN = 0.3;
export const PICTURE_MAX = 3.4;
export const MAX_DECOR = 200;
const FLOOR_GAP = 0.4;
const CEILING_GAP = 0.05;
const CORNER_GAP = 0.15;
export const WALLS: Record<WallId, { rotY: number; min: number; max: number }> = {
  north: { rotY: 0, min: FLOOR.minX, max: FLOOR.maxX },
  south: { rotY: Math.PI, min: FLOOR.minX, max: FLOOR.maxX },
  west: { rotY: Math.PI / 2, min: FLOOR.minZ, max: FLOOR.maxZ },
  east: { rotY: -Math.PI / 2, min: FLOOR.minZ, max: FLOOR.maxZ },
};
type Zone = { u0: number; u1: number; y0: number; y1: number };
const LOFT_UNDERSIDE = LOFT.y - 0.25;
const ZONES: Record<WallId, Zone[]> = {
  north: [{ u0: FLOOR.minX, u1: FLOOR.maxX, y0: 0, y1: WALL_HEIGHT }],
  west: [{ u0: FLOOR.minZ, u1: FLOOR.maxZ, y0: 0, y1: WALL_HEIGHT }],
  south: [
    { u0: FLOOR.minX, u1: FLOOR.maxX, y0: 0, y1: LOFT_UNDERSIDE },
    { u0: FLOOR.minX, u1: LOFT.minX, y0: 0, y1: WALL_HEIGHT },
    { u0: LOFT.minX, u1: LOFT.maxX, y0: LOFT.y, y1: LOFT.y + LOFT.height },
  ],
  east: [
    { u0: FLOOR.minZ, u1: FLOOR.maxZ, y0: 0, y1: LOFT_UNDERSIDE },
    { u0: FLOOR.minZ, u1: LOFT.minZ, y0: 0, y1: WALL_HEIGHT },
    { u0: LOFT.minZ, u1: LOFT.maxZ, y0: LOFT.y, y1: LOFT.y + LOFT.height },
  ],
};
export function wallTop(wall: WallId, u: number): number {
  let top = 0;
  for (const z of ZONES[wall]) if (u >= z.u0 && u <= z.u1) top = Math.max(top, z.y1);
  return top;
}
export function wallPose(wall: WallId, u: number, y: number, out = 0): { x: number; y: number; z: number; rotY: number } {
  const rotY = WALLS[wall].rotY;
  switch (wall) {
    case 'north':
      return { x: u, y, z: FLOOR.minZ + out, rotY };
    case 'south':
      return { x: u, y, z: FLOOR.maxZ - out, rotY };
    case 'west':
      return { x: FLOOR.minX + out, y, z: u, rotY };
    case 'east':
      return { x: FLOOR.maxX - out, y, z: u, rotY };
  }
}
export function wallFacing(rotY: number): WallId {
  const a = Math.atan2(Math.sin(rotY), Math.cos(rotY));
  return Math.abs(a) < Math.PI / 4 ? 'north' : Math.abs(a) > (3 * Math.PI) / 4 ? 'south' : a > 0 ? 'west' : 'east';
}
export type WallRect = { wall: WallId; u0: number; u1: number; y0: number; y1: number };
export function frameRect(d: Pick<DecorPlacement, 'wall' | 'u' | 'y' | 'w' | 'h'>): WallRect {
  const hw = d.w / 2 + FRAME_BORDER;
  const hh = d.h / 2 + FRAME_BORDER;
  return { wall: d.wall, u0: d.u - hw, u1: d.u + hw, y0: d.y - hh, y1: d.y + hh };
}
export const overlaps = (a: WallRect, b: WallRect, gap = 0.04): boolean => a.wall === b.wall && a.u0 < b.u1 + gap && b.u0 < a.u1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export function clampToWall(wall: WallId, u: number, y: number, w: number, h: number): { u: number; y: number } | null {
  const hw = w / 2 + FRAME_BORDER;
  const hh = h / 2 + FRAME_BORDER;
  let best: { u: number; y: number } | null = null;
  let bestD = Infinity;
  for (const z of ZONES[wall]) {
    const u0 = z.u0 + CORNER_GAP + hw;
    const u1 = z.u1 - CORNER_GAP - hw;
    const y0 = z.y0 + FLOOR_GAP + hh;
    const y1 = z.y1 - CEILING_GAP - hh;
    if (u0 > u1 + 1e-9 || y0 > y1 + 1e-9) continue;
    const at = { u: clamp(u, u0, Math.max(u0, u1)), y: clamp(y, y0, Math.max(y0, y1)) };
    const d = (at.u - u) ** 2 + (at.y - y) ** 2;
    if (d < bestD) void ((best = at), (bestD = d));
  }
  return best;
}
export function pictureSize(size: number, aspect: number): { w: number; h: number } {
  const a = Number.isFinite(aspect) && aspect > 0 ? clamp(aspect, 0.2, 5) : 1;
  const s = clamp(size, PICTURE_MIN, PICTURE_MAX);
  let w = a >= 1 ? s : s * a;
  let h = a >= 1 ? s / a : s;
  const maxH = WALL_HEIGHT - FLOOR_GAP - CEILING_GAP - 2 * FRAME_BORDER;
  if (h > maxH) void ((w *= maxH / h), (h = maxH));
  return { w, h };
}
export const SHAPES = [
  { name: 'Original', ratio: 0 },
  { name: '1:1', ratio: 1 },
  { name: '4:3', ratio: 4 / 3 },
  { name: '3:4', ratio: 3 / 4 },
  { name: '3:2', ratio: 3 / 2 },
  { name: '16:9', ratio: 16 / 9 },
  { name: '9:16', ratio: 9 / 16 },
] as const;
export const SIZES = [
  { name: 'Small', size: 0.6 },
  { name: 'Medium', size: 1.2 },
  { name: 'Large', size: 2 },
  { name: 'Huge', size: 3 },
] as const;
const UPLOAD_REF = /^upload:([0-9a-f]{64}\.(?:png|jpg|gif|webp|avif))$/;
export const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
export const uploadName = (url: string): string | undefined => UPLOAD_REF.exec(url)?.[1];
export function checkImageUrl(raw: unknown): { url: string } | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { error: 'Paste a link to an image' };
  if (s.length > 2048) return { error: 'That link is too long' };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: "That isn't a web link. Paste an address that starts with https://" };
  }
  return u.protocol !== 'https:' && u.protocol !== 'http:' ? { error: 'Only http and https links can hang on the wall' } : { url: u.href };
}
export const checkPictureSource = (raw: unknown): { url: string } | { error: string } => (typeof raw === 'string' && uploadName(raw.trim()) ? { url: raw.trim() } : checkImageUrl(raw));
const WALL_IDS = new Set<string>(Object.keys(WALLS));
export function sanitizePlacement(x: unknown): DecorPlacement | string {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const url = checkPictureSource(o.url);
  if ('error' in url) return url.error;
  if (typeof o.wall !== 'string' || !WALL_IDS.has(o.wall)) return 'Pick a wall to hang it on';
  const wall = o.wall as WallId;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  let w = n(o.w);
  let h = n(o.h);
  const u = n(o.u);
  const y = n(o.y);
  if ([w, h, u, y].some(Number.isNaN) || w <= 0 || h <= 0) return 'That picture has no size';
  ({ w, h } = pictureSize(Math.max(w, h), w / h));
  const at = clampToWall(wall, u, y, w, h);
  if (!at) return 'That picture is too big for the wall';
  const title =
    typeof o.title === 'string'
      ? o.title
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .trim()
          .slice(0, 80)
      : '';
  const frame = Number.isInteger(o.frame) && (o.frame as number) >= 0 && (o.frame as number) < FRAMES.length ? (o.frame as number) : 0;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { url: url.url, ...(title ? { title } : {}), wall, u: round(at.u), y: round(at.y), w: round(w), h: round(h), frame };
}
