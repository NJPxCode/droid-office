import { SETTINGS_PANES, type SettingsCardTitle, type SettingsPane } from '../../shared/settings-nav';
import type { Net } from '../net';
import { store } from '../state';
import { appearanceSettings } from './appearance-settings';
import { claimEscape, h, openModal } from './dom';
import { icon } from './icons';
import { confirmDialog } from './prompt';
import { preferenceWriter } from './settings/autosave';
import { settingsCollection } from './settings/collection';
import { settingsSections } from './settings/sections';
import { connectionsRows } from './settings/connections';
import { card, desc, group, setting, type OfficeSettings, type SettingsOptions } from './settings/helpers';
import { officeDisplayRows, officeFloorsRows } from './settings/office-display';
import { phoneRows, sharingRows } from './settings/sharing-phone';
import { terminalRows, threadRows } from './settings/thread-terminal';
import { voiceRows } from './settings/voice';
import { modelsRows, orchestratorRows, subagentsRows, workersRows } from './settings/workers-models';
import { worktreePanel } from './worktree-setup';
export type { OfficeSettings, SettingsOptions, SettingsPane };
let lastPane: SettingsPane = 'quick';
function viewPreferences(pane: 'you' | 'sound' | 'graphics' | 'appearance') {
  const companion = pane === 'appearance';
  const view = companion ? 'Office Companion' : '3D Office';
  const native = 'droidOfficeNative' in window || /Electron\//.test(navigator.userAgent);
  const label = SETTINGS_PANES.find((p) => p.id === pane)!.label;
  const link = !native && store.localOwner ? h('a.btn', { href: `${companion ? '/dashboard' : '/'}#settings=${pane}`, target: '_blank', rel: 'noopener' }, `Open ${view} ↗`) : null;
  const how = native ? `Choose Office → Switch to ${view}, then open Settings → Look & sound → ${label}.` : `Open Settings → Look & sound → ${label} in ${view} to preview and change these preferences.`;
  return [group(null, setting(`Edit in ${view}`, { desc: desc(how), control: link }))];
}
export function openSettings(net: Net, opts: SettingsOptions) {
  const { first, focusCard, hireForSetup, office } = opts;
  let saveState: 'saving' | 'saved' | 'error' | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  const save = preferenceWriter(net, report);
  function report(state: 'saving' | 'saved' | 'error') {
    if (!el.isConnected) return;
    saveState = state;
    clearTimeout(statusTimer);
    paintStatus();
    if (state === 'saved')
      statusTimer = setTimeout(() => {
        saveState = undefined;
        paintStatus();
      }, 2200);
  }
  const display = office && officeDisplayRows(office);
  const appearance = office ? undefined : appearanceSettings();
  const threadPane = threadRows();
  const terminalPane = terminalRows(net);
  const workersPane = workersRows(net, save);
  const worktrees = worktreePanel(net, () => dismiss(hireForSetup));
  const modelsPane = modelsRows(save, (title) => {
    const hit = collection.find(title);
    if (hit) show(hit.page, hit.row);
  });
  const subagentsPane = subagentsRows(save);
  const orchestratorPane = orchestratorRows(net, save);
  const connectionsPane = connectionsRows(net);
  const voicePane = voiceRows();
  const officePane = officeFloorsRows(net, save);
  const panes: Record<SettingsPane, Node[]> = {
    quick: [],
    guidance: workersPane.guidance,
    visibility: modelsPane.visibility,
    app: officePane.app,
    subscriptions: connectionsPane.subscriptions,
    services: connectionsPane.services,
    jira: connectionsPane.jira,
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
  const sections = settingsSections(!!office);
  const pages = sections.flatMap((section) => section.pages);
  const sectionFor = (id: SettingsPane) => sections.find((section) => section.pages.some((page) => page.id === id))!;
  const search = h('input.input.settings-search', { type: 'search', placeholder: 'Find a setting', 'aria-label': 'Search settings', autocomplete: 'off' });
  const find = h('div.settings-find', {}, icon('search'), search, h('kbd.key', {}, navigator.platform.includes('Mac') ? '⌘ F' : 'Ctrl F'));
  const nav = h('nav.settings-nav', { 'aria-label': 'Settings categories' });
  const tabs = h('div.settings-tabs', { role: 'tablist', 'aria-label': 'Settings pages' });
  const content = h('div.settings-content');
  const title = h('h3');
  let searching = false;
  const scope = h('span.settings-scope');
  const subtitle = h('p.settings-intro');
  const reset = h('button.btn.sm.ghost', { type: 'button', onclick: () => collection.reset() }, 'Reset pins');
  const pagesById = new Map<SettingsPane, HTMLElement>();
  const buttons = new Map<SettingsPane, HTMLButtonElement>();
  const positions = new Map<SettingsPane, number>();
  const notice = h('div.settings-empty');
  const collection = settingsCollection(!!office, show, () => {
    collection.update();
    if (lastPane === 'quick' && !search.value.trim()) render();
  });
  const rail = sections.map((section) => {
    if (section.group) nav.append(h('div.settings-nav-section', {}, section.group));
    let current = section.pages[0].id;
    const button = h('button.settings-destination', { type: 'button', onclick: () => show(current) }, icon(section.icon, 17), section.label);
    nav.append(button);
    for (const page of section.pages) {
      const id = page.id;
      const tab = h('button.settings-tab', { type: 'button', role: 'tab', id: `settings-tab-${id}`, 'aria-controls': `settings-pane-${id}`, onclick: () => show(id) }, page.title);
      tabs.append(tab);
      buttons.set(id, tab);
      const body = h('section.settings-pane', { id: `settings-pane-${id}`, 'aria-label': page.title }, ...panes[id]);
      pagesById.set(id, body);
      collection.register(id, id === 'models' ? section.label : page.title, body);
      content.append(body);
    }
    return (active: boolean) => {
      if (active) current = lastPane;
      button.setAttribute('aria-current', String(active));
      if (active) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
  });
  collection.update();
  const shortcuts = h('div.settings-shortcuts');
  for (const [page, glyph, label] of [
    ['visibility', 'cube', 'Choose models'],
    ['subscriptions', 'key', 'Manage plans'],
    ['office', 'branch', 'Set up worktrees'],
    ['phone', 'globe', 'Pair a device'],
  ] as const) {
    shortcuts.append(h('button', { type: 'button', onclick: () => show(page) }, icon(glyph, 17), label, icon('chevron', 13)));
  }
  content.prepend(shortcuts);
  content.append(notice);
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  let match: HTMLElement | undefined;
  let loadingVoice = false;
  function render() {
    const query = search.value.trim();
    searching = !!query;
    const quick = lastPane === 'quick' && !query;
    const filtered = quick || !!query;
    const section = sectionFor(lastPane);
    const page = pages.find((p) => p.id === lastPane)!;
    title.textContent = query ? 'Search results' : section.label;
    scope.textContent = filtered ? '' : (page.scope ?? 'Office-wide');
    subtitle.textContent = quick ? 'Star a setting to keep it here.' : '';
    reset.hidden = shortcuts.hidden = !quick;
    tabs.hidden = filtered || section.pages.length < 2;
    rail.forEach((paint, i) => paint(!query && sections[i] === section));
    const hits = filtered ? collection.filter(query) : undefined;
    match = hits?.first;
    content.classList.toggle('filtered', filtered);
    for (const [id, body] of pagesById) {
      const selected = !query && id === lastPane;
      const button = buttons.get(id)!;
      button.hidden = sectionFor(id) !== section;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      body.hidden = hits ? !hits.pages.has(id) : !selected;
      body.setAttribute('role', filtered ? 'group' : 'tabpanel');
    }
    notice.replaceChildren();
    if (hits) {
      for (const [id, label] of hits.unavailable) notice.append(h('button.btn', { type: 'button', onclick: () => show(id) }, `${label} · Open ${pages.find((p) => p.id === id)!.title}`, icon('arrow', 14)));
      if (!match && !hits.unavailable.size) notice.append(quick ? 'No pinned settings. Star a control in any section or reset your pins.' : 'No matching settings. Try “models”, “font” or “alerts”.');
    }
    notice.hidden = !notice.childNodes.length;
    const voiceVisible = !pagesById.get('voice')!.hidden;
    if (voiceVisible && !loadingVoice) void voicePane.load();
    loadingVoice = voiceVisible;
    if (!tabs.hidden) buttons.get(lastPane)!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function show(id: SettingsPane, target?: HTMLElement) {
    if (!search.value.trim()) positions.set(lastPane, content.scrollTop);
    search.value = '';
    lastPane = id;
    render();
    content.scrollTop = positions.get(id) ?? 0;
    if (!target) return;
    const parent = target.closest('.group-nest')?.previousElementSibling;
    const row = target.getClientRects().length ? target : parent instanceof HTMLElement ? parent : target.closest('.group')?.querySelector<HTMLElement>('.group-row');
    if (!row) return;
    const details = row.querySelector('details');
    if (details) details.open = true;
    content.querySelector('.flash')?.classList.remove('flash');
    clearTimeout(flashTimer);
    row.classList.add('flash');
    flashTimer = setTimeout(() => row.classList.remove('flash'), 1500);
    row.scrollIntoView({ block: row.offsetHeight > content.clientHeight ? 'start' : 'center' });
    focusControl(row);
  }
  function focusControl(row: HTMLElement) {
    const control = [...row.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], summary')].find((control) => !control.matches('.settings-pin, .settings-hit, :disabled') && control.getClientRects().length);
    control?.focus({ preventScroll: true });
  }
  search.addEventListener('input', () => {
    if (!searching) positions.set(lastPane, content.scrollTop);
    render();
    content.scrollTop = search.value.trim() ? 0 : (positions.get(lastPane) ?? 0);
  });
  search.addEventListener('keydown', (e) => {
    if (!match || (e.key !== 'Enter' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    focusControl(match);
  });
  const offSearchEscape = claimEscape(search, () => {
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.matches('[data-draft][aria-invalid]')) {
      document.activeElement.dispatchEvent(new Event('revert'));
      return true;
    }
    if (search.value) {
      show(lastPane);
      search.focus();
    } else dismiss();
    return true;
  });
  for (const list of [nav, tabs])
    list.addEventListener('keydown', (e) => {
      const items = [...list.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
      const index = items.indexOf(e.target as HTMLButtonElement);
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      const next = e.key === 'Home' ? items[0] : e.key === 'End' ? items.at(-1) : step ? items[(index + step + items.length) % items.length] : undefined;
      if (!next) return;
      e.preventDefault();
      next.click();
      next.focus();
    });
  const close = h('button.btn.close', { type: 'button', 'aria-label': 'Close', onclick: () => dismiss() }, icon('x', 17));
  const review = h('button.btn.sm.settings-review', { type: 'button', hidden: true, onclick: reviewDraft });
  const status = h('span.settings-status', { role: 'status' });
  const head = h('header', {}, h('div.settings-heading', {}, title, scope), status, review, close);
  const el = h(
    'div.modal.settings',
    { role: 'dialog', 'aria-label': 'Settings' },
    h('div.settings-sidebar', {}, h('h2', {}, icon('settings', 18), 'Settings'), find, nav),
    h('div.settings-main', {}, head, tabs, h('div.settings-quick-note', {}, subtitle, reset), content),
  );
  // Local view preferences update synchronously. Network writes report through the writer.
  content.addEventListener('change', (e) => {
    if (!(e.target instanceof HTMLElement) || saveState === 'saving') return;
    const pane = e.target.closest('.settings-pane')?.id;
    if (pane && ['settings-pane-you', 'settings-pane-sound', 'settings-pane-graphics', 'settings-pane-thread', 'settings-pane-terminal'].includes(pane) && !e.target.closest('[data-setting="Shell prompt integration"]')) report('saved');
  });
  const drafts = () => [...content.querySelectorAll<HTMLElement>('[data-draft]')];
  function reviewDraft() {
    const draft = drafts()[0];
    if (!draft) return;
    const row = draft.closest<HTMLElement>('[data-setting]')!;
    show(collection.find(row.dataset.setting as SettingsCardTitle)!.page, row);
    draft.scrollIntoView({ block: 'nearest' });
  }
  function paintStatus() {
    const count = drafts().length;
    review.hidden = !count;
    review.textContent = `${count} unsaved · Review`;
    const state = net.up ? saveState : 'error';
    status.dataset.state = state ?? 'idle';
    status.textContent = !net.up ? 'Office offline' : count ? '' : state === 'saving' ? 'Saving…' : state === 'error' ? 'Change failed' : state === 'saved' ? 'Saved' : 'Preferences autosave';
  }
  function dismiss(after?: () => void) {
    if (document.activeElement instanceof HTMLInputElement && el.contains(document.activeElement)) document.activeElement.blur();
    const finish = () => {
      modal.close();
      after?.();
    };
    if (!drafts().length) return finish();
    reviewDraft();
    confirmDialog('Discard unsaved edits?', 'Your unfinished edits will be lost. Preferences that already saved will stay in effect.', 'Discard edits', finish, 'cancel');
  }
  const observer = new MutationObserver(paintStatus);
  observer.observe(content, { subtree: true, attributes: true, attributeFilter: ['data-draft'] });
  const offStatus = net.onStatus(paintStatus);
  paintStatus();
  const modal = openModal(el, {
    doing: '⚙️ in settings',
    backdropCloses: false,
    escCloses: false,
    onClose: () => {
      void (observer.disconnect(), clearTimeout(statusTimer), offStatus(), offSearchEscape(), clearTimeout(flashTimer), display?.dispose(), appearance?.dispose(), threadPane.dispose(), terminalPane.dispose(), workersPane.dispose());
      void (modelsPane.dispose(), subagentsPane.dispose(), orchestratorPane.dispose(), connectionsPane.dispose(), voicePane.dispose(), officePane.dispose(), worktrees.dispose());
    },
  });
  modal.backdrop.addEventListener('mousedown', (e) => {
    if (e.target === modal.backdrop) {
      e.preventDefault();
      dismiss();
    }
  });
  el.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      search.select();
    }
  });
  const hit = focusCard && collection.find(focusCard);
  show(hit?.page ?? first ?? lastPane, hit?.row);
  if (!hit && window.innerWidth > 720) search.focus({ preventScroll: true });
  display?.character.addEventListener('click', () => dismiss(office?.onCharacter));
}
