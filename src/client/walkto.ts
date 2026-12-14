import { BALCONY, BALCONY_DOOR, FLOOR, LOFT, STAIRS, WALL_T } from '../shared/layout';
import { route } from '../shared/nav';
export type Spot = { x: number; y: number; z: number };
type Zone = 'floor' | 'stairs' | 'loft' | 'balcony' | 'outside';
const STAIRS_Z = (STAIRS.minZ + STAIRS.maxZ) / 2;
const STAIRS_TOP = { x: LOFT.minX + 0.6, z: STAIRS_Z };
const STAIRS_FOOT = { x: STAIRS.fromX - 0.6, z: STAIRS_Z };
const WAY_DOWN: Record<Zone, { x: number; z: number }[]> = {
  floor: [],
  stairs: [STAIRS_FOOT],
  loft: [STAIRS_TOP, STAIRS_FOOT],
  balcony: [
    { x: BALCONY_DOOR.u, z: FLOOR.maxZ + WALL_T + 0.6 },
    { x: BALCONY_DOOR.u, z: FLOOR.maxZ - 0.7 },
  ],
  outside: [],
};
function zoneOf(p: Spot): Zone {
  if (p.y < -1 || p.x < FLOOR.minX || p.x > FLOOR.maxX || p.z < FLOOR.minZ) return 'outside';
  if (p.z > FLOOR.maxZ) return p.x >= BALCONY.minX && p.x <= BALCONY.maxX ? 'balcony' : 'outside';
  return p.x > LOFT.minX && p.z > LOFT.minZ && p.y > LOFT.y - 0.5 ? 'loft' : p.x > STAIRS.fromX - 0.1 && p.x < STAIRS.toX + 0.1 && p.z > STAIRS.minZ - 0.1 && p.y > 0.05 ? 'stairs' : 'floor';
}
export function wayTo(from: Spot, to: Spot): { x: number; z: number }[] {
  const a = zoneOf(from);
  const b = zoneOf(to);
  if ((a === b && a !== 'floor') || a === 'outside' || b === 'outside') return [{ x: to.x, z: to.z }];
  if ((a === 'stairs' && b === 'loft') || (a === 'loft' && b === 'stairs')) return [STAIRS_TOP, { x: to.x, z: to.z }];
  const out = WAY_DOWN[a];
  const into = [...WAY_DOWN[b]].reverse();
  const start = out[out.length - 1] ?? from;
  const end = into[0] ?? to;
  const across = route([start.x, start.z], [end.x, end.z])
    .slice(1)
    .map(([x, z]) => ({ x, z }));
  return [...out, ...across, ...into.slice(1), ...(b === 'floor' ? [] : [{ x: to.x, z: to.z }])];
}
