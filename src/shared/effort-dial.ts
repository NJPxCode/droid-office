import type { AgentEffort } from './protocol.js';
export const EFFORT_COLOR: Record<AgentEffort, string> = { low: '#ffffff', medium: '#ffdacb', high: '#fdb497', xhigh: '#f78c61', max: '#ee6018' };
const STEP: Record<AgentEffort, number> = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
const STEPS = 5;
export const DIAL_VIEWBOX = [-1, 0, 22, 12.5] as const;
const CX = 10;
const CY = 11;
const R = 8;
const NEEDLE = 5;
const TICK_IN = 9.6;
const TICK_OUT = 10.6;
export type DialGeometry = { color: string; track: string; arc: string; needle: { x1: number; y1: number; x2: number; y2: number }; hub: { cx: number; cy: number; r: number }; ticks: { x1: number; y1: number; x2: number; y2: number }[] };
const round = (n: number) => Math.round(n * 100) / 100;
function at(deg: number, r: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [round(CX + r * Math.cos(a)), round(CY + r * Math.sin(a))];
}
const arcPath = (from: number, to: number) => {
  const [x0, y0] = at(from, R);
  const [x1, y1] = at(to, R);
  return `M${x0} ${y0}A${R} ${R} 0 0 1 ${x1} ${y1}`;
};
export const effortFraction = (effort: AgentEffort): number => STEP[effort] / STEPS;
export function dialGeometry(effort: AgentEffort): DialGeometry {
  const end = 180 + effortFraction(effort) * 180;
  const [x2, y2] = at(end, NEEDLE);
  return {
    color: EFFORT_COLOR[effort],
    track: arcPath(180, 360),
    arc: arcPath(180, end),
    needle: { x1: CX, y1: CY, x2, y2 },
    hub: { cx: CX, cy: CY, r: 1.5 },
    ticks: Array.from({ length: STEPS + 1 }, (_, k) => {
      const [tx1, ty1] = at(180 + (k * 180) / STEPS, TICK_IN);
      const [tx2, ty2] = at(180 + (k * 180) / STEPS, TICK_OUT);
      return { x1: tx1, y1: ty1, x2: tx2, y2: ty2 };
    }),
  };
}
