import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OFFICE_MCP_PATH, type OfficeMcpServer } from '../office-mcp/index.js';
import { PREVIEW_PATH } from '../whiteboard/preview.js';
import type { WorkerManager } from '../workers.js';
import { readBody, send } from './http-utils.js';
export async function startAgentEvents({ dataDir, workersOf, notifyWorker }: { dataDir: string; workersOf(id: string): WorkerManager | undefined; notifyWorker(workerId: string): void }) {
  let officeMcp: OfficeMcpServer | undefined;
  const hookServer = http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      return send(res, 400, {});
    }
    if (url.pathname === OFFICE_MCP_PATH || url.pathname.startsWith(PREVIEW_PATH))
      return !officeMcp ? send(res, 503, { error: 'Office MCP is starting' }) : url.pathname === OFFICE_MCP_PATH ? officeMcp.handle(req, res) : officeMcp.previews.serve(req, res, url);
    if (req.method !== 'POST' || url.pathname !== '/hooks/droid') return send(res, 404, { ok: false });
    let payload: unknown = {};
    try {
      const body = await readBody(req);
      payload = body ? JSON.parse(body) : {};
    } catch {
      return send(res, 400, { ok: false });
    }
    const workerId = url.searchParams.get('worker') ?? '';
    const workers = workersOf(workerId);
    if (!workers) return send(res, 401, {});
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const reply = workers.hookReply(workerId, token, url.searchParams.get('event') ?? '', payload, Number(url.searchParams.get('v')) || 0);
    if (reply === undefined) return send(res, 401, {});
    void (notifyWorker(workerId), res.writeHead(200, { 'content-type': reply ? 'application/json' : 'text/plain' }), res.end(reply));
  });
  const hookPortPath = path.join(dataDir, 'hook-port');
  hookServer.once('close', () => officeMcp?.previews.close());
  const listenHooks = (port: number) => new Promise<void>((resolve, reject) => void (hookServer.once('error', reject), hookServer.listen(port, '127.0.0.1', () => (hookServer.off('error', reject), resolve()))));
  let lastHookPort = 0;
  try {
    lastHookPort = Number(readFileSync(hookPortPath, 'utf8')) || 0;
  } catch {}
  await listenHooks(lastHookPort).catch(() => listenHooks(0));
  const hookPort = (hookServer.address() as { port: number }).port;
  return writeFileSync(hookPortPath, String(hookPort), { mode: 0o600 }), { hookServer, hookPort, setOfficeMcp: (server: OfficeMcpServer) => (officeMcp = server) };
}
