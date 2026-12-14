import { h } from './dom';
import { loadPromptHistory, recallPrompt, rememberPrompt, savePromptHistory } from '../prompt-recall';
export function promptExtras(ta: HTMLTextAreaElement, opts: { onRecall?: (text: string) => void } = {}): { element: HTMLElement; sent(text: string): void; dispose(): void } {
  let history = loadPromptHistory();
  let cursor = -1;
  let draft = ta.value;
  let typing = false;
  const setText = (text: string) => void void ((typing = true), (ta.value = text), ta.focus(), ta.setSelectionRange(text.length, text.length), opts.onRecall?.(text), (typing = false));
  ta.addEventListener('input', () => {
    if (typing) return;
    void ((cursor = -1), (draft = ta.value));
  });
  ta.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const before = ta.value.slice(0, ta.selectionStart);
    const after = ta.value.slice(ta.selectionStart);
    const browsing = cursor >= 0 && ta.selectionStart === ta.value.length;
    const onFirst = !before.includes('\n');
    const onLast = !after.includes('\n');
    if (!browsing) {
      if (e.key === 'ArrowUp' && !onFirst) return;
      if (e.key === 'ArrowDown' && (cursor < 0 || !onLast)) return;
    }
    if (cursor < 0) void ((history = loadPromptHistory()), (draft = ta.value));
    if (!history.length) return;
    e.preventDefault();
    const next = recallPrompt(history, cursor, e.key === 'ArrowUp' ? 'up' : 'down', draft);
    void ((cursor = next.index), setText(next.text));
  });
  const compose = h('div.prompt-compose', {}, h('div.prompt-field', {}, ta));
  return {
    element: compose,
    sent(text: string) {
      void ((history = rememberPrompt(history, text)), savePromptHistory(history), (cursor = -1), (draft = ''));
    },
    dispose() {},
  };
}
