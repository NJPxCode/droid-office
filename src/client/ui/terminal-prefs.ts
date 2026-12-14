import type { WTermAdapter } from '../term-engine/wterm';
import type { ClientTerminalOptions } from '../term-engine/types';
import { savedPrefs, type PrefOptions } from './saved-prefs';
export const TERM_LINE_HEIGHTS = ['compact', 'default', 'relaxed'] as const;
export const TERM_CURSOR_STYLES = ['block', 'bar', 'underline'] as const;
export const TERM_SCROLL_SPEEDS = ['slow', 'default', 'fast'] as const;
export type TerminalPrefs = { lineHeight: (typeof TERM_LINE_HEIGHTS)[number]; cursorStyle: (typeof TERM_CURSOR_STYLES)[number]; cursorBlink: boolean; scrollSpeed: (typeof TERM_SCROLL_SPEEDS)[number]; optionIsMeta: boolean; gpu: boolean };
export const TERMINAL_DEFAULTS: Readonly<TerminalPrefs> = Object.freeze({ lineHeight: 'default', cursorStyle: 'block', cursorBlink: true, scrollSpeed: 'default', optionIsMeta: true, gpu: false });
const BOTH = [true, false] as const;
const OPTIONS: PrefOptions<TerminalPrefs> = { lineHeight: TERM_LINE_HEIGHTS, cursorStyle: TERM_CURSOR_STYLES, cursorBlink: BOTH, scrollSpeed: TERM_SCROLL_SPEEDS, optionIsMeta: BOTH, gpu: BOTH };
const prefs = savedPrefs('droid-office.terminal', TERMINAL_DEFAULTS, OPTIONS);
export const normalizeTerminalPrefs = prefs.normalize;
export const isDefaultTerminalPrefs = prefs.isDefault;
export const terminalPrefs = prefs.get;
export const setTerminalPrefs = prefs.set;
export const resetTerminalPrefs = prefs.reset;
export const onTerminalPrefs = prefs.on;
const LINE_HEIGHT: Record<TerminalPrefs['lineHeight'], number> = { compact: 1, default: 1.1, relaxed: 1.25 };
const SCROLL_SPEED: Record<TerminalPrefs['scrollSpeed'], number> = { slow: 0.5, default: 1, fast: 2 };
export type TerminalPrefOptions = Required<Pick<ClientTerminalOptions, 'lineHeight' | 'cursorStyle' | 'cursorBlink' | 'scrollSensitivity' | 'macOptionIsMeta' | 'renderer'>>;
export const terminalOptions = (p: TerminalPrefs = terminalPrefs()): TerminalPrefOptions => ({
  lineHeight: LINE_HEIGHT[p.lineHeight],
  cursorStyle: p.cursorStyle,
  cursorBlink: p.cursorBlink,
  scrollSensitivity: SCROLL_SPEED[p.scrollSpeed],
  macOptionIsMeta: p.optionIsMeta,
  renderer: p.gpu ? 'webgl' : 'dom',
});
export const followTerminalPrefs = (term: Pick<WTermAdapter, 'options'>, opts: { fixed?: Partial<TerminalPrefOptions>; resized?: () => void } = {}): (() => void) =>
  onTerminalPrefs((next) => {
    const before = term.options.lineHeight;
    Object.assign(term.options, terminalOptions(next), opts.fixed);
    if (term.options.lineHeight !== before) opts.resized?.();
  });
