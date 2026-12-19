import { SETTINGS_CARDS, SETTINGS_PANES, searchSettings, settingsPaneAfter, type SettingsPane } from '../../shared/settings-nav';
import type { Net } from '../net';
import { store } from '../state';
import { appearanceSettings } from './appearance-settings';
import { claimEscape, h, openModal } from './dom';
import { orchestratorIcon } from './icons';
import { connectionsRows } from './settings/connections';
import { card, desc, group, setting, type OfficeSettings, type SettingsOptions } from './settings/helpers';
import { officeDisplayRows, officeFloorsRows } from './settings/office-display';
import { phoneRows, sharingRows } from './settings/sharing-phone';
import { terminalRows, threadRows } from './settings/thread-terminal';
import { voiceRows } from './settings/voice';
import { modelsRows, orchestratorRows, subagentsRows, workersRows } from './settings/workers-models';
import { worktreePanel } from './worktree-setup';
export type { OfficeSettings, SettingsOptions, SettingsPane };
let lastPane: SettingsPane = 'office';
function viewPreferences(pane: 'you' | 'sound' | 'graphics' | 'appearance') {
  const companion = pane === 'appearance';
  const view = companion ? 'Office Companion' : '3D Office';
  const native = 'droidOfficeNative' in window || /Electron\//.test(navigator.userAgent);
  const label = SETTINGS_PANES.find((p) => p.id === pane)!.label;
  const link = !native && store.localOwner ? h('a.btn', { href: `${companion ? '/dashboard' : '/'}#settings=${pane}`, target: '_blank', rel: 'noopener' }, `Open ${view} ↗`) : null;
  const how = native ? `Choose Office → Switch to ${view}, then open Settings → ${label}.` : `Open Settings → ${label} in ${view} to preview and change these preferences.`;
  return [group(null, setting(`Edit in ${view}`, { desc: desc(how), control: link }))];
}
export function openSettings(net: Net, opts: SettingsOptions) {
  const { first, focusCard, hireForSetup, office } = opts;
  const display = office && officeDisplayRows(office);
  const appearance = office ? undefined : appearanceSettings();
  const threadPane = threadRows();
  const terminalPane = terminalRows(net);
  const workersPane = workersRows(net);
  const worktrees = worktreePanel(net, () => void (modal.close(), hireForSetup()));
  const modelsPane = modelsRows(net);
  const subagentsPane = subagentsRows(net);
  const orchestratorPane = orchestratorRows(net);
  const connectionsPane = connectionsRows(net);
  const voicePane = voiceRows();
  const officePane = officeFloorsRows(net);
  const panes: Record<SettingsPane, Node[]> = {
    you: display?.you ?? viewPreferences('you'),
    sound: display?.sound ?? viewPreferences('sound'),
    graphics: display?.graphics ?? viewPreferences('graphics'),
    appearance: appearance
      ? [
          group(null, card('Theme', appearance.theme)),
          group('Backdrop', card('Wallpaper', appearance.wallpaper), card('Glass', appearance.glass), card('Motion', appearance.motion)),
          group(null, card('Restore Appearance defaults', appearance.restore)),
        ]
      : viewPreferences('appearance'),
    thread: threadPane.groups,
    terminal: terminalPane.groups,
    workers: workersPane.groups,
    models: modelsPane.groups,
    subagents: subagentsPane.groups,
    orchestrator: orchestratorPane.groups,
    connections: connectionsPane.groups,
    voice: voicePane.groups,
    office: [group('Worktrees', card('Worktree setup', { below: [worktrees.element] })), ...officePane.groups],
    phone: store.localOwner ? phoneRows() : [h('p.note.info', {}, 'Pair devices and manage remote access in Settings on the computer running the office.')],
    sharing: sharingRows(net),
  };
  const searchInput = h('input.input.settings-search', { type: 'search', placeholder: 'Search settings…', 'aria-label': 'Search settings' }) as HTMLInputElement;
  const results = h('section.settings-pane.settings-results', { 'aria-label': 'Search results' });
  results.classList.add('hidden');
  const nav = h('nav.settings-nav', { role: 'tablist', 'aria-label': 'Settings' }, h('div.settings-search-wrap', {}, searchInput));
  const tabs = new Map<SettingsPane, HTMLButtonElement>();
  const bodies = new Map<SettingsPane, HTMLElement>();
  let navSection = '';
  for (const p of SETTINGS_PANES) {
    if (p.section !== navSection) void ((navSection = p.section), nav.append(h('div.settings-nav-section', { 'aria-hidden': 'true' }, p.section)));
    const tab = h(
      'button.settings-tab',
      { type: 'button', role: 'tab', id: `settings-tab-${p.id}`, 'aria-controls': `settings-pane-${p.id}`, onclick: () => show(p.id) },
      h('span.icon', { 'aria-hidden': 'true' }, p.id === 'orchestrator' ? orchestratorIcon(14, { animated: false }) : p.icon),
      h('span', {}, p.label),
    ) as HTMLButtonElement;
    void (tabs.set(p.id, tab), nav.append(tab));
    bodies.set(
      p.id,
      h(
        'section.settings-pane',
        { role: 'tabpanel', id: `settings-pane-${p.id}`, 'aria-labelledby': `settings-tab-${p.id}` },
        h(
          'div.settings-head',
          {},
          h('div.settings-head-row', {}, h('h3', {}, h('span.icon', { 'aria-hidden': 'true' }, p.id === 'orchestrator' ? orchestratorIcon(15, { animated: false }) : p.icon), p.label), h('span.pill', {}, p.scope)),
          h('p', {}, p.blurb),
        ),
        ...panes[p.id],
      ),
    );
  }
  const rowByTitle = new Map<string, { pane: SettingsPane; row: HTMLElement }>();
  {
    const known = new Set<string>(SETTINGS_CARDS.map((c) => c.title));
    for (const [pane, body] of bodies)
      for (const row of body.querySelectorAll<HTMLElement>('.group-row')) {
        const title = row.querySelector(':scope > .group-label > b')?.textContent ?? '';
        if (known.has(title) && !rowByTitle.has(title)) rowByTitle.set(title, { pane, row });
      }
  }
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  /** Moves focus into a card the caller sent the owner to fix, so the keyboard lands on it, not behind the modal. */
  const focusIn = (title: string) => {
    const row = rowByTitle.get(title)?.row;
    const card = row?.closest<HTMLElement>('.group') ?? row;
    card?.querySelector<HTMLElement>('input:not([type=hidden]):not(:disabled), button:not(:disabled), a[href]')?.focus({ preventScroll: true });
  };
  const flashRow = (title: string) => {
    const hit = rowByTitle.get(title);
    if (!hit) return;
    if (lastPane !== hit.pane) show(hit.pane);
    let row = hit.row;
    if (!row.getClientRects().length) {
      let parent = row.closest('.group-nest')?.previousElementSibling;
      while (parent && !parent.matches('.group-row')) parent = parent.previousElementSibling;
      row = parent instanceof HTMLElement && parent.getClientRects().length ? parent : (row.closest('.group')?.querySelector<HTMLElement>(':scope > .group-row') ?? row);
    }
    clearTimeout(flashTimer);
    for (const el of bodies.get(hit.pane)?.querySelectorAll('.group-row.flash') ?? []) el.classList.remove('flash');
    void (row.classList.add('flash'), row.scrollIntoView({ block: 'center' }), (flashTimer = setTimeout(() => row.classList.remove('flash'), 2000)));
  };
  const show = (id: SettingsPane) => {
    if (id === 'voice') void voicePane.load();
    void ((lastPane = id), (searchInput.value = ''), results.classList.add('hidden'));
    for (const [t, tab] of tabs) void (tab.classList.toggle('on', t === id), tab.setAttribute('aria-selected', String(t === id)), (tab.tabIndex = t === id ? 0 : -1));
    for (const [t, body] of bodies) body.classList.toggle('hidden', t !== id);
    const pane = bodies.get(id)!;
    void ((pane.scrollTop = 0), tabs.get(id)!.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  };
  const paintSearch = () => {
    const query = searchInput.value.trim();
    if (!query) return show(lastPane);
    const hits = searchSettings(query);
    const paneLabel = new Map(SETTINGS_PANES.map((p) => [p.id, p]));
    results.replaceChildren(
      h(
        'div.settings-head',
        {},
        h('h3', {}, 'Search results'),
        h('p', {}, hits.length ? `${hits.length} setting${hits.length === 1 ? ' matches' : 's match'} “${query}”. Pick one to jump to it.` : `No settings match “${query}”. Try a setting’s name, like “Jira”, “models” or “telemetry”.`),
      ),
      ...(hits.length
        ? [
            h(
              'div.list.boxed.settings-hit-list',
              {},
              ...hits.map((hit) => {
                const pane = paneLabel.get(hit.pane)!;
                return h(
                  'button.list-row.settings-hit',
                  { type: 'button', onclick: () => void (show(hit.pane), flashRow(hit.title)) },
                  h('span.icon', { 'aria-hidden': 'true' }, pane.id === 'orchestrator' ? orchestratorIcon(14, { animated: false }) : pane.icon),
                  h('span.list-main', {}, h('span.list-title', {}, hit.title), h('span.list-meta', {}, `${pane.section} · ${pane.label}`)),
                );
              }),
            ),
          ]
        : []),
    );
    for (const tab of tabs.values()) void (tab.classList.remove('on'), tab.setAttribute('aria-selected', 'false'));
    for (const body of bodies.values()) body.classList.add('hidden');
    void (results.classList.remove('hidden'), (results.scrollTop = 0));
  };
  searchInput.addEventListener('input', paintSearch);
  const offSearchEscape = claimEscape(searchInput, () => (!searchInput.value ? false : ((searchInput.value = ''), show(lastPane), true)));
  nav.addEventListener('keydown', (e) => {
    if (e.target === searchInput) return;
    const next = settingsPaneAfter(lastPane, e.key);
    if (!next) return;
    void (e.preventDefault(), show(next), tabs.get(next)!.focus());
  });
  const wide = window.matchMedia('(min-width: 721px)');
  const orient = () => nav.setAttribute('aria-orientation', wide.matches ? 'vertical' : 'horizontal');
  void (orient(), wide.addEventListener('change', orient));
  const close = h('button.btn.close', { 'aria-label': 'Close' }, '✕');
  const el = h('div.modal.xl.settings', { role: 'dialog', 'aria-label': 'Settings' }, h('header', {}, h('h2', {}, 'Settings'), close), h('div.split.settings-body', {}, nav, ...bodies.values(), results));
  const modal = openModal(el, {
    doing: '⚙️ in settings',
    onClose: () => {
      void (offSearchEscape(), clearTimeout(flashTimer), wide.removeEventListener('change', orient), display?.dispose(), appearance?.dispose(), threadPane.dispose(), terminalPane.dispose(), workersPane.dispose());
      void (modelsPane.dispose(), subagentsPane.dispose(), orchestratorPane.dispose(), connectionsPane.dispose(), voicePane.dispose(), officePane.dispose(), worktrees.dispose());
    },
  });
  void (show(first ?? lastPane), focusCard && requestAnimationFrame(() => (flashRow(focusCard), focusIn(focusCard))), close.addEventListener('click', () => modal.close()));
  display?.character.addEventListener('click', () => void (modal.close(), office?.onCharacter()));
}
