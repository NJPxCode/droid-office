export const thinkingSeconds = (ms: number): string => `${Math.max(1, Math.floor(ms / 1000))}s`;
export function turnDuration(ms: number): string {
  const seconds = Math.max(1, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export const thoughtLabel = (ms: number | undefined): string => (ms !== undefined && Number.isFinite(ms) && ms >= 0 ? `Thought for ${thinkingSeconds(ms)}` : 'Thought');
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['week', 7 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];
let narrow: Intl.RelativeTimeFormat | undefined;
export function relativeTime(at: number, now: number): string {
  narrow ??= new Intl.RelativeTimeFormat('en', { style: 'narrow', numeric: 'always' });
  const delta = at - now;
  for (const [unit, size] of UNITS) if (Math.abs(delta) >= size) return narrow.format(Math.trunc(delta / size), unit);
  return 'now';
}
