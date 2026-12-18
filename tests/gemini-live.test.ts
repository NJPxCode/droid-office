import assert from 'node:assert/strict';
import test from 'node:test';
import { geminiLiveSetup, mintGeminiLiveSession, validResumeHandle } from '../src/server/gemini-live.js';
import { GEMINI_LIVE_MODEL } from '../src/shared/voice-relay.js';
import { LIVE_PRICES } from '../src/shared/voice-cost.js';
import type { VoiceToolName } from '../src/shared/voice-settings.js';
import { VOICE_QUIET_KEY, liveDelivery } from '../src/shared/live-delivery.js';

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
    assert.deepEqual(session, { token: 'auth_tokens/test', model: GEMINI_LIVE_MODEL, tools: ['ask_orchestrator', 'orchestrator_status', 'stop_orchestrator'], setup, expiresAt: now + 1_800_000, prices: LIVE_PRICES[GEMINI_LIVE_MODEL] });
    assert.ok(!JSON.stringify(session).includes(key));
  }
});
test('the setup runs on the chosen model and leaves a tool that is off out of its declarations and its brief', async () => {
  const all = geminiLiveSetup('h1');
  assert.deepEqual(geminiLiveSetup('h1', { model: GEMINI_LIVE_MODEL, tools: ['ask_orchestrator', 'orchestrator_status', 'stop_orchestrator'] }), all, 'every tool on is the default setup');
  assert.deepEqual(
    all.tools[0].functionDeclarations.map((d) => d.name),
    ['ask_orchestrator', 'orchestrator_status', 'stop_orchestrator'],
  );
  for (const [off, kept] of [
    ['stop_orchestrator', 'orchestrator_status'],
    ['orchestrator_status', 'stop_orchestrator'],
  ] as const) {
    const setup = geminiLiveSetup(undefined, { model: 'gemini-4-live', tools: ['ask_orchestrator', kept] });
    assert.equal(setup.model, 'models/gemini-4-live');
    assert.deepEqual(
      setup.tools[0].functionDeclarations.map((d) => d.name),
      ['ask_orchestrator', kept],
    );
    assert.equal(JSON.stringify(setup).includes(off), false, `${off} is named nowhere in the setup`);
    assert.ok(setup.systemInstruction.parts[0].text.includes(kept));
  }
  const askOnly = geminiLiveSetup(undefined, { tools: [] });
  assert.deepEqual(
    askOnly.tools[0].functionDeclarations.map((d) => d.name),
    ['ask_orchestrator'],
    'the relay is declared even when nothing else is',
  );
  let sent: { bidiGenerateContentSetup?: unknown } = {};
  const session = await mintGeminiLiveSession('test-office-key', {
    model: 'gemini-4-live',
    tools: ['ask_orchestrator', 'stop_orchestrator'],
    fetchImpl: async (_url, init) => ((sent = JSON.parse(String(init?.body))), Response.json({ name: 'auth_tokens/test' })),
  });
  assert.ok(!('error' in session));
  void (assert.equal(session.model, 'gemini-4-live'), assert.deepEqual(session.tools, ['ask_orchestrator', 'stop_orchestrator']), assert.deepEqual(session.prices, LIVE_PRICES['gemini-4-live']));
  assert.deepEqual(sent.bidiGenerateContentSetup, session.setup, 'the token is locked to the configured setup');
});
test('with the status tool off, the brief never mentions a status tool', () => {
  const text = (tools: VoiceToolName[]) => geminiLiveSetup(undefined, { tools }).systemInstruction.parts[0].text;
  assert.match(text(['ask_orchestrator', 'orchestrator_status']), /the Orchestrator and your status tool tell you/);
  for (const tools of [['ask_orchestrator'], ['ask_orchestrator', 'stop_orchestrator']] as VoiceToolName[][]) {
    const brief = text(tools);
    void (assert.equal(/status tool/i.test(brief), false, tools.join()), assert.match(brief, /except what the Orchestrator tells you\./));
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
test('the thinking level goes in the setup, and a background level gets the brief for background thinking', async () => {
  const brief = (setup: ReturnType<typeof geminiLiveSetup>) => setup.systemInstruction.parts[0].text;
  const plain = geminiLiveSetup();
  assert.deepEqual(plain.generationConfig, { responseModalities: ['AUDIO'] });
  const minimal = geminiLiveSetup(undefined, { thinkingLevel: 'MINIMAL' });
  assert.deepEqual(minimal.generationConfig, { responseModalities: ['AUDIO'], thinkingConfig: { thinkingLevel: 'MINIMAL' } });
  assert.equal(liveDelivery(minimal), 'scheduled');
  assert.equal(brief(minimal), brief(plain));
  for (const level of ['LOW', 'MEDIUM', 'HIGH'] as const) {
    const setup = geminiLiveSetup('h1', { thinkingLevel: level });
    assert.deepEqual(setup.generationConfig, { responseModalities: ['AUDIO'], thinkingConfig: { thinkingLevel: level } });
    assert.equal(liveDelivery(setup), 'background');
    assert.ok(brief(setup).startsWith(brief(plain)));
    assert.ok(brief(setup).includes(`A result with "${VOICE_QUIET_KEY}"`), level);
    assert.ok(
      setup.tools[0].functionDeclarations.every((d) => d.behavior === 'NON_BLOCKING'),
      'LOW and above reject BLOCKING tools',
    );
  }
  let body: { bidiGenerateContentSetup?: unknown } = {};
  const session = await mintGeminiLiveSession('k', { thinkingLevel: 'HIGH', fetchImpl: async (_url, init) => ((body = JSON.parse(String(init?.body))), Response.json({ name: 'auth_tokens/t' })) });
  assert.ok(!('error' in session));
  assert.deepEqual(body.bidiGenerateContentSetup, geminiLiveSetup(undefined, { thinkingLevel: 'HIGH' }));
  assert.deepEqual(session.setup, body.bidiGenerateContentSetup, 'the companion reads its delivery from the setup it was locked to');
});
