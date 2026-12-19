import type { VoiceAudioFormat } from './voice-wire.js';
import { WORKER_LABEL_DEFAULTS } from './worker-labels.js';

export type VoiceProfile = {
  id: string;
  name: string;
  provider: string;
  /** A catalog id or a provider-defined reference identifier, not audio uploaded by the client. */
  voice: string;
  personality: string;
  providerNotes: string;
};
export const DEFAULT_VOICE_REWRITE_MODEL = WORKER_LABEL_DEFAULTS.model;
export const VOICE_PROFILES: readonly VoiceProfile[] = [
  { id: 'shinobu', name: 'Shinobu', provider: 'fish', voice: 'b109e1de22404224ae65cb3ac1251907', personality: 'Polite, elegant and softly teasing. Stay calm even with bad news.', providerNotes: '' },
  { id: 'logic', name: 'Logic', provider: 'fish', voice: 'reference:logic', personality: 'Conversational, expressive and high energy.', providerNotes: '' },
  { id: 'inosuke', name: 'Inosuke', provider: 'fish', voice: 'reference:inosuke', personality: 'Loud, wild and competitive. Treat bugs as enemies without changing the facts.', providerNotes: '' },
  { id: 'plain', name: 'Plain', provider: 'fish', voice: 'stock:plain', personality: 'Calm, crisp and professional, without a character.', providerNotes: '' },
];
export type VoiceNarrationSettings = {
  profileId: string;
  customProfiles: VoiceProfile[];
  rewriteModel: string;
};
export const defaultVoiceNarrationSettings = (): VoiceNarrationSettings => ({
  profileId: 'shinobu',
  customProfiles: [],
  rewriteModel: DEFAULT_VOICE_REWRITE_MODEL,
});
export type VoiceProviderInfo = { id: string; name: string; format: VoiceAudioFormat; sampleRate: number; wordTimestamps: boolean; ready: boolean };
export const VOICE_LOCAL_MODELS = [
  { id: 'kokoro', name: 'Kokoro' },
  { id: 'drama-3', name: 'Drama 3' },
] as const;
export type VoiceLocalModel = (typeof VOICE_LOCAL_MODELS)[number]['id'];

export const VOICE_API = {
  settings: '/api/voice/settings',
  providers: '/api/voice/providers',
  addProvider: '/api/voice/providers/add',
  testPhrase: '/api/voice/providers/test',
  downloadModel: '/api/voice/models/download',
} as const;
export type VoiceProvidersResponse = { providers: VoiceProviderInfo[]; localModels: VoiceLocalModel[] };
export type VoiceSettingsResponse = { settings: VoiceNarrationSettings; rewriteConfigured: boolean };
export type VoiceSettingsRequest = Partial<VoiceNarrationSettings> & { rewriteKey?: string };
export type VoiceAddProviderRequest = { description: string };
export type VoiceAddProviderResponse = { workerId: string; floorId: string };
export type VoiceTestPhraseRequest = { profileId?: string; profile?: VoiceProfile; text: string };
export type VoiceTestPhraseResponse = { format: VoiceAudioFormat; sampleRate: number; data: string };
export type VoiceDownloadModelRequest = { model: VoiceLocalModel };
export type VoiceDownloadModelResponse = VoiceAddProviderResponse;
export type VoiceApiError = { error: string };
