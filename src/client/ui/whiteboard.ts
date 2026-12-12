// The Whiteboard window (docs/whiteboard.md, "The window"): the floor's board as a grid of cards,
// newest first, and one card opened large with its marks and a side panel. Opened from the ☰ menu,
// office.open('whiteboard') and the wall. The board itself is store.whiteboard (whiteboard-sync.ts):
// every edit here is a batch applied at once and sent when the office has the connection.
//
// What the wall shows follows the window's explicit navigation: opening a card or going Back to grid
// sends `show`; closing the window leaves it. A worker's `show` never moves an open window: it says so,
// with a button to open that card.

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

export interface InlineWhiteboardHandle {
  floor: string;
  /** The open card id, or null when showing the grid. */
  cardId(): string | null;
  /** True while the currently displayed card was opened by a worker present and not yet interacted with. */
  isPresented(): boolean;
  /** Opens a card on behalf of a worker present: no show op, no focus, no read mark until interaction. */
  present(cardId: string): boolean;
  /** Restores a card or grid without sending a show op or stealing focus (used to undo a switch). */
  showCard(cardId: string | null): void;
  focus(): void;
  /** Leaves an open card for the grid; false when the grid is already showing. */
  showGrid(): boolean;
  close(): void;
}

interface WindowCtl {
  floor: string;
  /** Opens the requested card, or resets to the grid without changing the wall. */
  showWindow(card?: string): void;
  /** A worker put a card on the wall. */
  shown(by: string, card: string): void;
}

let open: WindowCtl | null = null;
const inlineControllers = new Set<WindowCtl>();
const manualOpenListeners = new Set<(floor: string, card: string) => void>();

/** Fires when the owner manually opens a card in the Whiteboard window or Board pane. */
export function onCardOpenedByOwner(fn: (floor: string, card: string) => void): () => void {
  manualOpenListeners.add(fn);
  return () => manualOpenListeners.delete(fn);
}

function notifyManualOpen(floor: string, card: string) {
  for (const fn of manualOpenListeners) fn(floor, card);
}

/** Cards changed since the owner last opened them, for the ☰ menu's count. */
export function whiteboardChanged(): number {
  return store.floor ? changedCount(store.whiteboard.board(store.floor)) : 0;
}

/** The server messages the window answers besides the board itself: ping results, and a worker's `show`. */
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

