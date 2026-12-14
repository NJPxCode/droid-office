import { DESK_BY_ID, DESK_LAPTOP, type DeskDef } from './layout.js';
import { deskPoint, nearestWalkable, wayTo, walkable, type Pt } from './nav.js';
export type VisitKind = 'tell' | 'ask' | 'handoff';
export type VisitPhase = 'walking' | 'talking' | 'returning';
export type Visit = { id: string; visitor: string; host: string; kind: VisitKind; phase: VisitPhase; slot: number; since: number; returnMs?: number };
export const VISIT_KINDS: readonly VisitKind[] = ['tell', 'ask', 'handoff'];
export const VISIT_WALK_SPEED = 1.6;
export const VISIT_HOP_MS = 550;
const DESK_SPOTS: readonly Pt[] = [
  [0.85, 1.05],
  [-0.85, 1.05],
  [0.85, 1.75],
  [-0.85, 1.75],
];
const BEANBAG_SPOTS: readonly Pt[] = [
  [1.05, 0.1],
  [-1.05, 0.1],
  [1.05, 1.25],
  [-1.05, 1.25],
];
const QUEUE_STEP = 0.7;
const spotsFor = (d: DeskDef): readonly Pt[] => (d.beanbag ? BEANBAG_SPOTS : DESK_SPOTS);
const screenOf = (d: DeskDef): Pt => (d.beanbag ? deskPoint(d, 0, -0.35) : deskPoint(d, 0, DESK_LAPTOP.z));
const facing = (from: Pt, to: Pt): number => Math.atan2(-(to[0] - from[0]), -(to[1] - from[1]));
export function visitSpot(hostDeskId: string, slot: number): { x: number; z: number; rotY: number } {
  const d = DESK_BY_ID.get(hostDeskId);
  if (!d) return { x: 0, z: 0, rotY: 0 };
  const n = Math.max(0, Math.floor(slot));
  const taken: Pt[] = [];
  for (let i = 0; i <= n; i++) taken.push(openNear(seatSpot(d, i), taken));
  const p = taken[n];
  return { x: p[0], z: p[1], rotY: facing(p, screenOf(d)) };
}
function seatSpot(d: DeskDef, n: number): Pt {
  const spots = spotsFor(d);
  let [t, s] = spots[Math.min(n, spots.length - 1)];
  if (n >= spots.length) {
    const extra = n - spots.length;
    void ((t = spots[extra % 2][0]), (s += (Math.floor(extra / 2) + 1) * QUEUE_STEP));
  }
  return deskPoint(d, t, s);
}
const ELBOW_ROOM = 0.6;
function openNear(p: Pt, taken: readonly Pt[]): Pt {
  const free = (q: Pt) => walkable(q[0], q[1]) && taken.every((o) => Math.hypot(o[0] - q[0], o[1] - q[1]) >= ELBOW_ROOM);
  if (free(p)) return p;
  for (let ring = 1; ring <= 16; ring++) {
    const r = ring * 0.25;
    let best: Pt | undefined;
    let bestD = Infinity;
    for (let k = 0; k < 16; k++) {
      const q: Pt = [p[0] + Math.cos((k / 16) * Math.PI * 2) * r, p[1] + Math.sin((k / 16) * Math.PI * 2) * r];
      const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (free(q) && dist < bestD) void ((best = q), (bestD = dist));
    }
    if (best) return best;
  }
  return nearestWalkable(p);
}
export function visitRoute(visitorDeskId: string, hostDeskId: string, slot: number): [number, number][] {
  const from = DESK_BY_ID.get(visitorDeskId);
  const spot = visitSpot(hostDeskId, slot);
  const end: Pt = [spot.x, spot.z];
  if (!from) return [end];
  const pts = wayTo(from, end);
  const last = pts[pts.length - 1];
  if (!last || Math.hypot(last[0] - end[0], last[1] - end[1]) > 1e-6) pts.push(end);
  return pts;
}
export function routeLength(path: readonly (readonly [number, number])[]): number {
  let m = 0;
  for (let i = 1; i < path.length; i++) m += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return m;
}
export const visitWalkMs = (path: readonly [number, number][]): number => Math.round((routeLength(path) / VISIT_WALK_SPEED) * 1000) + VISIT_HOP_MS;
