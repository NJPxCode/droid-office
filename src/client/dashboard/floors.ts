import { ROOF } from '../../shared/rooftop';
import { fitTabs } from '../../shared/floor-relevance';
import { buildingCounts, type BuildingWorkerRow } from '../dashboard-building';
import { buildTriageFloors, filterSwitcherFloors, nextUrgentTarget, rankTriageFloors, unackedDoneBuildingCount, type TriageFloor } from '../dashboard-triage';
import { repoWebUrl } from '../../shared/floors';
import { store, words } from '../state';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import type { DashboardConnection } from './connection';
type FloorNavigationOptions = {
  connection: DashboardConnection;
  nativeCompanion: boolean;
  goFloor(id: string): void;
  showFloorOrder(): Promise<void>;
  addFloor(): void;
  showLayouts(open: boolean): void;
  closeWorkerMenu(): void;
  toggleSide(): void;
  focusedWorker(): string | undefined;
  openAcross(id: string, floor: string): void;
  openHere(id: string, focus?: boolean): void;
};
export function createFloorNavigation({ connection, nativeCompanion, goFloor, showFloorOrder, addFloor, showLayouts, closeWorkerMenu, toggleSide, focusedWorker, openAcross, openHere }: FloorNavigationOptions) {
  const { live } = connection;
  const gitPill = h('a.dash-git-pill', { hidden: true, target: '_blank', rel: 'noopener noreferrer' });
  const pulseNeedsCount = h('span');
  const pulseNeedsBtn = h('button.dash-pulse-needs', { type: 'button', hidden: true, title: 'Jump to floor needing input', onclick: () => jumpToUrgent() }, h('span.dash-pulse-dot', { 'aria-hidden': 'true' }), pulseNeedsCount);
  const pulseCalm = h('span.dash-pulse-calm', {}, '● 0 blocked');
  const pulseWork = h('span.dash-pulse-work', { hidden: true });
  const pulseDone = h('span.dash-pulse-done', { hidden: true });
  const pulse = h('div.dash-pulse', { hidden: true }, pulseNeedsBtn, pulseCalm, pulseWork, pulseDone);
  const sideToggle = h('button.btn.icon.sm.ghost.dash-top-btn', { type: 'button', onclick: () => toggleSide() }, icon('panel', 14));
  const sideToggleBay = h('div.dash-side-toggle-bay', {}, sideToggle);
  const floors = h('nav.dash-floor-bays', { 'aria-label': 'Floors' });
  const quietLabel = h('span.dash-quiet-label');
  let quietOpen = false;
  let quietCursor = 0;
  let quietReturnFocus: HTMLElement | undefined;
  const quietTrigger = h(
    'button.dash-quiet-bay',
    { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'dash-quiet-pop', hidden: true, onclick: () => showQuiet(!quietOpen, quietOpen) },
    quietLabel,
    h('span.key.dash-quiet-key', { 'aria-hidden': 'true' }, '⌘K'),
    h('span.dash-quiet-caret', { 'aria-hidden': 'true' }, icon('chevron', 11)),
  );
  const floorTrackText = h('span');
  const floorTrack = h('div.dash-floor-track', {}, floorTrackText);
  const reorderFloors = h('button.dash-end-bay', { type: 'button', 'aria-label': 'Reorder floors', title: 'Reorder floors', onclick: () => void showFloorOrder() }, icon('grip', 13));
  const addFloorLabel = h('span.dash-floor-add-label', { hidden: true }, 'Add floor');
  const addFloorBtn = h('button.dash-end-bay.dash-floor-add', { type: 'button', 'aria-label': 'Add floor', title: 'Add floor', onclick: () => addFloor() }, icon('plus', 13), addFloorLabel);
  const quietInput = h('input.dash-quiet-input', { type: 'search', placeholder: 'Jump to another floor or search all…', 'aria-label': 'Search floors', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const quietSectionTitle = h('span');
  const quietList = h('div.dash-quiet-list', { role: 'listbox', 'aria-label': 'Switch floor' });
  const quietReorderBtn = h('button.dash-quiet-act', { type: 'button', onclick: () => void (showQuiet(false), void showFloorOrder()) }, icon('grip', 11), 'Reorder');
  const quietAddBtn = h('button.dash-quiet-act', { type: 'button', onclick: () => void (showQuiet(false), addFloor()) }, icon('plus', 11), 'Add floor');
  const quietPop = h(
    'div.dash-quiet-pop',
    { id: 'dash-quiet-pop', role: 'dialog', 'aria-label': 'Switch floor', hidden: true },
    h('div.dash-quiet-search', {}, icon('search', 13), quietInput, h('span.key', { 'aria-hidden': 'true' }, 'ESC')),
    h('div.dash-quiet-section', {}, quietSectionTitle, h('span', {}, 'Chord')),
    quietList,
    h('div.dash-quiet-foot', {}, h('span', {}, nativeCompanion ? '⌘ − / ⌘ + step adjacent floors' : '⇧ ⌘ 1–0 jump directly'), h('span.dash-quiet-actions', {}, quietReorderBtn, quietAddBtn)),
  );
  const lowerDeck = h('div.dash-top-lower', { hidden: true }, sideToggleBay, floors, quietTrigger, floorTrack, reorderFloors, addFloorBtn, quietPop);
  function positionQuietPop() {
    if (!quietOpen) return;
    const lowerRect = lowerDeck.getBoundingClientRect();
    const rawLeft = !quietTrigger.hidden ? quietTrigger.getBoundingClientRect().left - lowerRect.left : 12;
    const maxLeft = Math.max(0, lowerDeck.clientWidth - 360);
    quietPop.style.left = `${Math.round(Math.max(0, Math.min(rawLeft, maxLeft)))}px`;
  }
  function showQuiet(open: boolean, refocus = false) {
    if (open === quietOpen || (open && !connection.abilities.floorSwitch)) return;
    if (open) void (showLayouts(false), closeWorkerMenu(), (quietReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined), (quietInput.value = ''), (quietCursor = 0));
    void ((quietOpen = open), (quietPop.hidden = !open), quietTrigger.setAttribute('aria-expanded', String(open)), quietTrigger.classList.toggle('open', open));
    if (open) void (paintQuietPop(live()), positionQuietPop(), quietInput.focus({ preventScroll: true }));
    else if (refocus) {
      const target = !quietTrigger.hidden ? quietTrigger : quietReturnFocus;
      target?.focus({ preventScroll: true });
    }
  }
  quietPop.addEventListener('focusout', (e) => {
    if (e.relatedTarget instanceof Node && !quietPop.contains(e.relatedTarget) && !quietTrigger.contains(e.relatedTarget)) showQuiet(false);
  });
  quietInput.addEventListener('input', () => void ((quietCursor = 0), paintQuietPop(live())));
  quietPop.addEventListener('keydown', (e) => {
    if (!quietOpen) return;
    if (e.key === 'Escape') {
      void (e.preventDefault(), e.stopPropagation());
      if (quietInput.value) void ((quietInput.value = ''), (quietCursor = 0), paintQuietPop(live()));
      else showQuiet(false, true);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const rows = [...quietList.querySelectorAll<HTMLButtonElement>('.dash-quiet-row:not(:disabled)')];
    if (!rows.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      void (e.preventDefault(), (quietCursor = (quietCursor + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length));
      void (rows.forEach((row, i) => void (row.setAttribute('aria-selected', String(i === quietCursor)), row.classList.toggle('cursor', i === quietCursor))), rows[quietCursor]?.scrollIntoView({ block: 'nearest' }));
    } else if (e.key === 'Enter' && e.target === quietInput) void (e.preventDefault(), rows[quietCursor]?.click());
  });
  lowerDeck.addEventListener('keydown', (event) => {
    if (quietOpen && quietPop.contains(event.target as Node)) return;
    const buttons = [...lowerDeck.querySelectorAll<HTMLButtonElement>(':scope > nav > button:not(:disabled):not([hidden]), :scope > button:not(:disabled):not([hidden])')];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const targets: Record<string, number> = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: buttons.length - 1 };
    const next = targets[event.key];
    if (next === undefined) return;
    void (event.preventDefault(), event.stopPropagation(), buttons[(next + buttons.length) % buttons.length]?.focus());
  });
  let stripSize: { deck: number; fixed: number; reserved: number; more: number; tabs: Map<string, number> } | undefined;
  function measureFloorStrip() {
    const deck = Math.floor(lowerDeck.getBoundingClientRect().width);
    if (!deck) return undefined;
    const chips = [...floors.querySelectorAll<HTMLElement>('.dash-floor-chip')];
    const wasHidden = chips.map((c) => c.hidden);
    const moreHidden = quietTrigger.hidden;
    const moreLabel = quietLabel.textContent;
    for (const c of chips) c.hidden = false;
    void ((quietTrigger.hidden = false), (quietLabel.textContent = `+${Math.max(1, latestTriageItems.length - 1)} more`), floors.classList.remove('squeeze'));
    const width = (el: HTMLElement) => Math.ceil(el.getBoundingClientRect().width);
    const tabs = new Map<string, number>();
    let reserved = 0;
    for (const c of chips)
      if (c.dataset.floor) tabs.set(c.dataset.floor, width(c));
      else reserved += width(c);
    void ((stripSize = { deck, fixed: width(sideToggleBay) + width(reorderFloors) + width(addFloorBtn), reserved, more: width(quietTrigger), tabs }), chips.forEach((c, i) => void (c.hidden = wasHidden[i] ?? false)));
    return (quietTrigger.hidden = moreHidden), (quietLabel.textContent = moreLabel), stripSize;
  }
  function fitFloorStrip() {
    if (!connection.abilities.floorSwitch) {
      quietTrigger.hidden = true;
      return;
    }
    const size = stripSize ?? measureFloorStrip();
    if (!size) return;
    const chips = [...floors.querySelectorAll<HTMLButtonElement>('button.dash-floor-chip')];
    const available = size.deck - size.fixed - size.reserved;
    const current = store.floor && store.floor !== ROOF ? store.floor : null;
    const fit = fitTabs({ widths: chips.map((c) => ({ id: c.dataset.floor ?? '', width: size.tabs.get(c.dataset.floor ?? '') ?? 0 })), ranked: latestRanked, current, available, more: size.more });
    const shown = new Set(fit.shown);
    const focused = chips.find((c) => c === document.activeElement);
    for (const c of chips) c.hidden = !shown.has(c.dataset.floor ?? '');
    const alone = fit.shown.length === 1 ? (size.tabs.get(fit.shown[0] ?? '') ?? 0) + (fit.hidden.length ? size.more : 0) : 0;
    floors.classList.toggle('squeeze', alone > available);
    const byId = new Map(latestTriageItems.map((item) => [item.floor.id, item]));
    latestHidden = fit.hidden.flatMap((id) => byId.get(id) ?? []);
    const more = latestHidden.length;
    void ((quietTrigger.hidden = more === 0), (quietLabel.textContent = `+${more} more`), (quietTrigger.title = more ? `Show ${more} more ${more === 1 ? 'floor' : 'floors'} or search all (⌘ K)` : 'Search floors (⌘ K)'));
    if (focused?.hidden) quietTrigger.focus({ preventScroll: true });
    if (quietOpen) void (paintQuietPop(live()), positionQuietPop());
  }
  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => {
      const deck = Math.floor(lowerDeck.getBoundingClientRect().width);
      if (stripSize && deck) stripSize.deck = deck;
      else stripSize = undefined;
      fitFloorStrip();
    }).observe(lowerDeck);
  const remeasureFloorStrip = () => void ((stripSize = undefined), fitFloorStrip());
  document.fonts?.addEventListener('loadingdone', remeasureFloorStrip);
  setInterval(() => {
    if (document.hidden || !latestTriageItems.length) return;
    void ((latestRanked = rankTriageFloors(latestTriageItems, Date.now())), fitFloorStrip());
  }, 60_000);
  void (void document.fonts?.ready.then(remeasureFloorStrip),
  window.addEventListener('resize', () => {
    if (quietOpen) positionQuietPop();
  }));
  let floorListKey = '';
  let gitPillKey = '';
  let latestTriageItems: TriageFloor[] = [];
  let latestRanked: string[] = [];
  let latestHidden: TriageFloor[] = [];
  let latestBuildingRows: readonly BuildingWorkerRow[] = [];
  function jumpToUrgent() {
    if (!live()) return;
    const target = nextUrgentTarget(latestBuildingRows, latestTriageItems, store.floor, focusedWorker());
    if (!target) return;
    if (target.kind === 'worker')
      if (target.row.kind === 'desk' || target.row.navigationFloor) openAcross(target.row.worker.id, target.row.navigationFloor ?? target.row.floorId);
      else openHere(target.row.worker.id, true);
    else goFloor(target.floorId);
  }
  function quietRowStatus(item: TriageFloor): HTMLElement {
    if (item.needsInput > 0) return h('span.dash-quiet-stat.needs', {}, `${item.needsInput} needs you`);
    if (item.unackedDone > 0) return h('span.dash-quiet-stat.done', {}, `${item.unackedDone} done`);
    return item.busy > 0 ? h('span.dash-quiet-stat.work', {}, `${item.busy} working`) : h('span.dash-quiet-stat.idle', {}, item.totalWorkers ? item.idleState : 'empty');
  }
  function paintQuietPop(up: boolean) {
    if (!quietOpen) return;
    const query = quietInput.value;
    const filtered = filterSwitcherFloors(latestTriageItems, latestHidden, query);
    if (query.trim()) quietSectionTitle.textContent = `Matching floors (${filtered.length})`;
    else if (latestHidden.length > 0) quietSectionTitle.textContent = `More floors (${latestHidden.length} of ${latestTriageItems.length})`;
    else quietSectionTitle.textContent = `All floors (${latestTriageItems.length})`;
    void ((quietReorderBtn.disabled = !up || store.floors.length < 2), (quietAddBtn.disabled = !up));
    if (!filtered.length) {
      void ((quietCursor = 0), quietList.replaceChildren(h('div.dash-quiet-empty', {}, latestTriageItems.length ? 'No matching floors.' : 'No floors yet.')));
      return;
    }
    quietCursor = Math.max(0, Math.min(quietCursor, filtered.length - 1));
    quietList.replaceChildren(
      ...filtered.map((item, i) => {
        const badge = h('span.dash-quiet-badge', { 'aria-hidden': 'true' }, item.number);
        badge.style.setProperty('--trim', item.trim);
        const status = quietRowStatus(item);
        return h(
          'button.dash-quiet-row',
          { type: 'button', role: 'option', 'data-tel': 'floor.go', 'data-floor': item.floor.id, 'aria-selected': String(i === quietCursor), disabled: !up, onclick: () => void (showQuiet(false), goFloor(item.floor.id)) },
          badge,
          h('span.dash-quiet-main', {}, h('span.dash-quiet-repo', {}, item.floor.name), item.metaLabel ? h('span.dash-quiet-branch', {}, item.metaLabel) : null),
          h('span.dash-quiet-right', {}, status, item.chord ? h('span.key.dash-quiet-chord', { 'aria-hidden': 'true' }, item.chord.replace(/\s+/g, '')) : null),
        );
      }),
    );
    quietList.querySelectorAll<HTMLElement>('.dash-quiet-row')[quietCursor]?.classList.add('cursor');
  }
  function bayStats(item: TriageFloor): HTMLElement {
    const parts: HTMLElement[] = [];
    if (item.needsInput > 0) parts.push(h('span.dash-stat-needs', { 'aria-label': `${item.needsInput} needs you` }, `${item.needsInput}!`));
    if (item.unackedDone > 0) parts.push(h('span.dash-stat-done', { 'aria-label': `${item.unackedDone} done` }, `${item.unackedDone}✓`));
    if (item.busy > 0) parts.push(h('span.dash-stat-work', {}, `${item.busy}w`));
    else if (!item.needsInput && !item.unackedDone) parts.push(h('span.dash-stat-idle', {}, item.totalWorkers ? item.idleState : 'empty'));
    return h('span.dash-floor-stat', {}, ...parts);
  }
  function paintConsole(up: boolean, buildingRows: readonly BuildingWorkerRow[]) {
    latestBuildingRows = buildingRows;
    latestTriageItems = buildTriageFloors({ floors: store.floors, building: store.building, currentFloor: store.floor, workers: store.workers.values(), pulls: store.pulls.loading ? undefined : store.pulls.items });
    latestRanked = rankTriageFloors(latestTriageItems, Date.now());
    const activeItem = latestTriageItems.find((item) => item.floor.id === store.floor);
    const prWord = words().pr;
    const nextGitKey = store.floor === ROOF ? 'roof' : activeItem ? JSON.stringify([activeItem.floor.id, activeItem.floor.name, activeItem.floor.repo, activeItem.branch, activeItem.floor.plain, activeItem.openPrs, prWord]) : '';
    gitPill.hidden = !nextGitKey;
    if (nextGitKey !== gitPillKey) {
      gitPillKey = nextGitKey;
      const repo = store.floor !== ROOF && activeItem?.floor.repo;
      if (repo) gitPill.href = repoWebUrl(repo);
      else gitPill.removeAttribute('href');
      gitPill.ariaDisabled = repo ? null : 'true';
      if (store.floor === ROOF) void ((gitPill.title = 'Rooftop'), gitPill.replaceChildren(icon('branch', 11), h('b.dash-git-name', {}, 'Rooftop')));
      else if (activeItem) {
        const prText = activeItem.openPrs > 0 ? `· ${activeItem.openPrs} ${activeItem.openPrs === 1 ? prWord : `${prWord}s`}` : '';
        gitPill.title = [activeItem.floor.repo ?? activeItem.floor.name, activeItem.branch, activeItem.openPrs > 0 ? `${activeItem.openPrs} open ${prWord}` : ''].filter(Boolean).join(' · ');
        gitPill.replaceChildren(
          icon('branch', 11),
          h('b.dash-git-name', {}, activeItem.floor.name),
          ...(activeItem.branch ? [h('span.dash-git-branch', {}, `/${activeItem.branch}`)] : activeItem.floor.plain ? [h('span.dash-git-branch', {}, '· plain')] : []),
          ...(prText ? [h('span.dash-git-prs', {}, prText)] : []),
        );
      } else gitPill.replaceChildren();
    }
    const counts = buildingCounts(buildingRows);
    const unackedDone = unackedDoneBuildingCount(buildingRows);
    void ((pulse.hidden = false), (pulseNeedsBtn.hidden = counts.needs_input === 0), (pulseNeedsBtn.disabled = !up), (pulseNeedsCount.textContent = `${counts.needs_input} needs you`), (pulseCalm.hidden = counts.needs_input > 0));
    void ((pulseWork.hidden = counts.working === 0), (pulseWork.textContent = `${counts.working} working`), (pulseDone.hidden = unackedDone === 0), (pulseDone.textContent = `${unackedDone} done`));
    const key = JSON.stringify([
      store.floor === ROOF,
      latestTriageItems.map((item) => [item.floor.id, item.number, item.floor.name, item.floor.repo, item.branch, item.chord, item.triage, item.needsInput, item.unackedDone, item.busy, item.totalWorkers, item.idleState]),
    ]);
    const changedList = key !== floorListKey;
    let focused: string | undefined;
    if (changedList) {
      focused = document.activeElement instanceof HTMLElement && floors.contains(document.activeElement) ? document.activeElement.dataset.floor : undefined;
      floors.replaceChildren(
        ...(store.floor === ROOF ? [h('span.dash-floor-chip.on.dash-floor-roof', {}, 'Rooftop')] : []),
        ...latestTriageItems.map((item) => {
          let waitingSummary = '';
          if (item.needsInput > 0) waitingSummary = `${item.needsInput} needs you`;
          else if (item.unackedDone > 0) waitingSummary = `${item.unackedDone} done`;
          return h(
            'button.dash-floor-chip',
            {
              type: 'button',
              'data-tel': 'floor.go',
              'data-floor': item.floor.id,
              'data-triage': item.triage,
              title: [`F${item.number} ${item.floor.name}`, item.floor.repo ?? (item.floor.plain ? 'plain folder' : 'git'), item.branch ? `⎇ ${item.branch}` : '', waitingSummary, item.chord ? `(${item.chord})` : '']
                .filter(Boolean)
                .join(' · '),
              onclick: () => goFloor(item.floor.id),
            },
            h('span.dash-floor-number', { 'aria-hidden': 'true' }, item.number),
            h('span.dash-floor-name', {}, item.floor.name),
            bayStats(item),
          );
        }),
      );
      void ((floorListKey = key), (stripSize = undefined));
    }
    for (const button of floors.querySelectorAll<HTMLButtonElement>('button')) {
      void ((button.disabled = !up), button.classList.toggle('on', button.dataset.floor === store.floor));
      if (button.dataset.floor === store.floor) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    void ((quietTrigger.disabled = !up), (floorTrackText.textContent = store.floors.length ? '' : 'No floors yet — add a project or folder'), fitFloorStrip());
    if (focused) [...floors.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.dataset.floor === focused && !b.hidden)?.focus({ preventScroll: true });
  }
  function controls(up: boolean, showingWorkers: boolean) {
    const { authorized } = connection.status;
    const { abilities } = connection;
    const hasFloors = store.floors.length > 0;
    void ((addFloorBtn.disabled = !up), addFloorBtn.classList.toggle('with-label', !hasFloors), (addFloorLabel.hidden = hasFloors), (reorderFloors.disabled = !up || store.floors.length < 2));
    void ((addFloorBtn.hidden = reorderFloors.hidden = quietAddBtn.hidden = quietReorderBtn.hidden = !abilities.floorAdmin), (floors.hidden = floorTrack.hidden = !connection.abilities.floorSwitch));
    void ((sideToggle.disabled = !authorized), (sideToggle.hidden = !authorized || showingWorkers || !abilities.roster));
  }
  function closeOutside(target: Node) {
    if (quietOpen && !quietPop.contains(target) && !quietTrigger.contains(target)) showQuiet(false);
  }
  return {
    gitPill,
    pulse,
    lowerDeck,
    sideToggle,
    showQuiet,
    closeOutside,
    controls,
    paintConsole,
    get quietOpen() {
      return quietOpen;
    },
    rerank() {
      latestRanked = rankTriageFloors(latestTriageItems, Date.now());
    },
  };
}
