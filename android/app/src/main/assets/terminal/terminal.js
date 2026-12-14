import { fitFont, fitGrid, fitScale, RowAccumulator, SGR, swipeInput, URXVT, UTF8 } from './input.js';
const [READABLE_PX, PAD] = [12.5, 8];
const post = (msg) => window.OfficeBridge?.post(JSON.stringify(msg));
const gridCoordinate = (offset, extent) => Math.max(1, Math.min(1 + Math.floor(offset), Math.ceil(extent)));
async function expandImage({ blob, width, height }) {
  if (Math.max(width, height) > 2048) {
    const r = 2048 / Math.max(width, height);
    const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(width * r)), height: Math.max(1, Math.round(height * r)) });
    const bmp = await createImageBitmap(blob, { resizeWidth: c.width, resizeHeight: c.height });
    try {
      void (c.getContext('2d').drawImage(bmp, 0, 0), (blob = await new Promise((done) => c.toBlob(done, 'image/png'))));
    } finally {
      bmp.close();
    }
  }
  if (!blob || blob.size > 12 * 1024 * 1024) return;
  const reader = new FileReader();
  void ((reader.onload = () => post({ t: 'image', width, height, data: reader.result.split(',')[1] })), reader.readAsDataURL(blob));
}
export async function start() {
  const [{ createAndroidTerminal, TERM_THEME, attachWtermClipboard, applyTerminalSnapshot, createWtermSearch, useNativeSearchControls }] = await Promise.all([
    import('./vendor/android-terminal.js'),
    Promise.allSettled([document.fonts.load(`400 ${READABLE_PX}px 'Geist Mono'`), document.fonts.load(`400 ${READABLE_PX}px 'Droid Office Terminal Symbols'`, '\ue0b0')]),
  ]);
  const host = document.querySelector('#term');
  const { term, expandAtClient } = createAndroidTerminal({ onExpandImage: expandImage });
  let [search, find, closingSearch, clipboardWritable, snapshotVersion, snapshotRejected, snapshotReady] = [undefined, undefined, false, false, 0, false, false];
  useNativeSearchControls(term);
  term.onOpen((native, signal) => {
    search = createWtermSearch(term, native, signal, {
      onChange: ({ query, activeIndex, count, searching, limited }) => find && query === find.query && post({ t: 'matches', active: activeIndex, count, searching, limited, request: find.request }),
      onClose: () => (!closingSearch && find && post({ t: 'searchClosed', request: find.request }), (find = undefined)),
    });
    const canWrite = () => clipboardWritable;
    const onWrite = (text) => post({ t: 'clipboardWrite', text });
    attachWtermClipboard(term, native, signal, canWrite, onWrite);
  });
  await term.open(host);
  const { core, native } = term;
  const root = native.element;
  Object.assign(term.textarea, { readOnly: true, tabIndex: -1, inputMode: 'none' });
  const cssNum = (k) => parseFloat(root.style.getPropertyValue(k));
  let [view, baseFont, baseW, baseH, lastFit, lastLayout, cellW, cellH] = ['desktop', READABLE_PX, cssNum('--term-cell-width'), cssNum('--term-row-height'), '', '', 0, 0];
  function layout(refreshBase = false) {
    const [availW, availH] = [innerWidth - PAD * 2, innerHeight - PAD * 2];
    if (!(baseW > 0 && availW > 0 && availH > 0)) return;
    const dim = `${availW},${availH},${term.cols},${term.rows},${view}`;
    if (dim === lastLayout && !refreshBase) return;
    lastLayout = dim;
    const restore = term.saveReader();
    if (refreshBase) void ((term.options.fontSize = baseFont), (baseW = cssNum('--term-cell-width')), (baseH = cssNum('--term-row-height')));
    fitFont(
      baseFont * fitScale(view, availW, availH, term.cols * baseW, term.rows * baseH, 24 / READABLE_PX),
      (font) => ((term.options.fontSize = font), (cellW = cssNum('--term-cell-width')), (cellH = cssNum('--term-row-height')), cellW * term.cols <= availW && cellH * term.rows <= availH),
    );
    void (Object.assign(host.style, { width: `${availW}px`, height: `${availH}px` }), (root.style.paddingBottom = `${Math.max(0, availH - term.rows * cellH)}px`), restore?.());
    const fit = fitGrid(availW, availH, baseW, baseH);
    const key = `${innerWidth},${innerHeight},${fit.cols},${fit.rows}`;
    if (key !== lastFit) post({ t: 'fit', ...fit, width: innerWidth, height: innerHeight });
    lastFit = key;
  }
  let [atBottom, hasMarks, checkMarks, prompts, lastFlags, touch, tap, lastScroll] = [true, false, false, false, -1, null, null, -Infinity];
  const updatePrompts = (alt) => {
    const a = hasMarks && !alt;
    if (a !== prompts) post({ t: 'prompts', available: a });
    prompts = a;
  };
  function modes() {
    const flags = core.kittyKeyboardFlags();
    if (lastFlags !== flags) post({ t: 'kitty', flags });
    lastFlags = flags;
    const alt = core.usingAltScreen();
    if (!alt && checkMarks) void ((checkMarks = false), (hasMarks ||= term.hasPromptMarks()));
    void (root.classList.toggle('program-swipe', alt || !!core.mouseTracking()), updatePrompts(alt));
  }
  const passive = { passive: true };
  root.addEventListener(
    'scroll',
    () => {
      lastScroll = performance.now();
      const at = root.scrollHeight - root.scrollTop - root.clientHeight < 1;
      if (at !== atBottom) post({ t: 'bottom', at });
      atBottom = at;
    },
    passive,
  );
  void (term.onWriteParsed(modes), term.onReset(() => ((hasMarks = false), (checkMarks = true))), modes(), (native.onShellIntegration = (st) => ((hasMarks = st.phase !== 'unknown'), updatePrompts(core.usingAltScreen()))));
  const acc = new RowAccumulator();
  root.addEventListener(
    'touchstart',
    (e) => {
      acc.reset();
      const p = e.touches[0];
      tap = e.touches.length === 1 && performance.now() - lastScroll > 80 ? { x: p.clientX, y: p.clientY, time: e.timeStamp } : null;
      touch = snapshotReady && e.touches.length === 1 && root.classList.contains('program-swipe') ? p : null;
    },
    passive,
  );
  root.addEventListener(
    'touchmove',
    (e) => {
      const p = e.touches[0];
      if (tap && (e.touches.length !== 1 || Math.hypot(p.clientX - tap.x, p.clientY - tap.y) > 8)) tap = null;
      if (!snapshotReady || !touch || e.touches.length !== 1) return void (touch = null);
      const count = acc.add(touch.clientY - p.clientY, cellH);
      touch = p;
      if (!count) return;
      const rect = root.getBoundingClientRect();
      const [px, py, enc] = [p.clientX - rect.left, p.clientY - rect.top, core.mouseEncoding()];
      const [col, row] = [gridCoordinate(px / cellW, term.cols), gridCoordinate(py / cellH, term.rows)];
      if (enc === 'x10' && core.mouseTracking() && (col > 95 || row > 95)) return;
      const pixel = enc === 'sgr-pixels';
      const state = { mouse: term.modes.mouseTrackingMode, appCursor: core.cursorKeysApp(), encoding: pixel || enc === 'sgr' ? SGR : enc === 'utf8' ? UTF8 : enc === 'urxvt' ? URXVT : 0 };
      post({ t: 'input', data: swipeInput(count, state, pixel ? gridCoordinate(px, term.cols * cellW) : col, pixel ? gridCoordinate(py, term.rows * cellH) : row) });
    },
    passive,
  );
  const nonPassive = { passive: false };
  for (const name of ['touchend', 'touchcancel'])
    root.addEventListener(
      name,
      (e) => {
        if (name === 'touchend' && tap && e.changedTouches.length === 1 && e.timeStamp - tap.time <= 350 && expandAtClient(tap.x, tap.y)) e.preventDefault();
        tap = touch = null;
      },
      nonPassive,
    );
  void (window.addEventListener('resize', () => layout()), term.onResize(() => layout()), document.addEventListener('visibilitychange', () => term.setRenderingPaused(document.hidden)));
  window.addEventListener('pagehide', () => term.dispose(), { once: true });
  const handlers = {
    search: (msg) => ((find = msg), search.open(), search.setQuery(msg.query)),
    searchClose: () => ((closingSearch = true), search.close(), (closingSearch = false)),
    match: (msg) => (msg.direction === 1 ? search.next() : search.previous()),
    prompt: (msg) => (term.cancelReaderRestore(), native.scrollToPrompt(msg.direction)),
    colors: (msg) => {
      const theme = { ...TERM_THEME, ...msg.theme };
      void ((term.options.theme = theme), document.documentElement.style.setProperty('--terminal-ground', theme.background));
    },
    config: (msg) => ((baseFont = READABLE_PX * (msg.fontScale > 0 ? msg.fontScale : 1)), (view = msg.view), layout(true)),
    view: (msg) => ((view = msg.view), layout()),
    snapshot: (msg) => {
      const [restore, version, release] = [term.saveReader(), ++snapshotVersion, term.holdSnapshot()];
      snapshotReady = false;
      try {
        applyTerminalSnapshot(term, msg, () => {
          if (version !== snapshotVersion) return;
          layout();
          if (!restore) term.scrollToBottom();
          void (term.endSnapshot(restore), (snapshotReady = true), post({ t: 'drawn' }));
        });
        snapshotRejected = false;
      } catch {
        void ((snapshotRejected = true), release(), post({ t: 'unavailable' }));
      }
    },
    data: (msg) => {
      if (snapshotRejected) return;
      clipboardWritable = msg.writable === true;
      try {
        term.write(msg.data);
      } finally {
        clipboardWritable = false;
      }
    },
    size: (msg) => !snapshotRejected && term.resize(msg.cols, msg.rows),
    bottom: () => term.scrollToBottom(),
  };
  void ((window.office = { receive: (msg) => handlers[msg.t]?.(msg) }), layout(), post({ t: 'ready' }));
}
