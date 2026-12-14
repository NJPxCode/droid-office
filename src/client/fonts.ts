export const SANS = "'Geist', ui-sans-serif, system-ui, -apple-system, sans-serif";
export const MONO = "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
export const TERM_FONT = [
  "'Geist Mono'",
  "'Droid Office Terminal Symbols'",
  "'JetBrainsMono Nerd Font Mono'",
  "'JetBrainsMono Nerd Font'",
  "'FiraCode Nerd Font Mono'",
  "'FiraCode Nerd Font'",
  "'Hack Nerd Font Mono'",
  "'Hack Nerd Font'",
  "'MesloLGS NF'",
  "'CaskaydiaCove Nerd Font'",
  'ui-monospace',
  'SFMono-Regular',
  'Menlo',
  'Consolas',
  "'Apple Symbols'",
  "'Segoe UI Symbol'",
  "'Noto Sans Symbols 2'",
  "'Apple Color Emoji'",
  "'Segoe UI Emoji'",
  "'Noto Color Emoji'",
  'monospace',
].join(', ');
let loaded: Promise<unknown> | undefined;
let revision = 0;
export const fontRevision = (): number => revision;
export const loadFonts = (): Promise<unknown> =>
  (loaded ??= Promise.allSettled([
    document.fonts.load('400 16px Geist'),
    document.fonts.load('600 16px Geist'),
    document.fonts.load('700 16px Geist'),
    document.fonts.load('400 16px "Geist Mono"'),
    document.fonts.load('500 16px "Geist Mono"'),
    document.fonts.load('700 16px "Geist Mono"'),
    document.fonts.load('400 16px "Droid Office Terminal Symbols"', '\ue0b0'),
    document.fonts.load('700 16px "Droid Office Terminal Symbols"', '\ue0b0'),
  ]).then(() => void revision++));
