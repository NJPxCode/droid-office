import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { PROMPT_IMAGES_MAX, PROMPT_IMAGE_ID } from '../../shared/drops.js';
import type { Config } from '../config.js';
import type { Floor } from '../floor.js';
import { isLocalRequest, loopbackHost } from '../lan.js';
import { cardResponse, type CardResponse } from '../whiteboard.js';
export const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
export const repoOf = (v: unknown) => str(v, 64) || undefined;
export const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export const imageIds = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, 16)).filter((x) => PROMPT_IMAGE_ID.test(x)))].slice(0, PROMPT_IMAGES_MAX) : []);
export const readBody = (req: http.IncomingMessage, limit = 1024 * 1024): Promise<string> => readBytes(req, limit).then((b) => b.toString('utf8'));
export function readBytes(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    void (req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) void (reject(new Error('too large')), req.destroy());
      else chunks.push(c);
    }),
    req.on('end', () => resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}
export async function readUpload(req: http.IncomingMessage, res: http.ServerResponse, limit: number, tooBig: string): Promise<Buffer | undefined> {
  if (Number(req.headers['content-length']) > limit) return send(res, 413, { error: tooBig }), undefined;
  try {
    return await readBytes(req, limit);
  } catch (err) {
    return send(res, (err as Error).message === 'too large' ? 413 : 400, { error: (err as Error).message === 'too large' ? tooBig : 'Bad request' }), undefined;
  }
}
export async function readJsonObj(req: http.IncomingMessage, limit: number): Promise<Record<string, unknown> | undefined> {
  try {
    const raw: unknown = JSON.parse(await readBody(req, limit));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  } catch {
    return undefined;
  }
}
export function sameOrigin(req: http.IncomingMessage, cfg: Config): boolean {
  const origin = req.headers.origin;
  const host = (cfg.trustProxy && (req.headers['x-forwarded-host'] as string)) || req.headers.host;
  try {
    return !!origin && new URL(origin).host === host;
  } catch {
    return false;
  }
}
export const statusRequest = (req: http.IncomingMessage): boolean => isLocalRequest(req) && loopbackHost(req.headers.host) && !req.headers.origin;
export const refuseUpgrade = (socket: Duplex, status = 401) => void void (socket.write(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Unauthorized'}\r\nConnection: close\r\n\r\n`), socket.destroy());
export function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  void (res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }), res.end(JSON.stringify(body)));
}
export function sendSandboxed(res: http.ServerResponse, type: string, body: Buffer, cache = 'no-store', inlineStyle = true) {
  res.writeHead(200, {
    'content-type': type,
    'content-length': String(body.length),
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'content-security-policy': inlineStyle ? "default-src 'none'; style-src 'unsafe-inline'; sandbox" : "default-src 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
  });
  res.end(body);
}
export async function serveCardFrom(req: http.IncomingMessage, res: http.ServerResponse, floors: Map<string, Floor>, rest: string, allowFloor?: (floorId: string) => boolean) {
  const slash = rest.indexOf('/');
  const cap = slash < 0 ? rest : rest.slice(0, slash);
  let rel: string;
  try {
    rel =
      slash < 0
        ? ''
        : rest
            .slice(slash + 1)
            .split('/')
            .map(decodeURIComponent)
            .join('/');
  } catch {
    rel = '\0';
  }
  const ifRange = req.headers['if-range'];
  const opts = { method: req.method, ifNoneMatch: req.headers['if-none-match'], range: req.headers.range, ifRange: Array.isArray(ifRange) ? ifRange[0] : ifRange };
  let out: CardResponse | undefined;
  if (/^[ks][A-Za-z0-9_-]{20,80}$/.test(cap))
    for (const f of floors.values()) {
      if (allowFloor && !allowFloor(f.id)) continue;
      if ((out = await f.whiteboard.readCard(cap, rel, opts))) break;
    }
  void ((out ??= cardResponse(undefined, rel, () => undefined, opts)), res.writeHead(out.status, out.headers), res.end(out.body));
}
