import { VISIT_HOP_MS, VISIT_WALK_SPEED, type VisitPhase } from '../../shared/visits';
export { routeLength } from '../../shared/visits';
type Pt = readonly [number, number];
export const SEATED = -1;
export const CATCH_UP = 1.5;
const HOP_S = VISIT_HOP_MS / 1000;
export function visitProgress(phase: VisitPhase | null, elapsedMs: number, length: number): number {
  const s = Math.max(0, elapsedMs) / 1000;
  switch (phase) {
    case 'walking':
      if (s < HOP_S) return SEATED + s / HOP_S;
      return Math.min(length, (s - HOP_S) * VISIT_WALK_SPEED);
    case 'talking':
      return length;
    case 'returning': {
      const walked = s * VISIT_WALK_SPEED;
      return walked < length ? length - walked : Math.max(SEATED, -(s - length / VISIT_WALK_SPEED) / HOP_S);
    }
    default:
      return SEATED;
  }
}
export function stepProgress(u: number, target: number, dt: number, length: number): number {
  let left = Math.max(0, dt);
  for (let guard = 0; guard < 3 && left > 0 && u !== target; guard++) {
    const down = target < u;
    const hop = u < 0 || (u === 0 && down);
    const rate = hop ? CATCH_UP / HOP_S : CATCH_UP * VISIT_WALK_SPEED;
    const end = hop ? (down ? Math.max(target, SEATED) : Math.min(target, 0)) : down ? Math.max(target, 0) : Math.min(target, length);
    const need = Math.abs(end - u) / rate;
    if (need <= left) void ((u = end), (left -= need));
    else void ((u += (down ? -1 : 1) * rate * left), (left = 0));
  }
  return u;
}
export type RoutePoint = { x: number; z: number; heading: number };
export function pointAlong(path: readonly Pt[], s: number, out: RoutePoint): RoutePoint {
  if (!path.length) return (out.x = out.z = 0), out;
  let left = Math.max(0, s);
  for (let i = 1; i < path.length; i++) {
    const [x0, z0] = path[i - 1];
    const [x1, z1] = path[i];
    const d = Math.hypot(x1 - x0, z1 - z0);
    if (d < 1e-9) continue;
    out.heading = Math.atan2(x1 - x0, z1 - z0);
    if (left <= d) return (out.x = x0 + (x1 - x0) * (left / d)), (out.z = z0 + (z1 - z0) * (left / d)), out;
    left -= d;
  }
  const [x, z] = path[path.length - 1];
  return (out.x = x), (out.z = z), out;
}
export const SAY_MAX = 140;
const ESC = 0x1b;
const BEL = 0x07;
function printable(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === ESC) {
      const kind = text[i + 1];
      i++;
      if (kind === '[') {
        while (i + 1 < text.length && !/[@-~]/.test(text[i + 1])) i++;
        i++;
      } else if (kind === ']') {
        while (i + 1 < text.length && text.charCodeAt(i + 1) !== BEL && text.charCodeAt(i + 1) !== ESC) i++;
        if (text.charCodeAt(i + 1) === BEL) i++;
        else if (text.charCodeAt(i + 1) === ESC && text[i + 2] === '\\') i += 2;
      }
      continue;
    }
    out += c < 0x20 || c === 0x7f ? ' ' : text[i];
  }
  return out;
}
export function trimSay(text: string, max = SAY_MAX): string {
  const flat = printable(text).replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return flat;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  const kept = space > cut.length * 0.6 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,.;:—-]+$/u, '')}…`;
}
export const sayFor = (text: string): number => Math.min(9, 2.5 + Array.from(text).length * 0.05);
