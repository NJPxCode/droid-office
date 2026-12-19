import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readRewriteEndpoint, VoiceSettingsStore, selectedVoiceProfile } from '../src/server/voice-settings.js';
import { VoiceProviders, synthVoice } from '../src/server/voice-providers.js';
import { DEFAULT_VOICE_REWRITE_MODEL, VOICE_PROFILES } from '../src/shared/voice-settings.js';
import { resolveSettingsPane, searchSettings } from '../src/shared/settings-nav.js';

test('voice settings persist custom personalities privately and protect shipping preset ids', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'voice-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new VoiceSettingsStore(dir);
  assert.equal(DEFAULT_VOICE_REWRITE_MODEL, 'custom:meta:muse-ember-1.1');
  assert.equal(selectedVoiceProfile(store.get())?.id, 'shinobu');
  const custom = { ...VOICE_PROFILES[1], id: 'friend', personality: 'Dry wit.' };
  assert.equal(store.change({ profileId: custom.id, customProfiles: [custom], rewriteModel: 'example/flash', rewriteKey: 'test-key' }), undefined);
  assert.equal(new VoiceSettingsStore(dir).rewriteKey(), 'test-key');
  assert.equal('rewriteKey' in store.get(), false);
  assert.deepEqual(selectedVoiceProfile(new VoiceSettingsStore(dir).get()), custom);
  assert.equal(new VoiceSettingsStore(dir).get().rewriteModel, 'example/flash');
  assert.equal(statSync(store.file).mode & 0o777, 0o600);
  assert.match(store.change({ customProfiles: [VOICE_PROFILES[0]] }) ?? '', /unique/);
  assert.match(store.change({ profileId: 'missing' }) ?? '', /existing/);
  assert.match(store.change({ rewriteModel: 'not a slug' }) ?? '', /identifier/);
  assert.equal(store.change({ customProfiles: [], rewriteKey: '' }), undefined);
  assert.equal(new VoiceSettingsStore(dir).rewriteKey(), undefined);
  assert.equal(selectedVoiceProfile(store.get())?.id, 'shinobu');
});

test('Muse and optional OpenRouter use separate rewrite credentials', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'voice-rewrite-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const muse = DEFAULT_VOICE_REWRITE_MODEL;
  assert.deepEqual(readRewriteEndpoint(root, muse, 'router-key'), {});
  writeFileSync(path.join(root, 'rewrite.json'), JSON.stringify({ model: 'muse-ember-1.1', baseUrl: 'https://api.meta.ai/v1', key: 'muse-key' }));
  assert.deepEqual(readRewriteEndpoint(root, muse, 'router-key'), {
    model: 'muse-ember-1.1',
    url: 'https://api.meta.ai/v1/chat/completions',
    key: 'muse-key',
    effort: 'minimal',
  });
  assert.deepEqual(readRewriteEndpoint(root, 'z-ai/glm-5.3-flash', 'router-key'), { key: 'router-key' });
  assert.deepEqual(readRewriteEndpoint(root, 'custom:other:model', 'router-key'), {});
});

test('bundled Fish is listed but cannot synthesize without its private key', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'voice-provider-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const providers = new VoiceProviders(dir);
  assert.deepEqual(await providers.list(), [{ id: 'fish', name: 'Fish Audio', format: 'mp3', sampleRate: 44100, wordTimestamps: false, ready: false }]);
  const fish = await providers.get('fish');
  assert.ok(fish);
  await assert.rejects(synthVoice(fish, 'stock:plain', 'Hello.', new AbortController().signal), /Set up/);
  assert.equal(await providers.get('../fish'), undefined);
});

test('settings search finds the current rewrite and Gemini cards', () => {
  assert.equal(resolveSettingsPane('voice'), 'voice');
  assert.equal(searchSettings('rewrite model')[0]?.pane, 'voice');
  assert.equal(searchSettings('gemini api')[0]?.pane, 'connections');
});
