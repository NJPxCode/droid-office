import { GEMINI_LIVE_MODEL, VOICE_TOOLS } from './voice-relay.js';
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
export type VoiceSettingsResponse = { settings: VoiceNarrationSettings };
export type VoiceSettingsRequest = Partial<VoiceNarrationSettings>;
export type VoiceAddProviderRequest = { description: string };
export type VoiceAddProviderResponse = { workerId: string; floorId: string };
export type VoiceTestPhraseRequest = { profileId?: string; profile?: VoiceProfile; text: string };
export type VoiceTestPhraseResponse = { format: VoiceAudioFormat; sampleRate: number; data: string };
export type VoiceDownloadModelRequest = { model: VoiceLocalModel };
export type VoiceDownloadModelResponse = VoiceAddProviderResponse;
export type VoiceApiError = { error: string };
/**
 * What the owner chooses about voice calls with the Orchestrator: the Gemini Live model, how much it thinks, and
 * which of Gemini's tools it may use. The office keeps them in `voice-settings.json` and applies them when it starts a call's session, so a
 * change takes effect on the next call.
 */
export type VoiceToolName = (typeof VOICE_TOOLS)[keyof typeof VOICE_TOOLS];
export type VoiceModelDef = { id: string; label: string; note: string };
/**
 * Live models the relay runs on: `BidiGenerateContent`, asynchronous (`NON_BLOCKING`) tools, and `thinkingLevel`
 * from `MINIMAL` to `HIGH`. Duplex 1 is Live Interactions only and 3.1 Flash Live calls tools synchronously, so
 * neither is offered.
 */
