import type { Net } from '../net';
import { PROMPTS, PROMPT_GROUPS, PROMPT_IDS, fillPrompt, type PromptGroup, type PromptId, type PromptVars } from '../../shared/prompts';
import { h, openModal } from './dom';
import { orchestratorIcon } from './icons';
export const officePrompt = (id: PromptId, vars: PromptVars = {}): string => fillPrompt(PROMPTS[id].text, vars);
export function openPromptEditor(_net: Net, first: PromptId = PROMPT_IDS[0]) {
  let current = first;
  const list = h('nav.list.prompt-list', { 'aria-label': 'Prompts' });
  const items = new Map<PromptId, HTMLButtonElement>();
  const groups = new Map<PromptGroup, PromptId[]>();
  for (const id of PROMPT_IDS) groups.set(PROMPTS[id].group, [...(groups.get(PROMPTS[id].group) ?? []), id]);
  for (const [group, ids] of groups) {
    list.append(h('h4.eyebrow', {}, group === 'orchestrator' ? orchestratorIcon(12, { animated: false }) : null, PROMPT_GROUPS[group]));
    for (const id of ids) {
      const b = h('button.list-row.prompt-item', { type: 'button', onclick: () => pick(id) }, h('span.list-main', {}, h('span.list-title', {}, PROMPTS[id].label))) as HTMLButtonElement;
      void (items.set(id, b), list.append(b));
    }
  }
  const heading = h('h3');
  const used = h('p.field-hint.prompt-used');
  const ta = h('textarea.input.prompt-text', { spellcheck: 'false', 'aria-label': 'Prompt', readonly: true }) as HTMLTextAreaElement;
  const vars = h('div.prompt-vars');
  const close = h('button.btn.close', { 'aria-label': 'Close' }, '✕');
  const el = h(
    'div.modal.prompts',
    { role: 'dialog', 'aria-label': 'Prompts' },
    h('header', {}, h('div.titles', {}, h('h2', {}, 'Prompts'), h('p.sub', {}, 'What the office tells workers by itself. GitHub and GitLab floors fill in their own commands.')), close),
    h('div.split.prompts-body', {}, list, h('section.stack.tight.prompt-edit', {}, h('div.prompt-head', {}, heading), used, ta, vars)),
    h('footer', {}, h('span.grow', {}, 'These prompts are read-only.')),
  );
  const pick = (id: PromptId) => {
    current = id;
    const def = PROMPTS[id];
    void ((heading.textContent = def.label), (used.textContent = def.used), (ta.value = def.text), (ta.scrollTop = 0));
    const names = Object.entries(def.vars);
    vars.replaceChildren(
      ...(names.length
        ? [h('div.eyebrow.prompt-vars-head', {}, 'Placeholders'), h('div.chips', {}, ...names.map(([name, desc]) => h('span.chip.prompt-var', { title: desc }, h('code', {}, `{{${name}}}`), h('small', {}, desc))))]
        : [h('p.field-hint', {}, 'No placeholders: it’s sent just as it’s written.')]),
    );
    for (const [item, b] of items) void (b.classList.toggle('on', item === current), b.setAttribute('aria-current', String(item === current)));
  };
  const modal = openModal(el, { doing: '📝 reading the office’s prompts' });
  void (close.addEventListener('click', () => modal.close()), pick(current), setTimeout(() => items.get(current)?.focus(), 30));
}
