export const TERM_THEME = {
  background: '#000000',
  foreground: '#eeeeee',
  cursor: '#ee6018',
  selectionBackground: '#2a2a2a',
  black: '#282a36',
  red: '#ff5c7a',
  green: '#7cf29a',
  yellow: '#ffd166',
  blue: '#6cb6ff',
  magenta: '#d69cff',
  cyan: '#72ddf7',
  white: '#e6e6f0',
  brightBlack: '#6c7086',
  brightRed: '#ff8fa3',
  brightGreen: '#a6f4b8',
  brightYellow: '#ffe29a',
  brightBlue: '#9ccfff',
  brightMagenta: '#e5c1ff',
  brightCyan: '#a5ecfb',
  brightWhite: '#ffffff',
};
export type TermThemeColors = { foreground: string; cursor: string; background: string; selectionBackground: string };
let colors: TermThemeColors | null = null;
const listeners = new Set<() => void>();
export const termTheme = () => (colors ? { ...TERM_THEME, ...colors, background: `${colors.background}00` } : TERM_THEME);
export function setTermThemeColors(next: TermThemeColors | null) {
  colors = next;
  for (const fn of listeners) fn();
}
export const onTermTheme = (fn: () => void): (() => void) => (listeners.add(fn), () => void listeners.delete(fn));
