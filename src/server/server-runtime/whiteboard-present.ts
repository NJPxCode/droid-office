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
export type PresentCaller = { id: string; name: string; color: string };
type NotSent = { status: 'off'; reason: 'setting' | 'companion' } | { status: 'no_companion' } | { status: 'suppressed'; scope: 'card' | 'floor' };
export type PresentResult = { status: 'sent'; placement: PresentPlacement } | NotSent;
type Receipt = Extract<ClientMsg, { t: 'whiteboard.receipt' }>;
type PendingPresent = { floor: { id: string; name: string }; card: string; caller: PresentCaller };
export type WhiteboardPresenter = {
  present(floor: { id: string; name: string }, card: string, caller: PresentCaller): Promise<PresentResult>;
  receive(client: Client, msg: Receipt): void;
  queuePending(floor: { id: string; name: string }, card: string, caller: PresentCaller): void;
  flushPending(floorId: string, card: string): NotSent | { status: 'sent' } | undefined;
  dropPending(floorId: string, card: string): boolean;
  clearPending(): void;
  dropFloor(floorId: string): void;
};
const cardKey = (floorId: string, card: string) => `${floorId}:${card}`;
export function createWhiteboardPresenter({
  subagents,
  companion,
  clients,
  sendTo,
  hasCard,
  now = Date.now,
}: {
  subagents: Pick<Subagents, 'settings'>;
  companion: Pick<WebCompanion, 'on'>;
  clients: ReadonlyMap<string, Client>;
  sendTo: SendTo;
  hasCard?: (floorId: string, card: string) => boolean;
  now?: () => number;
}): WhiteboardPresenter {
  const cardAt = new Map<string, number>();
  const floorAt = new Map<string, number>();
  const pending = new Map<string, PendingPresent>();
  const receipts = new Map<string, (client: Client, placement: PresentPlacement) => void>();
  const eligible = (c: Client, floor: string) => c.dashboard && !c.guest && !c.phoneSizes && c.floor === floor && c.ws.readyState === WebSocket.OPEN;
  function collect(id: string, floor: string, recipients: Client[]) {
    return new Promise<PresentPlacement>((resolve) => {
      const waiting = new Set(recipients);
      let best: PresentPlacement = 'unknown';
      const finish = () => (clearTimeout(timer), receipts.delete(id), resolve(best));
      const timer = setTimeout(finish, PRESENT_RECEIPT_MS);
      receipts.set(id, (client, placement) => {
        if (clients.get(client.id) !== client || !eligible(client, floor) || !PRESENT_PLACEMENTS.includes(placement) || !waiting.delete(client)) return;
        if (PRESENT_PLACEMENTS.indexOf(placement) < PRESENT_PLACEMENTS.indexOf(best)) best = placement;
        if (best === 'opened' || !waiting.size) finish();
      });
    });
  }
  function dispatch({ floor, card, caller }: PendingPresent, withReceipt: boolean): NotSent | { status: 'sent'; placement?: Promise<PresentPlacement> } {
    if (!subagents.settings.presentCards) return { status: 'off', reason: 'setting' };
    if (!companion.on) return { status: 'off', reason: 'companion' };
    const at = now();
    const key = cardKey(floor.id, card);
    if (at - (cardAt.get(key) ?? -Infinity) < PRESENT_CARD_COOLDOWN_MS) return { status: 'suppressed', scope: 'card' };
    if (at - (floorAt.get(floor.id) ?? -Infinity) < PRESENT_FLOOR_COOLDOWN_MS) return { status: 'suppressed', scope: 'floor' };
    const recipients = [...clients.values()].filter((c) => eligible(c, floor.id));
    if (!recipients.length) return { status: 'no_companion' };
    const receipt = withReceipt ? randomUUID() : undefined;
    const placement = receipt && collect(receipt, floor.id, recipients);
    const msg = { t: 'whiteboard.present' as const, floor: floor.id, card, by: { id: caller.id, name: caller.name, color: caller.color }, ...(receipt ? { receipt } : {}) };
    void (cardAt.set(key, at), floorAt.set(floor.id, at));
    for (const c of recipients) sendTo(c, msg);
    return placement ? { status: 'sent', placement } : { status: 'sent' };
  }
  return {
    async present(floor, card, caller) {
      const result = dispatch({ floor, card, caller }, true);
      return result.status !== 'sent' ? result : { status: 'sent', placement: (await result.placement) ?? 'unknown' };
    },
    receive: (client, msg) => receipts.get(msg.receipt)?.(client, msg.placement),
    queuePending: (floor, card, caller) => void pending.set(cardKey(floor.id, card), { floor: { id: floor.id, name: floor.name }, card, caller: { id: caller.id, name: caller.name, color: caller.color } }),
    flushPending(floorId, card) {
      const key = cardKey(floorId, card);
      const entry = pending.get(key);
      return !entry ? undefined : (pending.delete(key), hasCard && !hasCard(floorId, card) ? undefined : dispatch(entry, false));
    },
    dropPending: (floorId, card) => pending.delete(cardKey(floorId, card)),
    clearPending: () => pending.clear(),
    dropFloor(floorId) {
      const prefix = `${floorId}:`;
      floorAt.delete(floorId);
      for (const map of [cardAt, pending]) for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    },
  };
}
export const floorHasCard = (floors: ReadonlyMap<string, Floor>, floorId: string, card: string): boolean => Boolean(floors.get(floorId) && findCard(floors.get(floorId)!.whiteboard.board, card));
