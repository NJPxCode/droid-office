import { MAX_REPOS, type FloorInfo } from '../../shared/protocol';
import { h, openModal } from './dom';
import type { hireHistory } from './hire-history';
import { btn, windowHeader } from './kit';
import type { PromptOptions } from './prompt';
import { icon } from './svg/dom';

export function hireRepos(floor: FloorInfo, options: PromptOptions['repoOptions'], worktree: HTMLInputElement) {
  const selected = new Set<string>();
  const add = btn('', show, 'sm', { 'aria-label': 'Additional repositories' });
  const label = h('span.hire-path', { title: floor.dir }, icon('folder'), h('span', {}, floor.name));
  const element = h('div.group-row.hire-repos', {}, label, options?.length ? add : null);
  function paint() {
    const names = options?.filter((r) => selected.has(r.id)).map((r) => r.name) ?? [];
    add.replaceChildren(icon('plus', 14), h('span', {}, names.length === 0 ? 'Add repositories' : names.length === 1 ? names[0] : `${names.length} repositories`));
    add.title = names.join(', ') || 'Add repositories on the same branch';
  }
  function show() {
    const search = h('input.input', { type: 'search', placeholder: 'Find a repository…', 'aria-label': 'Find a repository' });
    const clear = btn(
      'Clear all',
      () => {
        selected.clear();
        for (const { box } of choices) box.checked = false;
        update();
      },
      'ghost',
    );
    const done = btn('Done', () => modal.close(), 'primary');
    function update() {
      clear.disabled = !selected.size;
      for (const { box } of choices) box.disabled = !box.checked && selected.size >= MAX_REPOS;
      done.textContent = selected.size ? `Done · ${selected.size} selected` : 'Done';
      if (selected.size) worktree.checked = true;
      paint();
    }
    const choices = (options ?? []).map(({ name, id }) => {
      const box = h('input', { type: 'checkbox', checked: selected.has(id), value: id });
      box.addEventListener('change', () => {
        if (box.checked) selected.add(id);
        else selected.delete(id);
        update();
      });
      return { box, name, row: h('label.list-row', { title: name }, icon('folder'), h('span.list-main', {}, h('span.list-title', {}, name)), box) };
    });
    const empty = h('div.hire-note.hidden', {}, 'No matching repositories.');
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      for (const { name, row } of choices) row.classList.toggle('hidden', !name.toLowerCase().includes(query));
      empty.classList.toggle(
        'hidden',
        choices.some(({ row }) => !row.classList.contains('hidden')),
      );
    });
    const dialog = h(
      'div.modal.hire-repo-dialog',
      { role: 'dialog', 'aria-label': 'Additional repositories' },
      windowHeader('Additional repositories'),
      h('div.body.stack', {}, search, h('div.list.boxed', {}, ...choices.map((c) => c.row)), empty, h('p.field-hint', {}, `Choose up to ${MAX_REPOS} projects. Each gets a worktree on the same branch and its own pull request.`)),
      h('footer', {}, clear, h('span.grow'), done),
    );
    const modal = openModal(dialog, { size: 'sm', onClose: () => add.focus() });
    update();
    search.focus();
  }
  worktree.addEventListener('change', () => {
    if (!worktree.checked) selected.clear();
    paint();
  });
  paint();
  return { element, value: () => [...selected] };
}

export function workbench(opts: PromptOptions, history: ReturnType<typeof hireHistory>, composer: HTMLElement, settings: HTMLElement | null, warning: HTMLElement | null, failed: HTMLElement) {
  const header = windowHeader(opts.title.replace(/^✨ /, ''), opts.subtitle, history.modes);
  header.prepend(h('img.hire-glyph', { src: '/factory-glyph.svg', alt: '' }));
  const editor = h('div.hire-editor.stack', {}, warning, h('div.hire-task.row.between', {}, h('b', {}, 'First task'), opts.allowEmpty ? h('small', {}, 'Optional') : null), history.summary, composer, failed, history.recent);
  const sidebar = h('aside.hire-settings', {}, h('div.eyebrow', {}, icon('settings', 14), 'Worker settings'), settings);
  return { header, body: h('div.body.flush', {}, h('div.hire-columns', {}, editor, sidebar)) };
}
