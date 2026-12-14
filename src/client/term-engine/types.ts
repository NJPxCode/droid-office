import type { TERM_THEME } from '../term-theme';
export type ClientTerminalOptions = {
  cursorBlink?: boolean;
  cursorStyle?: 'block' | 'underline' | 'bar';
  disableStdin?: boolean;
  fontFamily?: string;
  fontSize?: number;
  theme?: Partial<typeof TERM_THEME>;
  scrollback?: number;
  lineHeight?: number;
  scrollSensitivity?: number;
  macOptionIsMeta?: boolean;
  renderer?: 'dom' | 'webgl';
};
export type TerminalFind = { needle: string; fromEnd: number };
export type WtermSearchOptions = { externalLauncher?: boolean; onOpenChange?: (open: boolean) => void };
