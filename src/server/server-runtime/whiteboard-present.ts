import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { PRESENT_PLACEMENTS, type ClientMsg, type PresentPlacement } from '../../shared/protocol.js';
import { findCard } from '../../shared/whiteboard.js';
import type { Floor } from '../floor.js';
import type { Subagents } from '../subagents.js';
import type { WebCompanion } from '../web-companion.js';
import type { Client, SendTo } from './client.js';

export const PRESENT_CARD_COOLDOWN_MS = 30_000;
export const PRESENT_FLOOR_COOLDOWN_MS = 10_000;
export const PRESENT_RECEIPT_MS = 1_500;

export interface PresentCaller {
  id: string;
  name: string;
  color: string;
}

type NotSent = { status: 'off'; reason: 'setting' | 'companion' } | { status: 'no_companion' } | { status: 'suppressed'; scope: 'card' | 'floor' };
export type PresentResult = { status: 'sent'; placement: PresentPlacement } | NotSent;
type Receipt = Extract<ClientMsg, { t: 'whiteboard.receipt' }>;

interface PendingPresent {
  floor: { id: string; name: string };
  card: string;
  caller: PresentCaller;
}

export interface WhiteboardPresenter {
  present(floor: { id: string; name: string }, card: string, caller: PresentCaller): Promise<PresentResult>;
  receive(client: Client, msg: Receipt): void;
  /** Hold one pending present per card for an app card's first good build; setting, cooldowns and recipients run at flush time. */
  queuePending(floor: { id: string; name: string }, card: string, caller: PresentCaller): void;
  /** Deliver the card's pending present if the card still exists; undefined when none was pending or the card is gone. */
  flushPending(floorId: string, card: string): NotSent | { status: 'sent' } | undefined;
  /** Drop any pending present for a removed or failed card. */
  dropPending(floorId: string, card: string): boolean;
  /** Drop all pending presents (e.g. when presentCards is turned off). */
  clearPending(): void;
  /** Drop all pending presents for a closed floor. */
  dropFloor(floorId: string): void;
}

interface PresenterDependencies {
  subagents: Pick<Subagents, 'settings'>;
  companion: Pick<WebCompanion, 'on'>;
  clients: ReadonlyMap<string, Client>;
  sendTo: SendTo;
  hasCard?: (floorId: string, card: string) => boolean;
  now?: () => number;
}

const cardKey = (floorId: string, card: string) => `${floorId}:${card}`;

/**
 * Delivers transient `whiteboard.present` events to owner web companion sockets on the card's floor,
 * enforcing the setting, web-companion switch, and in-memory per-card (30s) and per-floor (10s) cooldowns.
 */
export function createWhiteboardPresenter({ subagents, companion, clients, sendTo, hasCard, now = Date.now }: PresenterDependencies): WhiteboardPresenter {
  const cardAt = new Map<string, number>();
  const floorAt = new Map<string, number>();
  const pending = new Map<string, PendingPresent>();
  const receipts = new Map<string, (client: Client, placement: PresentPlacement) => void>();

  function eligible(client: Client, floor: string) {
    return client.dashboard && !client.guest && !client.phoneSizes && client.floor === floor && client.ws.readyState === WebSocket.OPEN;
  }

  function collect(id: string, floor: string, recipients: Client[]) {
    return new Promise<PresentPlacement>((resolve) => {
      const waiting = new Set(recipients);
      let best: PresentPlacement = 'unknown';
      function finish() {
        clearTimeout(timer);
        receipts.delete(id);
        resolve(best);
      }
      const timer = setTimeout(finish, PRESENT_RECEIPT_MS);
      receipts.set(id, (client, placement) => {
        if (clients.get(client.id) !== client || !eligible(client, floor) || !PRESENT_PLACEMENTS.includes(placement) || !waiting.delete(client)) return;
        if (PRESENT_PLACEMENTS.indexOf(placement) < PRESENT_PLACEMENTS.indexOf(best)) best = placement;
        if (best === 'opened' || !waiting.size) finish();
      });
    });
  }

  function receive(client: Client, msg: Receipt) {
    receipts.get(msg.receipt)?.(client, msg.placement);
  }

  function dispatch({ floor, card, caller }: PendingPresent, withReceipt: boolean): NotSent | { status: 'sent'; placement?: Promise<PresentPlacement> } {
    if (!subagents.settings.presentCards) return { status: 'off', reason: 'setting' };
    if (!companion.on) return { status: 'off', reason: 'companion' };

    const at = now();
    const key = cardKey(floor.id, card);
    const prevCard = cardAt.get(key);
    if (prevCard !== undefined && at - prevCard < PRESENT_CARD_COOLDOWN_MS) return { status: 'suppressed', scope: 'card' };
    const prevFloor = floorAt.get(floor.id);
    if (prevFloor !== undefined && at - prevFloor < PRESENT_FLOOR_COOLDOWN_MS) return { status: 'suppressed', scope: 'floor' };

    const recipients: Client[] = [];
    for (const c of clients.values()) if (eligible(c, floor.id)) recipients.push(c);
    if (!recipients.length) return { status: 'no_companion' };

    const receipt = withReceipt ? randomUUID() : undefined;
    const placement = receipt && collect(receipt, floor.id, recipients);
    const msg = {
      t: 'whiteboard.present' as const,
      floor: floor.id,
      card,
      by: { id: caller.id, name: caller.name, color: caller.color },
      ...(receipt ? { receipt } : {}),
    };
    cardAt.set(key, at);
    floorAt.set(floor.id, at);
    for (const c of recipients) sendTo(c, msg);
    return placement ? { status: 'sent', placement } : { status: 'sent' };
  }

  async function present(floor: PendingPresent['floor'], card: string, caller: PresentCaller): Promise<PresentResult> {
    const result = dispatch({ floor, card, caller }, true);
    if (result.status !== 'sent') return result;
    return { status: 'sent', placement: (await result.placement) ?? 'unknown' };
  }

  function queuePending(floor: { id: string; name: string }, card: string, caller: PresentCaller): void {
    pending.set(cardKey(floor.id, card), {
      floor: { id: floor.id, name: floor.name },
      card,
      caller: { id: caller.id, name: caller.name, color: caller.color },
    });
  }

  function flushPending(floorId: string, card: string) {
    const key = cardKey(floorId, card);
    const entry = pending.get(key);
    if (!entry) return undefined;
    pending.delete(key);
    if (hasCard && !hasCard(floorId, card)) return undefined;
    return dispatch(entry, false);
  }

  function dropPending(floorId: string, card: string): boolean {
    return pending.delete(cardKey(floorId, card));
  }

  function clearPending(): void {
    pending.clear();
  }

  function dropFloor(floorId: string): void {
    const prefix = `${floorId}:`;
    floorAt.delete(floorId);
    for (const key of cardAt.keys()) if (key.startsWith(prefix)) cardAt.delete(key);
    for (const key of pending.keys()) if (key.startsWith(prefix)) pending.delete(key);
  }

  return { present, receive, queuePending, flushPending, dropPending, clearPending, dropFloor };
}

export function floorHasCard(floors: ReadonlyMap<string, Floor>, floorId: string, card: string): boolean {
  const floor = floors.get(floorId);
  return Boolean(floor && findCard(floor.whiteboard.board, card));
}
