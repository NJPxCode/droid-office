import { OFFICE_SHELL_ID } from '../../../shared/office-shell';
import type { ServerMsg } from '../../../shared/protocol';
import { loadFonts, TERM_FONT } from '../../fonts';
import type { Net } from '../../net';
import { store } from '../../state';
import { createWebTerminal } from '../../term-engine/web-terminal';
import { isFocusReport, snapshotFocusReport, TerminalMirror } from '../../term-mirror';
import { onTermTheme, termTheme } from '../../term-theme';
import { guestTokenOn } from '../../token';
import { h, openModal, toast, type Modal } from '../dom';
import { onTermFontSize, setTermFontSize, stepTermFont, termFontSize } from '../term-font';
import { TerminalPaths } from '../terminal-path-links';
import { followTerminalPrefs, terminalOptions } from '../terminal-prefs';
import { followTerminalFit, openTerminalRenderer } from '../terminal-renderer';
import { attachTerminalDrops, openKittyPicture } from './drops';
import { createShellHeader } from './header';
import { createTerminalSizer } from './size';
import { addTerminalListener, clearCurrentTerminal, getCurrentTerminal, setCurrentTerminal, terminalEscCloses, terminalOnTop } from './state';
export function openOfficeShell(net: Net) {
  if (getCurrentTerminal()?.workerId === OFFICE_SHELL_ID) return;
  getCurrentTerminal()?.modal.close();
  const where = store.project?.name || 'this floor';
  let modalRef: Modal | undefined;
  let zoomBy: (dir: 1 | -1) => void = () => {};
  const header = createShellHeader({ where, onClose: () => modalRef?.close(), onZoomBy: (dir) => zoomBy(dir) });
  const host = h('div.term-host', { 'data-drop': 'Drop screenshots or files to put them in the shell' });
  const el = h('div.modal.full.term', { role: 'dialog', 'aria-label': 'Shell' }, header.element, host);
  const pathLinks = new TerminalPaths({ floor: () => store.floor ?? '', workerId: OFFICE_SHELL_ID });
  const { term, features } = createWebTerminal(
    { ...terminalOptions(), fontFamily: TERM_FONT, fontSize: termFontSize(), theme: termTheme(), scrollback: 5000, disableStdin: true },
    {
      onExpandImage: (img) =>
        openKittyPicture(
          img,
          'Shell',
          () => shellAlive,
          () => term.focus(),
          expanded,
        ),
    },
    pathLinks,
  );
  term.beginSnapshot();
  let shellAlive = true;
  let initialFocus = true;
  const opener = document.activeElement;
  const expanded = { modal: null as Modal | null };
  let opened = false;
  const sizer = createTerminalSizer({ term, canSend: () => mirror.ready && opened && net.up && !term.options.disableStdin, sendResize: (cols, rows) => net.send({ t: 'shell.resize', cols, rows }) });
  const mirror = new TerminalMirror(
    term,
    () => {
      const focusIn = snapshotFocusReport(document.hasFocus() && document.activeElement === term.textarea, term.modes.sendFocusMode);
      if (focusIn && !term.options.disableStdin) net.send({ t: 'shell.input', data: focusIn });
      void (requestFit(), term.scrollToBottom(), term.endSnapshot());
      if (initialFocus) {
        initialFocus = false;
        if (terminalOnTop() && (document.activeElement === opener || document.activeElement === document.body)) term.focus();
      }
    },
    () => net.send({ t: 'shell.attach' }),
    (ready) => (term.options.disableStdin = !ready || !net.up || guestTokenOn()),
    () => toast('Could not restore Boss Shell. Reopen it to try again.', 'error'),
    (cols, rows) => sizer.onGeometry(cols, rows),
  );
  const offPrefs = followTerminalPrefs(term);
  term.attachCustomKeyEventHandler((e) => {
    if (e.ctrlKey && e.key === ']') {
      if (e.type === 'keydown') modal.close();
      return false;
    }
    return e.key === 'Escape' && e.shiftKey ? false : !features.keyException(e, false) && !features.handleKey(e);
  });
  term.onData((data) => {
    if (term.options.disableStdin || !mirror.ready || !net.up) return;
    if (!isFocusReport(data) && sizer.needsClaimOnInput()) requestFit(true);
    net.send({ t: 'shell.input', data });
  });
  const offStatus = net.onStatus((up) => {
    if (!up) mirror.disconnect();
  });
  const unbind = () => void (offStatus(), offPrefs(), mirror.disconnect());
  const offMsg = addTerminalListener((msg: ServerMsg) => {
    if (!opened) return;
    if (msg.t === 'term.data' && msg.workerId === OFFICE_SHELL_ID) mirror.data(msg.data);
    else if (msg.t === 'term.geometry' && msg.workerId === OFFICE_SHELL_ID) mirror.geometry(msg.cols, msg.rows);
    else if (msg.t === 'term.snapshot' && msg.workerId === OFFICE_SHELL_ID) void (sizer.onSnapshot(msg.cols, msg.rows, msg.shared, false), mirror.snapshot(msg));
  });
  const { requestFit, setFontSize, requestedFontSize } = followTerminalFit(term, () => sizer.markBoxChanged(), sizer.sendSize);
  const modal = openModal(el, {
    backdropCloses: true,
    escCloses: terminalEscCloses(host),
    doing: '💻 in the shell',
    onClose: () => void void ((shellAlive = false), offMsg(), unbind(), offFont(), offTheme(), net.send({ t: 'shell.detach' }), term.dispose(), clearCurrentTerminal(modal)),
  });
  void ((modalRef = modal), setCurrentTerminal({ workerId: OFFICE_SHELL_ID, modal, find: () => {} }), header.paintZoom(termFontSize()));
  const offFont = onTermFontSize((px) => void (setFontSize(px), header.paintZoom(px)));
  const offTheme = onTermTheme(() => (term.options.theme = termTheme()));
  zoomBy = (dir) => void (setTermFontSize(stepTermFont(requestedFontSize() ?? termFontSize(), dir)), term.focus());
  attachTerminalDrops({
    el,
    backdrop: modal.backdrop,
    host,
    workerId: OFFICE_SHELL_ID,
    canStart: () => (opened ? 'ok' : 'skip'),
    canFinish: () => getCurrentTerminal()?.modal === modal,
    onPaste: (text) => void (term.paste(text), term.focus()),
  });
  void loadFonts()
    .then(async () => {
      if (getCurrentTerminal()?.modal !== modal) return;
      await openTerminalRenderer(term, host, () => shellAlive, !guestTokenOn());
      if (!shellAlive) return;
      void ((opened = true), net.send({ t: 'shell.attach' }));
    })
    .catch((error: unknown) => {
      if (shellAlive) void (toast(`Could not open shell: ${error}`, 'error'), modal.close());
    });
}
