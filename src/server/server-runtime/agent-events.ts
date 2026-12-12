import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OFFICE_MCP_PATH, type OfficeMcpServer } from '../office-mcp/index.js';
import { PREVIEW_PATH } from '../whiteboard/preview.js';
import { readBody, send } from './http-utils.js';
import type { WorkersOf } from './runtime-types.js';

interface AgentEventsDependencies {
  dataDir: string;
  workersOf: WorkersOf;
  notifyWorker(workerId: string): void;
}

/** Loopback-only listener for authenticated agent events and the Office MCP. */
export async function startAgentEvents({ dataDir, workersOf, notifyWorker }: AgentEventsDependencies) {
  let officeMcp: OfficeMcpServer | undefined;
  const hookServer = http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      return send(res, 400, {});
    }
    if (url.pathname === OFFICE_MCP_PATH || url.pathname.startsWith(PREVIEW_PATH)) {
      if (!officeMcp) return send(res, 503, { error: 'Office MCP is starting' });
      if (url.pathname !== OFFICE_MCP_PATH) return officeMcp.previews.serve(req, res, url);
      return officeMcp.handle(req, res);
    }
    if (req.method !== 'POST' || url.pathname !== '/hooks/droid') return send(res, 404, { ok: false });
    let payload: unknown = {};
    try {
      const body = await readBody(req);
      payload = body ? JSON.parse(body) : {};
    } catch {
      return send(res, 400, { ok: false });
    }
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const workerId = url.searchParams.get('worker') ?? '';
    const workers = workersOf(workerId);
    if (!workers) return send(res, 401, {});
    const event = url.searchParams.get('event') ?? '';
    // The hook command's version (see HOOK_VERSION): one from before it is 0, and doesn't print what it gets back.
    const version = Number(url.searchParams.get('v')) || 0;
    const reply = workers.hookReply(workerId, token, event, payload, version);
    if (reply === undefined) return send(res, 401, {});
    notifyWorker(workerId);
    // What the command prints is what its droid reads: nothing, or the office's hook output.
    res.writeHead(200, { 'content-type': reply ? 'application/json' : 'text/plain' });
    res.end(reply);
  });
  // Workers' terminals outlive a restart of the office (see ptys.ts) with this address in their
  // environment, so listen where the last office did when that port is free.
  const hookPortPath = path.join(dataDir, 'hook-port');
  hookServer.once('close', () => officeMcp?.previews.close());
  const listenHooks = (port: number) =>
    new Promise<void>((resolve, reject) => {
      hookServer.once('error', reject);
      hookServer.listen(port, '127.0.0.1', () => {
        hookServer.off('error', reject);
        resolve();
      });
    });
  let lastHookPort = 0;
  try {
    lastHookPort = Number(readFileSync(hookPortPath, 'utf8')) || 0;
  } catch {
    // first start
  }
  await listenHooks(lastHookPort).catch(() => listenHooks(0));
  const hookPort = (hookServer.address() as { port: number }).port;
  writeFileSync(hookPortPath, String(hookPort), { mode: 0o600 });

  return {
    hookServer,
    hookPort,
    setOfficeMcp: (server: OfficeMcpServer) => {
      officeMcp = server;
    },
  };
}