export const VOICE_MODELS: readonly VoiceModelDef[] = [
  { id: GEMINI_LIVE_MODEL, label: 'Gemini Live 1', note: 'Google’s production Live model, and the one the relay is tuned on.' },
  { id: 'gemini-4-live', label: 'Gemini 4 Live', note: 'The previous production Live model, at the same rates.' },
];
export const DEFAULT_VOICE_MODEL = GEMINI_LIVE_MODEL;
export const isVoiceModel = (id: unknown): id is string => typeof id === 'string' && VOICE_MODELS.some((m) => m.id === id);
export type VoiceToolDef = { name: VoiceToolName; label: string; description: string /** Why it can't be turned off. */; always?: string };
export const VOICE_TOOL_DEFS: readonly VoiceToolDef[] = [
  {
    name: VOICE_TOOLS.escalate,
    label: 'Escalate to the Orchestrator',
    description: 'Hands every action, decision and deeper question to the Orchestrator with recent call context, and speaks its reply back.',
    always: 'Always on: it is how actions and deep work happen on a call.',
  },
  {
    name: VOICE_TOOLS.office,
    label: 'Check the office',
    description: 'Lists every open floor, every worker’s status, title card and current activity, plus the Orchestrator’s status. Off, those questions escalate.',
  },
  {
    name: VOICE_TOOLS.terminal,
    label: 'Read worker terminals',
    description: 'Reads the latest plain-text terminal lines of an agent worker on any floor, or the Orchestrator, for Gemini to sum up. Off, those questions escalate.',
  },
  {
    name: VOICE_TOOLS.stop,
    label: 'Stop active work',
    description:
      'An emergency brake: cancels the active turn of the Orchestrator or a named agent worker on any open floor; a named worker can be stopped even while the Orchestrator waits on its team or on you. It never dismisses anyone. Off, stop requests escalate.',
  },
];
export const OPTIONAL_VOICE_TOOLS: readonly VoiceToolName[] = VOICE_TOOL_DEFS.filter((t) => !t.always).map((t) => t.name);
/** Switchable tools on a voice call. `escalate` is always on. */
export const VOICE_GROUPS: readonly { id: string; label: string; description: string; tools: readonly VoiceToolName[] }[] = [
  {
    id: 'office',
    label: 'Check the office',
    description: 'List every open floor, worker status, title card and activity without waiting on the Orchestrator.',
    tools: [VOICE_TOOLS.office],
  },
  {
    id: 'terminal',
    label: 'Read worker terminals',
    description: 'Read the latest terminal lines of any agent worker on any floor and sum them up.',
    tools: [VOICE_TOOLS.terminal],
  },
  {
    id: 'stop',
    label: 'Stop active work',
    description: 'Cancel the active turn of the Orchestrator or a named worker right away. Never dismisses anyone.',
    tools: [VOICE_TOOLS.stop],
  },
];
/** Gemini Live's `thinkingLevel`: how much Gemini reasons before it speaks. It is Gemini's own thinking, not the Orchestrator's. */
export type VoiceThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
export const VOICE_THINKING_LEVELS: readonly { level: VoiceThinkingLevel; label: string }[] = [
  { level: 'MINIMAL', label: 'Minimal' },
  { level: 'LOW', label: 'Low' },
  { level: 'MEDIUM', label: 'Medium' },
  { level: 'HIGH', label: 'High' },
];
export const DEFAULT_VOICE_THINKING: VoiceThinkingLevel = 'HIGH';
export const isVoiceThinkingLevel = (v: unknown): v is VoiceThinkingLevel => VOICE_THINKING_LEVELS.some((l) => l.level === v);
export const VOICE_THINKING_NOTE = 'Higher levels answer more thoughtfully but start speaking a bit later.';
export const VOICE_THINKING_SOURCE = 'https://ai.google.dev/gemini-api/docs/live-api/thinking';
export type VoiceSettings = { model: string; off: VoiceToolName[]; thinkingLevel: VoiceThinkingLevel };
/** What companions see: the settings, and the fingerprint of `DROID_OFFICE_GEMINI_LIVE_KEY` when it answers calls instead of the connected key. */
export type VoiceSettingsState = VoiceSettings & { envKey?: string };
export const defaultVoiceSettings = (): VoiceSettings => ({ model: DEFAULT_VOICE_MODEL, off: [], thinkingLevel: DEFAULT_VOICE_THINKING });
/** Tools a group switches together stay in step: a group reads on when every tool in it is on, off when any is off. */
export const voiceGroupOn = (s: Pick<VoiceSettings, 'off'>, tools: readonly VoiceToolName[]) => tools.every((t) => voiceToolOn(s, t));
/** Reads saved settings: unknown model, thinking level or tool names fall back cleanly to defaults. */
export function readVoiceSettings(raw: unknown): VoiceSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const saved = Array.isArray(o.off) ? (o.off as unknown[]) : [];
  const off = OPTIONAL_VOICE_TOOLS.filter((t) => saved.includes(t));
  return { model: isVoiceModel(o.model) ? o.model : DEFAULT_VOICE_MODEL, off, thinkingLevel: isVoiceThinkingLevel(o.thinkingLevel) ? o.thinkingLevel : DEFAULT_VOICE_THINKING };
}
export type VoiceSettingsChange = { model?: unknown; tools?: unknown; thinkingLevel?: unknown };
/** Applies a companion's change, or says why it can't. */
export function changeVoiceSettings(now: VoiceSettings, change: VoiceSettingsChange): VoiceSettings | { error: string } {
  let { model, thinkingLevel } = now;
  if (change.model !== undefined) {
    if (!isVoiceModel(change.model)) return { error: `Pick one of: ${VOICE_MODELS.map((m) => m.id).join(', ')}.` };
    model = change.model;
  }
  if (change.thinkingLevel !== undefined) {
    if (!isVoiceThinkingLevel(change.thinkingLevel)) return { error: `Pick a thinking level: ${VOICE_THINKING_LEVELS.map((l) => l.level).join(', ')}.` };
    thinkingLevel = change.thinkingLevel;
  }
  const off = new Set(now.off);
  if (change.tools !== undefined) {
    if (!change.tools || typeof change.tools !== 'object' || Array.isArray(change.tools)) return { error: 'Send tools as {"tool_name": true | false}.' };
    for (const [name, on] of Object.entries(change.tools as Record<string, unknown>)) {
      const def = VOICE_TOOL_DEFS.find((t) => t.name === name);
      if (!def) return { error: `No voice tool named ${name}.` };
      if (typeof on !== 'boolean') return { error: `Send ${name} as true or false.` };
      if (def.always && !on) return { error: `${def.label} can’t be turned off: ${def.always}` };
      if (on) off.delete(def.name);
      else off.add(def.name);
    }
  }
  return { model, off: OPTIONAL_VOICE_TOOLS.filter((t) => off.has(t)), thinkingLevel };
}
export const voiceToolOn = (s: Pick<VoiceSettings, 'off'>, name: VoiceToolName) => !s.off.includes(name);
export const voiceModelLabel = (id: string) => VOICE_MODELS.find((m) => m.id === id)?.label ?? id;
