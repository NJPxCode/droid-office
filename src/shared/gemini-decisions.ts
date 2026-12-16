export const GEMINI_DECISIONS_MODEL = 'gemini-decision-2';
export const GEMINI_AI_STUDIO_KEYS_URL = 'https://aistudio.google.com/apikey';
export type WakeTraffic = 'wake_immediately' | 'hold_for_batch' | 'record_silently' | 'block_and_coach';
export const WAKE_TRAFFIC: readonly WakeTraffic[] = ['wake_immediately', 'hold_for_batch', 'record_silently', 'block_and_coach'];
export const isWakeTraffic = (value: unknown): value is WakeTraffic => (WAKE_TRAFFIC as readonly unknown[]).includes(value);
export type WakeFilterTelemetry = { evaluated: number; woken: number; held: number; silent: number; blocked: number; siblingFiltered: number; failedOpen: number; inputTokens: number; lastLatencyMs?: number; lastAt?: number };
export const emptyWakeFilterTelemetry = (): WakeFilterTelemetry => ({ evaluated: 0, woken: 0, held: 0, silent: 0, blocked: 0, siblingFiltered: 0, failedOpen: 0, inputTokens: 0 });
export type GeminiConnectionState = { connected: boolean; wakeFilterOn: boolean; wakeFilter: WakeFilterTelemetry; fingerprint?: string; at?: number; checkedAt?: number; checking?: boolean; rejected?: string };
export const emptyGeminiState = (): GeminiConnectionState => ({ connected: false, wakeFilterOn: true, wakeFilter: emptyWakeFilterTelemetry() });
export function isValidGeminiApiKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= 16 && trimmed.length <= 512 && !/[\s\p{Cc}\p{Cf}]/u.test(trimmed);
}
export function fingerprintGeminiKey(key: string): string {
  const k = key.trim();
  return k.length <= 10 ? '••••' : `${k.slice(0, 4)}…${k.slice(-4)}`;
}
