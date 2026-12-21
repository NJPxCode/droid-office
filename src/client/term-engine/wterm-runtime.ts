import type { SearchState } from '@wterm/dom';
import { CTRL_ENTER } from '../../shared/csi-enter';
import type { OfficeGhosttyCore as GhosttyCore } from '../../shared/office-ghostty/index';
import { parseTerminalPathRefs } from '../../shared/path-links';
import { findLine } from '../../shared/search';
import { guestTokenOn } from '../token';
import type { KittyTerminalOptions } from '../term-kitty-overlay';
import { claimEscape, h, toast } from '../ui/dom';
import type { TerminalPaths } from '../ui/terminal-path-links';
import type { TerminalFind, WtermSearchOptions } from './types';
import type { WebTerminalFeatures } from './web-terminal';
import type { WTermAdapter, WTermFeature } from './wterm';
import { attachWtermClipboard } from './wterm-clipboard';
import { attachWtermGraphics } from './wterm-graphics';
import { type Point, retainedRows } from './wterm-links-lines';
import { createWtermSearch, hasNativeSearchControls, searchStarting } from './wterm-search-controls';
import { registerTerminalReader } from './wterm-search-read';
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const punct: Record<number, string> = { 186: ';:', 187: '=+', 188: ',<', 189: '-_', 190: '.>', 191: '/?', 192: '`~', 219: '[{', 220: '\\|', 221: ']}', 222: `'"` };
const optionBase = (e: KeyboardEvent) =>
  e.code === 'Space'
    ? ' '
    : e.keyCode >= 65 && e.keyCode <= 90
      ? String.fromCharCode(e.keyCode + (e.shiftKey ? 0 : 32))
      : e.keyCode >= 48 && e.keyCode <= 57
        ? (e.shiftKey ? ')!@#$%^&*(' : '0123456789')[e.keyCode - 48]
        : e.key === 'Dead' && /^Key[A-Z]$/.test(e.code)
          ? e.shiftKey
            ? e.code[3]
            : e.code[3].toLowerCase()
          : punct[e.keyCode]?.[Number(e.shiftKey)];
