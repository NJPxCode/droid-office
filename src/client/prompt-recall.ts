export const PROMPT_HISTORY_MAX = 50;
const HISTORY_KEY = 'droid-office.prompt-history';
const normPrompt = (text: string): string => text.replace(/\r\n?/g, '\n').trim();
export function rememberPrompt(history: readonly string[], text: string): string[] {
  const value = normPrompt(text);
  return !value ? history.slice() : [value, ...history.filter((p) => p !== value)].slice(0, PROMPT_HISTORY_MAX);
}
export type Recall = { index: number; text: string };
export function recallPrompt(history: readonly string[], index: number, dir: 'up' | 'down', draft: string): Recall {
  if (!history.length || (dir === 'down' && index <= 0)) return { index: -1, text: draft };
  const at = dir === 'up' ? Math.min(index + 1, history.length - 1) : index - 1;
  return { index: at, text: history[at] ?? draft };
}
export function loadPromptHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? 'null');
    return !Array.isArray(raw)
      ? []
      : raw
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map(normPrompt)
          .slice(0, PROMPT_HISTORY_MAX);
  } catch {
    return [];
  }
}
export function savePromptHistory(history: readonly string[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, PROMPT_HISTORY_MAX)));
  } catch {
    // storage blocked
  }
}
