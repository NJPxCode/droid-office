import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_VOICE_REWRITE_MODEL, defaultVoiceNarrationSettings, VOICE_PROFILES, type VoiceLocalModel, type VoiceNarrationSettings, type VoiceProfile } from '../shared/voice-settings.js';
import { parseLabelEndpointUrl } from '../shared/worker-labels.js';
import { VOICE_PROVIDER_ID, type VoiceProviders, synthVoice } from './voice-providers.js';
import type { VoiceRewriteEndpoint } from './voice-rewrite.js';

const str = (value: unknown, limit: number) => (typeof value === 'string' && value.length <= limit ? value.trim() : undefined);
const id = (value: unknown) => (typeof value === 'string' && VOICE_PROVIDER_ID.test(value) ? value : undefined);
const object = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const MODEL = /^[a-z0-9][a-z0-9:/._-]{0,160}$/i;
export function readVoiceProfile(value: unknown): VoiceProfile | undefined {
  const raw = object(value);
  if (!raw) return;
  const profileId = id(raw.id);
  const provider = id(raw.provider);
  const name = str(raw.name, 100);
  const voice = str(raw.voice, 512);
  const personality = str(raw.personality, 4_000);
  const providerNotes = str(raw.providerNotes, 8_000);
  if (!profileId || !provider || !name || !voice || /[\p{Cc}\p{Cf}]/u.test(voice) || !personality || providerNotes === undefined) return;
  return { id: profileId, provider, name, voice, personality, providerNotes };
}

export function selectedVoiceProfile(settings: VoiceNarrationSettings, profileId = settings.profileId) {
  return [...VOICE_PROFILES, ...settings.customProfiles].find((profile) => profile.id === profileId);
}

function changeSettings(now: VoiceNarrationSettings, value: unknown): VoiceNarrationSettings | { error: string } {
  const raw = object(value);
  if (!raw) return { error: 'Send a voice settings object.' };
  const next = { ...now };
  if (raw.customProfiles !== undefined) {
    if (!Array.isArray(raw.customProfiles) || raw.customProfiles.length > 50) return { error: 'Choose up to 50 custom voice profiles.' };
    const used = new Set(VOICE_PROFILES.map((p) => p.id));
    next.customProfiles = [];
    for (const value of raw.customProfiles) {
      const profile = readVoiceProfile(value);
      if (!profile || used.has(profile.id)) return { error: 'Each custom profile needs a unique id, name, provider, voice, and personality.' };
      used.add(profile.id);
      next.customProfiles.push(profile);
    }
  }
  if (raw.rewriteModel !== undefined) {
    const model = str(raw.rewriteModel, 161);
    if (!model || !MODEL.test(model)) return { error: 'Enter a text model identifier.' };
    next.rewriteModel = model;
  }
  if (raw.profileId !== undefined) {
    const profileId = id(raw.profileId);
    if (!profileId || !selectedVoiceProfile(next, profileId)) return { error: 'Choose an existing voice profile.' };
    next.profileId = profileId;
  } else if (!selectedVoiceProfile(next)) next.profileId = defaultVoiceNarrationSettings().profileId;
  return next;
}

export class VoiceSettingsStore {
  readonly file: string;
  private settings = defaultVoiceNarrationSettings();
  private key?: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'voice-settings.json');
    try {
      const raw = object(JSON.parse(readFileSync(this.file, 'utf8')));
      const saved = changeSettings(this.settings, raw);
      this.key = str(raw?.rewriteKey, 1024) || undefined;
      if (!('error' in saved)) this.settings = saved;
    } catch {
      // An unset or unreadable settings file uses the shipping profiles.
    }
  }

  get(): VoiceNarrationSettings {
    return { ...this.settings, customProfiles: this.settings.customProfiles.map((profile) => ({ ...profile })) };
  }
  rewriteKey() {
    return this.key;
  }

  change(change: unknown): string | undefined {
    const next = changeSettings(this.settings, change);
    if ('error' in next) return next.error;
    const rawKey = object(change)?.rewriteKey;
    const value = str(rawKey, 1024);
    if (rawKey !== undefined && (value === undefined || /[^\x21-\x7e]/.test(value))) return 'Enter a valid OpenRouter API key or clear it.';
    const key = rawKey === undefined ? this.key : value || undefined;
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      void (mkdirSync(path.dirname(this.file), { recursive: true }), writeFileSync(temp, `${JSON.stringify({ ...next, rewriteKey: key }, null, 2)}\n`, { mode: 0o600, flag: 'wx' }), renameSync(temp, this.file));
    } catch {
      try {
        unlinkSync(temp);
      } catch {}
      return 'Could not save voice settings to disk.';
    }
    this.settings = next;
    this.key = key;
  }
}

