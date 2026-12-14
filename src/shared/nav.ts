import {
  BALCONY,
  BALCONY_DOOR,
  BEANBAGS,
  BOOKSHELF,
  DESK_SIZE,
  DESKS,
  DROID_RACK,
  ELEVATOR,
  ELEVATOR_FRONT,
  EXIT_DOOR,
  EXIT_STAIRS,
  FLOOR,
  GONG,
  JUKEBOX,
  LADDER,
  LOFT,
  GLASS_ROOM,
  GLASS_ROOM_CHAIRS,
  GLASS_ROOM_TABLE,
  MISSION_HEAD,
  PARACHUTE,
  ROAD,
  STAIRS,
  type DeskDef,
} from './layout.js';
export type Pt = [number, number];
const CELL = 0.5;
const R = 0.3;
const COLS = Math.ceil((FLOOR.maxX - FLOOR.minX) / CELL);
const ROWS = Math.ceil((FLOOR.maxZ - FLOOR.minZ) / CELL);
type Rect = [number, number, number, number];
type Circle = [number, number, number];
export const deskPoint = (d: Pick<DeskDef, 'x' | 'z' | 'rotY'>, t: number, s: number): Pt => [d.x + Math.cos(d.rotY) * t + Math.sin(d.rotY) * s, d.z - Math.sin(d.rotY) * t + Math.cos(d.rotY) * s];
function obstacles(): { rects: Rect[]; circles: Circle[] } {
  const rects: Rect[] = [];
  const circles: Circle[] = [];
  const hw = DESK_SIZE.width / 2;
  const hd = DESK_SIZE.depth / 2;
  for (const d of DESKS) {
    rects.push([d.x - hw, d.x + hw, d.z - hd, d.z + hd]);
    const [cx, cz] = deskPoint(d, 0, 0.9);
    circles.push([cx, cz, 0.35]);
  }
  void (rects.push([10, 11, -2.2, 2.2]), rects.push([12.2, 13.8, -0.8, 0.8]), circles.push([12.5, 3.5, 0.5], [14.5, -3.4, 0.5]));
  for (const x of [LOFT.minX + 0.15, (LOFT.minX + LOFT.maxX) / 2]) circles.push([x, LOFT.minZ + 0.15, 0.14]);
  void (rects.push([STAIRS.fromX, STAIRS.toX, STAIRS.minZ - 0.1, STAIRS.maxZ]), rects.push([ELEVATOR.x - ELEVATOR.width / 2, ELEVATOR.x + ELEVATOR.width / 2, FLOOR.minZ, ELEVATOR_FRONT]));
  void (rects.push([DROID_RACK.minX, DROID_RACK.maxX, DROID_RACK.minZ, DROID_RACK.maxZ]), rects.push([GONG.x - GONG.width / 2 - 0.12, GONG.x + GONG.width / 2 + 0.3, GONG.z - 0.3, GONG.z + 0.3]));
  rects.push([JUKEBOX.x - JUKEBOX.depth / 2 - 0.05, FLOOR.maxX, JUKEBOX.z - JUKEBOX.width / 2 - 0.05, JUKEBOX.z + JUKEBOX.width / 2 + 0.05]);
  rects.push([BOOKSHELF.x - BOOKSHELF.width / 2 - 0.04, BOOKSHELF.x + BOOKSHELF.width / 2 + 0.04, BOOKSHELF.z - BOOKSHELF.depth / 2 - 0.03, FLOOR.maxZ]);
  rects.push([FLOOR.minX, FLOOR.minX + 0.3, LADDER.z - LADDER.width / 2 - 0.05, LADDER.z + LADDER.width / 2 + 0.05]);
  for (const b of BEANBAGS) {
    const corners = [deskPoint(b, -0.62, -1.1), deskPoint(b, 0.62, -1.1), deskPoint(b, -0.62, 0.64), deskPoint(b, 0.62, 0.64)];
    const xs = corners.map(([x]) => x);
    const zs = corners.map(([, z]) => z);
    rects.push([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]);
  }
  const room = GLASS_ROOM;
  const G = 0.06;
  void (rects.push([room.minX - G, room.minX + G, room.minZ - G, room.maxZ]), rects.push([room.minX - G, room.door.x0, room.minZ - G, room.minZ + G]), rects.push([room.door.x1, room.maxX, room.minZ - G, room.minZ + G]));
  const t = GLASS_ROOM_TABLE;
  rects.push([t.x - t.width / 2, t.x + t.width / 2, t.z - t.depth / 2, t.z + t.depth / 2]);
  for (const d of GLASS_ROOM_CHAIRS) {
    const [cx, cz] = deskPoint(d, 0, 0.85);
    circles.push([cx, cz, 0.3]);
  }
  return circles.push([MISSION_HEAD.x, MISSION_HEAD.z, MISSION_HEAD.radius]), { rects, circles };
}
function isBlocked(x: number, z: number, o: ReturnType<typeof obstacles>): boolean {
  if (x < FLOOR.minX + R || x > FLOOR.maxX - R || z < FLOOR.minZ + R || z > FLOOR.maxZ - R) return true;
  for (const [x0, x1, z0, z1] of o.rects) if (x > x0 - R && x < x1 + R && z > z0 - R && z < z1 + R) return true;
  for (const [cx, cz, r] of o.circles) if (Math.hypot(x - cx, z - cz) < r + R) return true;
  return false;
}
const GRID = (() => {
  const o = obstacles();
  const g = new Uint8Array(COLS * ROWS);
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) g[r * COLS + c] = isBlocked(FLOOR.minX + (c + 0.5) * CELL, FLOOR.minZ + (r + 0.5) * CELL, o) ? 1 : 0;
  return g;
})();
const colOf = (x: number) => Math.max(0, Math.min(COLS - 1, Math.floor((x - FLOOR.minX) / CELL)));
const rowOf = (z: number) => Math.max(0, Math.min(ROWS - 1, Math.floor((z - FLOOR.minZ) / CELL)));
const centerOf = (i: number): Pt => [FLOOR.minX + ((i % COLS) + 0.5) * CELL, FLOOR.minZ + (Math.floor(i / COLS) + 0.5) * CELL];
export const walkable = (x: number, z: number): boolean => x > FLOOR.minX && x < FLOOR.maxX && z > FLOOR.minZ && z < FLOOR.maxZ && !GRID[rowOf(z) * COLS + colOf(x)];
function clearLine(a: Pt, b: Pt): boolean {
  let c = colOf(a[0]);
  let r = rowOf(a[1]);
  const c1 = colOf(b[0]);
  const r1 = rowOf(b[1]);
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const sc = Math.sign(dx);
  const sr = Math.sign(dz);
  const stepC = sc ? CELL / Math.abs(dx) : Infinity;
  const stepR = sr ? CELL / Math.abs(dz) : Infinity;
  let nextC = sc ? (FLOOR.minX + (c + (sc > 0 ? 1 : 0)) * CELL - a[0]) / dx : Infinity;
  let nextR = sr ? (FLOOR.minZ + (r + (sr > 0 ? 1 : 0)) * CELL - a[1]) / dz : Infinity;
  for (let n = 0; n <= COLS + ROWS; n++) {
    if (GRID[r * COLS + c]) return false;
    if (c === c1 && r === r1) return true;
    if (Math.abs(nextC - nextR) < 1e-9) {
      if (GRID[r * COLS + c + sc] || GRID[(r + sr) * COLS + c]) return false;
      void ((c += sc), (r += sr), (nextC += stepC), (nextR += stepR));
    } else if (nextC < nextR) void ((c += sc), (nextC += stepC));
    else void ((r += sr), (nextR += stepR));
  }
  return false;
}
export function nearestWalkable(p: Pt): Pt {
  if (walkable(p[0], p[1])) return p;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < GRID.length; i++) {
    if (GRID[i]) continue;
    const [x, z] = centerOf(i);
    const d = (x - p[0]) ** 2 + (z - p[1]) ** 2;
    if (d < bestD) void ((bestD = d), (best = i));
  }
  return best < 0 ? p : centerOf(best);
}
export function route(from: Pt, to: Pt): Pt[] {
  const goal = nearestWalkable(to);
  const start = nearestWalkable(from);
  const lead: Pt[] = start === from ? [from] : [from, start];
  if (clearLine(start, goal)) return [...lead, goal];
  const s = rowOf(start[1]) * COLS + colOf(start[0]);
  const g = rowOf(goal[1]) * COLS + colOf(goal[0]);
  const cost = new Float64Array(GRID.length).fill(Infinity);
  const came = new Int32Array(GRID.length).fill(-1);
  const closed = new Uint8Array(GRID.length);
  const heap = new Heap();
  const gc = g % COLS;
  const gr = Math.floor(g / COLS);
  const h = (i: number) => {
    const dx = Math.abs((i % COLS) - gc);
    const dz = Math.abs(Math.floor(i / COLS) - gr);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };
  void ((cost[s] = 0), heap.push(s, h(s)));
  while (heap.size) {
    const i = heap.pop();
    if (i === g) break;
    if (closed[i]) continue;
    closed[i] = 1;
    const c = i % COLS;
    const r = Math.floor(i / COLS);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nc = c + dx;
        const nr = r + dz;
        if (nc < 0 || nr < 0 || nc >= COLS || nr >= ROWS) continue;
        const n = nr * COLS + nc;
        if (GRID[n] || closed[n]) continue;
        if (dx && dz && (GRID[r * COLS + nc] || GRID[nr * COLS + c])) continue;
        const next = cost[i] + (dx && dz ? Math.SQRT2 : 1);
        if (next >= cost[n]) continue;
        void ((cost[n] = next), (came[n] = i), heap.push(n, next + h(n)));
      }
  }
  if (came[g] < 0) return [...lead, goal];
  const cells: Pt[] = [];
  for (let i = came[g]; i !== s && i >= 0; i = came[i]) cells.push(centerOf(i));
  const pts: Pt[] = [start, ...cells.reverse(), goal];
  const out: Pt[] = [...lead];
  for (let i = 0; i < pts.length - 1; ) {
    let j = pts.length - 1;
    while (j > i + 1 && !clearLine(pts[i], pts[j])) j--;
    void (out.push(pts[j]), (i = j));
  }
  return out;
}
class Heap {
  private items: number[] = [];
  private keys: number[] = [];
  get size() {
    return this.items.length;
  }
  push(item: number, key: number) {
    const { items, keys } = this;
    let i = items.length;
    void (items.push(item), keys.push(key));
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      void ((items[i] = items[p]), (keys[i] = keys[p]), (i = p));
    }
    void ((items[i] = item), (keys[i] = key));
  }
  pop(): number {
    const { items, keys } = this;
    const top = items[0];
    const item = items.pop()!;
    const key = keys.pop()!;
    if (items.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= items.length) break;
        const m = l + 1 < items.length && keys[l + 1] < keys[l] ? l + 1 : l;
        if (keys[m] >= key) break;
        void ((items[i] = items[m]), (keys[i] = keys[m]), (i = m));
      }
      void ((items[i] = item), (keys[i] = key));
    }
    return top;
  }
}
const EXIT: Pt = [FLOOR.minX + 0.45, EXIT_DOOR.u];
const BALCONY_IN: Pt = [BALCONY_DOOR.u, FLOOR.maxZ - 0.45];
const STEPS_X = (EXIT_STAIRS.minX + EXIT_STAIRS.maxX) / 2;
const SIDEWALK_Z = ROAD.minZ - 1.7;
const WALK_OFF_X = -38;
const pathLength = (pts: Pt[]) => pts.reduce((n, p, i) => (i ? n + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
export function wayHome(seat: DeskDef): Pt[] {
  const inside = wayTo(seat, EXIT);
  const { landingZ1, steps, run } = EXIT_STAIRS;
  return [...inside, [STEPS_X, EXIT_DOOR.u], ...walkOff([STEPS_X, landingZ1 + (steps - 1) * run + 0.6])];
}
export function wayToBalcony(seat: DeskDef): Pt[] {
  const inside = wayTo(seat, BALCONY_IN);
  return [...inside, [BALCONY_DOOR.u, BALCONY.minZ + 0.4], [PARACHUTE.jump.x, PARACHUTE.jump.z]];
}
export function walkOff(from: Pt): Pt[] {
  return [from, [from[0], SIDEWALK_Z], [WALK_OFF_X, SIDEWALK_Z]];
}
export function wayTo(seat: DeskDef, door: Pt): Pt[] {
  const ways = [-1, 1].map((side) => {
    const [down, back] = seat.beanbag ? [deskPoint(seat, side * 1.05, 0.1), deskPoint(seat, side * 1.05, 1.25)] : [deskPoint(seat, side * 0.7, 0.95), deskPoint(seat, side * 0.7, 1.75)];
    const blocked = !!seat.beanbag && !walkable(down[0], down[1]);
    const pts = [down, ...route(back, door)];
    return { pts, cost: (blocked ? 1000 : 0) + pathLength(pts) };
  });
  return ways[0].cost <= ways[1].cost ? ways[0].pts : ways[1].pts;
}
