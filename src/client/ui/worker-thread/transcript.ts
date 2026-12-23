import { isBusy } from '../../../shared/status';
import type { ThreadRow } from '../../../shared/thread-presentation';
import type { ThreadEntry } from '../../../shared/worker-thread';
import { detailedThreadRows } from '../../thread-history';
import { cloudStarting, threadStarting } from '../../thread-startup';
import { applyHorizontalScrollCue, measureHorizontalScrollCue, type HorizontalScrollCueMeasurement } from '../code-highlight';
import { h } from '../dom';
import { icon } from '../icons';
import { setDisclosureOpen } from '../thread-diff-view';
import { revealReplyBlocks } from '../thread-markdown';
import { refreshMessageTimes } from '../thread-message-actions';
import { ThreadScrollMotion } from '../thread-scroll-motion';
import { mountThreadSearch } from '../thread-search';
import { mountLiveStream } from './live-stream';
import { tickTurnClocks, turnClock, turnClockKey } from './turn-fold';
import { EARLIER_SCROLL_PX, hasDelegateCard, rowContent, type ThreadContext, type ThreadRenderOptions } from './types';
export type TranscriptDeps = {
  ctx: ThreadContext;
  rootElement: () => HTMLElement;
  renderRow: (row: ThreadRow, loaded: ReadonlyMap<string, ThreadEntry>, asking: boolean, renderOpts?: ThreadRenderOptions) => HTMLElement;
  read: (before?: number, minIntervalMs?: number) => void;
  onAfterEntries: () => void;
  onBackToLatest: () => void;
};
export type TranscriptController = {
  scroll: HTMLElement;
  latestAnchor: HTMLElement;
  search: ReturnType<typeof mountThreadSearch>;
  expandedMessages: Set<string>;
  userToggles: Map<string, boolean>;
  expandedDiffs: Set<string>;
  updateClamps: (within?: HTMLElement) => void;
  updateLatest: () => void;
  follow: (quick?: boolean) => void;
  isSticking: () => boolean;
  followSmooth: () => void;
  paintEntries: (older: boolean, revealAfter?: number) => void;
  refreshWorker: () => void;
  paintLive: () => void;
  updateControls: () => void;
  clearRendered: () => void;
  resetSession: () => void;
  clearToggles: () => void;
  onDeactivate: () => void;
  onActivate: () => void;
  dispose: () => void;
};
export function mountTranscript(deps: TranscriptDeps): TranscriptController {
  const { ctx } = deps;
  const nodes = new Map<string, { key: string; node: HTMLElement; sourceIds: string[] }>();
  const expandedMessages = new Set<string>();
  const userToggles = new Map<string, boolean>();
  const expandedDiffs = new Set<string>();
  const rowJson = new WeakMap<object, string>();
  let paintedOnce = false;
  let emptyKey = '';
  const earlier = h('button.btn.sm.wt-earlier.hidden', { type: 'button', onclick: () => deps.read(ctx.history.entries[0]?.seq, 0) }, 'Load previous messages');
  const list = h('div.wt-list');
  const empty = h('div.wt-empty', { role: 'status' }, 'Reading the conversation…');
  const liveStream = mountLiveStream(ctx, userToggles);
  const streamNode = liveStream.element;
  const scroll = h('div.wt-scroll', { tabindex: 0, 'aria-label': 'Conversation history' }, earlier, list, streamNode, liveStream.team, empty, ctx.opts.question);
  const motion = new ThreadScrollMotion(scroll, () => void updateLatest());
  const search = mountThreadSearch(
    () => [list],
    (range) => {
      followingLayout = false;
      const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
      const reply = el?.closest<HTMLDetailsElement>('details[data-search-fold]');
      if (reply && !reply.open) {
        setDisclosureOpen(reply, true);
        if (reply.dataset.disclosure) userToggles.set(reply.dataset.disclosure, true);
      }
      void (el?.scrollIntoView({ block: 'center' }), updateLatest());
    },
  );
  const latest = h(
    'button.btn.icon.wt-latest.hidden',
    {
      type: 'button',
      'aria-label': 'Scroll to bottom',
      title: 'Scroll to bottom',
      onclick: () => {
        if (ctx.history.historical) deps.onBackToLatest();
        else follow(true);
      },
    },
    icon('arrowDown', 16),
  );
  const latestAnchor = h('div.wt-latest-anchor', {}, latest);
  const labelLatest = (label: string) => void (latest.setAttribute('aria-label', label), (latest.title = label));
  const tracksRows = 'oncontentvisibilityautostatechange' in list;
  const renderedRows = new WeakSet<Element>();
  const skipped = (el: Element) => {
    const row = el.closest('.wt-list > .wt-entry');
    return tracksRows && !!row && !renderedRows.has(row);
  };
  const updateClamps = (within: HTMLElement = deps.rootElement()) => {
    const clamps: [HTMLButtonElement, boolean][] = [];
    for (const text of within.querySelectorAll<HTMLElement>('.wt-user-content')) {
      const button = text.parentElement?.nextElementSibling?.querySelector<HTMLButtonElement>('.wt-message-more');
      if (button instanceof HTMLButtonElement && !skipped(text)) clamps.push([button, text.classList.contains('clamped') && text.scrollHeight <= text.clientHeight + 1]);
    }
    const scrollCues: HorizontalScrollCueMeasurement[] = [];
    for (const frame of within.querySelectorAll<HTMLElement>('.wt-code-scroll'))
      if (!skipped(frame)) {
        const measured = measureHorizontalScrollCue(frame);
        if (measured) scrollCues.push(measured);
      }
    for (const [button, hidden] of clamps) if (button.hidden !== hidden) button.hidden = hidden;
    for (const cue of scrollCues) applyHorizontalScrollCue(cue);
  };
  list.addEventListener(
    'contentvisibilityautostatechange',
    (event) => {
      const row = event.target;
      if (!(row instanceof HTMLElement) || !row.matches('.wt-entry')) return;
      if ('skipped' in event && event.skipped === true) renderedRows.delete(row);
      else void (renderedRows.add(row), updateClamps(row));
    },
    true,
  );
  const showingIntro = () => !empty.hidden && empty.classList.contains('wt-intro') && streamNode.hidden && liveStream.team.hidden && ctx.opts.question.hidden;
  let followingLayout = true;
  let viewportWidth = scroll.clientWidth;
  let viewportHeight = scroll.clientHeight;
  const resize = new ResizeObserver(() => {
    updateClamps();
    if (followingLayout && !inspecting && !ctx.history.historical && !showingIntro()) follow();
    void ((viewportWidth = scroll.clientWidth), (viewportHeight = scroll.clientHeight), updateLatest());
  });
  void (resize.observe(scroll), resize.observe(list), resize.observe(liveStream.team));
  let inspecting = false;
  let parked: { following: boolean; entry?: string; offset: number } | undefined;
  const atBottom = () => (parked ? parked.following : scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80);
  const readingSpot = (): NonNullable<typeof parked> => {
    if (followingLayout) return { following: true, offset: 0 };
    const top = scroll.getBoundingClientRect().top;
    for (const node of list.children) {
      const box = node.getBoundingClientRect();
      if (node instanceof HTMLElement && box.bottom > top) return { following: false, entry: node.dataset.entry, offset: box.top - top };
    }
    return { following: false, offset: 0 };
  };
  const holdRowHeights = () => {
    const rows = [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement);
    const heights = rows.map((row) => row.getBoundingClientRect().height);
    rows.forEach((row, index) => {
      if (heights[index]) row.style.setProperty('contain-intrinsic-block-size', `auto ${heights[index]}px`);
    });
  };
  const returnTo = (spot: NonNullable<typeof parked>) => {
    if (!spot.entry) return false;
    const top = scroll.getBoundingClientRect().top;
    for (const el of list.children) if (el instanceof HTMLElement && el.dataset.entry === spot.entry) return (scroll.scrollTop += el.getBoundingClientRect().top - top - spot.offset), true;
    return false;
  };
  const follow = (quick = false) => {
    void ((inspecting = false), (followingLayout = true));
    if (showingIntro()) return;
    if (quick) motion.quick();
    else motion.snap();
    latest.classList.add('hidden');
  };
  const updateLatest = () => {
    if (showingIntro()) {
      latest.classList.add('hidden');
      return;
    }
    const distance = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    void (latest.classList.toggle('hidden', !ctx.history.historical && distance <= 120), labelLatest(ctx.history.historical ? 'Back to the latest' : 'Scroll to bottom'));
  };
  let lastScrollTop = scroll.scrollTop;
  scroll.addEventListener('scroll', () => {
    const top = scroll.scrollTop;
    const delta = top - lastScrollTop;
    lastScrollTop = top;
    if (!showingIntro() && viewportWidth === scroll.clientWidth && viewportHeight === scroll.clientHeight) {
      const distance = scroll.scrollHeight - top - scroll.clientHeight;
      if ((delta < -1 && distance > 1) || distance > 80) followingLayout = false;
      else if (distance <= 16 && !inspecting) followingLayout = true;
    }
    updateLatest();
    if (!showingIntro() && top <= EARLIER_SCROLL_PX && ctx.history.hasMore && ctx.history.entries.length) deps.read(ctx.history.entries[0].seq, 0);
  });
  scroll.addEventListener('click', (event) => {
    const toolTrigger = event.target instanceof Element ? event.target.closest('.wt-tr-trigger, .wt-sg-trigger') : null;
    if (toolTrigger?.getAttribute('aria-expanded') === 'true') void ((inspecting = true), (followingLayout = false), updateLatest());
    const summary = event.target instanceof Element ? event.target.closest('summary') : null;
    const details = summary?.parentElement;
    if (details instanceof HTMLDetailsElement && !details.open)
      requestAnimationFrame(() => {
        if (details.open) details.scrollIntoView({ block: 'nearest' });
      });
  });
  scroll.addEventListener(
    'toggle',
    (event) => {
      if (!(event.target instanceof HTMLDetailsElement)) return;
      const details = event.target;
      const expected = details.dataset.expectedOpen;
      if (expected !== undefined && String(details.open) === expected) return;
      details.dataset.expectedOpen = String(details.open);
      const key = details.dataset.disclosure;
      if (key) userToggles.set(key, details.open);
      if (details.open) void ((inspecting = true), (followingLayout = false), updateLatest());
      updateClamps(details);
    },
    true,
  );
  const paintEmpty = () => {
    const worker = ctx.worker();
    const error = ctx.error();
    const received = ctx.received();
    const connected = ctx.connected();
    const starting = threadStarting(worker);
    const cloudWaiting = received && cloudStarting(worker, Date.now());
    const intro = ctx.introNow();
    const key = JSON.stringify([error, received, starting, cloudWaiting, connected, !!intro]);
    if (key === emptyKey) return;
    emptyKey = key;
    const enteringIntro = !!intro && !empty.classList.contains('wt-intro');
    empty.classList.toggle('wt-intro', !!intro);
    if (intro) empty.removeAttribute('role');
    else empty.setAttribute('role', 'status');
    empty.setAttribute('aria-busy', String(!intro && connected && !error && !received));
    if (intro) empty.replaceChildren(intro);
    else if (error) empty.textContent = `Conversation unavailable. Retry below${ctx.orFallback}.`;
    else if (!connected) empty.textContent = 'Waiting for the office to reconnect…';
    else if (!received)
      empty.replaceChildren(
        h('span.spinner.wt-loading-spinner', { 'aria-hidden': true }),
        h('b', {}, starting ? 'Starting worker…' : 'Reading the conversation…'),
        h('p', {}, starting ? 'Preparing the workspace and starting Droid. This can take a moment.' : 'Messages will appear here as soon as they’re ready.'),
      );
    else if (cloudWaiting)
      empty.replaceChildren(h('span.spinner.wt-loading-spinner', { 'aria-hidden': true }), h('b', {}, `Starting on ${worker.cloud?.computerName}…`), h('p', {}, 'Its messages appear here as Factory lists them, a few seconds behind.'));
    else empty.replaceChildren(h('span.wt-empty-mark', { 'aria-hidden': true }), h('b', {}, 'No messages yet. Start a conversation!'));
    if (enteringIntro) void (motion.cancel(), (inspecting = false), (followingLayout = true), (scroll.scrollTop = 0));
  };
  const roster = () => (ctx.opts.team?.() ?? []).map((w) => `${w.id}:${w.name}:${w.lead ?? ''}`).join(',');
  let lastWorkerPaint = '';
  const paintLive = () => void (liveStream.paint(), tickTurnClocks(list, ctx.liveView()?.skew ?? 0));
  const paintEntries = (older: boolean, revealAfter = Infinity, workerRefresh = false) => {
    const worker = ctx.worker();
    const rosterKey = roster();
    const viewKey = ctx.viewRowKey();
    const clock = turnClock(ctx);
    const workerPaint = JSON.stringify([worker.status, rosterKey, viewKey, clock.since]);
    // Pages, deltas and preference changes always paint. A dashboard tick only needs changed row inputs.
    if (workerRefresh && lastWorkerPaint === workerPaint) return paintLive();
    lastWorkerPaint = workerPaint;
    const stick = !ctx.received() || (!older && (showingIntro() || (!inspecting && atBottom())));
    const top = scroll.scrollTop;
    const height = scroll.scrollHeight;
    const want: HTMLElement[] = [];
    const changedNodes: HTMLElement[] = [];
    const replaced: HTMLElement[] = [];
    const keep = new Set<string>();
    const focused = document.activeElement;
    const focusedDisclosure = focused instanceof HTMLElement && focused.matches('summary') && list.contains(focused) ? focused.parentElement?.dataset.disclosure : undefined;
    const rows = ctx.sharedLevel() === 'Detailed' ? detailedThreadRows(ctx.history.rows, ctx.history.entries, isBusy(worker.status)) : ctx.history.rows;
    const lastRow = rows.at(-1);
    const loaded = new Map(ctx.history.entries.map((entry) => [entry.id, entry]));
    const asking = worker.status === 'needs_input';
    for (const [rowIndex, row] of rows.entries()) {
      const isLastRow = row === lastRow;
      const nextRow = rows[rowIndex + 1];
      const nextRole = nextRow && 'role' in nextRow ? nextRow.role : 'assistant';
      const turnEnd = row.kind === 'message' && row.role === 'assistant' && nextRole !== 'assistant';
      const streamFlag = (ctx.cloud || ctx.sharedLevel() === 'Compact') && isLastRow && row.kind === 'message' && row.role === 'assistant' && isBusy(worker.status);
      let rowSerialized = rowJson.get(row);
      if (rowSerialized === undefined) void ((rowSerialized = JSON.stringify(row)), rowJson.set(row, rowSerialized));
      const key = `${rowSerialized}|${row.kind === 'activity' && asking}|${streamFlag}|${turnEnd}|${hasDelegateCard(row) ? rosterKey : ''}|${JSON.stringify(rowContent(row, loaded))}|${viewKey}|${turnClockKey(row, clock)}`;
      let had = nodes.get(row.id);
      if (!had || had.key !== key) {
        const groupPositions = new Map(
          [...(had?.node.querySelectorAll<HTMLElement>('.wt-sg-scroll') ?? [])].map((content) => [content.closest<HTMLElement>('[data-disclosure]')?.dataset.disclosure, { top: content.scrollTop, touched: content.dataset.touched }]),
        );
        const positions = [...(had?.node.querySelectorAll<HTMLElement>('pre, .wt-horizontal-content') ?? [])].map((content) => [content.scrollTop, content.scrollLeft]);
        const node = deps.renderRow(row, loaded, asking, { isLastRow, turnEnd });
        for (const content of node.querySelectorAll<HTMLElement>('.wt-sg-scroll')) {
          const position = groupPositions.get(content.closest<HTMLElement>('[data-disclosure]')?.dataset.disclosure);
          if (position) {
            if (position.touched) content.dataset.touched = position.touched;
            if (position.touched || !content.closest('.wt-sg.is-live'))
              requestAnimationFrame(() => {
                if (content.isConnected) content.scrollTop = position.top;
              });
          }
        }
        if (!had && !ctx.cloud && row.kind === 'message' && row.role === 'assistant') {
          const body = isLastRow && row.from > revealAfter && followingLayout && !search.isOpen && node.querySelector<HTMLElement>(':scope > .wt-md');
          if (body) revealReplyBlocks(body, () => search.refresh());
        } else if (!had && paintedOnce && !older && !(row.kind === 'message' && row.role === 'user')) void (node.classList.add('wt-enter'), node.addEventListener('animationend', () => node.classList.remove('wt-enter'), { once: true }));
        [...node.querySelectorAll<HTMLElement>('pre, .wt-horizontal-content')].forEach((content, index) => void ((content.scrollTop = positions[index]?.[0] ?? 0), (content.scrollLeft = positions[index]?.[1] ?? 0)));
        if (had) replaced.push(had.node);
        void ((had = { key, node, sourceIds: row.kind === 'activity' ? row.sourceIds : [] }), nodes.set(row.id, had), changedNodes.push(node));
      }
      void (keep.add(row.id), want.push(had.node));
    }
    for (const node of replaced) node.remove();
    for (const [id, item] of nodes) if (!keep.has(id)) void (item.node.remove(), nodes.delete(id));
    for (const id of expandedMessages) if (!keep.has(id)) expandedMessages.delete(id);
    let at = list.firstElementChild;
    for (const node of want)
      if (node === at) at = at.nextElementSibling;
      else list.insertBefore(node, at);
    for (const node of changedNodes) updateClamps(node);
    if (focusedDisclosure && focused && !focused.isConnected)
      [...list.querySelectorAll<HTMLDetailsElement>('details[data-disclosure]')]
        .find((el) => el.dataset.disclosure === focusedDisclosure)
        ?.querySelector('summary')
        ?.focus({ preventScroll: true });
    void (earlier.classList.toggle('hidden', !ctx.history.hasMore), labelLatest(ctx.history.historical ? 'Back to the latest' : 'Scroll to bottom'), (empty.hidden = rows.length > 0), paintEmpty(), deps.onAfterEntries());
    if (showingIntro()) updateLatest();
    else if (stick)
      if (paintedOnce && !older && followingLayout) motion.follow();
      else follow();
    else if (older) scroll.scrollTop = top + scroll.scrollHeight - height;
    else updateLatest();
    if (ctx.history.historical) latest.classList.remove('hidden');
    void ((paintedOnce = true), liveStream.paint(), search.refresh(), refreshMessageTimes(deps.rootElement()));
  };
  return {
    scroll,
    latestAnchor,
    search,
    expandedMessages,
    userToggles,
    expandedDiffs,
    updateClamps,
    updateLatest,
    follow,
    isSticking: () => ctx.received() && !inspecting && atBottom(),
    followSmooth: () => motion.follow(),
    paintEntries,
    refreshWorker: () => paintEntries(false, Infinity, true),
    paintLive,
    updateControls: () => {
      const pending = ctx.pending();
      void ((earlier.disabled = !!pending || !ctx.connected()), (earlier.textContent = pending?.before !== undefined ? 'Loading previous messages…' : 'Load previous messages'));
      empty.classList.toggle('error', !!ctx.error() && !ctx.history.entries.length);
      if (!ctx.history.entries.length) paintEmpty();
    },
    clearRendered: () => void (nodes.clear(), list.replaceChildren()),
    resetSession: () => void void (nodes.clear(), liveStream.hide(), (paintedOnce = false), expandedMessages.clear(), userToggles.clear(), expandedDiffs.clear(), list.replaceChildren()),
    clearToggles: () => void userToggles.clear(),
    onDeactivate: () => {
      if (scroll.isConnected) void ((parked = readingSpot()), holdRowHeights());
    },
    onActivate: () => {
      const spot = parked;
      if (spot)
        void (returnTo(spot),
        requestAnimationFrame(() => {
          if (parked !== spot || !ctx.active()) return;
          parked = undefined;
          if (spot.following || !returnTo(spot)) follow();
          updateLatest();
        }));
    },
    dispose: () => void (motion.dispose(), search.dispose(), resize.disconnect()),
  };
}
