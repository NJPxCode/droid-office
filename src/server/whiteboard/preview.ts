import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { findCard } from '../../shared/whiteboard.js';
import { readBody, send } from '../server-runtime/http-utils.js';
import { appSignature } from '../whiteboard-apps.js';
import type { PinnedCard, WhiteboardStore } from '../whiteboard.js';
import { encodePath, injectSdk } from './http.js';
import { previewPage, PREVIEW_DIAGNOSTICS, MAX_ERRORS, MAX_MESSAGE } from './preview-page.js';

export const PREVIEW_PATH = '/office/preview/';
const LIFETIME = 10 * 60_000;
const MAX_PREVIEWS = 16;
const key = () => randomBytes(24).toString('base64url');

export interface PreviewReport {
  contentRev: number;
  stale: boolean;
  connected: boolean;
  errors: string[];
}

interface Preview {
  store: WhiteboardStore;
  worker: string;
  pin: PinnedCard;
  host: string;
  assets: string;
  expiresAt: number;
  active(): boolean;
  connected: boolean;
  errors: string[];
  timer: NodeJS.Timeout;
}

/** A preview holds a snapshot lease, never a live card capability or an office credential. */
export class AppPreviews {
  private readonly sessions = new Set<Preview>();

  constructor(private readonly now = Date.now) {}

  private release(p: Preview) {
    clearTimeout(p.timer);
    this.sessions.delete(p);
    p.pin.release();
  }

  close() {
    for (const p of this.sessions) this.release(p);
  }

  private current(p: Preview) {
    const card = findCard(p.store.board, p.pin.card.id);
    if (!card?.link?.app || card.createdAt !== p.pin.card.createdAt || this.now() >= p.expiresAt || !p.active()) {
      this.release(p);
      return undefined;
    }
    return { stale: card.revs.content !== p.pin.key.content || card.link.status !== 'ok' || card.link.app.build?.state !== 'ok' };
  }

  private lookup(store: WhiteboardStore, worker: string, card: string) {
    return [...this.sessions].find((p) => p.store === store && p.worker === worker && p.pin.card.id === card);
  }

  report(store: WhiteboardStore, worker: string, card: string): PreviewReport | undefined {
    const p = this.lookup(store, worker, card);
    if (!p) return;
    const current = this.current(p);
    if (current) return { ...current, contentRev: p.pin.key.content, connected: p.connected, errors: [...p.errors] };
  }

  open(store: WhiteboardStore, worker: string, cardId: string, hookUrl: string, active: () => boolean) {
    const card = findCard(store.board, cardId);
    if (!card) return 'No such card. Use whiteboard_read to list cards.';
    const link = card.link;
    if (!link?.app) return 'Preview needs an app card. Use whiteboard_card action "init" with template "app".';
    const { build, builtSig } = link.app;
    if (link.status !== 'ok' || build?.state !== 'ok' || !builtSig || card.content?.format !== 'app') {
      return 'Preview needs a successful build. Check whiteboard_read for build status and errors, then retry.';
    }
    // A save can precede the file watcher's debounce, while the last build still says 'ok'.
    if (appSignature(link.path) !== builtSig) return 'The app changed since its last build. Wait for the rebuild, then request a new preview.';
    const pin = store.pin(cardId)!;
    const old = this.lookup(store, worker, cardId);
    if (old) this.release(old);
    if (this.sessions.size >= MAX_PREVIEWS) this.release(this.sessions.values().next().value!);
    const host = key();
    const expiresAt = this.now() + LIFETIME;
    const timer = setTimeout(() => this.release(session), LIFETIME).unref();
    const session: Preview = { store, worker, pin, host, assets: key(), active, connected: false, errors: [], expiresAt, timer };
    this.sessions.add(session);
    return { previewUrl: `${hookUrl}${PREVIEW_PATH}${host}`, expiresAt, contentRev: pin.key.content, rev: pin.rev };
  }

  async serve(req: IncomingMessage, res: ServerResponse, url: URL) {
    const origin = `http://127.0.0.1:${req.socket.localPort}`;
    if (`http://${req.headers.host}` !== origin) return send(res, 403, { error: 'Local previews only' });
    const [token, ...path] = url.pathname.slice(PREVIEW_PATH.length).split('/');
    // The opaque frame sees only its own file key. It cannot load the host's state or submit diagnostics directly.
    const p = [...this.sessions].find((s) => (path.length ? s.assets : s.host) === token);
    const current = p && this.current(p);
    if (!p || !current) return send(res, 404, { error: 'Preview expired or unavailable. Request a new preview.' });
    try {
      if (!path.length && req.method === 'POST') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return send(res, 403, {});
        const report = JSON.parse(await readBody(req, 4096));
        if (report?.connected === true) p.connected = true;
        if (typeof report?.error === 'string' && p.errors.length < MAX_ERRORS) p.errors.push(report.error.slice(0, MAX_MESSAGE));
        return send(res, 200, current);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, {});
      const { pin } = p;
      const entry = pin.card.content!.entry;
      if (!path.length) {
        if (url.searchParams.has('status')) return send(res, 200, current);
        const nonce = key();
        const page = previewPage(pin, `${PREVIEW_PATH}${p.assets}/${encodePath(entry)}`, nonce, current.stale, p.expiresAt);
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'content-security-policy': `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; frame-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`,
        });
        return res.end(req.method === 'GET' ? page : undefined);
      }
      const rel = path.map(decodeURIComponent).join('/');
      const frame = !rel || rel === entry;
      const out = await pin.serve(rel, frame ? {} : { method: req.method, range: req.headers.range });
      if (frame && out.status === 200) {
        out.body = Buffer.from(injectSdk(out.body.toString('utf8'), PREVIEW_DIAGNOSTICS));
        out.headers['content-length'] = String(out.body.length);
        delete out.headers.etag;
      }
      res.writeHead(out.status, { ...out.headers, 'cache-control': 'no-store' });
      return res.end(req.method === 'GET' ? out.body : undefined);
    } catch {
      return send(res, 400, { error: 'Invalid preview request' });
    }
  }
}
