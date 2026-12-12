import type { PresentPlacement, ServerMsg } from '../../shared/protocol';
import { findCard } from '../../shared/whiteboard';
import { boardPaneAllowed, paneOf, presentSlot, TurnedAwayCards, WHITEBOARD_PANE_ID } from '../dashboard-workspace';
import { store } from '../state';
import { modalOpen } from '../ui/dom';
import type { DashboardConnection } from './connection';
import { createPresentNotice } from './present-notice';
import type { DashboardWorkspace } from './workspace';

export type PresentMsg = Extract<ServerMsg, { t: 'whiteboard.present' }>;

interface PresenterOptions {
  connection: DashboardConnection;
  workspace: DashboardWorkspace;
  showingWorkers(): boolean;
  openBoardWindow(card?: string): void;
}

export function createDashboardPresenter({ connection, workspace, showingWorkers, openBoardWindow }: PresenterOptions) {
  const notice = createPresentNotice();
  const turnedAway = new TurnedAwayCards();
  /** Latest present received while the page was hidden; decided when the page becomes visible. */
  let pendingHidden: PresentMsg | null = null;
  /** Latest present waiting for a newly mounted Board pane to finish lazily loading. */
  let pendingMount: PresentMsg | null = null;
  /** Card id currently shown in the action notice, so deleting the card clears the notice. */
  let noticeCard: { floor: string; card: string } | null = null;

  function canReceive(floor: string): boolean {
    const { abilities, status, live } = connection;
    if (!live() || !status.authorized || abilities.guest || !abilities.work || abilities.worker) return false;
    if (!boardPaneAllowed(abilities)) return false;
    if (!status.floor || floor !== status.floor) return false;
    if (store.subagents.presentCards === false) return false;
    return true;
  }

  function cardTitle(floor: string, cardId: string): string | undefined {
    const b = store.whiteboard.board(floor);
    return b ? findCard(b, cardId)?.title : undefined;
  }

  function isBlocked(): boolean {
    return showingWorkers() || modalOpen() || !!document.fullscreenElement;
  }

  function showNotice(msg: PresentMsg, title: string, back?: { previousCard: string | null }) {
    noticeCard = { floor: msg.floor, card: msg.card };
    notice.show({
      by: msg.by,
      title,
      verb: back ? 'opened' : 'shared',
      onOpen: () => {
        turnedAway.clear(msg.card);
        openBoardWindow(msg.card);
      },
      ...(back
        ? {
            onBack: () => {
              turnedAway.add(msg.card);
              const at = paneOf(workspace.ws, WHITEBOARD_PANE_ID);
              const pane = at >= 0 ? workspace.panes[at] : undefined;
              if (!pane || pane.boardCard() !== msg.card) return;
              const prev = back.previousCard;
              const stillExists = prev ? Boolean(cardTitle(msg.floor, prev)) : false;
              pane.restoreBoardCard(stillExists ? prev : null);
            },
          }
        : {
            onDismiss: () => {
              turnedAway.add(msg.card);
            },
          }),
    });
  }

  function decide(msg: PresentMsg, reply: (placement: PresentPlacement) => void) {
    if (!canReceive(msg.floor)) return reply('unknown');
    const title = cardTitle(msg.floor, msg.card);
    if (title === undefined) return reply('unknown');
    const { ws, panes } = workspace;
    const boardAt = paneOf(ws, WHITEBOARD_PANE_ID);
    const boardPane = boardAt >= 0 ? panes[boardAt] : undefined;
    const currentCard = boardPane?.boardCard(false) ?? null;
    const blocked = isBlocked();
    const boardCovered = ws.maximized !== null && ws.maximized !== boardAt;

    const boardBusy = boardAt >= 0 && (ws.focused === boardAt || ws.maximized === boardAt) && currentCard !== null && currentCard !== msg.card;
    const outcome = presentSlot(ws, WHITEBOARD_PANE_ID, {
      blocked: blocked || turnedAway.has(msg.card),
      boardBusy,
      alreadyShowing: !blocked && !boardCovered && currentCard === msg.card,
    });

    if (outcome.kind === 'noop') return reply('already_visible');
    if (outcome.kind === 'notice') {
      showNotice(msg, title);
      return reply('notice');
    }
    if (outcome.kind !== 'switch') workspace.applyPresentLayout(outcome.ws);
    const pane = panes[outcome.slot];
    if (!pane) return reply('unknown');
    pendingMount = msg;
    pane.presentBoardCard(msg.card, (open) => {
      if (pendingMount !== msg) return reply('unknown');
      pendingMount = null;
      if (!open || !canReceive(msg.floor)) return reply('unknown');
      const latest = cardTitle(msg.floor, msg.card);
      if (latest === undefined) return reply('unknown');
      if (document.hidden) {
        pendingHidden ??= msg;
        return reply('deferred');
      }
      const at = paneOf(workspace.ws, WHITEBOARD_PANE_ID);
      if (at < 0 || panes[at] !== pane) return reply('unknown');
      if (pane.el.contains(document.activeElement) || isBlocked() || (ws.maximized !== null && ws.maximized !== at) || turnedAway.has(msg.card)) {
        showNotice(msg, latest);
        return reply('notice');
      }
      if (!open()) return reply('unknown');
      if (outcome.kind === 'switch') showNotice(msg, latest, { previousCard: currentCard });
      reply('opened');
    });
  }

  function receive(msg: PresentMsg) {
    if (!canReceive(msg.floor)) return;
    let receipt = msg.receipt;
    let timer: number | undefined;
    const reply = (placement: PresentPlacement) => {
      if (!receipt) return;
      clearTimeout(timer);
      connection.net.send({ t: 'whiteboard.receipt', receipt, placement });
      receipt = undefined;
    };
    if (document.hidden) {
      pendingHidden = msg;
      return reply('deferred');
    }
    decide(msg, reply);
    // A slow lazy import can finish after the server's receipt window. Never claim it opened early.
    if (receipt) timer = window.setTimeout(() => reply('deferred'), 1_000);
  }

  function onVisible() {
    notice.visibilityChanged();
    if (document.hidden || !pendingHidden) return;
    const next = pendingHidden;
    pendingHidden = null;
    decide(next, () => {});
  }

  function onHidden() {
    notice.visibilityChanged();
  }

  function onFloorChange(floor: string) {
    if (pendingHidden && pendingHidden.floor !== floor) pendingHidden = null;
    if (pendingMount && pendingMount.floor !== floor) pendingMount = null;
    noticeCard = null;
    notice.clear();
  }

  function onBoardUpdate() {
    if (pendingHidden && cardTitle(pendingHidden.floor, pendingHidden.card) === undefined) pendingHidden = null;
    if (pendingMount && cardTitle(pendingMount.floor, pendingMount.card) === undefined) pendingMount = null;
    if (noticeCard && cardTitle(noticeCard.floor, noticeCard.card) === undefined) {
      noticeCard = null;
      notice.clear();
    }
  }

  function clearNoticeIf(cardId: string) {
    if (noticeCard?.card !== cardId) return;
    noticeCard = null;
    notice.clear();
  }

  function onSubagentsChange() {
    if (store.subagents.presentCards === false) {
      pendingHidden = null;
      pendingMount = null;
      noticeCard = null;
      notice.clear();
    }
  }

  return {
    noticeEl: notice.el,
    receive,
    onVisible,
    onHidden,
    onFloorChange,
    onBoardUpdate,
    onSubagentsChange,
    markTurnedAway: (cardId: string) => {
      turnedAway.add(cardId);
      clearNoticeIf(cardId);
    },
    clearTurnedAway: (cardId: string) => {
      turnedAway.clear(cardId);
      clearNoticeIf(cardId);
    },
  };
}
