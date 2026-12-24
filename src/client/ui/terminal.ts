import type { ServerMsg } from '../../shared/protocol';
import { loadFonts, TERM_FONT } from '../fonts';
import type { Net } from '../net';
import { store } from '../state';
import type { TerminalFind } from '../term-engine/types';
import { createWebTerminal } from '../term-engine/web-terminal';
import { wantsCsiEnter } from '../term-keys';
import { isFocusReport, snapshotFocusReport, TerminalMirror } from '../term-mirror';
import { onTermTheme, termTheme } from '../term-theme';
import { h, modalOpen, openModal, toast, type Modal } from './dom';
import { onTermFontSize, setTermFontSize, stepTermFont, termFontSize } from './term-font';
import { TerminalPaths } from './terminal-path-links';
import { followTerminalPrefs, terminalOptions } from './terminal-prefs';
import { followTerminalFit, openTerminalRenderer } from './terminal-renderer';
import { attachTerminalDrops, openKittyPicture } from './terminal/drops';
import { createTeamStrip, createWorkerHeader } from './terminal/header';
import { openOfficeShell } from './terminal/shell';
import { createTerminalSizer } from './terminal/size';
import {
  addTerminalListener,
  clearCurrentTerminal,
  closeTerminal,
  getCurrentTerminal,
  onOpenTeammate,
  openTerminalFor,
  routeTerminalMessage,
  setCurrentTerminal,
  terminalEscCloses,
  terminalOnTop,
  type InlineTerminal,
  type InlineTerminalHandle,
} from './terminal/state';
import { createDeskThreadController } from './terminal/thread-view';
import { wireThreadWindow } from './terminal/thread-window';
import { onThreadViewPrefs, setThreadViewPrefs, THREAD_TEXT_SIZES, threadViewPrefs } from './thread-view-prefs';
export type { TerminalFind } from '../term-engine/types';
export type { InlineTerminal, InlineTerminalHandle };
export { closeTerminal, onOpenTeammate, openOfficeShell, openTerminalFor, routeTerminalMessage, terminalOnTop };
export function openTerminal(net: Net, workerId: string, onChanges?: () => void, find?: TerminalFind): void;
export function openTerminal(net: Net, workerId: string, onChanges: (() => void) | undefined, find: TerminalFind | undefined, inline: InlineTerminal): InlineTerminalHandle | undefined;
export function openTerminal(net: Net, workerId: string, onChanges?: () => void, find?: TerminalFind, inline?: InlineTerminal): InlineTerminalHandle | undefined {
  if (!inline) {
    const existing = getCurrentTerminal();
    if (existing?.workerId === workerId) {
      if (find) existing.find(find);
      return;
    }
    existing?.modal.close();
  }
  const info = store.worker(workerId);
  if (!info || info.remote) return;
  const canThread = !inline && info.kind === 'agent' && !info.cloud && !info.ssh;
  const readOnly = !!inline?.readOnly;
  const deskThread = createDeskThreadController(canThread, !!find);
  let modalRef: Modal | undefined;
  let zoomBy: (dir: 1 | -1) => void = () => {};
  const header = inline ? undefined : createWorkerHeader({ net, workerId, info, viewSwitch: deskThread.viewSwitch, onChanges, onClose: () => modalRef?.close(), onZoomBy: (dir) => zoomBy(dir) });
  const disconnected = h('p.note.warn.hidden', { role: 'status' }, 'Disconnected. Terminal input is disabled until a fresh snapshot arrives.');
  const host = h('div.term-host', readOnly ? {} : { 'data-drop': 'Drop screenshots or files to put them in the terminal' });
  host.dataset.workerId = workerId;
  const team = createTeamStrip(inline?.hideTeam);
  const el = h(
    inline ? 'div.modal.term.inline' : 'div.modal.full.term',
    inline ? { role: 'region', 'aria-label': `${info.name} terminal` } : { role: 'dialog', 'aria-label': `${info.name} terminal` },
    header?.element ?? null,
    team.element,
    disconnected,
    deskThread.threadHost,
    host,
  );
  const pathLinks = new TerminalPaths({ floor: () => store.floor ?? '', workerId, workerName: info.name, inert: readOnly });
  let findOpen = false;
  const { term, features } = createWebTerminal(
    { ...terminalOptions(), fontFamily: TERM_FONT, fontSize: termFontSize(), theme: termTheme(), disableStdin: true, scrollback: 5000 },
    {
      onExpandImage: (img) =>
        openKittyPicture(
          img,
          store.worker(workerId)?.name ?? info.name,
          () => alive,
          () => term.focus(),
          expanded,
        ),
    },
    pathLinks,
    { externalLauncher: inline?.externalFind, onOpenChange: (open) => void ((findOpen = open), inline?.onFindChange?.(open)) },
  );
  term.beginSnapshot();
  let opened = false;
  let alive = true;
  let focusFrom = inline?.focus === false ? undefined : document.activeElement;
  const expanded = { modal: null as Modal | null };
  const workspace = inline?.mount.closest('.dash-workspace');
  const sizer = createTerminalSizer({
    term,
    readOnly,
    ignoreSameGridGeometry: true,
    disconnected: () => !disconnected.classList.contains('hidden'),
    canSend: () => mirror.ready && opened && net.up,
    sendResize: (cols, rows) => net.send({ t: 'term.resize', workerId, cols, rows }),
  });
  let session = info.createdAt;
  const attach = () => net.workerView(workerId, term, true);
  const detach = () => net.workerView(workerId, term, null);
  const refresh = () => {
    const w = store.worker(workerId);
    if (!w) {
      if (!readOnly) modal.close();
      return;
    }
    // A restarted Orchestrator keeps its id but runs a new process the office no longer streams to this window.
    if (w.createdAt !== session) {
      session = w.createdAt;
      if (opened && !deskThread.isThreadView()) {
        mirror.disconnect();
        if (!inline || !document.hidden) attach();
      }
    }
    void (header?.refresh(w), team.paint(w), deskThread.update(w, net.up), deskThread.refreshQuestion(w));
  };
  const jumpTo = (hit: TerminalFind) => {
    const warning = features.find(hit);
    if (warning) toast(warning, 'warn');
  };
  let pendingFind = find;
  let restoreReader: ReturnType<typeof term.saveReader>;
  let captureRawReader = false;
  const mirror = new TerminalMirror(
    term,
    () => {
      const focusIn = snapshotFocusReport(document.hasFocus() && document.activeElement === term.textarea, term.modes.sendFocusMode);
      if (focusIn && !term.options.disableStdin) net.send({ t: 'term.input', workerId, data: focusIn });
      if (disconnected.classList.contains('hidden')) requestFit();
      // The cached measurement still includes the disconnect notices until ResizeObserver runs.
      else void (disconnected.classList.add('hidden'), requestSettledFit());
      if (pendingFind) restoreReader = undefined;
      const restore = restoreReader;
      if (!restore) term.scrollToBottom();
      void (term.endSnapshot(
        restore &&
          (() => {
            if (restore !== restoreReader) return;
            void ((restoreReader = undefined), restore());
          }),
      ),
      refresh());
      if (pendingFind) jumpTo(pendingFind);
      pendingFind = undefined;
      if (focusFrom !== undefined) {
        const opener = focusFrom;
        focusFrom = undefined;
        const active = inline ? !modalOpen() && inline.mount.closest('.dash-pane.focused') : terminalOnTop();
        if (active && !findOpen && (document.activeElement === opener || document.activeElement === document.body)) term.focus();
      }
    },
    attach,
    (ready) => (term.options.disableStdin = !ready || readOnly || !net.up),
    () => toast('Could not restore the terminal. Reopen it to try again.', 'error'),
    (cols, rows) => sizer.onGeometry(cols, rows),
  );
  const offPrefs = followTerminalPrefs(term);
  term.attachCustomKeyEventHandler((e) => {
    if (e.ctrlKey && e.key === ']' && (!inline || inline.onLeave)) {
      if (e.type === 'keydown')
        if (inline) inline.onLeave?.();
        else modal.close();
      return false;
    }
    return !inline && e.key === 'Escape' && e.shiftKey ? false : !features.keyException(e, csiEnter()) && !features.handleKey(e);
  });
  term.onData((data) => {
    // Removing a dismissed worker's pane can synchronously emit blur before the mirror disconnects.
    if (readOnly || !mirror.ready || !net.up || !store.worker(workerId)) return;
    if (!isFocusReport(data)) {
      restoreReader = undefined;
      if (sizer.needsClaimOnInput()) requestFit(true);
    }
    net.send({ t: 'term.input', workerId, data });
  });
  const unbind = () => void (offPrefs(), mirror.disconnect());
  const visibility = () => {
    if (!inline) return;
    if (!document.hidden || term.buffer.active.viewportY >= term.buffer.active.baseY) {
      const changed = mirror.setVisible(!document.hidden);
      if (document.hidden && changed) detach();
      else if (!document.hidden && !changed && !mirror.ready) attach();
    }
  };
  if (inline) document.addEventListener('visibilitychange', visibility);
  if (document.hidden) visibility();
  const offMsg = addTerminalListener((msg: ServerMsg) => {
    if (!opened || deskThread.isThreadView()) return;
    if (msg.t === 'term.data' && msg.workerId === workerId) mirror.data(msg.data);
    else if (msg.t === 'term.geometry' && msg.workerId === workerId) mirror.geometry(msg.cols, msg.rows);
    else if (msg.t === 'term.snapshot' && msg.workerId === workerId) {
      if (msg.additional && mirror.ready) return;
      if (captureRawReader || mirror.ready) void ((restoreReader = term.saveReader({ pending: restoreReader })), (captureRawReader = false));
      void (sizer.onSnapshot(msg.cols, msg.rows, msg.shared, true), mirror.snapshot(msg));
    }
  });
  const offWorkers = store.on('workers', refresh);
  const offMission = store.on('missionControl', refresh);
  const unsub = () => void (offWorkers(), offMission());
  const unsubCredits = store.on('factory', refresh);
  const { requestFit, requestSettledFit, setFontSize, requestedFontSize } = followTerminalFit(term, () => sizer.markBoxChanged(), sizer.sendSize, readOnly ? null : workspace);
  const paintZoom = () => header?.zoom(deskThread.isThreadView() ? threadViewPrefs().textSize : termFontSize());
  zoomBy = (dir) => {
    if (deskThread.isThreadView()) {
      const index = THREAD_TEXT_SIZES.indexOf(threadViewPrefs().textSize);
      return setThreadViewPrefs({ textSize: THREAD_TEXT_SIZES[index + dir] });
    }
    setTermFontSize(stepTermFont(requestedFontSize() ?? termFontSize(), dir));
    term.focus();
  };
  const offStatus = net.onStatus((up) => {
    void (header?.refresh(store.worker(workerId) ?? info), deskThread.update(store.worker(workerId) ?? info, up));
    if (up) return;
    if (mirror.ready) captureRawReader = true;
    void (mirror.disconnect(), disconnected.classList.remove('hidden'));
  });
  const onClose = () => {
    offThreadPrefs?.();
    void (document.removeEventListener('visibilitychange', visibility), deskThread.dispose(), offMsg(), unsub(), unsubCredits(), offStatus(), unbind(), offFont(), offTheme(), detach());
    void (term.dispose(), (alive = false), clearCurrentTerminal(modal));
  };
  let modal: Modal;
  if (inline) {
    let closed = false;
    void ((modal = {
      el,
      backdrop: inline.mount,
      close() {
        if (closed) return;
        void ((closed = true), el.remove(), onClose());
      },
    }),
    inline.mount.replaceChildren(el));
  } else modal = openModal(el, { backdropCloses: true, escCloses: terminalEscCloses(host), doing: `💻 in ${info.name}'s terminal`, onClose });
  modalRef = modal;
  const csiEnter = () => wantsCsiEnter(store.worker(workerId)?.kind);
  if (!inline)
    setCurrentTerminal({
      workerId,
      modal,
      find: (f) => {
        deskThread.showRawForFind();
        if (mirror.ready) jumpTo(f);
        else pendingFind = f;
      },
    });
  if (header?.maximize) wireThreadWindow(el, header.maximize);
  let opening = false;
  const openRaw = async () => {
    if (opening) return;
    opening = true;
    try {
      await loadFonts();
      if (!alive) return;
      await openTerminalRenderer(term, host, () => alive, !readOnly);
      if (!alive) return;
      void ((opened = true), sizer.setAdoptShared(store.worker(workerId)?.open === true));
      if (!deskThread.isThreadView() && (!inline || !document.hidden)) attach();
    } catch (error) {
      if (alive) void (toast(`Could not open terminal: ${error}`, 'error'), modal.close());
    }
  };
  deskThread.mount({
    net,
    workerId,
    info,
    host,
    onEnterThread: () => void ((focusFrom = undefined), term.setRenderingPaused(true), mirror.disconnect(), detach()),
    onEnterRaw: (focus) => {
      if (focus) focusFrom = document.activeElement;
      void (term.setRenderingPaused(false), mirror.disconnect(), (captureRawReader = true));
      if (opened) attach();
      else void openRaw();
    },
    onAfterSwitch: () => void (el.classList.toggle('thread-open', deskThread.isThreadView()), paintZoom(), refresh()),
  });
  if (!canThread) paintZoom();
  const offThreadPrefs = canThread ? onThreadViewPrefs(paintZoom) : undefined;
  const offFont = onTermFontSize((px) => void (setFontSize(px), paintZoom()));
  const offTheme = onTermTheme(() => (term.options.theme = termTheme()));
  attachTerminalDrops({
    el,
    backdrop: modal.backdrop,
    host,
    workerId,
    readOnly,
    canStart: () => (deskThread.isThreadView() ? 'skip' : mirror.ready && net.up ? 'ok' : 'disconnected'),
    canFinish: () => alive && mirror.ready && net.up,
    onPaste: (text) => void (term.paste(text), term.focus()),
  });
  refresh();
  if (!canThread) void openRaw();
  if (!inline) return;
  return {
    workerId,
    close: () => modal.close(),
    focus: () => {
      if (opened) term.focus();
      else focusFrom = document.activeElement;
    },
    toggleFind: () => features.toggleSearch(),
  };
}
