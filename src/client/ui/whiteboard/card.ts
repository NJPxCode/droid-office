import type { ChangeItem } from '../../../shared/whiteboard-marks';
import { findCard, type Board, type Card, type CardView } from '../../../shared/whiteboard';
import { buttonDelivery, buttonTarget } from '../../../shared/whiteboard-ping';
import { store } from '../../state';
import { h, toast } from '../dom';
import { Panel } from '../whiteboard-panel';
import { Surface } from '../whiteboard-surface';
import { viewMoved } from '../whiteboard-view';
import type { createBoardGrid } from './grid';
import { createCardToolbar } from './toolbar';
import type { ApplyBoardOps } from './types';

/** How long a card's same action stays quiet after its "Recorded" toast. */
const ACTED_TOAST_MS = 4000;

/** What the window says when a `data-wb-ping` button's press goes to its worker (the office warns if it can't). */
function sentToast(button: string, card: Card | undefined): string {
  const t = card ? buttonTarget(card, store.workers.values()) : undefined;
  if (!t?.ok) return `📨 Sent “${button}”.`;
  const w = store.workers.get(t.id);
  const how = w ? buttonDelivery(w) : 'tell';
  if (how === 'resume') return `📨 Sent “${button}” to ${t.name}, waking it up.`;
  if (how === 'hold') return w?.status === 'needs_input' ? `📨 Sent “${button}” to ${t.name}. It gets it once you answer the question in its terminal.` : `📨 Sent “${button}” to ${t.name}. It gets it once it has started.`;
  return `📨 Sent “${button}” to ${t.name}.`;
}

interface CardOptions {
  floor: string;
  inline: boolean;
  readOnly: boolean;
  viewOnly: boolean;
  el: HTMLElement;
  main: HTMLElement;
  board(): Board | null;
  cardId(): string | null;
  go(id: string): void;
  setCardDoing(title: string): void;
  currentNeighbors: ReturnType<typeof createBoardGrid>['currentNeighbors'];
  changes(): ChangeItem[];
  fileUrl(hash: string): string;
  apply: ApplyBoardOps;
}

export function createBoardCard({ floor, inline, readOnly, viewOnly, el, main, board, cardId, go, setCardDoing, currentNeighbors, changes, fileUrl, apply }: CardOptions) {
  const sync = store.whiteboard;
  let surface: Surface | null = null;
  let panel: Panel | null = null;
  let lastView: CardView | undefined;
  const toolbar = createCardToolbar(main, readOnly, () => surface);
  function openCard(c: Card, opts?: { presented?: boolean; focus?: boolean; onInteract?: (kind: 'engage' | 'wheel' | 'pan') => void }) {
    const actedAt = new Map<string, number>();
    el.classList.add('wb-on-card');
    setCardDoing(c.title);
    // A pane shows the card alone: no side panel of marks and comments.
    panel = inline ? null : new Panel({ apply, surface: () => surface, changes, fileUrl, readOnly });
    surface = new Surface(
      {
        floor,
        readOnly: viewOnly,
        // Open at Fit in the pane without overwriting the window's remembered view; pinch/⌘-scroll still zoom locally.
        ephemeralView: inline,
        presented: opts?.presented,
        onInteract: opts?.onInteract,
        apply,
        notify: (text) => toast(text, 'warn'),
        acted: (name, ping) => {
          if (ping) return toast(sentToast(ping.label || name, board() ? findCard(board()!, c.id) : undefined));
          // A page that records actions by itself (a game, a timer) would otherwise bury the screen in toasts.
          const now = Date.now();
          if (now - (actedAt.get(name) ?? 0) < ACTED_TOAST_MS) return;
          actedAt.set(name, now);
          toast(`✅ Recorded “${name}” on this card. Workers see it when they read the board; Ping a worker to tell one now.`);
        },
        buttons: (now) => buttonTarget(now, store.workers.values()),
        cardUrl: (nonce) => sync.cardUrl(floor, c.id, nonce),
        fileUrl,
        live: () => sync.state(floor) === 'live',
        selectMark: (kind, id) => {
          if (kind !== 'thread' || inline) return;
          // A thread's replies live in the side panel, so opening one brings the panel back.
          toolbar.setMarksVisible(true);
          panel?.focusThread(id);
        },
        changed: () => toolbar.paintToolbar(),
        located: () => {
          const id = cardId();
          const now = board() && id ? findCard(board()!, id) : undefined;
          if (now) panel?.render(now);
        },
        view: (v) => {
          const id = cardId();
          const now = board() && id ? findCard(board()!, id) : undefined;
          if (!now || !viewMoved(lastView ?? now.view, v)) return;
          lastView = v;
          void apply([{ op: 'card.view', card: now.id, view: v }]);
        },
        changedMarks: () => new Set(changes().flatMap((x) => (x.mark ? [x.mark.id] : []))),
        render: () => sync.floor(floor).renders[c.id],
        navigate: (dir) => {
          if (inline) return;
          const b = board();
          const id = cardId();
          const nav = b && id ? currentNeighbors(b, id) : undefined;
          const target = dir < 0 ? nav?.prev : nav?.next;
          if (target) go(target);
        },
      },
      c,
    );
    if (!panel) {
      main.replaceChildren(h('div.wb-art.marks-hidden', {}, surface.el));
    } else {
      main.replaceChildren(toolbar.buildToolbar(surface), h('div.wb-art', { class: toolbar.marksVisible ? '' : 'marks-hidden' }, surface.el, panel.el));
      toolbar.paintToolbar();
      panel.render(c);
    }
    if (opts?.focus !== false) surface.el.focus({ preventScroll: true });
  }
  return {
    open: openCard,
    get surface() {
      return surface;
    },
    get panel() {
      return panel;
    },
    leave() {
      surface?.dispose();
      surface = null;
      panel = null;
      toolbar.clear();
      lastView = undefined;
    },
  };
}
