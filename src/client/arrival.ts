import type { Arrival } from '../shared/protocol';
import { inElevator, SLAB } from '../shared/layout';
import { ROOF } from '../shared/rooftop';
import type { Spot } from './state';
export function standSpot(arrival: Arrival, blockedAt: (x: number, y: number, z: number) => boolean, floorIndex = -1): { x: number; y: number; z: number; rotY: number } | null {
  const at = arrival.at;
  return !at || inElevator(at.x, at.z) || blockedAt(at.x, at.y, at.z) ? null : floorIndex > 0 && at.y < -SLAB - 0.05 ? null : at;
}
export function removedFloorNotice(arrival: Arrival, was: string | null, saved: Spot | null, floor: string | null): string | null {
  if (!arrival.removed || !was) return null;
  const name = saved?.floor === was && saved.name ? saved.name : 'Your floor';
  return floor === ROOF ? `🛗 ${name} isn't in the building any more, so the elevator brought you up to the roof` : `🛗 ${name} isn't in the building any more`;
}
