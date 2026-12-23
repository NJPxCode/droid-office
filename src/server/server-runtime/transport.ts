import { WebSocket } from 'ws';
import type { Floor } from '../floor.js';
import type { DevicesStore } from '../devices.js';
import type { WorkerManager } from '../workers.js';
import type { ServerMsg } from '../../shared/protocol.js';
import { guestOutbound, type GuestNamed, type GuestSendContext } from '../../shared/guest-policy.js';
import type { Client } from './client.js';
import { guestWorld } from './guest-gate.js';
const SLOW_CLIENT_BYTES = 8 * 1024 * 1024;
const DROP_BYTES = 4 * 1024 * 1024;
export function createClientTransport({ clients, floors, sent }: { clients: Map<string, Client>; floors: Map<string, Floor>; sent?(client: Client, message: ServerMsg): void }) {
  const world = guestWorld(floors);
  const encoder = (msg: ServerMsg, ctx: Omit<GuestSendContext, 'here'>) => {
    let json: string | undefined;
    let preview: string | undefined;
    return (c: Client) => {
      if (c.guest) {
        const out = guestOutbound(c.guest, msg, { ...ctx, here: c.floor }, world);
        if (out !== msg) return out && JSON.stringify(out);
      }
      // Companions draw the styled grid. Only the office laptop needs the rows
      // above it and Kitty bitmaps. Raw TTY gets its own complete checkpoint.
      if (msg.t === 'screen' && (c.dashboard || c.device) && (msg.above || msg.images || msg.placements)) return (preview ??= JSON.stringify({ ...msg, above: undefined, placements: undefined, images: undefined }));
      return (json ??= JSON.stringify(msg));
    };
  };
  const sendFrame = (c: Client, frame: string) => c.ws.send(frame, { compress: frame.length >= 256 || Buffer.byteLength(frame) >= 256 });
  const sendTo = (c: Client, msg: ServerMsg) => {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    const json = encoder(msg, { via: 'direct' })(c);
    if (json) void (sendFrame(c, json), sent?.(c, msg));
  };
  const fanout = (msg: ServerMsg, match: (c: Client) => boolean, ctx: Omit<GuestSendContext, 'here'>, droppable: boolean): boolean => {
    const frameFor = encoder(msg, ctx);
    let dropped = false;
    for (const c of clients.values()) {
      if (!match(c) || c.ws.readyState !== WebSocket.OPEN) continue;
      if (droppable && c.ws.bufferedAmount > DROP_BYTES) {
        dropped = true;
        continue;
      }
      const frame = frameFor(c);
      if (frame) void (sendFrame(c, frame), sent?.(c, msg));
    }
    return dropped;
  };
  const broadcast = (msg: ServerMsg, except?: string, droppable = false, about?: readonly GuestNamed[]): boolean => fanout(msg, (c) => c.id !== except, { via: 'all', ...(about ? { about } : {}) }, droppable);
  const toFloor = (floor: Floor, msg: ServerMsg, droppable = false, about?: readonly GuestNamed[]): boolean => fanout(msg, (c) => c.floor === floor.id, { via: 'floor', floor: floor.id, ...(about ? { about } : {}) }, droppable);
  const termEvent = (event: Extract<ServerMsg, { t: 'term.data' | 'term.geometry' }>, connectionIds: string[]) => {
    let json: string | undefined;
    for (const id of connectionIds) {
      const c = clients.get(id);
      if (!c || c.guest || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.stale.has(event.workerId) || c.ws.bufferedAmount > SLOW_CLIENT_BYTES) c.stale.add(event.workerId);
      else sendFrame(c, (json ??= JSON.stringify(event)));
    }
  };
  const termData = (workerId: string, data: string, ids: string[]) => termEvent({ t: 'term.data', workerId, data }, ids);
  const termGeometry = (workerId: string, cols: number, rows: number, ids: string[]) => termEvent({ t: 'term.geometry', workerId, cols, rows }, ids);
  const offFloorThrottle = new Map<string, { lastAt: number; timer?: ReturnType<typeof setTimeout> }>();
  const clearOffFloorThrottle = (workerId: string) => void (clearTimeout(offFloorThrottle.get(workerId)?.timer), offFloorThrottle.delete(workerId));
  const flushOffFloorScreen = (floor: Floor, workerId: string) => {
    if (floors.get(floor.id) !== floor || floor.workers.get(workerId)?.status !== 'needs_input') return;
    let frameFor: ReturnType<typeof encoder> | undefined;
    for (const c of clients.values()) {
      if (c.floor === floor.id || c.ws.readyState !== WebSocket.OPEN || c.ws.bufferedAmount > DROP_BYTES) continue;
      if (!frameFor) {
        const frame = floor.workers.fullScreen(workerId);
        if (!frame) return;
        frameFor = encoder({ t: 'screen', workerId, ...frame, full: true }, { via: 'floor', floor: floor.id });
      }
      const out = frameFor(c);
      if (out) c.ws.send(out);
    }
  };
  const broadcastOffFloorScreen = (floor: Floor, workerId: string) => {
    const now = Date.now();
    const entry = offFloorThrottle.get(workerId);
    const elapsed = entry ? now - entry.lastAt : Infinity;
    if (elapsed >= 50) return clearTimeout(entry?.timer), offFloorThrottle.set(workerId, { lastAt: now }), flushOffFloorScreen(floor, workerId);
    if (entry?.timer) return;
    const timer = setTimeout(() => {
      const cur = offFloorThrottle.get(workerId);
      if (cur) void ((cur.timer = undefined), (cur.lastAt = Date.now()));
      flushOffFloorScreen(floor, workerId);
    }, 50 - elapsed);
    void (timer.unref(), offFloorThrottle.set(workerId, { lastAt: entry?.lastAt ?? now, timer }));
  };
  return {
    sendTo,
    broadcast,
    toFloor,
    termData,
    termGeometry,
    clearOffFloorThrottle,
    broadcastOffFloorScreen,
    clearOffFloorScreens() {
      for (const e of offFloorThrottle.values()) clearTimeout(e.timer);
      offFloorThrottle.clear();
    },
    startTimers(attachTerminal: (wid: string, c: Client) => ReturnType<WorkerManager['attach']>, devices: DevicesStore) {
      const resync = setInterval(() => {
        for (const c of clients.values()) {
          if (!c.stale.size || c.ws.bufferedAmount > SLOW_CLIENT_BYTES / 8) continue;
          for (const wid of c.stale) {
            const snap = c.attached.has(wid) ? attachTerminal(wid, c) : undefined;
            if (snap) sendTo(c, { t: 'term.snapshot', workerId: wid, ...snap });
            c.stale.delete(wid);
            if (c.ws.bufferedAmount > SLOW_CLIENT_BYTES / 8) break;
          }
        }
      }, 1000);
      const heartbeat = setInterval(() => {
        for (const c of clients.values()) {
          if (!c.isAlive) {
            c.ws.terminate();
            continue;
          }
          void ((c.isAlive = false), c.ws.ping());
          if (c.device) devices.seen(c.device);
        }
      }, 20_000);
      return () => (clearInterval(heartbeat), clearInterval(resync));
    },
  };
}
