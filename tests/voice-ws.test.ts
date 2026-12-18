import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/server/config.js';
import { startServer } from '../src/server/server.js';
import { GUEST_WS_PROTOCOL } from '../src/shared/guest-links.js';
import { VOICE_CALL_PATH } from '../src/shared/voice-wire.js';
async function startOffice(t: { after(fn: () => unknown): unknown }) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'voice-ws-'));
  const cfg = loadConfig(['--home', home, '--projects', home, '--weather', 'clear', '--host', '127.0.0.1']);
  // The office's own key would let a call reach Gemini; these tests stop at the office.
  void ((cfg.port = 0), (cfg.geminiLiveKey = undefined));
  const office = await startServer(cfg);
  t.after(async () => {
    const done = once(office.server, 'close');
    void (office.shutdown(), office.server.closeAllConnections(), await done, await delay(100));
    rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return `127.0.0.1:${(office.server.address() as AddressInfo).port}`;
}
/** Opens the call socket: the upgrade's refusal status, or every JSON message until the office closes it. */
const call = (url: string, opts: { headers?: Record<string, string>; protocols?: string[] } = {}) =>
  new Promise<{ status?: number; got: { t: string; text?: string }[] }>((resolve) => {
    const ws = new WebSocket(url, opts.protocols ?? [], { headers: opts.headers });
    const got: { t: string; text?: string }[] = [];
    ws.on('message', (raw, binary) => void (!binary && got.push(JSON.parse(String(raw)))));
    ws.once('unexpected-response', (_req, res) => void (resolve({ status: res.statusCode, got }), ws.terminate()));
    ws.once('close', () => resolve({ got }));
    ws.once('error', () => resolve({ status: -1, got }));
  });
test('only the owner reaches an office-hosted call: a paired phone by header or the office’s own page, never a guest, a link token or another site’s page', { timeout: 60_000 }, async (t) => {
  const host = await startOffice(t);
  const base = `http://${host}`;
  const voice = `ws://${host}${VOICE_CALL_PATH}`;
  const paired = (await (await fetch(`${base}/api/mobile/pair`, { method: 'POST', body: '{"device":"Pixel"}' })).json()) as { deviceId: string; token: string };
  const bearer = { authorization: `Bearer ${paired.token}` };
  // An owner's call gets as far as Gemini's key: the office says why it can't start and hangs up.
  const noKey = 'Calls need a Gemini key. Connect one in the office under Settings → Voice calls.';
  const phone = await call(voice, { headers: bearer });
  void (assert.equal(phone.status, undefined), assert.equal(phone.got.at(-1)?.t, 'ended'), assert.equal(phone.got.at(-1)?.text, noKey));
  const page = await call(voice, { headers: { origin: base } });
  assert.equal(page.got.at(-1)?.text, noKey, 'the office’s own page can call too');
  assert.equal((await call(voice)).status, 401, 'no credentials');
  assert.equal((await call(`${voice}?d=${paired.token}`)).status, 401, 'a device token in the query is a link, not the phone');
  assert.equal((await call(voice, { headers: { origin: 'http://evil.test' } })).status, 401, 'another site’s page is not the office’s own');
  assert.equal((await call(voice, { headers: { origin: base }, protocols: [GUEST_WS_PROTOCOL, 'guest-token'] })).status, 401, 'a guest never calls');
  assert.equal((await call(`ws://${host}/ws/voice-not`, { headers: bearer })).status, 401);
  // Forgetting the phone refuses its next call at once.
  assert.equal((await fetch(`${base}/api/mobile/devices/${paired.deviceId}`, { method: 'DELETE', headers: { origin: base } })).status, 200);
  assert.equal((await call(voice, { headers: bearer })).status, 401);
});
