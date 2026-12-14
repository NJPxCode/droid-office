import { AGENT_EFFORTS, type AgentEffort } from './protocol.js';
export type EffortPickerOption = { value: AgentEffort; label: string };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export function orderEfforts(efforts: readonly AgentEffort[] | undefined): AgentEffort[] {
  const list = efforts ?? AGENT_EFFORTS;
  return [...new Set(list)].sort((a, b) => AGENT_EFFORTS.indexOf(a) - AGENT_EFFORTS.indexOf(b));
}
export function buildEffortOptions(efforts: readonly AgentEffort[] | undefined, labels: Readonly<Record<AgentEffort, string>>): { options: EffortPickerOption[]; disabled: boolean } {
  const ordered = orderEfforts(efforts);
  return { options: ordered.map((e) => ({ value: e, label: labels[e] })), disabled: ordered.length === 0 };
}
export const selectEffort = (options: readonly EffortPickerOption[], selected?: AgentEffort, fallback?: AgentEffort): AgentEffort | undefined =>
  [selected, fallback].find((value) => value !== undefined && options.some((option) => option.value === value));
export const stopFraction = (index: number, count: number): number => (count > 1 ? clamp(index, 0, count - 1) / (count - 1) : 0);
export function pointerStepFraction(clientX: number, left: number, width: number, height: number): number {
  const radius = height / 2;
  const usable = width - radius * 2;
  return usable <= 0 ? 0 : clamp((clientX - left - radius) / usable, 0, 1);
}
export const nearestStopIndex = (fraction: number, count: number): number => (count > 1 ? Math.round(clamp(fraction, 0, 1) * (count - 1)) : 0);
