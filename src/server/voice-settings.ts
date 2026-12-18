import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fingerprintGeminiKey } from '../shared/gemini-decisions.js';
import {
  changeVoiceSettings,
  isVoiceModel,
  isVoiceThinkingLevel,
  readVoiceSettings,
  VOICE_TOOL_DEFS,
  voiceToolOn,
  type VoiceSettings,
  type VoiceSettingsChange,
  type VoiceSettingsState,
  type VoiceThinkingLevel,
  type VoiceToolName,
} from '../shared/voice-settings.js';
/** Everything a voice session needs from the office's settings, read fresh for each session. */
export type VoiceSessionConfig = {
  key?: string;
  model: string;
  /** Gemini tools to declare, in declaration order. Always includes `ask_orchestrator`. */
  tools: VoiceToolName[];
  /** Gemini Live's `generationConfig.thinkingConfig.thinkingLevel`. */
  thinkingLevel: VoiceThinkingLevel;
};
/** The office-wide voice call settings in `.droid-office/voice-settings.json`. */
export class VoiceSettingsStore {
  private readonly file: string;
  private settings: VoiceSettings;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'voice-settings.json');
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      // A fresh office or an unreadable file uses the defaults.
    }
    this.settings = readVoiceSettings(raw);
  }
  get(): VoiceSettings {
    return { ...this.settings, off: [...this.settings.off] };
  }
  /** Applies a change and saves it, or says why it can't. */
  change(change: VoiceSettingsChange): string | undefined {
    const next = changeVoiceSettings(this.settings, change);
    if ('error' in next) return next.error;
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      void (mkdirSync(path.dirname(this.file), { recursive: true }), writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' }), renameSync(temp, this.file));
    } catch {
      try {
        unlinkSync(temp);
      } catch {}
      return 'Could not save voice settings to disk.';
    }
    this.settings = next;
    return undefined;
  }
}
/** The settings as companions see them: no key, only the fingerprint of an env key that overrides the connected one. */
export function voiceSettingsState(settings: VoiceSettings, envKey: string | undefined): VoiceSettingsState {
  return { ...settings, off: [...settings.off], ...(envKey ? { envKey: fingerprintGeminiKey(envKey) } : {}) };
}
export type VoiceResumeConfig = { model?: string; tools?: VoiceToolName[]; thinkingLevel?: VoiceThinkingLevel };
/**
 * What a resumed call asks to keep: the model, tools and thinking level it started with, so a settings change applies
 * from the next call rather than switching a call mid-way. Anything not a known model, set of known tools or thinking
 * level is ignored.
 */
export function voiceResumeConfig(raw: { model?: unknown; tools?: unknown; thinkingLevel?: unknown } | undefined): VoiceResumeConfig {
  const names = VOICE_TOOL_DEFS.map((t) => t.name);
  const tools = Array.isArray(raw?.tools) && raw.tools.every((t) => names.includes(t)) ? names.filter((n) => (raw.tools as unknown[]).includes(n)) : undefined;
  return {
    ...(isVoiceModel(raw?.model) ? { model: raw.model } : {}),
    ...(tools ? { tools } : {}),
    ...(isVoiceThinkingLevel(raw?.thinkingLevel) ? { thinkingLevel: raw.thinkingLevel } : {}),
  };
}
export function voiceSessionConfig(settings: VoiceSettings, keys: { env?: string; office?: string }): VoiceSessionConfig {
  const key = keys.env || keys.office || undefined;
  return {
    ...(key ? { key } : {}),
    model: settings.model,
    tools: VOICE_TOOL_DEFS.filter((t) => voiceToolOn(settings, t.name)).map((t) => t.name),
    thinkingLevel: settings.thinkingLevel,
  };
}
