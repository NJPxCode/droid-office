import type http from 'node:http';
import { WebSocketServer } from 'ws';
import { isGuestRequest } from '../lan.js';
import { GUEST_WS_PROTOCOL } from '../../shared/guest-links.js';
import { sameOrigin, refuseUpgrade } from './http-utils.js';

import type { Config } from '../config.js';
import type { GuestLinks } from '../guest-links.js';
import type { WebCompanion } from '../web-companion.js';
import type { DevicesStore } from '../devices.js';
import type { createAccess } from './access.js';
import type { SocketConnection } from './ws-connection.js';

interface SocketUpgradeDependencies {
  server: http.Server;
  guestLinks: GuestLinks;
  onConnection: SocketConnection;
  access: ReturnType<typeof createAccess>['access'];
  cfg: Config;
  companion: WebCompanion;
  devices: DevicesStore;
}

export function registerSocketUpgrade({ server, guestLinks, onConnection, access, cfg, companion, devices }: SocketUpgradeDependencies) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    // Keep server deflate context across frames so delta payloads and repeated JSON field names share the LZ77 window.
    perMessageDeflate: {
      zlibDeflateOptions: { level: 3, memLevel: 7 },
      zlibInflateOptions: { chunkSize: 16 * 1024 },
    },
    // A guest page offers [GUEST_WS_PROTOCOL, token]: answer with the protocol, never the token. Everyone else keeps ws's default (the first offered).
    handleProtocols: (protocols, req) => (isGuestRequest(req) ? (protocols.has(GUEST_WS_PROTOCOL) ? GUEST_WS_PROTOCOL : false) : (protocols.values().next().value ?? false)),
  });
  /** Whether an upgrade offers the guest subprotocol, which only the guest backend answers. */
  const offersGuestProtocol = (req: http.IncomingMessage) =>
    String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .some((p) => p.trim() === GUEST_WS_PROTOCOL);
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://x');
    } catch {
      socket.destroy();
      return;
    }
    // The socket is the office page's own: this start's token (or loopback) plus a matching Origin
    // (see sameOrigin), or a paired phone. A phone's device token in the Authorization header skips
    // the Origin check: a browser can't set that header on a WebSocket, so no web page can send it.
    // `?d=` can come from a page, so it doesn't. One check per connection; nothing per message.
    if (url.pathname !== '/ws') return refuseUpgrade(socket);
    // The guest backend (guest-funnel.ts) checked Host and Origin; a guest authenticates only with its share link's token.
    if (isGuestRequest(req)) {
      const verdict = guestLinks.authenticate(req, url);
      if (!verdict.ok) return refuseUpgrade(socket);
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url, undefined, verdict.grant));
      return;
    }
    // A share link's token opens nothing outside the guest backend.
    if (offersGuestProtocol(req)) return refuseUpgrade(socket);
    const gate = access(req, url);
    // A rebound Host matches its own Origin, so sameOrigin is not enough on a loopback socket.
    if (gate.rebound) return refuseUpgrade(socket, 403);
    if (!gate.ok || (!(gate.device && gate.header) && !sameOrigin(req, cfg))) return refuseUpgrade(socket);
    if (!companion.on && (gate.device?.kind === 'browser' || url.searchParams.get('client') === 'dashboard')) return refuseUpgrade(socket);
    if (gate.device) devices.seen(gate.device.id);
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url, gate.device));
  });
}
