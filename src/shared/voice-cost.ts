/**
 * What a Gemini Live call costs. The companions add up the usage Gemini reports for each turn and send the
 * total to the office, which prices it from {@link LIVE_PRICES} and keeps the record.
 */
/** Where {@link LIVE_PRICES} comes from, and when it was last checked against it. */
export const LIVE_PRICES_SOURCE = 'https://ai.google.dev/gemini-api/docs/pricing';
export const LIVE_PRICES_CHECKED = '2026-12-17';
type Rates = { text: number; audio: number; image: number; video: number };
/** Paid-tier US dollars per million tokens. Thinking tokens bill at the text output rate. */
export type LiveModelPrices = { input: Rates; cached: Rates; output: { text: number; audio: number } };
/** Paid-tier rates by model. A model missing here shows its tokens with the cost unknown. Free-tier keys are not charged. */
export const LIVE_PRICES: Readonly<Record<string, LiveModelPrices>> = {
  'gemini-live-1': { input: { text: 0.75, audio: 3, image: 1, video: 1 }, cached: { text: 0.0375, audio: 0.15, image: 0.05, video: 0.05 }, output: { text: 4.5, audio: 12 } },
  // Google lists no context caching rate for Gemini 4 Live, so any cached tokens are priced as full input: never under.
  'gemini-4-live': { input: { text: 0.75, audio: 3, image: 1, video: 1 }, cached: { text: 0.75, audio: 3, image: 1, video: 1 }, output: { text: 4.5, audio: 12 } },
};
/** One `ModalityTokenCount` from the Live API (`TEXT`, `AUDIO`, `IMAGE`, `VIDEO`, `DOCUMENT`). */
export type ModalityTokenCount = { modality?: string; tokenCount?: number };
/** The Live API's `LiveUsageMetadata`, as Gemini sends it with the message that completes a turn. */
export type LiveUsageMetadata = {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  responseTokenCount?: number;
  toolUsePromptTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
  promptTokensDetails?: ModalityTokenCount[];
  cacheTokensDetails?: ModalityTokenCount[];
  responseTokensDetails?: ModalityTokenCount[];
  toolUsePromptTokensDetails?: ModalityTokenCount[];
};
/** Tokens by what they bill as. Input counts exclude cached tokens, which bill at the cached rate. */
export type VoiceTokens = {
  inText: number;
  inAudio: number;
  inImage: number;
  inVideo: number;
  cachedText: number;
  cachedAudio: number;
  cachedImage: number;
  cachedVideo: number;
  outText: number;
  outAudio: number;
  thoughts: number;
};
export const VOICE_TOKEN_KEYS = ['inText', 'inAudio', 'inImage', 'inVideo', 'cachedText', 'cachedAudio', 'cachedImage', 'cachedVideo', 'outText', 'outAudio', 'thoughts'] as const satisfies readonly (keyof VoiceTokens)[];
export const emptyTokens = (): VoiceTokens => ({ inText: 0, inAudio: 0, inImage: 0, inVideo: 0, cachedText: 0, cachedAudio: 0, cachedImage: 0, cachedVideo: 0, outText: 0, outAudio: 0, thoughts: 0 });
const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const sum = (details: unknown, modality: string) => (Array.isArray(details) ? details.reduce((n: number, d: ModalityTokenCount) => n + (d?.modality === modality ? count(d.tokenCount) : 0), 0) : 0);
/**
 * One turn's usage by billing unit. `promptTokenCount` includes the cached tokens, so they come out of full-price
 * input; audio, image and video leave the text count for their own rates; tool-use prompts bill as input; thoughts
 * bill on top of the response. A breakdown that doesn't add up never yields a negative count.
 */
