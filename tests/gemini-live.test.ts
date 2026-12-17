import assert from 'node:assert/strict';
import test from 'node:test';
import { geminiLiveSetup, mintGeminiLiveSession, validResumeHandle } from '../src/server/gemini-live.js';
import { GEMINI_LIVE_MODEL } from '../src/shared/voice-relay.js';
import { LIVE_PRICES } from '../src/shared/voice-cost.js';

test('a resume handle is a bounded opaque string, never coerced or trimmed', () => {
  for (const handle of ['x', 'A_z-09.:/+=', 'a'.repeat(512)]) assert.equal(validResumeHandle(handle), handle);
  for (const invalid of [undefined, null, 1, ['x'], {}, '', ' a', 'a\n', 'a?b', 'x'.repeat(513)]) assert.equal(validResumeHandle(invalid), undefined);
});
test('Gemini Live mints a one-use token locked to the setup sent to the companion', async () => {
  const key = 'test-office-key';
  const now = Date.parse('2026-12-01T00:00:00Z');
  for (const handle of [undefined, 'h1']) {
    let request: Request | undefined;
    const session = await mintGeminiLiveSession(key, {
      now,
      handle,
      fetchImpl: async (url, init) => {
        request = new Request(url, init);
        return Response.json({ name: 'auth_tokens/test' });
      },
    });
    assert.ok(request);
    assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/auth_tokens');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('x-goog-api-key'), key);
    assert.equal(request.headers.get('content-type'), 'application/json');
    const setup = geminiLiveSetup(handle);
    assert.deepEqual(setup.sessionResumption, handle ? { handle } : {});
    assert.equal(setup.model, `models/${GEMINI_LIVE_MODEL}`);
    assert.deepEqual(await request.json(), { uses: 1, expireTime: '2026-12-01T00:30:00.000Z', newSessionExpireTime: '2026-12-01T00:01:00.000Z', bidiGenerateContentSetup: setup });
    assert.deepEqual(session, { token: 'auth_tokens/test', model: GEMINI_LIVE_MODEL, setup, expiresAt: now + 1_800_000, prices: LIVE_PRICES[GEMINI_LIVE_MODEL] });
    assert.ok(!JSON.stringify(session).includes(key));
  }
});
test('Gemini Live rejects malformed responses and redacts the office key in network and provider errors', async () => {
  const key = 'test/key';
  const unreachable = await mintGeminiLiveSession(key, {
    fetchImpl: async () => {
      throw new Error(`offline: ${encodeURIComponent(key)}`);
    },
  });
  assert.deepEqual(unreachable, { error: "Couldn't reach Gemini: offline: [redacted]" });
  const refused = await mintGeminiLiveSession(key, { fetchImpl: async () => Response.json({ error: { message: `API key not valid: ${key}` } }, { status: 400 }) });
  assert.deepEqual(refused, { error: 'Gemini refused the voice session (400): API key not valid: [redacted]' });
  for (const response of [new Response('not JSON'), Response.json({ name: 12 })]) {
    assert.deepEqual(await mintGeminiLiveSession(key, { fetchImpl: async () => response }), { error: 'Gemini refused the voice session (200): no details' });
  }
});
