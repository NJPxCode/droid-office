export const FLOOR = { minX: -18, maxX: 18, minZ: -13, maxZ: 13 } as const;
export const WALL_HEIGHT = 6.8;
export type DeskDef = { id: string; x: number; z: number; rotY: number; label: string; beanbag?: boolean };
const DESK_WIDTH = 2.2;
const DESK_DEPTH = 1.1;
export const DESK_SIZE = { width: DESK_WIDTH, depth: DESK_DEPTH, height: 0.78 } as const;
export const DESK_LAPTOP = { z: -0.035, scale: 2.001 } as const;
function buildDesks(): DeskDef[] {
  const desks: DeskDef[] = [];
  const clusterX = [-10.5, -1.5];
  const pods = [
    { back: -4.55, front: -3.45 },
    { back: 3.45, front: 4.55 },
  ];
  let n = 1;
  for (const pod of pods)
    for (const cx of clusterX)
      for (const [z, rotY] of [
        [pod.back, Math.PI],
        [pod.front, 0],
      ] as const)
        for (const dx of [-DESK_WIDTH / 2, DESK_WIDTH / 2]) {
          void (desks.push({ id: `desk-${n}`, x: cx + dx, z, rotY, label: `Desk ${n}` }), n++);
        }
  return desks;
}
export const DESKS: DeskDef[] = buildDesks();
export const BEANBAGS: DeskDef[] = (
  [
    [15, -9.8, 0],
    [5.4, -9.8, 0],
    [-16.1, -9, Math.PI / 2],
    [-16.1, -3, Math.PI / 2],
    [-8.8, 10.2, Math.PI],
    [0.8, 10.2, Math.PI],
    [12.2, -5.6, -Math.PI / 2],
    [12.2, 5.6, -Math.PI / 2],
    [-16.1, 3, Math.PI / 2],
    [-13.2, -9.8, 0],
    [-12.6, 9.2, Math.PI / 2],
    [-5.4, -9.8, 0],
  ] as const
).map(([x, z, rotY], i) => ({ id: `beanbag-${i + 1}`, x, z, rotY, label: `Bean bag ${i + 1}`, beanbag: true }));
export const SEATS: DeskDef[] = [...DESKS, ...BEANBAGS];
export const LOFT = { minX: 9, maxX: FLOOR.maxX, minZ: 8, maxZ: FLOOR.maxZ, y: 3, height: 2.8 } as const;
export const STAIRS = { fromX: 3, toX: LOFT.minX, minZ: 11.2, maxZ: FLOOR.maxZ, steps: 15 } as const;
export const GLASS_ROOM = { minX: LOFT.minX + 0.15, maxX: FLOOR.maxX, minZ: LOFT.minZ + 0.15, maxZ: FLOOR.maxZ, height: LOFT.y - 0.25, door: { x0: 10, x1: 11.4 } } as const;
export const GLASS_ROOM_TABLE = { x: 13.7, z: 10.55, width: 3.6, depth: 1.2, height: 0.76 } as const;
export const GLASS_ROOM_CHAIRS: readonly Pick<DeskDef, 'x' | 'z' | 'rotY'>[] = (
  [
    [GLASS_ROOM_TABLE.x - 0.6, GLASS_ROOM_TABLE.z - GLASS_ROOM_TABLE.depth / 2 + 0.35, Math.PI],
    [GLASS_ROOM_TABLE.x - 0.6, GLASS_ROOM_TABLE.z + GLASS_ROOM_TABLE.depth / 2 - 0.35, 0],
    [GLASS_ROOM_TABLE.x + 1.1, GLASS_ROOM_TABLE.z - GLASS_ROOM_TABLE.depth / 2 + 0.35, Math.PI],
    [GLASS_ROOM_TABLE.x + 1.1, GLASS_ROOM_TABLE.z + GLASS_ROOM_TABLE.depth / 2 - 0.35, 0],
    [GLASS_ROOM_TABLE.x + GLASS_ROOM_TABLE.width / 2 - 0.35, GLASS_ROOM_TABLE.z, Math.PI / 2],
  ] as const
).map(([x, z, rotY]) => ({ x, z, rotY }));
export const MISSION_HEAD = { x: GLASS_ROOM_TABLE.x - GLASS_ROOM_TABLE.width / 2 - 0.5, z: GLASS_ROOM_TABLE.z, rotY: Math.PI / 2, radius: 0.34, height: 0.16 } as const;
export const GLASS_ROOM_BOARD = { x: GLASS_ROOM_TABLE.x, y: 1.95, z: FLOOR.maxZ - 0.08, width: 3.6, height: 1.2 } as const;
export const MISSION_ROSTER = { x: FLOOR.maxX - 0.08, y: 1.6, z: GLASS_ROOM_TABLE.z, width: 2.8, height: 1.6 } as const;
export const DESK_BY_ID = new Map(SEATS.map((d) => [d.id, d]));
export const nextFreeSeat = (taken: (id: string) => boolean): DeskDef | undefined => SEATS.find((d) => !taken(d.id));
export function nearestFreeSeat(x: number, z: number, taken: (id: string) => boolean): DeskDef | undefined {
  let best: DeskDef | undefined;
  let bestD = Infinity;
  for (const d of DESKS) {
    if (taken(d.id)) continue;
    const dist = Math.hypot(d.x - x, d.z - z);
    if (dist < bestD) void ((bestD = dist), (best = d));
  }
  return best ?? nextFreeSeat(taken);
}
export function beanbagsOut(taken: (id: string) => boolean): Set<string> {
  const out = new Set(BEANBAGS.filter((b) => taken(b.id)).map((b) => b.id));
  if (DESKS.every((d) => taken(d.id))) {
    const spare = BEANBAGS.find((b) => !taken(b.id));
    if (spare) out.add(spare.id);
  }
  return out;
}
export function vacantSeats(workers: Iterable<{ deskId: string }>, packing: (id: string) => boolean = () => false): Set<string> {
  const taken = new Set<string>();
  for (const w of workers) taken.add(w.deskId);
  return new Set([...DESK_BY_ID.keys()].filter((id) => !taken.has(id) && !packing(id)));
}
export const deskSeat = (desk: Pick<DeskDef, 'x' | 'z' | 'rotY'>, offset = 0.85): { x: number; z: number } => ({ x: desk.x + Math.sin(desk.rotY) * offset, z: desk.z + Math.cos(desk.rotY) * offset });
export const BOARDS = {
  issues: { x: -11.7, y: 2.1, z: FLOOR.minZ + 0.08, rotY: 0, width: 6, height: 3, label: '01 TRIAGE' },
  actions: { x: -3.9, y: 2.1, z: FLOOR.minZ + 0.08, rotY: 0, width: 6, height: 3, label: '02 PIPELINES' },
  pulls: { x: 3.9, y: 2.1, z: FLOOR.minZ + 0.08, rotY: 0, width: 6, height: 3, label: '03 CODE REVIEW' },
  whiteboard: { x: FLOOR.maxX - 0.08, y: 3.1, z: -8.2, rotY: -Math.PI / 2, width: 6, height: 4.8, label: 'WHITEBOARD' },
  ci: { x: 15.75, y: 1.8, z: FLOOR.minZ + 0.08, rotY: 0, width: 4.1, height: 2.2, label: '' },
} as const;
export const TV = { x: FLOOR.maxX - 0.1, y: 2.2, z: 0, width: 6.4, height: 3.6 } as const;
export const COMPUTE_WALL = { x: FLOOR.minX, y: 2.55, z: 10, width: 5.1, height: 2.8, machineWidth: 1.1, fleetWidth: 2.4, proxyWidth: 1.4, gap: 0.1 } as const;
const FLEET_Z = COMPUTE_WALL.z + COMPUTE_WALL.width / 2 - COMPUTE_WALL.machineWidth - COMPUTE_WALL.gap - COMPUTE_WALL.fleetWidth / 2;
export const DROID_RACK = { minX: FLOOR.minX, maxX: FLOOR.minX + 0.7, minZ: FLEET_Z - 1.15, maxZ: FLEET_Z + 1.15, top: 0.62 } as const;
export const JUKEBOX = { x: FLOOR.maxX - 0.42, y: 0.75, z: 5.4, width: 1.3, depth: 0.72, height: 1.85 } as const;
export const BOOKSHELF = { x: -6.5, z: FLOOR.maxZ - 0.21, width: 1.7, depth: 0.42, height: 2.3 } as const;
export const SPAWN = { x: 8, z: 7 } as const;
export const GONG = { x: 11.8, z: FLOOR.minZ + 0.75, width: 1.9, height: 2.45 } as const;
export const CEILING_GLYPH = { x: 4.2, y: 4.95, z: -2, size: 2.9, ring: 1.62, spin: 0.32 } as const;
export const STREET_Y = -3.6;
export const ROAD = { minZ: 23, maxZ: 31 } as const;
export const SLAB = 0.3;
export const STOREY = WALL_HEIGHT + SLAB;
export const WALL_T = 0.3;
export const streetBelow = (index: number): number => STREET_Y - Math.max(0, index) * STOREY;
export type Side = 'north' | 'south' | 'east' | 'west';
export type Opening = { wall: Side; u: number; width: number; y0: number; y1: number };
export const WINDOWS: Opening[] = [
  ...[-14, -9, 1].map((u) => ({ wall: 'south' as const, u, width: 3, y0: 1.1, y1: 3.3 })),
  ...[-9, -3, 3].map((u) => ({ wall: 'west' as const, u, width: 3, y0: 1.1, y1: 3.3 })),
  { wall: 'south', u: LOFT.minX + 2, width: 2.8, y0: LOFT.y + 0.9, y1: LOFT.y + 2.5 },
  { wall: 'east', u: (LOFT.minZ + LOFT.maxZ) / 2, width: 2.8, y0: LOFT.y + 0.9, y1: LOFT.y + 2.5 },
];
export const EXIT_DOOR: Opening = { wall: 'west', u: 6.5, width: 1.4, y0: 0, y1: 2.4 };
export const EXIT_STAIRS = { maxX: FLOOR.minX - WALL_T, minX: FLOOR.minX - WALL_T - 1.6, landingZ0: 5.6, landingZ1: 7.5, steps: 15, run: 0.34 } as const;
export const BALCONY_DOOR: Opening = { wall: 'south', u: -4, width: 3, y0: 0, y1: 2.5 };
export const BALCONY = { minX: -10.5, maxX: 2.5, minZ: FLOOR.maxZ + WALL_T, maxZ: FLOOR.maxZ + WALL_T + 3.4 } as const;
export const PARACHUTE = { jump: { x: BALCONY_DOOR.u, z: BALCONY.maxZ - 0.45 }, railTop: 1.09, out: 1.2, east: [0.6, 1.8] } as const;
export const roofDrop = (floors: number): number => -streetBelow(Math.max(1, floors));
export type SeatDef = { id: string; label: string; x: number; y: number; z: number; rotY: number; places: readonly number[]; hips: number; depth: number; out: number; shell?: boolean; roof?: boolean };
const SEATING: SeatDef[] = [
  { id: 'couch', label: '🛋️ Couch', x: 10.5, y: 0, z: 0, rotY: Math.PI / 2, places: [-1.2, 0, 1.2], hips: 0.5, depth: -0.05, out: 0.9 },
  { id: 'lounge-beanbag-1', label: '🫘 Beanbag', x: 12.5, y: 0, z: 3.5, rotY: Math.atan2(TV.x - 12.5, TV.z - 3.5), places: [0], hips: 0.42, depth: -0.1, out: 1.2 },
  { id: 'lounge-beanbag-2', label: '🫘 Beanbag', x: 14.5, y: 0, z: -3.4, rotY: Math.atan2(TV.x - 14.5, TV.z + 3.4), places: [0], hips: 0.42, depth: -0.1, out: 1.2 },
  { id: 'loft-couch', label: '🛋️ Couch', x: LOFT.maxX - 0.65, y: LOFT.y, z: (LOFT.minZ + LOFT.maxZ) / 2, rotY: -Math.PI / 2, places: [-0.5, 0.5], hips: 0.5, depth: -0.05, out: 0.9 },
  { id: 'boss-chair', label: "🪑 Boss's chair", x: (LOFT.minX + LOFT.maxX) / 2 + 0.5, y: LOFT.y, z: (LOFT.minZ + LOFT.maxZ) / 2 + 0.7, rotY: Math.PI, places: [0], hips: 0.5, depth: -0.05, out: -0.8, shell: true },
  { id: 'bench', label: '🪑 Bench', x: -9, y: 0, z: BALCONY.minZ + 0.3, rotY: 0, places: [-0.5, 0.5], hips: 0.47, depth: 0, out: 0.8 },
  { id: 'stool-1', label: '🪑 Stool', x: -0.6, y: 0, z: (BALCONY.minZ + BALCONY.maxZ) / 2 + 0.2, rotY: Math.PI / 2, places: [0], hips: 0.5, depth: 0, out: -0.7 },
  { id: 'stool-2', label: '🪑 Stool', x: 1, y: 0, z: (BALCONY.minZ + BALCONY.maxZ) / 2 + 0.2, rotY: -Math.PI / 2, places: [0], hips: 0.5, depth: 0, out: -0.7 },
];
export const SEATING_BY_ID = new Map(SEATING.map((s) => [s.id, s]));
export type SeatPlace = { key: string; seatId: string; x: number; y: number; z: number; rotY: number; hips: number; out: number };
export function seatPlace(seat: SeatDef, i: number): SeatPlace {
  const fx = Math.sin(seat.rotY);
  const fz = Math.cos(seat.rotY);
  const along = seat.places[i] ?? 0;
  return { key: `${seat.id}:${i}`, seatId: seat.id, x: seat.x + fx * seat.depth + fz * along, y: seat.y, z: seat.z + fz * seat.depth - fx * along, rotY: seat.rotY, hips: seat.hips, out: seat.out };
}
export function seatAt(key: string): SeatPlace | undefined {
  const m = /^([\w-]+):(\d+)$/.exec(key);
  const seat = m ? SEATING_BY_ID.get(m[1]) : undefined;
  const i = Number(m?.[2]);
  return seat && i < seat.places.length ? seatPlace(seat, i) : undefined;
}
export function seatHere(key: string, onRoof: boolean): SeatPlace | undefined {
  const place = seatAt(key);
  return place && !!SEATING_BY_ID.get(place.seatId)!.roof === onRoof ? place : undefined;
}
export const ELEVATOR = { x: 8.5, width: 2.6, depth: 2.4, wall: 0.14, doorWidth: 1.4, doorHeight: 2.4 } as const;
export const ELEVATOR_FRONT = FLOOR.minZ + ELEVATOR.depth;
export const ELEVATOR_CAR = { minX: ELEVATOR.x - ELEVATOR.width / 2 + ELEVATOR.wall, maxX: ELEVATOR.x + ELEVATOR.width / 2 - ELEVATOR.wall, minZ: FLOOR.minZ, maxZ: ELEVATOR_FRONT - ELEVATOR.wall } as const;
export const elevatorSpot = (): { x: number; z: number } => ({ x: ELEVATOR.x + (Math.random() - 0.5) * 0.7, z: (ELEVATOR_CAR.minZ + ELEVATOR_CAR.maxZ) / 2 + (Math.random() - 0.5) * 0.6 });
export const inElevator = (x: number, z: number): boolean => x > ELEVATOR_CAR.minX && x < ELEVATOR_CAR.maxX && z > ELEVATOR_CAR.minZ && z < ELEVATOR_CAR.maxZ;
export const LADDER = { z: 0, width: 0.62, x: FLOOR.minX + 0.62, hatch: { minX: FLOOR.minX, maxX: FLOOR.minX + 1, minZ: -0.5, maxZ: 0.5 }, slot: 0.24 } as const;
