export type FloorSignals = { needsInput: number; unackedDone: number; busy: number; totalWorkers: number; lastVisitedAt?: number; lastWorkerAt?: number; hires?: number };
const HOUR_MS = 3_600_000;
const VISIT_HALF_LIFE_MS = 24 * HOUR_MS;
const WORKER_HALF_LIFE_MS = 72 * HOUR_MS;
const CAP = { needsInput: 5, unackedDone: 5, busy: 5, totalWorkers: 5, hires: 1023 } as const;
const WEIGHT = { needsInput: 1000, unackedDone: 500, busy: 300, totalWorkers: 200, visit: 120, worker: 80, hires: 7 } as const;
const count = (n: number | undefined, cap: number): number => (Number.isFinite(n) && (n as number) > 0 ? Math.min(Math.floor(n as number), cap) : 0);
const recency = (at: number | undefined, now: number, halfLife: number): number => (at === undefined || !Number.isFinite(at) || at <= 0 ? 0 : 1 / (1 + Math.max(0, now - at) / halfLife));
export function floorRelevance(s: FloorSignals, now: number): number {
  const staffed = count(s.totalWorkers, CAP.totalWorkers);
  const score =
    count(s.needsInput, CAP.needsInput) * WEIGHT.needsInput +
    count(s.unackedDone, CAP.unackedDone) * WEIGHT.unackedDone +
    count(s.busy, CAP.busy) * WEIGHT.busy +
    staffed * WEIGHT.totalWorkers +
    recency(s.lastVisitedAt, now, VISIT_HALF_LIFE_MS) * WEIGHT.visit +
    (staffed > 0 ? 1 : recency(s.lastWorkerAt, now, WORKER_HALF_LIFE_MS)) * WEIGHT.worker +
    Math.log2(1 + count(s.hires, CAP.hires)) * WEIGHT.hires;
  return Math.round(score * 1000) / 1000;
}
export const rankFloors = (floors: readonly ({ id: string } & FloorSignals)[], now: number): string[] =>
  floors
    .map((f, index) => ({ id: f.id, index, score: floorRelevance(f, now) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((f) => f.id);
export type TabFit = { shown: string[]; hidden: string[] };
export function fitTabs(input: { widths: readonly { id: string; width: number }[]; ranked: readonly string[]; current: string | null; available: number; more: number }): TabFit {
  const { widths, ranked, current } = input;
  const width = new Map(widths.map((t) => [t.id, Math.max(0, t.width)]));
  const all = widths.reduce((sum, t) => sum + Math.max(0, t.width), 0);
  if (all <= input.available) return { shown: widths.map((t) => t.id), hidden: [] };
  const room = input.available - Math.max(0, input.more);
  const shown = new Set<string>();
  let used = 0;
  if (current !== null && width.has(current)) void (shown.add(current), (used += width.get(current) ?? 0));
  const order = [...ranked.filter((id) => width.has(id)), ...widths.map((t) => t.id).filter((id) => !ranked.includes(id))];
  for (const id of order) {
    if (shown.has(id)) continue;
    const w = width.get(id) ?? 0;
    if (used + w > room) break;
    void (shown.add(id), (used += w));
  }
  return { shown: widths.map((t) => t.id).filter((id) => shown.has(id)), hidden: order.filter((id) => !shown.has(id)) };
}
