import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callGeminiDecisions, GeminiDecisionsStore, probeGeminiKey, redactGeminiSecrets } from '../src/server/gemini-decisions.js';
import { fingerprintGeminiKey, isValidGeminiApiKey } from '../src/shared/gemini-decisions.js';
const TEST_KEY = 'AIzaSyTestKeyForUnitVerification0123456789';
test('Gemini key validation and fingerprinting', () => {
  void (assert.equal(isValidGeminiApiKey(TEST_KEY), true), assert.equal(isValidGeminiApiKey('short'), false), assert.equal(isValidGeminiApiKey('AIza key with spaces 1234567890'), false));
  void (assert.equal(isValidGeminiApiKey('AIza\u0000control12345678901234'), false), assert.equal(fingerprintGeminiKey(TEST_KEY), 'AIza…6789'), assert.equal(fingerprintGeminiKey('shortkey'), '••••'));
});
test('GeminiDecisionsStore persists mode 0600 on disk and never leaks raw key in fingerprint', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gemini-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new GeminiDecisionsStore(dir);
  void (assert.equal(store.connected(), false), assert.equal(store.saveKey('bad', 'Nik', 1000), 'Enter a valid Gemini API key.'));
  const staleTemp = path.join(dir, 'gemini.json.tmp');
  void (writeFileSync(staleTemp, 'stale temporary file'), chmodSync(staleTemp, 0o666), assert.equal(store.saveKey(`  ${TEST_KEY}  `, 'Nik', 1234), undefined), assert.equal(store.connected(), true));
  void (assert.equal(store.apiKey(), TEST_KEY), assert.equal(store.fingerprint(), 'AIza…6789'), assert.equal(store.at(), 1234));
  const file = path.join(dir, 'gemini.json');
  const mode = statSync(file).mode & 0o777;
  assert.equal(mode, 0o600);
  const rawDisk = JSON.parse(readFileSync(file, 'utf8'));
  void (assert.equal(rawDisk.apiKey, TEST_KEY), store.markChecked(2000, 'API key expired'));
  const reloaded = new GeminiDecisionsStore(dir);
  void (assert.equal(reloaded.connected(), true), assert.equal(reloaded.checkedAt(), 2000), assert.equal(reloaded.rejected(), 'API key expired'), assert.equal(reloaded.disconnect(), undefined));
  void (assert.equal(reloaded.connected(), false), assert.equal(reloaded.apiKey(), undefined));
});
test('an existing Gemini key and disabled noise gate survive removing the old 3D setting', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gemini-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'gemini.json');
  writeFileSync(file, JSON.stringify({ apiKey: TEST_KEY, wakeFilterOn: false, vibesOn: true }));
  const store = new GeminiDecisionsStore(dir);
  void (assert.equal(store.apiKey(), TEST_KEY), assert.equal(store.wakeFilterOn(), false), store.markChecked(3000));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { apiKey: TEST_KEY, wakeFilterOn: false, checkedAt: 3000 });
});
test('redactGeminiSecrets scrubs raw, URL-encoded, bearer and provider tokens', () => {
  const secret = 'my-custom-secret-value-998877';
  const input = [
    `Key=${TEST_KEY}`,
    `Encoded=${encodeURIComponent(secret)}`,
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'x-goog-api-key: customKeyValue123',
    'Factory fk-1234567890abcdefghijklmno and GitHub ghp_1234567890abcdefghijklmnop',
  ].join('\n');
  const scrubbed = redactGeminiSecrets(input, [secret]);
  void (assert.doesNotMatch(scrubbed, new RegExp(TEST_KEY)), assert.doesNotMatch(scrubbed, /my-custom-secret-value/), assert.doesNotMatch(scrubbed, /eyJhbGciOi/), assert.doesNotMatch(scrubbed, /customKeyValue123/));
  void (assert.doesNotMatch(scrubbed, /fk-1234567890/), assert.doesNotMatch(scrubbed, /ghp_1234567890/));
  const dashEnd = redactGeminiSecrets('Token AIzaSyD0123456789abcdefghijk- and fk-1234567890abcdefghij- here');
  void (assert.doesNotMatch(dashEnd, /AIzaSyD/), assert.doesNotMatch(dashEnd, /fk-1234567890/));
});
test('callGeminiDecisions and probeGeminiKey parse real /v1beta/decisions shapes, blocks and errors', async () => {
  let seenHeaders: HeadersInit | undefined;
  let seenBody = '';
  const okFetch: typeof fetch = async (_url, init) => {
    void ((seenHeaders = init?.headers), (seenBody = String(init?.body ?? '')));
    return new Response(
      JSON.stringify({
        answers: {
          ready: { type: 'noul', noul: 0.96, confidence: 0.92 },
          traffic: { type: 'choice', choice: 'record_silently', probabilities: { wake_immediately: 0.04, hold_for_batch: 0.02, block_and_coach: 0.05, record_silently: 0.89 }, confidence: 0.89 },
        },
        usage: { total_tokens: 148, total_input_tokens: 148, input_tokens_by_modality: [{ modality: 'text', tokens: 148 }], total_output_tokens: 0 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  let clock = 5000;
  const res = await callGeminiDecisions({
    apiKey: TEST_KEY,
    input: 'A teammate reports routine progress with no action for the lead.',
    questions: {
      ready: { type: 'noul', instructions: 'Is the report complete?' },
      traffic: { type: 'choice', instructions: 'How should this report be routed?', criteria: { wake_immediately: 'wake', hold_for_batch: 'hold', block_and_coach: 'coach', record_silently: 'record' } },
    },
    fetchImpl: okFetch,
    now: () => (clock += 42),
  });
  assert.equal(res.ok, true);
  if (res.ok) void (assert.equal(res.inputTokens, 148), assert.equal(res.latencyMs, 42), assert.equal(res.answers.ready?.type, 'noul'), assert.equal(res.answers.traffic?.type, 'choice'));
  void (assert.equal((seenHeaders as Record<string, string>)['x-goog-api-key'], TEST_KEY), assert.match(seenBody, /"model":"gemini-decision-1"/));
  const emptyQ = await callGeminiDecisions({ apiKey: TEST_KEY, input: 'x', questions: {}, fetchImpl: okFetch });
  assert.equal(emptyQ.ok, false);
  const badKeyQ = await callGeminiDecisions({ apiKey: TEST_KEY, input: 'x', questions: { 'bad key!': { type: 'noul', instructions: 'x' } }, fetchImpl: okFetch });
  assert.equal(badKeyQ.ok, false);
  const rejectFetch: typeof fetch = async () => new Response(JSON.stringify({ error: { code: 400, message: `API key not valid: ${TEST_KEY}. Please pass a valid API key.`, status: 'INVALID_ARGUMENT' } }), { status: 400 });
  const probeFail = await probeGeminiKey(TEST_KEY, { fetchImpl: rejectFetch });
  assert.equal(probeFail.ok, false);
  if (!probeFail.ok) void (assert.equal(probeFail.keyRejected, true), assert.doesNotMatch(probeFail.error, new RegExp(TEST_KEY)));
  const blockedFetch: typeof fetch = async () => new Response(JSON.stringify({ answers: {}, prompt_feedback: { block_reason: 'SAFETY' }, usage_metadata: { prompt_token_count: 32 } }), { status: 200 });
  const probeBlocked = await probeGeminiKey(TEST_KEY, { fetchImpl: blockedFetch });
  assert.equal(probeBlocked.ok, false);
  if (!probeBlocked.ok) assert.match(probeBlocked.error, /SAFETY/);
});
test('already cancelled Decisions requests never start a fetch', async () => {
  const abort = new AbortController();
  abort.abort();
  let calls = 0;
  const result = await callGeminiDecisions({ apiKey: TEST_KEY, input: 'cancelled', questions: { ready: { type: 'noul', instructions: 'Ready?' } }, signal: abort.signal, fetchImpl: async () => (calls++, new Response('{}')) });
  void (assert.equal(calls, 0), assert.equal(result.ok, false));
});
