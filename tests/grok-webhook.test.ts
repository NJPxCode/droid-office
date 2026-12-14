import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildGrokWebhookPayload, buildTeamWebhookItem, redactWebhookSecret, sendGrokWebhook, type GrokWebhookPayload } from '../src/server/grok-webhook.js';
import { GROK_BOTS_FILE, RemoteWorkers } from '../src/server/remote-workers.js';
import { validateGrokWebhookUrl } from '../src/shared/remote-mcp.js';
type Cleanup = { after(fn: () => void | Promise<void>): void };
const DUMMY_TOKEN = 'crsr_test_0123456789abcdef0123456789abcdef';
async function listening(t: Cleanup, server: Server): Promise<string> {
  void (server.listen(0, '127.0.0.1'), await once(server, 'listening'), t.after(async () => void (server.closeAllConnections(), await new Promise<void>((resolve) => server.close(() => resolve())))));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function startWebhookReceiver(t: Cleanup) {
  const received: { method?: string; url?: string; headers: IncomingHttpHeaders; body: GrokWebhookPayload }[] = [];
  let responder: (reqBody: GrokWebhookPayload, headers: IncomingHttpHeaders) => { status: number; body: string; location?: string } = () => ({ status: 200, body: JSON.stringify({ accepted: true }) });
  let waiter: (() => void) | undefined;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: GrokWebhookPayload;
      try {
        parsed = JSON.parse(raw) as GrokWebhookPayload;
      } catch {
        void (res.writeHead(400, { 'Content-Type': 'application/json' }), res.end(JSON.stringify({ error: 'invalid JSON' })), waiter?.());
        return;
      }
      received.push({ method: req.method, url: req.url, headers: req.headers, body: parsed });
      const out = responder(parsed, req.headers);
      if (out.location) res.setHeader('Location', out.location);
      void (res.writeHead(out.status, { 'Content-Type': 'application/json' }), res.end(out.body), waiter?.());
    });
  });
  const baseUrl = await listening(t, server);
  return {
    url: `${baseUrl}/automations/webhook/00000000-0000-0000-0000-000000000001`,
    received,
    setResponder(fn: typeof responder) {
      responder = fn;
    },
    async waitForCount(count: number, timeoutMs = 3000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (received.length < count) {
        const left = deadline - Date.now();
        if (left <= 0) assert.fail(`Timed out waiting for ${count} webhook deliveries (got ${received.length})`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (waiter === wake) waiter = undefined;
            resolve();
          }, left);
          const wake = () => void (clearTimeout(timer), (waiter = undefined), resolve());
          waiter = wake;
        });
      }
    },
  };
}
test('validateGrokWebhookUrl accepts HTTPS and loopback HTTP, rejects remote HTTP and embedded credentials', () => {
  assert.deepEqual(validateGrokWebhookUrl('  https://api2.cursor.sh/automations/webhook/00000000-0000-0000-0000-000000000001  '), { url: 'https://api2.cursor.sh/automations/webhook/00000000-0000-0000-0000-000000000001' });
  void (assert.equal('url' in validateGrokWebhookUrl('http://127.0.0.1:4999/hook'), true), assert.equal('url' in validateGrokWebhookUrl('http://localhost:4999/hook'), true));
  void (assert.equal('url' in validateGrokWebhookUrl('http://[::1]:4999/hook'), true), assert.equal('error' in validateGrokWebhookUrl(''), true), assert.equal('error' in validateGrokWebhookUrl('not a url'), true));
  void (assert.equal('error' in validateGrokWebhookUrl('http://example.com/hook'), true), assert.equal('error' in validateGrokWebhookUrl('ftp://example.com/hook'), true));
  assert.equal('error' in validateGrokWebhookUrl('https://user:secret@example.com/hook'), true);
});
test('sendGrokWebhook redacts bearer tokens from upstream error bodies, thrown errors, and refuses redirects', async (t) => {
  const receiver = await startWebhookReceiver(t);
  const samplePayload: GrokWebhookPayload = {
    source: 'droid-office',
    version: 1,
    event: 'test',
    test: true,
    summary: '[TEST] Sample',
    sentAt: new Date(1000).toISOString(),
    lead: { id: 'remote-1', name: 'grokbot' },
    items: [{ id: 'test:1', kind: 'test', at: new Date(1000).toISOString(), text: 'hello', actionHint: 'No action needed.' }],
  };
  receiver.setResponder(() => ({ status: 401, body: JSON.stringify({ error: `Invalid token Bearer ${DUMMY_TOKEN} (${encodeURIComponent(DUMMY_TOKEN)})` }) }));
  const unauthorized = await sendGrokWebhook({ webhookUrl: receiver.url, webhookToken: DUMMY_TOKEN }, samplePayload);
  void (assert.equal(unauthorized.ok, false), assert.equal(unauthorized.status, 401), assert.equal(unauthorized.error?.includes(DUMMY_TOKEN), false, 'raw token must never appear in error'));
  void (assert.match(unauthorized.error ?? '', /\[redacted\]/), receiver.setResponder(() => ({ status: 302, body: '{}', location: 'https://evil.example.com/steal' })));
  const redirected = await sendGrokWebhook({ webhookUrl: receiver.url, webhookToken: DUMMY_TOKEN }, samplePayload);
  void (assert.equal(redirected.ok, false), assert.equal(redirected.error?.includes(DUMMY_TOKEN), false));
  const thrown = await sendGrokWebhook({ webhookUrl: receiver.url, webhookToken: DUMMY_TOKEN }, samplePayload, {
    fetchImpl: async () => {
      throw new Error(`Socket failed with header Authorization: Bearer ${DUMMY_TOKEN}`);
    },
  });
  void (assert.equal(thrown.ok, false), assert.equal(thrown.error?.includes(DUMMY_TOKEN), false), assert.equal(redactWebhookSecret(`key=${DUMMY_TOKEN}`, DUMMY_TOKEN), 'key=[redacted]'));
  receiver.setResponder(() => ({ status: 200, body: '{}' }));
  await sendGrokWebhook(
    { webhookUrl: receiver.url, webhookToken: DUMMY_TOKEN },
    { ...samplePayload, summary: `Token ${DUMMY_TOKEN}`, items: [{ ...samplePayload.items[0], text: `Bearer another-secret ${receiver.url}`, result: { status: 'ok', summary: encodeURIComponent(DUMMY_TOKEN) } }] },
  );
  const safe = JSON.stringify(receiver.received.at(-1)!.body);
  void (assert.equal(safe.includes(DUMMY_TOKEN), false), assert.equal(safe.includes('another-secret'), false), assert.equal(safe.includes(receiver.url), false));
  assert.equal(receiver.received.at(-1)!.headers.authorization, `Bearer ${DUMMY_TOKEN}`);
});
test('transport redacts overlapping raw and encoded credentials without exposing URL secrets', async (t) => {
  const receiver = await startWebhookReceiver(t);
  for (const token of ['abc123', 'a+b?c']) {
    const url = `${receiver.url}?token=${encodeURIComponent(token)}&key=other-secret`;
    const payload = buildGrokWebhookPayload({ id: 'remote-1', name: 'grokbot' }, [
      {
        id: 'test-1',
        kind: 'test',
        at: new Date(1000).toISOString(),
        text: `${url} ${encodeURIComponent(url)} ${token}`,
        actionHint: 'No action needed.',
        result: { status: 'ok', summary: 'Connectivity check', artifacts: { commits: [token] } },
      },
    ]);
    const sent = await sendGrokWebhook({ webhookUrl: url, webhookToken: token }, payload);
    void (assert.equal(sent.ok, true), assert.equal(receiver.received.at(-1)!.body.items[0].text, '[redacted] [redacted] [redacted]'));
    assert.deepEqual(receiver.received.at(-1)!.body.items[0].result?.artifacts?.commits, ['[redacted]'], 'non-commit prose cannot bypass redaction through the commits field');
    assert.equal(JSON.stringify(receiver.received.at(-1)!.body).includes('other-secret'), false);
  }
});
test('error response URL redaction happens before clipping even across the old 2048-character boundary', async (t) => {
  const receiver = await startWebhookReceiver(t);
  const url = `${receiver.url}/private-hook-key/`.padEnd(1990, 'x');
  void (assert.equal('url' in validateGrokWebhookUrl(url), true), receiver.setResponder(() => ({ status: 401, body: `${'x'.repeat(100)}${url}` })));
  const payload = buildGrokWebhookPayload({ id: 'remote-1', name: 'grokbot' }, [{ id: 'test-1', kind: 'test', at: new Date(1000).toISOString(), actionHint: 'No action needed.' }]);
  const sent = await sendGrokWebhook({ webhookUrl: url, webhookToken: DUMMY_TOKEN }, payload);
  void (assert.equal(sent.ok, false), assert.equal(sent.error?.includes('private-hook-key'), false), assert.match(sent.error ?? '', /\[redacted\]/), assert.ok((sent.error?.length ?? 0) <= 250));
});
test('outcome headlines redact raw and encoded credentials before whitespace normalization and clipping', async (t) => {
  const receiver = await startWebhookReceiver(t);
  const token = 'custom+private?credential-0123456789';
  for (const secret of [token, encodeURIComponent(token), receiver.url, encodeURIComponent(receiver.url)]) {
    const result = { status: 'ok' as const, summary: `${'x'.repeat(154)}${secret} result` };
    const item = buildTeamWebhookItem({ event: { seq: 1, lead: 'remote-1', worker: 'byte', name: 'Byte', kind: 'report', at: 1000, result }, floor: { id: 'alpha', name: 'Office', cwd: '/project' } });
    const payload = buildGrokWebhookPayload({ id: 'remote-1', name: 'grokbot' }, [item]);
    assert.equal((await sendGrokWebhook({ webhookUrl: receiver.url, webhookToken: token }, payload)).ok, true);
    const summary = receiver.received.at(-1)!.body.summary;
    void (assert.match(summary, /\[redacted\]/), assert.equal(summary.includes(secret.slice(0, 8)), false));
  }
});
test('RemoteWorkers persists Grok Bot credentials in mode-0600 storage while stripping tokens from every client view', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'grok-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new RemoteWorkers(dir);
  const urlA = 'https://api2.cursor.sh/automations/webhook/11111111-1111-1111-1111-111111111111';
  const urlB = 'https://api2.cursor.sh/automations/webhook/22222222-2222-2222-2222-222222222222';
  const added = store.add('grokbot', { webhookUrl: urlA, webhookToken: DUMMY_TOKEN });
  const plain = store.add('claw');
  const file = path.join(dir, 'remote-workers.json');
  void (assert.equal(statSync(file).mode & 0o777, 0o600), assert.equal(store.isGrokBot(added.worker.id), true), assert.equal(store.isGrokBot(plain.worker.id), false));
  void (assert.deepEqual(store.grokWebhook(added.worker.id), { webhookUrl: urlA, webhookToken: DUMMY_TOKEN }), assert.equal(store.grokWebhook(plain.worker.id), undefined));
  const listedJson = JSON.stringify(store.list());
  assert.equal(listedJson.includes(DUMMY_TOKEN), false);
  const listedGrok = store.list().find((b) => b.id === added.worker.id)!;
  void (assert.deepEqual(listedGrok.grokBot, { webhookUrl: urlA, hasToken: true }), store.setGrokBot(added.worker.id, { webhookUrl: urlB }));
  void (assert.deepEqual(store.grokWebhook(added.worker.id), { webhookUrl: urlB, webhookToken: DUMMY_TOKEN }), assert.throws(() => store.setGrokBot(plain.worker.id, { webhookUrl: urlA }), /bearer token/i));
  const named = store.addKey(added.worker.id, 'cursor-cloud');
  const reloaded = new RemoteWorkers(dir);
  void (assert.equal(reloaded.isGrokBot(added.worker.id), true), assert.equal(reloaded.resolve(named.token)?.id, added.worker.id));
  void (assert.deepEqual(reloaded.grokWebhook(added.worker.id), { webhookUrl: urlB, webhookToken: DUMMY_TOKEN }), reloaded.setGrokBot(added.worker.id, null), assert.equal(reloaded.isGrokBot(added.worker.id), false));
  void (assert.equal(reloaded.grokWebhook(added.worker.id), undefined), assert.equal(readFileSync(file, 'utf8').includes(DUMMY_TOKEN), false));
  reloaded.setGrokBot(added.worker.id, { webhookUrl: urlA, webhookToken: DUMMY_TOKEN });
  const sidecarFile = path.join(dir, GROK_BOTS_FILE);
  assert.equal(statSync(sidecarFile).mode & 0o777, 0o600);
  const stripped = (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[]).map(({ grokBot: _g, ...rest }) => rest);
  writeFileSync(file, `${JSON.stringify(stripped)}\n`, { mode: 0o600 });
  const hydrated = new RemoteWorkers(dir);
  void (assert.equal(hydrated.isGrokBot(added.worker.id), true), assert.deepEqual(hydrated.grokWebhook(added.worker.id), { webhookUrl: urlA, webhookToken: DUMMY_TOKEN }));
});
