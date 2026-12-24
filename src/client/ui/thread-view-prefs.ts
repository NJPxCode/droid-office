import { savedPrefs } from './saved-prefs';
export const THREAD_TEXT_SIZES = ['sm', 'md', 'lg', 'xl'] as const;
export const THREAD_FONTS = ['sans', 'serif', 'mono'] as const;
export const THREAD_SPACINGS = ['compact', 'default', 'relaxed'] as const;
export const THREAD_WIDTHS = ['narrow', 'default', 'wide', 'full'] as const;
export const THREAD_WORK = ['steps', 'fold'] as const;
export const THREAD_STEPS = ['statements', 'calls'] as const;
export const THREAD_TOOLS = ['folded', 'open'] as const;
export const THREAD_THINKING = ['hidden', 'folded', 'open'] as const;
export type ThreadViewPrefs = {
  showContext: boolean;
  textSize: (typeof THREAD_TEXT_SIZES)[number];
  font: (typeof THREAD_FONTS)[number];
  spacing: (typeof THREAD_SPACINGS)[number];
  width: (typeof THREAD_WIDTHS)[number];
  work: (typeof THREAD_WORK)[number];
  steps: (typeof THREAD_STEPS)[number];
  tools: (typeof THREAD_TOOLS)[number];
  thinking: (typeof THREAD_THINKING)[number];
};
export const THREAD_VIEW_DEFAULTS = Object.freeze<ThreadViewPrefs>({ showContext: false, textSize: 'md', font: 'sans', spacing: 'default', width: 'default', work: 'fold', steps: 'statements', tools: 'folded', thinking: 'folded' });
const OPTIONS = { showContext: [true, false], textSize: THREAD_TEXT_SIZES, font: THREAD_FONTS, spacing: THREAD_SPACINGS, width: THREAD_WIDTHS, work: THREAD_WORK, steps: THREAD_STEPS, tools: THREAD_TOOLS, thinking: THREAD_THINKING };
const prefs = savedPrefs('droid-office.thread-view', THREAD_VIEW_DEFAULTS, OPTIONS);
export const normalizeThreadViewPrefs = prefs.normalize;
export const isDefaultThreadViewPrefs = prefs.isDefault;
export const threadViewPrefs = prefs.get;
export const setThreadViewPrefs = prefs.set;
export const resetThreadViewPrefs = prefs.reset;
export const onThreadViewPrefs = prefs.on;
export const SHARED_THREAD_LEVELS = ['Compact', 'Balanced', 'Detailed'] as const;
export const sharedThreadView = savedPrefs<{ level: (typeof SHARED_THREAD_LEVELS)[number] }>('droid-office.shared-thread-view', { level: 'Balanced' }, { level: SHARED_THREAD_LEVELS });
const SCALE: Record<ThreadViewPrefs['textSize'], string> = { sm: '0.93', md: '1', lg: '1.14', xl: '1.29' };
const FONT: Record<ThreadViewPrefs['font'], string> = { sans: 'var(--font-sans)', serif: "ui-serif, Georgia, 'Times New Roman', serif", mono: 'var(--font-mono)' };
const GAP: Record<ThreadViewPrefs['spacing'], string> = { compact: 'var(--space-3)', default: 'var(--space-5)', relaxed: 'var(--space-7)' };
const LEADING: Record<ThreadViewPrefs['spacing'], string> = { compact: '1.55', default: '1.725', relaxed: '1.9' };
const MEASURE: Record<ThreadViewPrefs['width'], string> = { narrow: '640px', default: '768px', wide: '960px', full: '100vw' };
export const threadViewVars = (prefs: ThreadViewPrefs): Record<string, string> => ({
  '--wt-text-scale': SCALE[prefs.textSize],
  '--wt-prose-font': FONT[prefs.font],
  '--wt-entry-gap': GAP[prefs.spacing],
  '--wt-prose-leading': LEADING[prefs.spacing],
  '--wt-measure': `calc(${MEASURE[prefs.width]} + var(--wt-extra-width, 0px))`,
});
export const threadViewRowKey = (prefs: ThreadViewPrefs): string => `${prefs.work}:${prefs.steps}:${prefs.tools}:${prefs.thinking}`;