export function liveTokens(u: LiveUsageMetadata): VoiceTokens {
  const cached = count(u.cachedContentTokenCount);
  const cachedBy = (m: string) => sum(u.cacheTokensDetails, m);
  const [cachedAudio, cachedImage, cachedVideo] = [cachedBy('AUDIO'), cachedBy('IMAGE'), cachedBy('VIDEO')];
  const uncached = (m: string) => Math.max(0, sum(u.promptTokensDetails, m) - cachedBy(m) + sum(u.toolUsePromptTokensDetails, m));
  const [inAudio, inImage, inVideo] = [uncached('AUDIO'), uncached('IMAGE'), uncached('VIDEO')];
  const response = count(u.responseTokenCount);
  const outAudio = Math.min(response, sum(u.responseTokensDetails, 'AUDIO'));
  return {
    inText: Math.max(0, count(u.promptTokenCount) + count(u.toolUsePromptTokenCount) - cached - inAudio - inImage - inVideo),
    inAudio,
    inImage,
    inVideo,
    cachedText: Math.max(0, cached - cachedAudio - cachedImage - cachedVideo),
    cachedAudio,
    cachedImage,
    cachedVideo,
    outText: response - outAudio,
    outAudio,
    thoughts: count(u.thoughtsTokenCount),
  };
}
export function addTokens(a: VoiceTokens, b: VoiceTokens): VoiceTokens {
  const out = emptyTokens();
  for (const k of VOICE_TOKEN_KEYS) out[k] = a[k] + b[k];
  return out;
}
export const tokenTotal = (t: VoiceTokens) => VOICE_TOKEN_KEYS.reduce((n, k) => n + t[k], 0);
/** Reads tokens sent over the wire: every count a whole number of at least zero, or nothing. */
export function readTokens(raw: unknown): VoiceTokens | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out = emptyTokens();
  for (const k of VOICE_TOKEN_KEYS) {
    const v = (raw as Record<string, unknown>)[k] ?? 0;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return undefined;
    out[k] = v;
  }
  return out;
}
/** US dollars at the model's paid-tier rates, or undefined when they aren't known. */
export const voiceCost = (model: string, t: VoiceTokens): number | undefined => voiceCostAt(Object.hasOwn(LIVE_PRICES, model) ? LIVE_PRICES[model] : undefined, t);
/** US dollars at the given paid-tier rates, such as the ones a minted session carries, or undefined without them. */
export function voiceCostAt(p: LiveModelPrices | undefined, t: VoiceTokens): number | undefined {
  if (!p) return undefined;
  const micro =
    t.inText * p.input.text +
    t.inAudio * p.input.audio +
    t.inImage * p.input.image +
    t.inVideo * p.input.video +
    t.cachedText * p.cached.text +
    t.cachedAudio * p.cached.audio +
    t.cachedImage * p.cached.image +
    t.cachedVideo * p.cached.video +
    t.outText * p.output.text +
    t.outAudio * p.output.audio +
    t.thoughts * p.output.text;
  return micro / 1e6;
}
/** "≈ $0.04", with a third decimal below a cent so a short call doesn't read as free. */
export function formatCost(usd: number | undefined): string {
  if (usd === undefined || !Number.isFinite(usd)) return 'cost unknown';
  return `≈ $${usd === 0 || usd >= 0.01 ? usd.toFixed(2) : usd.toFixed(3)}`;
}
/**
 * Adds up one call's usage. Gemini reports a turn's usage with the message that completes it; should a turn report
 * more than once, its latest report stands. A turn counts for good once it completes or is interrupted.
 */
export class LiveUsageMeter {
  private done = emptyTokens();
  private pending?: VoiceTokens;
  private ended = 0;
  usage(u: LiveUsageMetadata) {
    this.pending = liveTokens(u);
  }
  turnEnded() {
    if (!this.pending) return;
    void ((this.done = addTokens(this.done, this.pending)), (this.pending = undefined), this.ended++);
  }
  /** Turns with a usage report, the one in progress included. */
  get turns(): number {
    return this.ended + (this.pending ? 1 : 0);
  }
  get tokens(): VoiceTokens {
    return this.pending ? addTokens(this.done, this.pending) : { ...this.done };
  }
}
/** Which companion placed a call. */
export type VoiceVia = 'web' | 'android' | 'quick-send';
/** One call as the office keeps it. `cost` is at the rates in force when it was last updated. */
export type VoiceCallRecord = { id: string; via: VoiceVia; model: string; startedAt: number; endedAt?: number; updatedAt: number; turns: number; tokens: VoiceTokens; cost?: number };
/** Calls in a period. `unpriced` counts calls whose cost is unknown and left out of `cost`. */
export type VoiceSpend = { calls: number; cost: number; unpriced: number; tokens: number; ms: number };
export type VoiceCallsState = { today: VoiceSpend; week: VoiceSpend; month: VoiceSpend; calls: VoiceCallRecord[]; prices: { source: string; checked: string } };
export const callMs = (c: Pick<VoiceCallRecord, 'startedAt' | 'endedAt' | 'updatedAt'>) => Math.max(0, (c.endedAt ?? c.updatedAt) - c.startedAt);
function spend(calls: readonly VoiceCallRecord[], from: number): VoiceSpend {
  const s: VoiceSpend = { calls: 0, cost: 0, unpriced: 0, tokens: 0, ms: 0 };
  for (const c of calls) {
    if (c.startedAt < from) continue;
    void (s.calls++, (s.tokens += tokenTotal(c.tokens)), (s.ms += callMs(c)));
    if (c.cost === undefined) s.unpriced++;
    else s.cost += c.cost;
  }
  return s;
}
/** Today, the last seven days (today included) and this calendar month, in the office's local time, plus recent calls. */
export function voiceTotals(calls: readonly VoiceCallRecord[], now: number, recent = 50): VoiceCallsState {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const week = new Date(day);
  week.setDate(week.getDate() - 6);
  const month = new Date(day);
  month.setDate(1);
  return {
    today: spend(calls, day.getTime()),
    week: spend(calls, week.getTime()),
    month: spend(calls, month.getTime()),
    calls: [...calls].sort((a, b) => b.startedAt - a.startedAt).slice(0, recent),
    prices: { source: LIVE_PRICES_SOURCE, checked: LIVE_PRICES_CHECKED },
  };
}
