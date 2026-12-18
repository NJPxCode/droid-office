import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { voiceResumeConfig, voiceSessionConfig, VoiceSettingsStore, voiceSettingsState, type VoiceSessionConfig } from '../src/server/voice-settings.js';
import { VoiceCallLedger } from '../src/server/voice-calls.js';
import { changeVoiceSettings, defaultVoiceSettings, readVoiceSettings, voiceToolOn, VOICE_GROUPS, type VoiceToolName } from '../src/shared/voice-settings.js';
import { emptyTokens, LIVE_PRICES } from '../src/shared/voice-cost.js';
import { resolveSettingsPane, searchSettings, settingsPaneFromHash } from '../src/shared/settings-nav.js';
import { GEMINI_LIVE_MODEL, VOICE_TOOLS } from '../src/shared/voice-relay.js';
const tempDir = (t: { after: (fn: () => void) => void }) => {
  const d = mkdtempSync(path.join(tmpdir(), 'voice-settings-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const error = (r: unknown) => (r as { error?: string }).error ?? '';
test('a legacy saved file migrates by meaning: a name in off stays off for its group, think is dropped, and a default file keeps both groups on', () => {
  const migrated = readVoiceSettings({ model: 'gemini-4-live', off: ['ask_orchestrator', 'stop_orchestrator'], thinkingLevel: 'LOW' });
  assert.deepEqual(migrated, { model: 'gemini-4-live', off: ['message_worker', 'stop_work'], thinkingLevel: 'LOW' });
  assert.equal(voiceToolOn(migrated, VOICE_TOOLS.workers), true);
  assert.equal(voiceToolOn(migrated, VOICE_TOOLS.thread), true);
  assert.equal(voiceToolOn(migrated, VOICE_TOOLS.message), false);
  assert.equal(voiceToolOn(migrated, VOICE_TOOLS.stop), false);
  assert.deepEqual(readVoiceSettings({ model: 'gemini-live-1', off: [], thinkingLevel: 'HIGH' }).off, []);
  assert.deepEqual(readVoiceSettings({ off: ['orchestrator_status', 'nope', 'ask_orchestrator'] }).off, ['check_workers', 'read_worker_thread']);
  assert.deepEqual(readVoiceSettings({ off: ['stop_orchestrator', 'stop_orchestrator'] }).off, ['message_worker', 'stop_work']);
  assert.deepEqual(readVoiceSettings({ off: ['message_worker', 'read_worker_thread'] }).off, ['read_worker_thread', 'message_worker']);
});
test('saved voice settings are read defensively: unknown values fall back and only optional tools stay off', () => {
  assert.deepEqual(defaultVoiceSettings(), { model: 'gemini-live-1', off: [], thinkingLevel: 'HIGH' });
  assert.deepEqual(readVoiceSettings(undefined), defaultVoiceSettings());
  assert.deepEqual(readVoiceSettings({ model: 'gemini-4-live', off: ['stop_work', 'think_deeper', 'nope', 'stop_work'], thinkingLevel: 'LOW' }), {
    model: 'gemini-4-live',
    off: ['stop_work'],
    thinkingLevel: 'LOW',
  });
  assert.deepEqual(readVoiceSettings({ model: 'gemini-live-duplex-1', off: 'check_workers', thinkingLevel: 'XHIGH' }), defaultVoiceSettings());
});
test('the tool groups are Workers (status and thread) and Control workers (message and stop), with think_deeper always on', () => {
  assert.deepEqual(
    VOICE_GROUPS.map((g) => [g.id, g.tools]),
    [
      ['workers', ['check_workers', 'read_worker_thread']],
      ['control', ['message_worker', 'stop_work']],
    ],
  );
});
test('a change sets the model and thinking, turns optional tools on and off, and never turns off think_deeper', () => {
  const now = defaultVoiceSettings();
  assert.deepEqual(changeVoiceSettings(now, { tools: { stop_work: false, check_workers: false } }), { ...now, off: ['check_workers', 'stop_work'] });
  assert.deepEqual(changeVoiceSettings({ ...now, off: ['check_workers'] }, { tools: { check_workers: true }, model: 'gemini-4-live', thinkingLevel: 'MINIMAL' }), {
    model: 'gemini-4-live',
    off: [],
    thinkingLevel: 'MINIMAL',
  });
  assert.match(error(changeVoiceSettings(now, { tools: { think_deeper: false } })), /can’t be turned off/);
  assert.deepEqual(changeVoiceSettings(now, { tools: { think_deeper: true } }), now);
  assert.match(error(changeVoiceSettings(now, { tools: { hang_up: false } })), /No voice tool named hang_up/);
  assert.match(error(changeVoiceSettings(now, { tools: { stop_work: 'no' } })), /true or false/);
  assert.match(error(changeVoiceSettings(now, { tools: ['stop_work'] })), /Send tools/);
  assert.match(error(changeVoiceSettings(now, { model: 'gemini-3.1-flash-live-preview' })), /gemini-live-1, gemini-4-live/);
  assert.match(error(changeVoiceSettings(now, { thinkingLevel: 'XHIGH' })), /MINIMAL, LOW, MEDIUM, HIGH/);
});
test('the store saves privately, keeps its settings when a change is refused, and reloads them', (t) => {
  const d = tempDir(t);
  const store = new VoiceSettingsStore(d);
  assert.deepEqual(store.get(), defaultVoiceSettings());
  assert.equal(store.change({ model: 'gemini-4-live', tools: { stop_work: false }, thinkingLevel: 'MEDIUM' }), undefined);
  const saved = { model: 'gemini-4-live', off: ['stop_work'], thinkingLevel: 'MEDIUM' };
  const file = path.join(d, 'voice-settings.json');
  void (assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), saved), assert.equal(statSync(file).mode & 0o777, 0o600));
  assert.match(store.change({ tools: { think_deeper: false } }) ?? '', /can’t be turned off/);
  void (assert.deepEqual(store.get(), saved), assert.deepEqual(new VoiceSettingsStore(d).get(), saved));
  store.get().off.push('check_workers');
  assert.deepEqual(store.get().off, ['stop_work'], 'callers can’t change the store through what it returns');
  writeFileSync(file, '{not json');
  assert.deepEqual(new VoiceSettingsStore(d).get(), defaultVoiceSettings());
});
test('the store migrates a legacy file on load and writes back only new names', (t) => {
  const d = tempDir(t);
  const file = path.join(d, 'voice-settings.json');
  writeFileSync(file, JSON.stringify({ model: 'gemini-4-live', off: ['ask_orchestrator', 'stop_orchestrator'], thinkingLevel: 'LOW' }));
  const store = new VoiceSettingsStore(d);
  assert.deepEqual(store.get(), { model: 'gemini-4-live', off: ['message_worker', 'stop_work'], thinkingLevel: 'LOW' });
  assert.equal(store.change({ tools: { message_worker: true, stop_work: true } }), undefined);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { model: 'gemini-4-live', off: [], thinkingLevel: 'LOW' });
  assert.deepEqual(new VoiceSettingsStore(d).get().off, []);
});
test('a change that can’t be saved leaves the settings as they were', (t) => {
  const d = tempDir(t);
  writeFileSync(path.join(d, 'blocked'), 'a file where the office directory should be');
  const store = new VoiceSettingsStore(path.join(d, 'blocked'));
  assert.equal(store.change({ model: 'gemini-4-live' }), 'Could not save voice settings to disk.');
  assert.deepEqual(store.get(), defaultVoiceSettings());
});
test('a session config prefers the env key, lists only enabled tools with the relay first, and carries model and thinking', () => {
  const settings = { model: 'gemini-4-live', off: ['check_workers' as VoiceToolName], thinkingLevel: 'LOW' as const };
  assert.deepEqual(voiceSessionConfig(settings, { env: 'AIzaEnvKey000000000000', office: 'AIzaOfficeKey00000000' }), {
    key: 'AIzaEnvKey000000000000',
    model: 'gemini-4-live',
    tools: ['think_deeper', 'read_worker_thread', 'message_worker', 'stop_work'],
    thinkingLevel: 'LOW',
  });
  assert.deepEqual(voiceSessionConfig(settings, { office: 'AIzaOfficeKey00000000' }).key, 'AIzaOfficeKey00000000');
  const none = voiceSessionConfig(defaultVoiceSettings(), {});
  assert.equal('key' in none, false);
  void (assert.deepEqual(none.tools, ['think_deeper', 'check_workers', 'read_worker_thread', 'message_worker', 'stop_work']), assert.equal(none.thinkingLevel, 'HIGH'));
});
test('a migrated legacy file declares exactly think_deeper, check_workers and read_worker_thread', () => {
  const legacy = readVoiceSettings({ model: 'gemini-live-1', off: ['ask_orchestrator', 'stop_orchestrator'], thinkingLevel: 'HIGH' });
  assert.deepEqual(voiceSessionConfig(legacy, {}).tools, ['think_deeper', 'check_workers', 'read_worker_thread']);
});
test('a session config declares only think_deeper when both groups are off', () => {
  const settings = readVoiceSettings({ off: ['check_workers', 'read_worker_thread', 'message_worker', 'stop_work'] });
  assert.deepEqual(voiceSessionConfig(settings, {}).tools, ['think_deeper']);
  const partial: VoiceSessionConfig = voiceSessionConfig({ model: 'gemini-live-1', off: ['message_worker'], thinkingLevel: 'HIGH' }, {});
  assert.deepEqual(partial.tools, ['think_deeper', 'check_workers', 'read_worker_thread', 'stop_work']);
});
test('a resumed call keeps only a known model, a set of known tools and a known thinking level', () => {
  assert.deepEqual(voiceResumeConfig({ model: 'gemini-4-live', tools: ['stop_work', 'think_deeper'], thinkingLevel: 'MINIMAL' }), {
    model: 'gemini-4-live',
    tools: ['think_deeper', 'stop_work'],
    thinkingLevel: 'MINIMAL',
  });
  assert.deepEqual(voiceResumeConfig({ model: 'gemini-live-duplex-1', tools: ['think_deeper', 'hang_up'], thinkingLevel: 'XHIGH' }), {});
  assert.deepEqual(voiceResumeConfig({ tools: 'think_deeper', thinkingLevel: 'low' }), {});
  assert.deepEqual(voiceResumeConfig(undefined), {});
});
test('companions see the settings and an env key’s fingerprint, never a key', () => {
  const state = voiceSettingsState(defaultVoiceSettings(), 'AIzaSyEnvironmentKey1234');
  void (assert.deepEqual(state, { ...defaultVoiceSettings(), envKey: 'AIza…1234' }), assert.equal(JSON.stringify(state).includes('EnvironmentKey'), false));
  assert.equal('envKey' in voiceSettingsState(defaultVoiceSettings(), undefined), false);
});
test('a call is recorded on the model its session runs on, whatever Settings says, and keeps it', () => {
  const now = 1_800_000_000_000;
  const ledger = new VoiceCallLedger(undefined, () => now);
  const tokens = { ...emptyTokens(), inAudio: 1_000_000, cachedText: 1_000_000 };
  const first = ledger.report('client', 'web', { call: 'call-four-live', model: 'gemini-4-live', elapsed: 1000, turns: 1, tokens });
  const later = ledger.report('client', 'web', { call: 'call-four-live', model: 'gemini-live-1', elapsed: 2000, turns: 2, tokens });
  void (assert.equal(first?.model, 'gemini-4-live'), assert.equal(later?.model, 'gemini-4-live', 'a later report doesn’t relabel or reprice the call'));
  // Gemini 4 Live has no published caching rate: cached text bills at the full input rate, never under.
  assert.equal(later?.cost, LIVE_PRICES['gemini-4-live'].input.audio + LIVE_PRICES['gemini-4-live'].input.text);
  // A model the office has no rates for keeps its name with the cost unknown; no model at all, or one that isn't a model id, records as the default.
  for (const model of ['gemini-9-live', 'constructor']) {
    const rec = ledger.report('client', 'web', { call: `call-model-${model}`, model, elapsed: 1000, turns: 1, tokens });
    void (assert.equal(rec?.model, model), assert.equal(rec?.cost, undefined, `${model} has no price row`));
  }
  for (const model of [undefined, 42, '', 'models/../x', 'x'.repeat(65)])
    assert.equal(ledger.report('client', 'web', { call: `call-model-${String(model).length}${typeof model}`, model, elapsed: 1000, turns: 1, tokens })?.model, GEMINI_LIVE_MODEL, String(model));
});
test('Settings finds every voice card in Voice calls, and #settings=calls opens it', () => {
  for (const q of ['gemini key', 'voice model', 'thinking level', 'stop_work', 'call costs']) assert.equal(searchSettings(q)[0]?.pane, 'voice', q);
  assert.deepEqual(
    searchSettings('noise gate').map((h) => h.title),
    ['Gemini API'],
  );
  assert.equal(resolveSettingsPane('calls'), 'voice');
  for (const [hash, pane] of [
    ['#settings=calls', 'voice'],
    ['#settings=voice', 'voice'],
    ['#settings=factory', 'connections'],
    ['#settings=nope', undefined],
    ['#worker=orchestrator', undefined],
    ['', undefined],
  ] as const)
    assert.equal(settingsPaneFromHash(hash), pane, hash);
});
