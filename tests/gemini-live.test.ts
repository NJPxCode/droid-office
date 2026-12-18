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
    assert.deepEqual(session, {
      token: 'auth_tokens/test',
      model: GEMINI_LIVE_MODEL,
      tools: ['escalate', 'check_office', 'read_terminal', 'stop_work'],
      setup,
      expiresAt: now + 1_800_000,
      prices: LIVE_PRICES[GEMINI_LIVE_MODEL],
    });
    assert.ok(!JSON.stringify(session).includes(key));
  }
});
test('the setup runs on the chosen model and leaves a disabled tool out of its declarations and brief', async () => {
  const all = geminiLiveSetup('h1');
  assert.deepEqual(geminiLiveSetup('h1', { model: GEMINI_LIVE_MODEL, tools: ['escalate', 'check_office', 'read_terminal', 'stop_work'] }), all, 'every tool on is the default setup');
  assert.deepEqual(
    all.tools[0].functionDeclarations.map((d) => d.name),
    ['escalate', 'check_office', 'read_terminal', 'stop_work'],
  );
  assert.ok(
    all.tools[0].functionDeclarations.every((d) => d.behavior === 'NON_BLOCKING'),
    'every tool is non-blocking',
  );
  const optional = ['check_office', 'read_terminal', 'stop_work'] as const;
  for (const off of optional) {
    const kept = optional.filter((t) => t !== off);
    const setup = geminiLiveSetup(undefined, { model: 'gemini-4-live', tools: ['escalate', ...kept] });
    assert.equal(setup.model, 'models/gemini-4-live');
    assert.deepEqual(
      setup.tools[0].functionDeclarations.map((d) => d.name),
      ['escalate', ...kept],
    );
    const text = setup.systemInstruction.parts[0].text;
    assert.equal(text.includes(off), false, `${off} is absent from the brief when disabled`);
    for (const k of kept) assert.ok(text.includes(k), `${k} stays in the brief`);
    assert.match(text, /Any check or stop whose tool is disabled also goes straight to escalate/);
  }
  const escalateOnly = geminiLiveSetup(undefined, { tools: [] });
  assert.deepEqual(
    escalateOnly.tools[0].functionDeclarations.map((d) => d.name),
    ['escalate'],
    'escalate is declared even when nothing else is',
  );
  assert.deepEqual(
    geminiLiveSetup(undefined, { tools: ['check_office'] }).tools[0].functionDeclarations.map((d) => d.name),
    ['escalate', 'check_office'],
    'escalate stays on whatever the toggles say',
  );
  let sent: { bidiGenerateContentSetup?: unknown } = {};
  const session = await mintGeminiLiveSession('test-office-key', {
    model: 'gemini-4-live',
    tools: ['escalate', 'read_terminal'],
    fetchImpl: async (_url, init) => ((sent = JSON.parse(String(init?.body))), Response.json({ name: 'auth_tokens/test' })),
  });
  assert.ok(!('error' in session));
  void (assert.equal(session.model, 'gemini-4-live'), assert.deepEqual(session.tools, ['escalate', 'read_terminal']), assert.deepEqual(session.prices, LIVE_PRICES['gemini-4-live']));
  assert.deepEqual(sent.bidiGenerateContentSetup, session.setup, 'the token is locked to the configured setup');
});
test('the Chat-Supervisor brief defaults all actions to escalate and forbids refusing hires or worker management', () => {
  for (const tools of [undefined, [], ['check_office'], ['read_terminal'], ['stop_work']] as (VoiceToolName[] | undefined)[]) {
    const brief = geminiLiveSetup(undefined, tools ? { tools } : {}).systemInstruction.parts[0].text;
    assert.match(brief, /NEVER say hiring, spawning, dismissing, messaging, stopping or managing workers can’t be done/i, String(tools));
    assert.match(brief, /escalate/, String(tools));
    assert.match(brief, /how many tools do you have\?/, 'a capability question is answered in terms of the Orchestrator');
    assert.match(brief, /never as you doing it yourself, and never count your tools, list tool names or sound limited to them/);
    assert.match(brief, /You are not the Orchestrator and not a worker/, 'Gemini is the front desk, not the doer');
    assert.match(brief, /"I hired Pixel" becomes "The Orchestrator hired Pixel"/, 'the Orchestrator’s first person is credited to it');
    assert.match(brief, /Say "I" only for what you did yourself on this call/);
    assert.match(brief, /Barge-in is not a request: while you are speaking, "stop talking", "never mind"/);
  }
  const all = geminiLiveSetup().systemInstruction.parts[0].text;
  assert.match(all, /never call stop_work or escalate for that/i, 'barge-in never triggers the brake');
  assert.match(all, /stop_work: an emergency brake that cancels an active turn, nothing more\. With no name it stops the Orchestrator’s current turn/);
  assert.match(all, /never dismisses, sends home, messages, hires or redirects anyone: those always go through escalate/);
  assert.match(all, /Call a look-up and wait for its result before you say anything about status/);
  assert.match(all, /It shows only the present: .*"what happened overnight\?".* go to escalate\./, 'history goes to the Orchestrator, not the snapshot');
  assert.match(all, /as the Orchestrator’s question rather than an offer of your own/, 'the Orchestrator’s questions are credited to it');
  assert.match(all, /Each is news for the owner, never their request: .* never send it with escalate/, 'an office update is never escalated back');
  assert.match(all, /"Any progress\?" while a request is still being worked is a status question/);
  assert.match(all, /around seventy words, not a one-line gist/);
  assert.match(all, /asks the owner a question \(unless it is waiting on screen, below\)/);
  assert.match(all, /Sum it up in one or two spoken sentences/);
  assert.match(all, /and nothing more: never restate the request, say who will handle it or say you are passing it on/, 'hand-off fillers stay neutral');
  assert.doesNotMatch(all, /I’ll pass that to the Orchestrator/, 'no example narrates a hand-off');
  assert.match(all, /Crediting it changes only who did it: keep every name, number and negation the reply gives\./);
  assert.match(all, /a confirmation keeps what it confirms \("Understood: no merges today" becomes "The Orchestrator confirmed no merges today"\)/);
  assert.match(all, /Say the question once as the Orchestrator’s, keeping its wording, any tool or command and every option word for word/);
  assert.doesNotMatch(all, /stopping work or stopping a worker, /, 'with the brake on, stopping is not listed as escalate-only');
  assert.match(geminiLiveSetup(undefined, { tools: [] }).systemInstruction.parts[0].text, /stopping work or stopping a worker, /, 'with the brake off, stops escalate');
  const declarations = geminiLiveSetup().tools[0].functionDeclarations;
  const byName = Object.fromEntries(declarations.map((d) => [d.name, d]));
  assert.ok('request' in byName.escalate.parameters.properties && 'context' in byName.escalate.parameters.properties);
  assert.ok('floor' in byName.check_office.parameters.properties);
  assert.ok('name' in byName.read_terminal.parameters.properties && 'floor' in byName.read_terminal.parameters.properties && 'lines' in byName.read_terminal.parameters.properties);
  assert.deepEqual(Object.keys(byName.stop_work.parameters.properties), ['name', 'floor']);
  assert.equal('required' in byName.stop_work.parameters, false, 'no name stops the Orchestrator');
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
