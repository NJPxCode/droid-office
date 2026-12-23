import { ORCHESTRATOR_ID } from '../../shared/mission-control';
import type { WorkerInfo } from '../../shared/protocol';
import type { Net } from '../net';
import { store } from '../state';
import { activeTeammates } from '../team-thread';
import { guestTokenOn } from '../token';
import { ThreadHistory } from '../thread-history';
import { h } from './dom';
import { openFilePreviewModal } from './file-preview';
import type { LiveTool, LiveView } from './thread-live-view';
import type { WorkspacePathRef } from './thread-markdown';
import { onThreadViewPrefs, sharedThreadView, THREAD_VIEW_DEFAULTS, threadViewPrefs, threadViewRowKey, threadViewVars, type ThreadViewPrefs } from './thread-view-prefs';
import { mountThreadComposer } from './worker-thread/composer';
import { mountThreadOverlays } from './worker-thread/overlays';
import { createRowRenderer } from './worker-thread/row-renderer';
import { createThreadSync } from './worker-thread/sync';
import { mountTodoBar } from './worker-thread/todo-bar';
import { mountTranscript } from './worker-thread/transcript';
import { RECONCILE_INTERVAL_MS, type PendingRead, type ThreadContext, type ThreadOptions, type WorkerThread } from './worker-thread/types';
export type { ThreadOptions, WorkerThread };
export function mountWorkerThread(net: Net, opts: ThreadOptions): WorkerThread {
  let worker = opts.worker;
  const cloud = !!worker.cloud;
  const readOnly = !!opts.readOnly;
  const sharedLevel = () => (opts.sharedView ? sharedThreadView.get().level : undefined);
  const viewPrefs = (): ThreadViewPrefs => {
    const level = sharedLevel();
    return !level ? threadViewPrefs() : { ...THREAD_VIEW_DEFAULTS, work: level === 'Detailed' ? 'steps' : 'fold' };
  };
  const viewRowKey = () => sharedLevel() ?? threadViewRowKey(viewPrefs());
  const fallback = cloud ? 'open it in Factory' : opts.noTerminal ? '' : 'open Raw TTY';
  const orFallback = fallback ? `, or ${fallback}` : '';
  let connected = false;
  let active = false;
  let disposed = false;
  let received = false;
  let liveView: LiveView | undefined;
  const liveTools = new Map<string, LiveTool>();
  const floorDirs = new Map<string, string>();
  let error = '';
  let told = '';
  let pending: PendingRead | undefined;
  const history = new ThreadHistory();
  const resolveFloorDir = (): string | undefined => (!opts.floor ? undefined : (floorDirs.get(opts.floor) ?? store.floors.find((f) => f.id === opts.floor)?.dir));
  const canOpenFiles = (author: WorkerInfo): boolean => !readOnly && !author.cloud && (Boolean(opts.floor) || author.id === ORCHESTRATOR_ID);
  const onOpenPathFor = (author: WorkerInfo): ((ref: WorkspacePathRef) => void) | undefined =>
    canOpenFiles(author) ? (ref) => void openFilePreviewModal({ floor: opts.floor ?? '', workerId: author.id, workerName: author.name, ...ref }) : undefined;
  const ctx: ThreadContext = {
    opts,
    cloud,
    readOnly,
    orFallback,
    history,
    liveTools,
    activeTeam: [],
    worker: () => worker,
    connected: () => connected,
    active: () => active,
    disposed: () => disposed,
    received: () => received,
    error: () => error,
    setError: (next) => void (error = next),
    told: () => told,
    setTold: (next) => void (told = next),
    pending: () => pending,
    liveView: () => liveView,
    sharedLevel,
    viewPrefs,
    viewRowKey,
    resolveFloorDir,
    canOpenFiles,
    onOpenPathFor,
    introNow: () => (history.entries.length ? undefined : opts.intro?.()),
  };
  let element: HTMLElement;
  const todoBar = mountTodoBar({ worker: () => worker, entries: () => history.entries });
  const sync = createThreadSync({
    net,
    ctx,
    rootElement: () => element,
    floorDirs,
    transcript: () => transcript,
    composer: () => composer,
    overlays: () => overlays,
    setReceived: (next) => void (received = next),
    setPending: (next) => void (pending = next),
    setLiveView: (next) => void (liveView = next),
    updateControls: () => updateControls(),
  });
  const overlays = mountThreadOverlays({ ctx, onRetry: () => sync.read(undefined, 0), updateControls: () => updateControls() });
  let renderRowRef: ReturnType<typeof createRowRenderer>;
  const transcript = mountTranscript({
    ctx,
    rootElement: () => element,
    renderRow: (row, loaded, asking, renderOpts) => renderRowRef(row, loaded, asking, renderOpts),
    read: sync.read,
    onAfterEntries: () => todoBar.paint(),
    onBackToLatest: sync.onBackToLatest,
  });
  renderRowRef = createRowRenderer({
    ctx,
    expandedMessages: transcript.expandedMessages,
    userToggles: transcript.userToggles,
    expandedDiffs: transcript.expandedDiffs,
    onLayoutChange: () => transcript.updateLatest(),
    updateClamps: (within) => transcript.updateClamps(within),
    rewindConversation: (entryId) => overlays.rewindConversation(entryId),
  });
  const composer = mountThreadComposer({
    net,
    ctx,
    sidePanel: overlays.sidePanel,
    isSideOpen: () => overlays.isSideOpen(),
    closeSide: () => overlays.closeSide(),
    openLimits: () => overlays.openLimits(),
    openCopy: () => overlays.openCopy(),
    onSubmitted: () => void (transcript.follow(), sync.read(undefined, 0)),
    updateControls: () => updateControls(),
  });
  element = h(
    'section.worker-thread',
    { 'aria-label': `${worker.name} thread` },
    transcript.search.element,
    transcript.scroll,
    transcript.latestAnchor,
    overlays.feedbackBar,
    overlays.limitsBar,
    overlays.blockedNote,
    todoBar.element,
    composer.form,
  );
  const applyViewPrefs = () => {
    for (const [name, value] of Object.entries(threadViewVars(viewPrefs()))) element.style.setProperty(name, value);
  };
  void (applyViewPrefs(),
  element.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') void (event.preventDefault(), transcript.search.open());
  }));
  composer.attachQuote(element);
  const updateControls = () => {
    void (overlays.updateControls(), composer.updateControls(), transcript.updateControls(), element.classList.toggle('has-feedback', !!overlays.noticeText()), todoBar.paint(), composer.paintQueue());
    composer.paintSettings();
  };
  const off = net.onMessage(sync.receive);
  const refreshTeam = () => {
    const inScope = worker.id === ORCHESTRATOR_ID || opts.floor === store.floor;
    const owner = !opts.sharedView && !guestTokenOn();
    const rows = active && connected && !disposed && inScope && !cloud && opts.team ? activeTeammates(worker.id, store, owner) : [];
    if (
      rows.length === ctx.activeTeam.length &&
      rows.every(({ id, name, activity }, i) => {
        const current = ctx.activeTeam[i];
        return id === current.id && name === current.name && activity === current.activity;
      })
    )
      return;
    const stick = transcript.isSticking();
    ctx.activeTeam = rows;
    transcript.paintLive();
    if (stick) transcript.followSmooth();
  };
  const offWorkers = store.on('workers', refreshTeam);
  const offBuilding = store.on('building', () => {
    if (worker.id === ORCHESTRATOR_ID) refreshTeam();
  });
  const offFactory = store.on('factory', () => void (composer.paintSlash(), updateControls()));
  document.addEventListener('visibilitychange', sync.onVisibility);
  const offViewPrefs = (opts.sharedView ? sharedThreadView.on : onThreadViewPrefs)(() => {
    if (disposed) return;
    if (opts.sharedView) transcript.clearToggles();
    applyViewPrefs();
    if (received) transcript.paintEntries(false);
    transcript.paintLive();
  });
  return {
    element,
    entries: () => history.entries,
    update(next, online) {
      const reconnected = online && !connected;
      const workerChanged = next.id !== worker.id;
      const sessionChanged = next.sessionId !== worker.sessionId || next.createdAt !== worker.createdAt || workerChanged;
      if (sessionChanged) void (sync.onSessionChanged(worker, next), transcript.resetSession(), transcript.paintEntries(false));
      worker = next;
      if (workerChanged) composer.syncScope();
      connected = online;
      if (!online) sync.onDisconnected();
      if (reconnected || sessionChanged || !online) refreshTeam();
      void (sync.syncAttach(), sync.syncWatch());
      if (received) transcript.refreshWorker();
      updateControls();
      if (reconnected || sessionChanged) sync.read(undefined, 0);
      else sync.read(undefined, received && sync.hasPushed() ? RECONCILE_INTERVAL_MS : 1000);
    },
    dropZone: (zone, mark) => composer.dropZone(zone, mark),
    activate(on) {
      if (active === on) return;
      if (!on) transcript.onDeactivate();
      void ((active = on), (pending = undefined), sync.syncTimer(), sync.syncAttach(), sync.syncWatch());
      refreshTeam();
      if (on) void (transcript.onActivate(), sync.read(undefined, 0), composer.loadSlash());
      updateControls();
    },
    dispose() {
      if (disposed) return;
      void ((disposed = true), (active = false), sync.syncTimer(), sync.syncAttach(), sync.syncWatch(), composer.dispose(), transcript.dispose(), overlays.dispose());
      void (document.removeEventListener('visibilitychange', sync.onVisibility), off(), offFactory(), offViewPrefs(), offWorkers(), offBuilding());
    },
  };
}
