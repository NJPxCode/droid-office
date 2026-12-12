import { WebSocket } from 'ws';
import { findCard } from '../../shared/whiteboard.js';
import type { Floor } from '../floor.js';
import type { Subagents } from '../subagents.js';
import type { WebCompanion } from '../web-companion.js';
import type { Client, SendTo } from './client.js';

export const PRESENT_CARD_COOLDOWN_MS = 30_000;
export const PRESENT_FLOOR_COOLDOWN_MS = 10_000;

export interface PresentCaller {
  id: string;
  name: string;
  color: string;
}

export type PresentResult = { status: 'sent' } | { status: 'off'; reason: 'setting' | 'companion' } | { status: 'no_companion' } | { status: 'suppressed'; scope: 'card' | 'floor' };

interface PendingPresent {
  floor: { id: string; name: string };
  card: string;
  caller: PresentCaller;
}

export interface WhiteboardPresenter {
  present(floor: { id: string; name: string }, card: string, caller: PresentCaller): PresentResult;
  /** Hold one pending present per card for an app card's first good build; setting, cooldowns and recipients run at flush time. */
  queuePending(floor: { id: string; name: string }, card: string, caller: PresentCaller): void;
  /** Deliver the card's pending present if the card still exists; undefined when none was pending or the card is gone. */
  flushPending(floorId: string, card: string): PresentResult | undefined;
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

  function present(floor: { id: string; name: string }, card: string, caller: PresentCaller): PresentResult {
    if (!subagents.settings.presentCards) return { status: 'off', reason: 'setting' };
    if (!companion.on) return { status: 'off', reason: 'companion' };

    const at = now();
    const key = cardKey(floor.id, card);
    const prevCard = cardAt.get(key);
    if (prevCard !== undefined && at - prevCard < PRESENT_CARD_COOLDOWN_MS) return { status: 'suppressed', scope: 'card' };
    const prevFloor = floorAt.get(floor.id);
    if (prevFloor !== undefined && at - prevFloor < PRESENT_FLOOR_COOLDOWN_MS) return { status: 'suppressed', scope: 'floor' };

    const recipients: Client[] = [];
    for (const c of clients.values()) {
      if (c.dashboard && !c.guest && c.floor === floor.id && c.ws.readyState === WebSocket.OPEN) recipients.push(c);
    }
    if (!recipients.length) return { status: 'no_companion' };

    const msg = {
      t: 'whiteboard.present' as const,
      floor: floor.id,
      card,
      by: { id: caller.id, name: caller.name, color: caller.color },
    };
    for (const c of recipients) sendTo(c, msg);
    cardAt.set(key, at);
    floorAt.set(floor.id, at);
    return { status: 'sent' };
  }

  function queuePending(floor: { id: string; name: string }, card: string, caller: PresentCaller): void {
    pending.set(cardKey(floor.id, card), {
      floor: { id: floor.id, name: floor.name },
      card,
      caller: { id: caller.id, name: caller.name, color: caller.color },
    });
  }

  function flushPending(floorId: string, card: string): PresentResult | undefined {
    const key = cardKey(floorId, card);
    const entry = pending.get(key);
    if (!entry) return undefined;
    pending.delete(key);
    if (hasCard && !hasCard(floorId, card)) return undefined;
    return present(entry.floor, entry.card, entry.caller);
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

  return { present, queuePending, flushPending, dropPending, clearPending, dropFloor };
}

export function floorHasCard(floors: ReadonlyMap<string, Floor>, floorId: string, card: string): boolean {
  const floor = floors.get(floorId);
  return Boolean(floor && findCard(floor.whiteboard.board, card));
}