/**
 * `readOnly` watches the board: cards, marks and comments stay live, and nothing on the board can change from here.
 * With `mount`, it renders inline inside a workspace pane instead of opening a modal: a chromeless viewer whose grid
 * of tiles fills the pane and whose card opens read-only at Fit with local pinch/⌘-scroll zoom. Esc (or the handle's
 * `showGrid`) goes back to the grid; editing, marks and deleting stay in the window.
 */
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
  /** Nothing on a card changes from a pane, whoever is looking. */
  const viewOnly = readOnly || !!inline;
  let alive = true;

  // ---- Frame of the window ----
  const titleEl = h('h2', {}, 'Whiteboard');
  const sub = h('p.sub');
  const titles = h('div.titles', {}, titleEl, sub);
  const actions = h('div.actions');
  const back = h('button.btn.sm.wb-back', { type: 'button', title: 'Back to the grid of cards' }, '← Grid');
  const navSlot = h('div.wb-nav-slot.hidden');
  const header = h('header', {}, back, navSlot, titles, actions);
  const bars = h('div.wb-bars');
  const main = h('div.wb-main');
  // A pane has no chrome: no header, no bars, only the grid or the card.
  const el = inline
    ? h('div.modal.wb.inline', { role: 'region', 'aria-label': 'Whiteboard', tabindex: '-1', class: 'wb-readonly' }, main)
    : h('div.modal.wb', { 'aria-label': 'Whiteboard', tabindex: '-1', class: readOnly ? 'wb-readonly' : '' }, header, bars, main);

  let card: string | null = null;
  let cardPresented = false;
  let notifiedCard: string | null = null;
  const notifyCard = () => {
    if (card === notifiedCard) return;
    notifiedCard = card;
    opts.onCardChange?.(card);
  };
  /** The owner's read point for the open card when they opened it: what's changed since then. */
  let since = 0;
  let readTimer = 0;

  const board = (): Board | null => sync.board(floor);
  const fileUrl = (hash: string) => withToken(`/api/whiteboard/file?${new URLSearchParams({ floor, card: card ?? '', hash })}`);

  /** Applies the owner's batch; what went wrong goes in a toast (an expired batch becomes a draft in the window). */
  async function apply(ops: Op[], what = 'That'): Promise<boolean> {
    if (!ops.length) return true;
    // Watching changes nothing, not even where the wall points or what counts as read.
    if (readOnly) return false;
    // The desktop companion does not author while disconnected. Batches already queued stay queued.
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

  /** Moves the owner's read point for the open card to the board as it is, when someone else changed it. */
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
    if (had && alive && (!document.activeElement || document.activeElement === document.body)) {
      el.focus({ preventScroll: true });
    }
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
  // ---- Navigation ----

  const presentedOpenOpts = () => ({
    presented: true,
    focus: false,
    onInteract: () => {
      cardPresented = false;
      markRead();
    },
  });

  function go(id: string | null, explicit = true, optsGo?: { focus?: boolean; notifyManual?: boolean }) {
    keepFocus(() => {
      const b = board();
      if (id && b && !findCard(b, id)) id = null;
      if (id === card && (id !== null || main.querySelector('.wb-grid-wrap'))) {
        if (id && cardPresented && optsGo?.notifyManual !== false) {
          cardPresented = false;
          notifyManualOpen(floor, id);
        }
        return;
      }
      const prev = card;
      const wasPresented = cardPresented;
      leaveCard();
      card = id;
      cardPresented = false;
      if (wasPresented && prev && prev !== id && optsGo?.notifyManual !== false) opts.onLeavePresented?.(prev);
      if (id) grid.stopSelecting(false);
      if (explicit) show(id ? { kind: 'card', id } : { kind: 'grid' });
      if (id && b) {
        since = ownerReadPoint(b, id);
        detail.open(findCard(b, id)!, optsGo?.focus === false ? { focus: false } : undefined);
        markRead();
        if (optsGo?.notifyManual !== false) notifyManualOpen(floor, id);
      } else grid.paint();
      chrome.paintBars();
      chrome.paintHeader();
      notifyCard();
    });
  }

  function presentCard(id: string): boolean {
    if (!alive) return false;
    const b = board();
    const c = b ? findCard(b, id) : undefined;
    if (!b || !c) return false;
    if (card === id) return true;
    leaveCard();
    card = id;
    cardPresented = true;
    grid.stopSelecting(false);
    since = ownerReadPoint(b, id);
    detail.open(c, presentedOpenOpts());
    chrome.paintBars();
    chrome.paintHeader();
    notifyCard();
    return true;
  }

  function leaveCard() {
    detail.leave();
    clearTimeout(readTimer);
  }
  // ---- Live ----

  function onBoard() {
    keepFocus(() => {
      const b = board();
      if (!b) return chrome.paintBars();
      if (card) {
        const c = findCard(b, card);
        if (!c) {
          const gone = b.tombstones.find((t) => t.kind === 'card' && t.id === card);
          toast(gone && gone.author.kind === 'worker' ? `${gone.author.name} deleted that card` : 'That card is gone from the board', 'warn');
          card = null;
          cardPresented = false;
          leaveCard();
          grid.paint();
          notifyCard();
        } else if (detail.surface) {
          detail.surface.update(c);
          detail.panel?.render(c);
          if (!cardPresented) markRead();
        } else {
          since = ownerReadPoint(b, c.id);
          detail.open(c, cardPresented ? presentedOpenOpts() : undefined);
          if (!cardPresented) markRead();
        }
      } else grid.paint();
      chrome.paintHeader();
      chrome.paintBars();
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
        grid.resetFilters();
        grid.stopSelecting(false);
        if (card) go(null, false);
        else {
          grid.paint();
          chrome.paintHeader();
        }
      }
    },
    shown: chrome.shown,
  };
  const cleanup = () => {
    alive = false;
    card = null;
    notifyCard();
    leaveCard();
    for (const off of offs) off();
    clearInterval(clock);
    unbindKeys();
    chrome.dispose();
    if (inline) {
      inlineControllers.delete(ctl);
      el.remove();
    } else if (open === ctl) {
      open = null;
    }
  };

  let modal: Modal;
  if (inline) {
    let closed = false;
    modal = {
      el,
      backdrop: inline,
      close() {
        if (closed) return;
        closed = true;
        cleanup();
      },
    };
    inline.replaceChildren(el);
    inlineControllers.add(ctl);
  } else {
    modal = openModal(el, {
      size: 'full',
      doing: '🧑‍🎨 at the Whiteboard',
      onClose: cleanup,
    });
    open = ctl;
  }
  back.addEventListener('click', () => go(null));

  // Opening the grid by default leaves the wall's selection alone.
  const b = board();
  if (opts.card && b && findCard(b, opts.card)) go(opts.card);
  else {
    grid.paint();
    chrome.paintHeader();
    chrome.paintBars();
  }
  if (!inline || opts.focus !== false) setTimeout(() => alive && el.focus({ preventScroll: true }), 30);
  if (!inline) return;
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
      if (!alive || !card) return false;
      go(null);
      return true;
    },
    close: () => modal.close(),
  };
}
