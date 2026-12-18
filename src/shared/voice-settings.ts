import { GEMINI_LIVE_MODEL, VOICE_TOOLS } from './voice-relay.js';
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
    name: VOICE_TOOLS.think,
    label: 'Think deeper through the Orchestrator',
    description: 'Hands a request, question or decision to the real Orchestrator and speaks its reply as my own answer.',
    always: 'Always on: it is how deep work happens on a call. Without it I could only chat and check on workers.',
  },
  {
    name: VOICE_TOOLS.workers,
    label: 'Check what my team is doing',
    description: 'Answers “who’s working?” and “any progress?” at once, without disturbing anyone. Off, those questions go through think_deeper.',
  },
  {
    name: VOICE_TOOLS.thread,
    label: 'Read a worker’s thread',
    description: 'Reads what a worker on my team has said and done, in recent activity and its last words. Off, those questions go through think_deeper.',
  },
  {
    name: VOICE_TOOLS.message,
    label: 'Message a worker',
    description: 'Sends a worker on my team a message when you ask by voice. Off, that goes through think_deeper.',
  },
  {
    name: VOICE_TOOLS.stopWork,
    label: 'Stop work',
    description: 'Stops my current turn, or a named worker’s turn, when you ask by voice. Off, stop requests go through think_deeper.',
  },
];
export const OPTIONAL_VOICE_TOOLS: readonly VoiceToolName[] = VOICE_TOOL_DEFS.filter((t) => !t.always).map((t) => t.name);
/** The two switchable groups the owner chooses between: looking at workers, and changing what they do. think_deeper is always on. */
export const VOICE_GROUPS: readonly { id: string; label: string; description: string; tools: readonly VoiceToolName[] }[] = [
  {
    id: 'workers',
    label: 'Worker status and threads',
    description: 'Check what my team is doing and read their threads.',
    tools: [VOICE_TOOLS.workers, VOICE_TOOLS.thread],
  },
  {
    id: 'control',
    label: 'Message and stop workers',
    description: 'Message a worker on my team, or stop their work, when you ask.',
    tools: [VOICE_TOOLS.message, VOICE_TOOLS.stopWork],
  },
];
/** Legacy tool names from saved files written before the Orchestrator persona: which new tools each one used to cover. */
const LEGACY_VOICE_TOOLS: Record<string, readonly string[]> = {
  ask_orchestrator: [],
  orchestrator_status: [VOICE_TOOLS.workers, VOICE_TOOLS.thread],
  stop_orchestrator: [VOICE_TOOLS.message, VOICE_TOOLS.stopWork],
};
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
/**
 * Reads saved settings: anything unknown falls back to its default, and only tools that can be turned off stay off.
 * A legacy file's `off` list keeps its meaning: a name in it was switched off, so its new group stays off (a legacy
 * status tool switched the Workers group off, a legacy stop tool the Control group), and the old relay name is
 * dropped because think_deeper is always on. A name already in `off` is kept as written, so one half of a group
 * can stay off through a change while the group toggle still reads off.
 */
export function readVoiceSettings(raw: unknown): VoiceSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const saved = Array.isArray(o.off) ? (o.off as unknown[]) : [];
  const off = OPTIONAL_VOICE_TOOLS.filter((t) => saved.includes(t) || saved.some((n) => typeof n === 'string' && (LEGACY_VOICE_TOOLS[n]?.includes(t) ?? false)));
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