export async function testVoicePhrase(store: VoiceSettingsStore, providers: VoiceProviders, value: unknown, signal: AbortSignal) {
  const raw = object(value);
  const text = str(raw?.text, 600);
  if (!text) return { error: 'Enter a test phrase of up to 600 characters.' };
  const profile = raw?.profile === undefined ? (raw?.profileId === undefined || typeof raw.profileId === 'string' ? selectedVoiceProfile(store.get(), raw?.profileId) : undefined) : readVoiceProfile(raw.profile);
  if (!profile) return { error: 'Choose a voice profile to try.' };
  const provider = await providers.get(profile.provider);
  if (!provider?.ready) return { error: 'Set up the voice provider before trying this profile.' };
  try {
    const { audio } = await synthVoice(provider, profile.voice, text, signal);
    return { format: provider.format, sampleRate: provider.sampleRate, data: audio.toString('base64') };
  } catch {
    return { error: 'The provider did not return playable audio. Check its setup.' };
  }
}

export function readRewriteEndpoint(root: string, modelId: string, openRouterKey?: string): VoiceRewriteEndpoint {
  if (modelId !== DEFAULT_VOICE_REWRITE_MODEL) return modelId.startsWith('custom:') ? {} : { key: openRouterKey };
  try {
    const config = object(JSON.parse(readFileSync(path.join(root, 'rewrite.json'), 'utf8')));
    const key = str(config?.key, 1024);
    const model = str(config?.model, 161);
    const url = parseLabelEndpointUrl(config?.baseUrl);
    return 'error' in url || !key || !model || !MODEL.test(model) ? {} : { url: url.completionsUrl, key, model, effort: 'minimal' };
  } catch {
    return {};
  }
}

const LOCAL_MODEL = {
  kokoro: 'Kokoro (mlx-community/Kokoro-82M-bf16; neutral stock voices)',
  'drama-3': 'Drama 3 (mlx-community/fish-audio-drama-3-4bit; reference clips; may not synthesize in real time)',
} satisfies Record<VoiceLocalModel, string>;

export function voiceProviderSetupTask(root: string, description: string, local?: VoiceLocalModel) {
  const target = local ? `Install the optional Apple Silicon local MLX-Audio model ${LOCAL_MODEL[local]}. Use the provider ID ${local}.` : `Set up a voice provider or model with the owner. Requested setup: ${JSON.stringify(description)}`;
  return [
    target,
    `Work in your own worktree. Do not modify its shared checkout or commit credentials or provider files. The office-wide provider directory is ${root}.`,
    'Talk with the owner to determine the model, voices, tag/SSML support and how they want to supply the key. Ask them to put any credential in a mode 0600 file in the provider directory; do not ask them to paste it into chat or print a key in terminal output. Never read other provider credentials.',
    'Install a private directory named with a lowercase letters, numbers and hyphens identifier starting with a letter. Write provider.json with id (same as the directory name), name, format (mp3 or wav), integer sampleRate, and boolean wordTimestamps. Write notes.md with concise speech markup rules.',
    'Write an executable synth script. Its arguments are voice ID and the absolute output filename, and it reads UTF-8 text to speak from standard input. The working directory is the provider directory. It must write one complete audio file at the requested path. For wordTimestamps, also write <output>.words.json with an ordered array of {text,startMs,endMs} for fully spoken words, with times relative to audio start. Include no secrets in synth output or diagnostics.',
    'Run the synth script locally with a short test phrase and verify the audio is playable. Tell the owner the provider ID and a usable voice ID, and ask them to listen using Try voice in Settings \u2192 Voice. Fix failures with the owner before reporting completion.',
  ].join('\n\n');
}
