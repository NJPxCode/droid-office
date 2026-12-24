import { searchSettings, type SettingsPane, type SettingsCardTitle } from '../../../shared/settings-nav';
import { h } from '../dom';
import { readStorage, writeStorage } from '../kit';
import { icon } from '../icons';

type Entry = { page: SettingsPane; row: HTMLElement; label: string };
type Title = SettingsCardTitle;

// Keep a single live instance of each control. Filtering leaves drafts, listeners,
// dependent rows and the little model pickers attached to their original panes.
export function settingsCollection(office: boolean, open: (page: SettingsPane, row?: HTMLElement) => void, refresh: () => void) {
  const entries = new Map<Title, Entry>();
  const key = `droid-office.quick-settings.${office ? 'office' : 'companion'}`;
  const defaults: Title[] = [...(office ? (['Office sounds', 'Frame rate limit'] as const) : (['Text size', 'Work between replies'] as const)), 'Default worker', 'Worker limit', 'Auto-continue on usage limits', 'Remember models at desks'];
  const saved = readStorage<Title[]>(key, defaults);
  let pins = new Set(Array.isArray(saved) ? saved : defaults);
  const persist = () => {
    writeStorage(key, [...pins]);
    refresh();
  };
  function register(page: SettingsPane, label: string, body: HTMLElement) {
    for (const row of body.querySelectorAll<HTMLElement>('[data-setting]')) {
      const title = row.dataset.setting as Title;
      entries.set(title, { row, page, label });
      const star = h(
        'button.settings-pin',
        {
          type: 'button',
          'aria-label': `Pin ${title}`,
          onclick: () => {
            if (pins.has(title)) pins.delete(title);
            else pins.add(title);
            persist();
          },
        },
        icon('star', 15),
      );
      const jump = h('button.settings-hit', { type: 'button', 'aria-label': `Show ${title} in ${label}`, onclick: () => open(page, row) }, label, icon('chevron', 11));
      const name = row.querySelector<HTMLElement>(':scope > .group-label > b')!;
      const heading = h('div.settings-name');
      name.replaceWith(heading);
      heading.append(name, star, jump);
    }
  }
  const update = () => {
    for (const [title, { row }] of entries) {
      const pin = row.querySelector<HTMLButtonElement>('.settings-pin')!;
      pin.setAttribute('aria-pressed', String(pins.has(title)));
      pin.title = pins.has(title) ? 'Remove from Quick settings' : 'Add to Quick settings';
    }
  };
  function filter(query: string) {
    const hits = query ? searchSettings(query) : [...pins].map((title) => ({ title, pane: undefined }));
    const visible = new Map<HTMLElement, SettingsPane>();
    const unavailable = new Map<SettingsPane, string>();
    for (const hit of hits) {
      const entry = entries.get(hit.title);
      if (!entry) {
        if (hit.pane) unavailable.set(hit.pane, hit.title);
        continue;
      }
      const { page, row } = entry;
      if (row.closest('.settings-group.hidden')) {
        unavailable.set(page, entry.label);
        continue;
      }
      // A disabled parent must remain reachable, without enabling anything on the owner's behalf.
      const parent = row.closest('.group-nest')?.previousElementSibling;
      if (parent instanceof HTMLElement) visible.set(parent, page);
      if (hit.title === 'Restart paused workers when') {
        const auto = entries.get('Auto-continue on usage limits');
        if (auto) visible.set(auto.row, page);
      }
      if (hit.title === "This floor's Jira epic" && row.classList.contains('hidden')) {
        const jira = entries.get('Jira');
        if (jira) visible.set(jira.row, page);
      }
      visible.set(row, page);
    }
    let first: HTMLElement | undefined;
    let n = 0;
    for (const [row, page] of visible) {
      row.style.setProperty('--setting-order', String(n++));
      if (!row.closest('.group-nest.hidden, .group-row.hidden')) first ??= row;
      unavailable.delete(page);
    }
    for (const { row } of entries.values()) row.classList.toggle('matched', visible.has(row));
    return { first, pages: new Set(visible.values()), unavailable };
  }
  const reset = () => {
    pins = new Set(defaults);
    persist();
  };
  return { register, update, filter, reset, find: (title: Title) => entries.get(title) };
}