function deskKeyExceptions(adapter: WTermAdapter) {
  let tabArmed = false;
  let heldEsc: string | undefined;
  let selecting: Promise<boolean> | undefined;
  let composing = false;
  const [delivered, forwarded, pressed] = [new Set<string>(), new WeakSet<KeyboardEvent>(), new Map<string, string>()];
  const disarm = () => void (tabArmed = false);
  const clearSel = () => void ((selecting = undefined), adapter.native?.clearSelection());
  adapter.onOpen((native, signal) => {
    const ta = adapter.textarea!;
    let press: KeyboardEvent | undefined;
    ta.addEventListener('keydown', (e) => void (press = e), { capture: true, signal });
    const input = adapter.onData(() => {
      if (press?.currentTarget === ta && press.cancelBubble && adapter.core?.kittyKeyboardFlags()) delivered.add(press.code || press.key);
    });
    void (signal.addEventListener('abort', () => input.dispose(), { once: true }), ta.addEventListener('compositionstart', () => void (composing = true), { signal }));
    ta.addEventListener('compositionend', () => void (composing = false), { signal });
    for (const ph of ['compositionstart', 'input', 'paste', 'pointerdown']) native.element.addEventListener(ph, disarm, { capture: true, signal });
    ta.addEventListener('blur', () => void (disarm(), (heldEsc = undefined), (composing = false), delivered.clear(), pressed.clear()), { signal });
    ta.addEventListener(
      'paste',
      (e) => {
        const text = e.clipboardData?.getData('text/plain');
        if (!text?.includes('\n') || adapter.modes.bracketedPasteMode) return;
        void (e.preventDefault(), e.stopImmediatePropagation(), clearSel(), adapter.input(text.replace(/\r?\n/g, '\r')));
      },
      { capture: true, signal },
    );
  });
  return (e: KeyboardEvent, agent: boolean): boolean => {
    if (forwarded.has(e) || (e.type !== 'keydown' && e.type !== 'keyup') || e.target !== adapter.textarea) return false;
    const [down, keyId] = [e.type === 'keydown', e.code || e.key];
    if (!down) delivered.delete(keyId);
    const heldKey = !down || e.repeat ? pressed.get(e.code) : undefined;
    if (!down || !e.repeat) pressed.delete(e.code);
    if (heldEsc === keyId) {
      if (down && e.repeat) return true;
      heldEsc = undefined;
      if (!down) return true;
    }
    if (composing || e.isComposing || e.keyCode === 229) return false;
    const unmodified = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if (down && tabArmed && e.key !== 'Shift') {
      disarm();
      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.repeat) return e.stopPropagation(), false;
    }
    let key: string | undefined;
    if (down && e.key.toLowerCase() === 'a' && !e.altKey && ((e.metaKey && !e.ctrlKey && !e.shiftKey) || (e.ctrlKey && e.shiftKey && !e.metaKey && !e.getModifierState('AltGraph'))) && !delivered.has(keyId) && adapter.native) {
      if (!selecting) {
        const scan = (selecting = adapter.native.selectAll());
        const done = () => void (selecting === scan && (selecting = undefined));
        void scan.then(done, done);
      }
      return true;
    }
    if (e.key === 'Escape' && unmodified) {
      if (down && !e.repeat && adapter.native) {
        const [root, sel] = [adapter.native.element, adapter.native.element.ownerDocument.getSelection()];
        if (selecting || adapter.native.getSelectionText() !== null || (sel && !sel.isCollapsed && root.contains(sel.anchorNode) && root.contains(sel.focusNode))) return clearSel(), (heldEsc = keyId), (tabArmed = true), true;
      }
      if (!adapter.core?.kittyKeyboardFlags()) return down && adapter.input('\x1b'), true;
      key = 'Unidentified';
    }
    if (down && e.key === 'Enter' && !e.altKey && !e.metaKey && !adapter.core?.kittyKeyboardFlags()) {
      if (agent && e.ctrlKey && !e.shiftKey) return adapter.input(CTRL_ENTER), true;
      if (!agent && e.shiftKey && !e.ctrlKey && !adapter.core?.modifyOtherKeys()) return adapter.input('\r'), true;
    }
    if (isMac && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      let ch = e.key.toLowerCase();
      if (/^\p{L}$/u.test(ch) && !/^[a-z]$/.test(ch)) {
        if (/^Key[CV]$/.test(e.code)) ch = e.code[3].toLowerCase();
        else if (e.keyCode >= 65 && e.keyCode <= 90) ch = String.fromCharCode(e.keyCode + 32);
        key = ch;
      }
      if (ch === 'c' && down) clearSel();
    }
    if (isMac && e.altKey && !e.metaKey && !e.ctrlKey && !e.getModifierState('AltGraph') && (e.key === 'Dead' || [...e.key].length === 1)) {
      if (adapter.options.macOptionIsMeta === false) return down && e.stopPropagation(), false;
      key = optionBase(e);
    }
    key = heldKey ?? key;
    if (down && !e.repeat && e.code && key) pressed.set(e.code, key);
    if (!key || key === e.key) return false;
    const normalized = new KeyboardEvent(e.type, e);
    Object.defineProperties(normalized, { key: { value: key }, code: { value: key === 'Unidentified' && e.key === 'Escape' ? 'Escape' : e.code || e.key }, getModifierState: { value: e.getModifierState.bind(e) } });
    return forwarded.add(normalized), adapter.textarea?.dispatchEvent(normalized), true;
  };
}
function attachWtermScroll(adapter: WTermAdapter) {
  let handleKey = (_e: KeyboardEvent) => false;
  adapter.onOpen(({ element: el }, signal) => {
    const core = adapter.core!;
    adapter.scrollToBottom();
    const height = () => parseFloat(el.style.getPropertyValue('--term-row-height'));
    handleKey = (e) => {
      if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'PageUp' && e.key !== 'PageDown') || core.usingAltScreen()) return false;
      e.preventDefault();
      if (e.type === 'keydown') void (adapter.cancelReaderRestore(), (el.scrollTop += (e.key === 'PageUp' ? -1 : 1) * Math.max(height(), el.clientHeight - height())));
      return true;
    };
    let [partialRow, reportTravel, reportTracking, remainder] = [0, 0, 0, 0];
    let [reportAlt, horizontalReport] = [false, false];
    let lastTop: number | undefined;
    const pixels = (e: WheelEvent, d = e.deltaY) => d * (e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientHeight : e.deltaMode === WheelEvent.DOM_DELTA_LINE ? height() : 1);
    const historyWheel = (e: WheelEvent) => {
      const speed = (adapter.options.scrollSensitivity ?? 1) * (e.altKey ? 5 : 1);
      if (speed === 1 || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.ctrlKey || e.shiftKey || e.metaKey) return void (remainder = 0);
      e.preventDefault();
      const target = el.scrollTop + pixels(e) * speed + (lastTop === el.scrollTop ? remainder : 0);
      void ((el.scrollTop = target), (lastTop = el.scrollTop), (remainder = target > 0 && target < el.scrollHeight - el.clientHeight ? target - lastTop : 0));
    };
    el.addEventListener(
      'wheel',
      (e) => {
        const tracking = core.mouseTracking();
        if (!tracking) return void (reportTravel = 0);
        const max = el.scrollHeight - el.clientHeight;
        if (adapter.options.disableStdin || (!core.usingAltScreen() && !e.shiftKey && !adapter.isAtTail(max))) return (reportTravel = 0), e.stopImmediatePropagation(), core.usingAltScreen() ? e.preventDefault() : historyWheel(e);
        if ((e.shiftKey && max > 0) || core.mouseEncoding() === 'sgr') return void (core.mouseEncoding() === 'sgr' && (reportTravel = 0));
        const first = el.querySelector('.term-row:not(.term-scrollback-row)')?.getBoundingClientRect();
        const [row, width] = [height(), parseFloat(el.style.getPropertyValue('--term-cell-width')) * adapter.cols];
        if (!first || e.clientX < first.left || e.clientX >= first.left + width || e.clientY < first.top || e.clientY >= first.top + row * adapter.rows) return;
        const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
        if (horizontal !== horizontalReport) reportTravel = 0;
        void (([horizontalReport, reportAlt, reportTracking] = [horizontal, core.usingAltScreen(), tracking]), (reportTravel += pixels(e, horizontal ? e.deltaX : e.deltaY)));
        if (Math.abs(reportTravel) >= row) return void (reportTravel %= row);
        void (e.preventDefault(), e.stopImmediatePropagation());
      },
      { capture: true, passive: false, signal },
    );
    el.addEventListener(
      'wheel',
      (e) => {
        if (e.defaultPrevented) return;
        if (!core.usingAltScreen()) return historyWheel(e);
        if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        e.preventDefault();
        if (core.mouseTracking() || adapter.options.disableStdin || e.shiftKey) return;
        partialRow += pixels(e) / height();
        const rows = Math.trunc(partialRow);
        partialRow -= rows;
        if (rows) adapter.input(`\x1b${core.cursorKeysApp() ? 'O' : '['}${rows < 0 ? 'A' : 'B'}`.repeat(Math.min(Math.abs(rows), adapter.rows)));
      },
      { passive: false, signal },
    );
    adapter.onNativeParsed(() => {
      if (reportTravel && (reportAlt !== core.usingAltScreen() || reportTracking !== core.mouseTracking())) reportTravel = 0;
      if (partialRow && (!core.usingAltScreen() || core.mouseTracking())) partialRow = 0;
    });
    adapter.onReset(() => void (partialRow = remainder = reportTravel = 0));
  });
  return { handleKey: (e: KeyboardEvent) => handleKey(e) };
}
function attachWtermPrompts(adapter: WTermAdapter) {
  adapter.onOpen((native, signal) => {
    const [root, host] = [native.element, native.element.parentElement!];
    const keyTarget = adapter.textarea?.disabled ? host : adapter.textarea;
    const label = h('span', { role: 'status' });
    const jump = (dir: -1 | 1) => {
      void (root.dispatchEvent(new Event(searchStarting)), adapter.cancelReaderRestore(false));
      const moved = native.scrollToPrompt(dir);
      if (moved) adapter.cancelReaderRestore();
      return moved;
    };
    const arrow = (dir: -1 | 1) => {
      const name = dir === -1 ? 'Previous prompt' : 'Next prompt';
      const el = h('button', { type: 'button', 'aria-label': name, title: `${name} (Ctrl+Shift+${dir === -1 ? '[' : ']'})` }, dir === -1 ? '↑' : '↓');
      if (keyTarget === host) el.tabIndex = -1;
      el.addEventListener('mousedown', (e) => e.preventDefault(), { signal });
      return el.addEventListener('click', (e) => void (e.detail > 0 && keyTarget !== document.activeElement && keyTarget?.focus({ preventScroll: true }), jump(dir)), { signal }), el;
    };
    const chip = h('div.wterm-prompt-chip', { hidden: true }, label, arrow(-1), arrow(1));
    const overlay = h('div.wterm-shell-tools', {}, chip);
    root.prepend(overlay);
    for (const t of ['mousedown', 'mouseup', 'mousemove', 'click', 'wheel']) overlay.addEventListener(t, (e) => e.stopPropagation(), { signal });
    const held = new Set<string>();
    host.addEventListener('focusout', () => held.clear(), { signal });
    for (const type of ['keydown', 'keypress', 'keyup'] as const)
      host.addEventListener(
        type,
        (e) => {
          if (e.target instanceof Node && overlay.contains(e.target)) return e.stopPropagation();
          if (e.target !== keyTarget && !(keyTarget === host && e.target === root)) return;
          const dir = e.code === 'BracketLeft' ? -1 : e.code === 'BracketRight' ? 1 : 0;
          if (!dir) return;
          if (e.type === 'keydown') {
            if (chip.hidden || e.isComposing || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
            void (held.add(e.code), jump(dir));
          } else {
            if (!held.has(e.code)) return;
            if (e.type === 'keyup') held.delete(e.code);
          }
          void (e.preventDefault(), e.stopPropagation());
        },
        { capture: true, signal },
      );
    let [marked, checkMarks] = [false, false];
    const updateVis = () => {
      const alt = !!adapter.core?.usingAltScreen();
      if (!alt && checkMarks) {
        checkMarks = false;
        if (!marked && adapter.hasPromptMarks()) void ((marked = true), (label.textContent = 'Prompts'), (chip.dataset.state = 'ready'));
      }
      if (chip.hidden !== (!marked || alt)) chip.hidden = !marked || alt;
    };
    const [parsed, resetting] = [adapter.onWriteParsed(updateVis), adapter.onReset(() => void ((marked = false), (checkMarks = true)))];
    native.onShellIntegration = ({ phase, exitCode }) =>
      void ((marked = phase !== 'unknown'),
      updateVis(),
      (label.textContent = phase === 'running' ? 'Running' : exitCode !== null ? `Exit ${exitCode}` : phase === 'complete' ? 'Finished' : 'Prompt'),
      (chip.dataset.state = phase === 'running' ? 'running' : exitCode ? 'error' : 'ready'));
    attachWtermClipboard(adapter, native, signal, () => !adapter.options.disableStdin && !guestTokenOn());
    signal.addEventListener('abort', () => void (parsed.dispose(), resetting.dispose(), (native.onShellIntegration = null), overlay.remove()), { once: true });
  });
}
type Target = { kind: 'osc8' | 'web' | 'path'; text: string; label: string; range: { start: Point; end: Point } };
type XY = Pick<MouseEvent, 'clientX' | 'clientY'>;
const missingLine = 'That line has scrolled out of the terminal since';
const webRe = /(?:https?|HTTPS?):\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/g;
const modified = (e: MouseEvent | KeyboardEvent) => e.ctrlKey || e.metaKey;
const sameTarget = (a: Target, b: Target | undefined) => a.kind === b?.kind && a.label === b.label && a.text === b.text;
function targetAt(core: GhosttyCore, at: Point): Target | undefined {
  const [rows, y] = [retainedRows(core), at.y - 1];
  let x = at.x - 1;
  if (x < 0 || x >= rows.cols || y < 0 || y >= rows.length || core.mouseTracking()) return;
  if (x > 0 && rows.cell(y, x).width === 0) x--;
  const line = rows.logical(y, true);
  if (!line) return;
  const index = line.cells.findIndex((p) => p.x === x + 1 && p.y === at.y);
  if (index < 0) return;
  const make = (kind: Target['kind'], text: string, start: number, end: number): Target => {
    const last = line.cells[end - 1];
    return { kind, text, label: line.text.slice(start, end), range: { start: line.cells[start], end: { x: last.x + (rows.cell(last.y - 1, last.x - 1).width === 2 ? 1 : 0), y: last.y } } };
  };
  const cell = rows.cell(y, x);
  if (cell.linkUri) {
    const match = (i: number) => {
      const p = line.cells[i];
      const c = p && rows.cell(p.y - 1, p.x - 1);
      return !!c && c.linkUri === cell.linkUri && c.linkKey === cell.linkKey;
    };
    let [start, end] = [index, index + 1];
    while (match(start - 1)) start--;
    while (match(end)) end++;
    return make('osc8', cell.linkUri, start, end);
  }
  for (const m of line.text.matchAll(webRe)) {
    const end = m.index + m[0].length;
    const url = index >= m.index && index < end ? URL.parse(m[0]) : null;
    if (url && m[0].toLowerCase().startsWith(`${url.protocol}//${url.username ? `${url.username}${url.password ? `:${url.password}` : ''}@` : ''}${url.host}`.toLowerCase())) return make('web', m[0], m.index, end);
  }
  for (const m of parseTerminalPathRefs(line.text)) if (index >= m.start && index < m.end) return make('path', m.raw, m.start, m.end);
}
function attachWtermLinks(adapter: WTermAdapter, paths?: TerminalPaths) {
  let find: (hit: TerminalFind) => string | undefined = () => missingLine;
  adapter.onOpen((native, signal) => {
    const [root, grid, core] = [native.element, native.element.querySelector<HTMLElement>('.term-grid')!, adapter.core!];
    let clearFind: (() => void) | undefined;
    void (root.addEventListener(searchStarting, () => clearFind?.(), { signal }), adapter.onReset(() => clearFind?.()), signal.addEventListener('abort', () => clearFind?.(), { once: true }));
    find = ({ needle, fromEnd }) => {
      const rows = retainedRows(core);
      const row = findLine(rows, needle, fromEnd);
      if (row === undefined) return missingLine;
      clearFind?.();
      const marker = core.trackPosition({ row, col: 0 });
      if (!marker) return missingLine;
      void (adapter.cancelReaderRestore(), root.dispatchEvent(new Event(searchStarting)));
      // The highlight lives on DOM rows, which a GPU frame would cover with stale text, so hold DOM text until it clears.
      const host = native as unknown as { renderer?: { gpuWanted?: boolean }; _onTextNeeded?: () => void };
      const gpu = host.renderer?.gpuWanted ? host.renderer : undefined;
      if (gpu) void ((gpu.gpuWanted = false), host._onTextNeeded?.());
      const text = rows.logical(row)!.text;
      let [prevSize, scrolled] = ['', false];
      const paint = () => {
        const pos = marker.resolve();
        const line = pos && retainedRows(core).logical(pos.row);
        if (!line || line.text !== text) return clearFind?.();
        const hPx = parseFloat(getComputedStyle(root).getPropertyValue('--term-row-height'));
        const size = `${adapter.cols}:${adapter.rows}:${hPx}`;
        if (prevSize !== size || !scrolled) {
          const top = Math.max(0, line.start - Math.floor(adapter.rows / 3)) * hPx;
          void ((root.scrollTop = top), (scrolled = root.scrollTop >= Math.min(top, core.getScrollbackCount() * hPx) - 1), (prevSize = size));
        }
        grid.querySelectorAll<HTMLElement>(':scope > .term-row').forEach((el) => {
          const y = Math.round(el.offsetTop / hPx);
          el.classList.toggle('wterm-find-line', y >= line.start && y <= line.end);
        });
      };
      const frame = requestAnimationFrame(() => void ((scrolled = false), paint()));
      const observer = new MutationObserver(paint);
      observer.observe(grid, { childList: true });
      const [sub, timer] = [adapter.onWriteParsed(paint), setTimeout(() => clearFind?.(), 8000)];
      clearFind = () =>
        void ((clearFind = undefined),
        clearTimeout(timer),
        cancelAnimationFrame(frame),
        observer.disconnect(),
        sub.dispose(),
        marker.dispose(),
        gpu && (gpu.gpuWanted = true),
        grid.querySelectorAll('.wterm-find-line').forEach((el) => el.classList.remove('wterm-find-line')));
      return paint(), undefined;
    };
    if (!paths) return;
    const opts = { signal, capture: true };
    const point = (e: XY): Point => {
      const [rect, style] = [grid.getBoundingClientRect(), getComputedStyle(root)];
      return { x: 1 + Math.floor((e.clientX - rect.left) / parseFloat(style.getPropertyValue('--term-cell-width'))), y: 1 + Math.floor((e.clientY - rect.top) / parseFloat(style.getPropertyValue('--term-row-height'))) };
    };
    const isHttp = (t: Target) => t.kind === 'web' || (t.kind === 'osc8' && /^https?:\/\//i.test(t.text));
    const resolve = (t: Target, ready: (action?: (e: MouseEvent) => void) => void, activate = false) =>
      isHttp(t)
        ? ready(() => void window.open(t.text, '_blank', 'noopener,noreferrer'))
        : void paths.resolveTarget(t.text, t.kind === 'osc8').then(
            (open) => ready(open),
            (err: unknown) => ready(activate && t.kind === 'osc8' ? () => toast(err instanceof Error ? err.message : 'Could not open file.', 'error') : undefined),
          );
    let [pointer, hovered, modifier, pending] = [undefined as XY | undefined, undefined as Target | undefined, false, 0];
    const clearHover = () => {
      if (!hovered) return;
      void (pending++, (hovered = undefined), root.classList.remove('wterm-link-hover'), root.removeAttribute('title'), grid.querySelectorAll('.wterm-link-range').forEach((el) => el.classList.remove('wterm-link-range')));
    };
    const hover = () => {
      if (!pointer || !modifier) return clearHover();
      const t = targetAt(core, point(pointer));
      if (hovered && t && sameTarget(hovered, t) && hovered.range.start.x === t.range.start.x && hovered.range.start.y === t.range.start.y && hovered.range.end.x === t.range.end.x && hovered.range.end.y === t.range.end.y) return;
      clearHover();
      if (!t) return;
      hovered = t;
      const own = pending;
      resolve(t, (action) => {
        if (!action || own !== pending || signal.aborted) return;
        const [{ start, end }, hPx] = [t.range, parseFloat(getComputedStyle(root).getPropertyValue('--term-row-height'))];
        void (root.classList.add('wterm-link-hover'), (root.title = `Cmd/Ctrl-click to open ${t.text}`));
        for (const el of grid.querySelectorAll<HTMLElement>('.term-row')) {
          const y = 1 + Math.round(el.offsetTop / hPx);
          if (y < start.y || y > end.y) continue;
          const left = y === start.y ? start.x - 1 : 0;
          void (el.style.setProperty('--link-start', String(left)), el.style.setProperty('--link-length', String((y === end.y ? end.x : adapter.cols) - left)), el.classList.add('wterm-link-range'));
        }
      });
    };
    let press: { at: XY; target: Target } | undefined;
    root.addEventListener(
      'mousedown',
      (e) => {
        press = undefined;
        if (e.button || !modified(e) || !(e.target instanceof Node && grid.contains(e.target))) return;
        const target = targetAt(core, point(e));
        if (target) press = { at: e, target };
      },
      opts,
    );
    root.addEventListener(
      'mousemove',
      (e) => {
        if (press && Math.hypot(e.clientX - press.at.clientX, e.clientY - press.at.clientY) > 3) press = undefined;
        void ((pointer = e), (modifier = modified(e) && !e.buttons), hover());
      },
      opts,
    );
    const leave = () => void ((press = pointer = undefined), clearHover());
    void (root.addEventListener('mouseleave', leave, { signal }), root.addEventListener('dragstart', leave, opts), window.addEventListener('blur', leave, { signal }));
    for (const ev of ['keydown', 'keyup'] as const)
      window.addEventListener(
        ev,
        (e) => {
          if (modified(e) !== modifier) void ((modifier = modified(e)), hover());
        },
        opts,
      );
    void (root.addEventListener('scroll', leave, { signal }), adapter.onReset(leave));
    adapter.onWriteParsed(() => {
      if (press && !sameTarget(press.target, targetAt(core, point(press.at)))) press = undefined;
      if (pointer && modifier) hover();
    });
    root.addEventListener(
      'mouseup',
      (e) => {
        const down = press;
        press = undefined;
        if (!down || !modified(e) || e.button || !(e.target instanceof Node && grid.contains(e.target))) return;
        const at = point(e);
        const current = targetAt(core, at);
        if (!current || !sameTarget(down.target, current) || Math.hypot(e.clientX - down.at.clientX, e.clientY - down.at.clientY) > 3) return;
        e.preventDefault();
        if (isHttp(current)) return resolve(current, (action) => action?.(e));
        const tracked = core.trackPosition({ row: at.y - 1, col: at.x - 1 });
        if (!tracked) return;
        const valid = () => {
          const p = tracked.resolve();
          return p && sameTarget(current, targetAt(core, { x: p.col + 1, y: p.row + 1 }));
        };
        let cancelled = false;
        const sub = adapter.onWriteParsed(() => {
          if (!valid()) cancelled = true;
        });
        resolve(
          current,
          (action) => {
            sub.dispose();
            if (signal.aborted) return;
            try {
              if (!cancelled && valid()) action?.(e);
            } finally {
              tracked.dispose();
            }
          },
          true,
        );
      },
      opts,
    );
    signal.addEventListener('abort', () => paths.dispose(), { once: true });
  });
  return { find: (hit: TerminalFind) => find(hit) };
}
function attachWtermSearch(adapter: WTermAdapter, paths?: TerminalPaths, options?: WtermSearchOptions) {
  let [toggleCurrent, pendingOpen] = [undefined as (() => void) | undefined, false];
  adapter.onOpen((native, signal) => {
    if (paths) {
      native.onWorkingDirectory = (uri) => void (paths.cwdHint = /^file:\/\//i.test(uri) && uri.length <= 4096 ? uri : undefined);
      signal.addEventListener('abort', () => void ((native.onWorkingDirectory = null), (paths.cwdHint = undefined)), { once: true });
    }
    registerTerminalReader(adapter, signal);
    if (hasNativeSearchControls(adapter)) return;
    const [root, keyboardHost] = [native.element, adapter.textarea?.disabled ? native.element.parentElement : null];
    const button = (label: string, text: string, click: () => void) => {
      const el = h('button', { type: 'button', title: label, 'aria-label': label }, text);
      return el.addEventListener('click', click, { signal }), el;
    };
    const field = h('input', { type: 'text', placeholder: 'Find in terminal', 'aria-label': 'Find in terminal', maxlength: 1024, autocomplete: 'off', spellcheck: 'false' });
    const status = h('span', { role: 'status', 'aria-live': 'polite' });
    let [sensitive, restoreFocus] = [false, false];
    const search = () => controller.setQuery(field.value, { caseSensitive: sensitive });
    const matchCase = button('Match case', 'Aa', () => void ((sensitive = !sensitive), matchCase.setAttribute('aria-pressed', String(sensitive)), search()));
    matchCase.setAttribute('aria-pressed', 'false');
    const [prev, next] = [button('Previous match (Shift+Enter)', '↑', () => controller.previous()), button('Next match (Enter)', '↓', () => controller.next())];
    const launcher = options?.externalLauncher ? null : button(`Find in terminal (${isMac ? '⌘F' : 'Ctrl+Shift+F'})`, 'Find', open);
    if (keyboardHost && launcher) launcher.tabIndex = -1;
    const bar = h(
      'div.wterm-search-bar',
      { role: 'search', 'aria-label': 'Terminal scrollback', hidden: true },
      field,
      status,
      matchCase,
      prev,
      next,
      button('Close search (Esc)', '×', () => controller.close()),
    );
    const panel = h('div.wterm-search-panel', {}, launcher, bar);
    root.prepend(panel);
    const controller = createWtermSearch(adapter, native, signal, {
      onChange: render,
      onClose() {
        const focused = restoreFocus || panel.contains(document.activeElement);
        void ((restoreFocus = false), (bar.hidden = true), launcher && (launcher.hidden = false));
        if (focused)
          if (keyboardHost) keyboardHost.focus({ preventScroll: true });
          else adapter.focus();
        options?.onOpenChange?.(false);
      },
    });
    function render(s: SearchState) {
      if (bar.hidden) return;
      void ((status.textContent = !s.query ? '' : s.count ? `${s.activeIndex + 1} of ${s.count}${s.limited ? '+' : ''}` : s.searching ? 'Searching…' : 'No matches'), (prev.disabled = next.disabled = !s.count));
    }
    function open() {
      if (bar.hidden) void (controller.open(), launcher && (launcher.hidden = true), (bar.hidden = false), options?.onOpenChange?.(true), search(), render(controller.getState()));
      void (field.focus({ preventScroll: true }), field.select());
    }
    toggleCurrent = () => {
      if (!signal.aborted)
        if (bar.hidden) open();
        else void ((restoreFocus = true), controller.close());
    };
    if (pendingOpen) void ((pendingOpen = false), open());
    field.addEventListener('input', search, { signal });
    const swallowed = new Set<string>();
    const ownsFocus = (t: Element) => root.contains(t) || t === keyboardHost || (t === root.closest('.modal') && root.checkVisibility());
    const releaseEscape = keyboardHost
      ? claimEscape(panel, () => (swallowed.has('Escape') ? true : bar.hidden || !document.activeElement || !ownsFocus(document.activeElement) ? false : (swallowed.add('Escape'), controller.close(), true)))
      : undefined;
    const keyboard = (e: KeyboardEvent) => {
      if (e.type === 'keydown' && !e.repeat && !(keyboardHost && e.code === 'Escape' && e.defaultPrevented)) swallowed.delete(e.code);
      if (swallowed.has(e.code)) return void (e.type === 'keyup' && swallowed.delete(e.code), e.preventDefault(), e.stopImmediatePropagation());
      if (!(e.target instanceof Element) || !ownsFocus(e.target)) return;
      const find = e.key.toLowerCase() === 'f' && !e.altKey && (isMac ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.metaKey);
      const again = !bar.hidden && e.key.toLowerCase() === 'g' && e.metaKey && !e.ctrlKey && !e.altKey;
      const [enter, esc] = [e.target === field && e.key === 'Enter', !bar.hidden && e.key === 'Escape'];
      if (e.type === 'keydown' && !e.isComposing && (find || again || enter || esc)) {
        void (e.preventDefault(), e.stopImmediatePropagation(), swallowed.add(e.code));
        if (find) open();
        else if (esc) controller.close();
        else if (e.shiftKey) controller.previous();
        else controller.next();
      } else if (panel.contains(e.target)) e.stopPropagation();
    };
    const scoped = { signal, capture: true };
    window.addEventListener('blur', () => swallowed.clear(), { signal });
    for (const type of ['keydown', 'keypress', 'keyup'] as const) window.addEventListener(type, keyboard, scoped);
    window.addEventListener(
      'paste',
      (e) => {
        if (e.target instanceof Node && panel.contains(e.target)) e.stopPropagation();
      },
      scoped,
    );
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'drop'] as const) panel.addEventListener(type, (e) => e.stopPropagation(), { signal });
    signal.addEventListener('abort', () => void ((toggleCurrent = undefined), (pendingOpen = false), !bar.hidden && options?.onOpenChange?.(false), releaseEscape?.(), panel.remove()), { once: true });
  });
  return {
    toggle: () => {
      if (toggleCurrent) toggleCurrent();
      else pendingOpen = !pendingOpen;
    },
  };
}
export const webFeatures = (hooks: WebTerminalFeatures, images?: KittyTerminalOptions, paths?: TerminalPaths, search?: WtermSearchOptions): WTermFeature[] => [
  attachWtermPrompts,
  (a) => void (hooks.toggleSearch = attachWtermSearch(a, paths, search).toggle),
  (a) => void (hooks.keyException = deskKeyExceptions(a)),
  (a) => void (hooks.handleKey = attachWtermScroll(a).handleKey),
  (a) => void (hooks.find = attachWtermLinks(a, paths).find),
  (a) => attachWtermGraphics(a, images),
];
