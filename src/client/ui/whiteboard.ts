import type { ServerMsg } from '../../shared/protocol';
import { changesSince, type ChangeItem } from '../../shared/whiteboard-marks';
import { OWNER, cardChanged, findCard, type Board, type Op, type Selection } from '../../shared/whiteboard';
import type { Net } from '../net';
import { store } from '../state';
import { withToken } from '../token';
import { h, openModal, setDoing, toast, type Modal } from './dom';
import { routePinged } from './whiteboard-dialogs';
import { changedCount, ownerReadPoint } from './whiteboard-view';
import { createBoardCard } from './whiteboard/card';
import { createBoardChrome } from './whiteboard/chrome';
import { createBoardGrid } from './whiteboard/grid';
import { bindBoardKeys } from './whiteboard/keys';
import { createBoardUploads } from './whiteboard/upload';
export type InlineWhiteboardHandle = { floor: string; cardId(): string | null; isPresented(): boolean; present(cardId: string): boolean; showCard(cardId: string | null): void; focus(): void; showGrid(): boolean; close(): void };
type WindowCtl = { floor: string; showWindow(card?: string): void; shown(by: string, card: string): void };
let open: WindowCtl | null = null;
const inlineControllers = new Set<WindowCtl>();
const manualOpenListeners = new Set<(floor: string, card: string) => void>();
export const onCardOpenedByOwner = (fn: (floor: string, card: string) => void): (() => void) => (manualOpenListeners.add(fn), () => manualOpenListeners.delete(fn));
function notifyManualOpen(floor: string, card: string) {
  for (const fn of manualOpenListeners) fn(floor, card);
}
export const whiteboardChanged = (): number => (store.floor ? changedCount(store.whiteboard.board(store.floor)) : 0);
export function routeWhiteboardMessage(msg: ServerMsg) {
  if (msg.t === 'whiteboard.pinged') return routePinged(msg);
  if (msg.t !== 'whiteboard' || msg.update.kind !== 'patch') return;
  const { actor, ops } = msg.update.patch;
  if (actor.kind !== 'worker') return;
  const show = [...ops].reverse().find((o): o is Extract<Op, { op: 'show' }> => o.op === 'show');
  if (show?.selection.kind !== 'card') return;
  if (open && open.floor === msg.floor) open.shown(actor.name, show.selection.id);
  for (const ctl of inlineControllers) if (ctl.floor === msg.floor) ctl.shown(actor.name, show.selection.id);
}
export function openWhiteboard(net: Net, opts?: { card?: string; queueOffline?: boolean; readOnly?: boolean; floor?: string }): void;
export function openWhiteboard(
  net: Net,
  opts: { card?: string; queueOffline?: boolean; readOnly?: boolean; floor?: string; mount: HTMLElement; focus?: boolean; onCardChange?: (card: string | null) => void; onLeavePresented?: (card: string) => void },
): InlineWhiteboardHandle | undefined;
export function openWhiteboard(
  net: Net,
  opts: { card?: string; queueOffline?: boolean; readOnly?: boolean; floor?: string; mount?: HTMLElement; focus?: boolean; onCardChange?: (card: string | null) => void; onLeavePresented?: (card: string) => void } = {},
): InlineWhiteboardHandle | undefined {
  const inline = opts.mount;
  if (!inline && open) {
    open.showWindow(opts.card);
    return;
  }
  const here = opts.floor ?? store.floor;
  if (!here) {
    if (!inline) toast('The Whiteboard is on each floor: take the elevator to one first', 'warn');
    return;
  }
  const floor: string = here;
  const sync = store.whiteboard;
  const readOnly = !!opts.readOnly;
  const viewOnly = readOnly || !!inline;
  let alive = true;
  const titleEl = h('h2', {}, 'Whiteboard');
  const sub = h('p.sub');
  const titles = h('div.titles', {}, titleEl, sub);
  const actions = h('div.actions');
  const back = h('button.btn.sm.wb-back', { type: 'button', title: 'Back to the grid of cards' }, '← Grid');
  const navSlot = h('div.wb-nav-slot.hidden');
  const header = h('header', {}, back, navSlot, titles, actions);
  const bars = h('div.wb-bars');
  const main = h('div.wb-main');
  const el = inline
    ? h('div.modal.wb.inline', { role: 'region', 'aria-label': 'Whiteboard', tabindex: '-1', class: 'wb-readonly' }, main)
    : h('div.modal.wb', { 'aria-label': 'Whiteboard', tabindex: '-1', class: readOnly ? 'wb-readonly' : '' }, header, bars, main);
  let card: string | null = null;
  let cardPresented = false;
  let notifiedCard: string | null = null;
  const notifyCard = () => {
    if (card === notifiedCard) return;
    void ((notifiedCard = card), opts.onCardChange?.(card));
  };
  let since = 0;
  let readTimer = 0;
  const board = (): Board | null => sync.board(floor);
  const fileUrl = (hash: string) => withToken(`/api/whiteboard/file?${new URLSearchParams({ floor, card: card ?? '', hash })}`);
  async function apply(ops: Op[], what = 'That'): Promise<boolean> {
    if (!ops.length) return true;
    if (readOnly) return false;
    if (opts.queueOffline === false && sync.state(floor) !== 'live') {
      if (ops.some((op) => op.op !== 'show' && op.op !== 'read')) toast('Disconnected. This edit was not sent. Edits already waiting stay queued until the office confirms them.', 'warn');
      return false;
    }
    const r = await sync.apply(floor, ops);
    if (!r.ok && r.reason === 'invalid') toast(`${what} didn't work: ${r.error.reason}`, 'error');
    return r.ok;
  }
  const show = (selection: Selection) => {
    const b = board();
    if (!b) return;
    const same = b.selection.kind === selection.kind && (selection.kind === 'grid' || (b.selection.kind === 'card' && b.selection.id === selection.id));
    if (!same) void apply([{ op: 'show', selection }], 'Showing it on the wall');
  };
  const markRead = () => {
    clearTimeout(readTimer);
    readTimer = window.setTimeout(() => {
      const b = board();
      if (!b || !card || !findCard(b, card) || !cardChanged(b, OWNER, card)) return;
      void apply([{ op: 'read', cards: [card], rev: b.rev }]);
    }, 600);
  };
  const changes = (): ChangeItem[] => {
    const b = board();
    return b && card ? changesSince(b, card, since) : [];
  };
  function keepFocus(fn: () => void) {
    const had = inline && el.contains(document.activeElement);
    fn();
    if (had && alive && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true });
  }
  const uploads = createBoardUploads(floor, viewOnly, apply, go, () => alive);
  const grid = createBoardGrid({
    floor,
    inline: !!inline,
    viewOnly,
    el,
    main,
    board,
    go,
    keepFocus,
    apply,
    wireGridDrop: uploads.wireGridDrop,
    paintHeader: (): void => chrome.paintHeader(),
    addCard: () => chrome.addCard(),
    newCanvas: () => chrome.newCanvas(),
    setGridDoing: () => {
      if (!inline) setDoing(modal, '🧑‍🎨 at the Whiteboard');
    },
  });
  const cardId = () => card;
  const chrome = createBoardChrome({
    net,
    floor,
    inline: !!inline,
    readOnly,
    queueOffline: opts.queueOffline,
    el,
    bars,
    titleEl,
    sub,
    actions,
    back,
    navSlot,
    board,
    cardId,
    go,
    getGrid: (): ReturnType<typeof createBoardGrid> => grid,
    alive: () => alive,
    apply,
  });
  const detail = createBoardCard({
    floor,
    inline: !!inline,
    readOnly,
    viewOnly,
    el,
    main,
    board,
    cardId,
    go,
    changes,
    fileUrl,
    apply,
    currentNeighbors: grid.currentNeighbors,
    setCardDoing: (title) => {
      if (!inline) setDoing(modal, `🧑‍🎨 on “${title}” at the Whiteboard`);
    },
  });
  const presentedOpenOpts = () => ({ presented: true, focus: false, onInteract: () => void ((cardPresented = false), markRead()) });
  function go(id: string | null, explicit = true, optsGo?: { focus?: boolean; notifyManual?: boolean }) {
    keepFocus(() => {
      const b = board();
      if (id && b && !findCard(b, id)) id = null;
      if (id === card && (id !== null || main.querySelector('.wb-grid-wrap'))) {
        if (id && cardPresented && optsGo?.notifyManual !== false) void ((cardPresented = false), notifyManualOpen(floor, id));
        return;
      }
      const prev = card;
      const wasPresented = cardPresented;
      void (leaveCard(), (card = id), (cardPresented = false));
      if (wasPresented && prev && prev !== id && optsGo?.notifyManual !== false) opts.onLeavePresented?.(prev);
      if (id) grid.stopSelecting(false);
      if (explicit) show(id ? { kind: 'card', id } : { kind: 'grid' });
      if (id && b) {
        void ((since = ownerReadPoint(b, id)), detail.open(findCard(b, id)!, optsGo?.focus === false ? { focus: false } : undefined), markRead());
        if (optsGo?.notifyManual !== false) notifyManualOpen(floor, id);
      } else grid.paint();
      void (chrome.paintBars(), chrome.paintHeader(), notifyCard());
    });
  }
  function presentCard(id: string): boolean {
    if (!alive) return false;
    const b = board();
    const c = b ? findCard(b, id) : undefined;
    if (!b || !c) return false;
    if (card === id) return true;
    return leaveCard(), (card = id), (cardPresented = true), grid.stopSelecting(false), (since = ownerReadPoint(b, id)), detail.open(c, presentedOpenOpts()), chrome.paintBars(), chrome.paintHeader(), notifyCard(), true;
  }
  function leaveCard() {
    void (detail.leave(), clearTimeout(readTimer));
  }
  function onBoard() {
    keepFocus(() => {
      const b = board();
      if (!b) return chrome.paintBars();
      if (card) {
        const c = findCard(b, card);
        if (!c) {
          const gone = b.tombstones.find((t) => t.kind === 'card' && t.id === card);
          void (toast(gone && gone.author.kind === 'worker' ? `${gone.author.name} deleted that card` : 'That card is gone from the board', 'warn'), (card = null), (cardPresented = false), leaveCard(), grid.paint(), notifyCard());
        } else if (detail.surface) {
          void (detail.surface.update(c), detail.panel?.render(c));
          if (!cardPresented) markRead();
        } else {
          void ((since = ownerReadPoint(b, c.id)), detail.open(c, cardPresented ? presentedOpenOpts() : undefined));
          if (!cardPresented) markRead();
        }
      } else grid.paint();
      void (chrome.paintHeader(), chrome.paintBars());
    });
  }
  const offs = [store.on('whiteboard', onBoard), store.on('workers', () => (card ? detail.surface?.refreshButtons() : grid.paint())), store.on('floor', () => store.floor !== floor && modal.close())];
  const clock = window.setInterval(() => (card ? chrome.paintHeader() : grid.paint()), 30_000);
  const unbindKeys = bindBoardKeys({ el, inline: !!inline, readOnly, viewOnly, getModal: () => modal, board, cardId, go, keepFocus, grid, detail, uploads });
  const ctl: WindowCtl = {
    floor,
    showWindow(id) {
      if (id) go(id);
      else {
        void (grid.resetFilters(), grid.stopSelecting(false));
        if (card) go(null, false);
        else void (grid.paint(), chrome.paintHeader());
      }
    },
    shown: chrome.shown,
  };
  const cleanup = () => {
    void ((alive = false), (card = null), notifyCard(), leaveCard());
    for (const off of offs) off();
    void (clearInterval(clock), unbindKeys(), chrome.dispose());
    if (inline) void (inlineControllers.delete(ctl), el.remove());
    else if (open === ctl) open = null;
  };
  let modal: Modal;
  if (inline) {
    let closed = false;
    void ((modal = {
      el,
      backdrop: inline,
      close() {
        if (closed) return;
        void ((closed = true), cleanup());
      },
    }),
    inline.replaceChildren(el),
    inlineControllers.add(ctl));
  } else void ((modal = openModal(el, { size: 'full', doing: '🧑‍🎨 at the Whiteboard', onClose: cleanup })), (open = ctl));
  back.addEventListener('click', () => go(null));
  const b = board();
  if (opts.card && b && findCard(b, opts.card)) go(opts.card);
  else void (grid.paint(), chrome.paintHeader(), chrome.paintBars());
  if (!inline) {
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return;
  }
  if (opts.focus !== false) setTimeout(() => alive && el.focus({ preventScroll: true }), 30);
  return {
    floor,
    cardId: () => card,
    isPresented: () => cardPresented,
    present: presentCard,
    showCard(id: string | null) {
      if (!alive) return;
      go(id, false, { focus: false, notifyManual: false });
    },
    focus() {
      if (alive) (detail.surface?.el ?? el).focus({ preventScroll: true });
    },
    showGrid() {
      return !alive || !card ? false : (go(null), true);
    },
    close: () => modal.close(),
  };
}
