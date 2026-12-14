export const TERM_FONT_DEFAULT = 14;
export const TERM_FONT_MIN = 10;
export const TERM_FONT_MAX = 36;
export const TERM_FONT_STEP = 2;
const storageKey = 'droid-office.term-font';
const listeners = new Set<(px: number) => void>();
let unsavedSize: number | undefined;
const clampTermFont = (px: number): number => (!Number.isFinite(px) ? TERM_FONT_DEFAULT : Math.max(TERM_FONT_MIN, Math.min(TERM_FONT_MAX, Math.round(px))));
export const stepTermFont = (px: number, dir: 1 | -1): number => clampTermFont(px + dir * TERM_FONT_STEP);
export function termFontSize(): number {
  if (unsavedSize !== undefined) return unsavedSize;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null) return clampTermFont(Number(saved));
  } catch {
    // storage blocked
  }
  return TERM_FONT_DEFAULT;
}
export function setTermFontSize(px: number) {
  const size = clampTermFont(px);
  try {
    void (localStorage.setItem(storageKey, String(size)), (unsavedSize = undefined));
  } catch {
    unsavedSize = size;
  }
  for (const fn of listeners) fn(size);
}
export const onTermFontSize = (fn: (px: number) => void): (() => void) => (listeners.add(fn), () => void listeners.delete(fn));
