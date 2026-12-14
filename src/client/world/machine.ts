import type { MachineState } from '../../shared/protocol';
export const loadColor = (pct: number): string => (pct >= 90 ? '#ef4444' : pct >= 70 ? '#f2b84b' : '#3ccf91');
export function fmtGb(bytes: number): string {
  const gb = bytes / 2 ** 30;
  return `${gb.toFixed(gb < 10 ? 1 : 0)} GB`;
}
export const officeFull = (s: MachineState): boolean => s.limit !== undefined && s.workers >= s.limit;
export const pressureNote = (s: MachineState): string | undefined => (s.pressure ? `⚠️ This machine is under pressure: ${s.pressure}. Another worker may slow down the ones already working.` : undefined);
