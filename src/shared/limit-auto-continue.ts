import type { FactoryState } from './factory.js';
import { factoryLimitsActive, factoryModelAvailability, factoryModelTier, factoryWindows, type FactoryModelTier, type FactoryOveragePreference } from './factory-limits.js';
import { readLiveScreen } from './thread-live.js';
export type DroidCoreFallbackPolicy = 'allow' | 'block';
export type LimitResumeTier = 'either' | 'standard' | 'core';
export type LimitAutoContinueSettings = {
  on: boolean;
  droidCoreFallback: DroidCoreFallbackPolicy;
  resumeOn: LimitResumeTier;
};
export type LimitAutoContinueState = LimitAutoContinueSettings & {
  by?: string;
  at?: number;
};
export type WorkerLimitPause = {
  tier: FactoryModelTier;
  reason: 'limit_hit' | 'core_blocked' | 'switched_core';
  resetsAt?: number;
  restoreModel?: string;
  autoContinue: boolean;
};
export const DEFAULT_LIMIT_AUTO_CONTINUE: LimitAutoContinueSettings = {
  on: false,
  droidCoreFallback: 'allow',
  resumeOn: 'either',
};
export const isDroidCoreFallbackPolicy = (v: unknown): v is DroidCoreFallbackPolicy => v === 'allow' || v === 'block';
export const isLimitResumeTier = (v: unknown): v is LimitResumeTier => v === 'either' || v === 'standard' || v === 'core';
export function normalizeLimitAutoContinueSettings(raw: unknown): LimitAutoContinueSettings | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.on !== 'boolean' || !isDroidCoreFallbackPolicy(o.droidCoreFallback) || !isLimitResumeTier(o.resumeOn)) return undefined;
  return { on: o.on, droidCoreFallback: o.droidCoreFallback, resumeOn: o.resumeOn };
}
export function isNativeFactoryModel(id: string | undefined, custom?: boolean): boolean {
  return !!id && !custom && factoryModelTier({ id, custom }) !== undefined;
}
export function parseResetDelayMs(text: string): number | undefined {
  let total = 0;
  let matched = false;
  for (const [re, unit] of [
    [/(\d+)\s*d(?:ays?)?\b/gi, 86_400_000],
    [/(\d+)\s*h(?:ours?|rs?)?\b/gi, 3_600_000],
    [/(\d+)\s*m(?:in(?:utes?)?|ins?)?\b/gi, 60_000],
    [/(\d+)\s*s(?:ec(?:onds?)?|ecs?)?\b/gi, 1000],
  ] as const) {
    for (const m of text.matchAll(re)) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= 0) void ((total += n * unit), (matched = true));
    }
  }
  return matched && total > 0 ? total : undefined;
}
export type UsageLimitScreenHit = {
  kind: 'limit_hit' | 'standard_menu' | 'switched_core' | 'need_core_switch' | 'retry_extra_usage';
  tier?: FactoryModelTier;
  resetDelayMs?: number;
  coreModelName?: string;
  detail: string;
};
const ASSISTANT_MESSAGE_RE = /^⛬(?:\s|$)/;
const TOOL_OUTPUT_HEAD_RE = /^ {2,}↳|^ {0,3}│ {2}↳/;
const TOOL_OUTPUT_CONT_RE = /^(?: {6}| {0,3}│ {4})/;
const TOOL_OUTPUT_OR_BOUNDARY = /^ {2,}↳|^ {0,3}│ {2}↳|^ {2,}\.\.\. \d+ more, Ctrl\+O|^ {0,3}[>›] |^⛬(?:\s|$)|^ {0,3}╭ |^ {0,3}╰─|^ {0,3}Thinking:\s*$/;
const DROID_ERROR_PREFIX_RE = /^(?:[●•✕✗!⚠]\s+|(?:API\s*)?Error(?::\s*|\s+)|\{\s*"error"\s*:)/i;
const MENU_CHOICE_RE = /^[>❯›▸▶→●◉\s]*[1-9][.)]\s+\S/;
const MENU_FOOTER_RE = /^(?:↑↓|←\/|Space\/Enter|Enter\b|Esc(?:ape)?\b|Press\b)[^\r\n]*(?:\bEnter\b|\bEsc(?:ape)?\b|\bselect\b|\bconfirm\b|\bcancel\b|\bexit\b|\bskip\b|\bclose\b|\bnavigate\b)/i;
const REACHED_LIMIT_RE = /You've reached your (?:(?:5-hour|weekly|monthly)\s+)?(?:(Droid Core|Standard)\s+)?usage limit(?:\s*\(resets in ([^)]+)\))?\.?/i;
const RECHECK_LINE_RE = /This is re-checked on every message, so if your limit was raised or has reset, send another message to continue\./i;
const STANDARD_MENU_RE = /Your standard credit limits are exhausted\.?\s*Choose how to continue:/i;
const SWITCHED_CORE_RE = /Switched to Droid Core \(([^)]+)\)\.\s*You can retry your message\./i;
const NEED_CORE_SWITCH_RE = /Switch to a Droid Core model\.\s*Then you can retry your message\./i;
const RETRY_EXTRA_USAGE_RE = /Using Extra Usage for this session\.\s*Retry your message to continue\./i;
const PREFIXED_EXHAUSTED_RE =
  /^(?:[●•✕✗!⚠]\s+|(?:API\s*)?Error(?::\s*|\s+)|\{\s*"error"\s*:)[^\r\n]*(?:Usage is exhausted for the model request\.?|\busage_limit_reached\b[^\r\n]*|\b402\b[^\r\n]*(?:exhaust|usage|quota|subscription)|(?:exhaust|usage|quota|subscription)[^\r\n]*\b402\b)/i;
const STANDALONE_EXHAUSTED_RE = /^(?:Usage is exhausted for the model request\.?$|402\s+[^\r\n]*(?:exhaust|usage|quota|subscription))/i;
const clip = (s: string, max = 180) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
function readContiguousBlock(lines: readonly string[], fromEnd: number, limit = 14): { lines: string[]; start: number } {
  const out: string[] = [];
  let start = fromEnd + 1;
  for (let i = fromEnd; i >= 0 && out.length < limit; i--) {
    const line = lines[i]!;
    if (!line.trim()) break;
    if (TOOL_OUTPUT_OR_BOUNDARY.test(line)) break;
    out.unshift(line.trim());
    start = i;
  }
  return { lines: out, start };
}
function collectStandardMenuBlock(transcript: readonly string[], block: readonly string[], blockStart: number): { lines: string[]; start: number } {
  let choices = block;
  let choicesStart = blockStart;
  if (block.length <= 2 && MENU_FOOTER_RE.test(block.join(' ')) && blockStart >= 2 && !transcript[blockStart - 1]!.trim() && transcript[blockStart - 2]!.trim()) {
    const aboveFooter = readContiguousBlock(transcript, blockStart - 2);
    if (aboveFooter.lines.some((line) => MENU_CHOICE_RE.test(line))) {
      choices = aboveFooter.lines;
      choicesStart = aboveFooter.start;
    }
  }
  const choicesJoined = choices.join(' ').replace(/\s+/g, ' ');
  if (STANDARD_MENU_RE.test(choicesJoined)) return { lines: [...choices], start: choicesStart };
  if (choices.some((line) => MENU_CHOICE_RE.test(line)) && choicesStart >= 2 && !transcript[choicesStart - 1]!.trim() && transcript[choicesStart - 2]!.trim()) {
    const heading = readContiguousBlock(transcript, choicesStart - 2, 6);
    if (heading.lines.length) return { lines: [...heading.lines, ...choices], start: heading.start };
  }
  return { lines: [...block], start: blockStart };
}
function followsAssistantMessage(transcript: readonly string[], startIdx: number): boolean {
  for (let i = startIdx - 1; i >= 0; i--) {
    const line = transcript[i]!;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (ASSISTANT_MESSAGE_RE.test(line)) return true;
    if (TOOL_OUTPUT_OR_BOUNDARY.test(line) || DROID_ERROR_PREFIX_RE.test(trimmed)) return false;
  }
  return false;
}
export function parseUsageLimitScreen(rows: readonly string[] | undefined): UsageLimitScreenHit | undefined {
  if (!rows?.length) return undefined;
  const transcript = readLiveScreen(rows).transcript;
  let end = transcript.length - 1;
  while (end >= 0 && !transcript[end]!.trim()) end--;
  if (end < 0) return undefined;
  const { lines: block, start: blockStart } = readContiguousBlock(transcript, end);
  if (!block.length) return undefined;
  if (blockStart > 0 && TOOL_OUTPUT_HEAD_RE.test(transcript[blockStart - 1]!) && transcript.slice(blockStart, end + 1).every((line) => TOOL_OUTPUT_CONT_RE.test(line))) {
    return undefined;
  }
  const menu = collectStandardMenuBlock(transcript, block, blockStart);
  const menuJoined = menu.lines.join(' ').replace(/\s+/g, ' ');
  const menuMatch = STANDARD_MENU_RE.exec(menuJoined);
  if (menuMatch && (menu.lines.some((line) => MENU_CHOICE_RE.test(line)) || !followsAssistantMessage(transcript, menu.start))) {
    return { kind: 'standard_menu', tier: 'standard', detail: clip(menuMatch[0]) };
  }
  const joined = block.join(' ').replace(/\s+/g, ' ');
  const reached = REACHED_LIMIT_RE.exec(joined);
  if (reached) {
    const tier = reached[1] ? (/core/i.test(reached[1]) ? 'core' : 'standard') : undefined;
    const resetDelayMs = reached[2] ? parseResetDelayMs(reached[2]) : undefined;
    return { kind: 'limit_hit', ...(tier ? { tier } : {}), ...(resetDelayMs !== undefined ? { resetDelayMs } : {}), detail: clip(reached[0]) };
  }
  const recheck = RECHECK_LINE_RE.exec(joined);
  if (recheck) {
    const tier = /\bDroid Core\b/i.test(joined) ? 'core' : /\bStandard\b/i.test(joined) ? 'standard' : undefined;
    const delayMatch = /\(resets in ([^)]+)\)/i.exec(joined);
    const resetDelayMs = delayMatch ? parseResetDelayMs(delayMatch[1]) : undefined;
    return { kind: 'limit_hit', ...(tier ? { tier } : {}), ...(resetDelayMs !== undefined ? { resetDelayMs } : {}), detail: clip(recheck[0]) };
  }
  const switchedCore = SWITCHED_CORE_RE.exec(joined);
  if (switchedCore) return { kind: 'switched_core', tier: 'core', coreModelName: switchedCore[1].trim(), detail: clip(switchedCore[0]) };
  const needCore = NEED_CORE_SWITCH_RE.exec(joined);
  if (needCore) return { kind: 'need_core_switch', tier: 'standard', detail: clip(needCore[0]) };
  const extra = RETRY_EXTRA_USAGE_RE.exec(joined);
  if (extra) return { kind: 'retry_extra_usage', tier: 'standard', detail: clip(extra[0]) };
  const assistantProse = followsAssistantMessage(transcript, blockStart);
  for (const line of block) {
    const generic = PREFIXED_EXHAUSTED_RE.exec(line) ?? (!assistantProse ? STANDALONE_EXHAUSTED_RE.exec(line) : null);
    if (generic) return { kind: 'limit_hit', detail: clip(generic[0]) };
  }
  return undefined;
}
export type LimitSnapshot = {
  standardExhausted: boolean;
  coreExhausted: boolean;
  standardMaxUsed: number;
  coreMaxUsed: number;
  extraUsageBalanceCents: number;
  overagePreference: FactoryOveragePreference | null;
  extraUsageAllowed: boolean;
};
const maxUsed = (factory: FactoryState, tier: FactoryModelTier): number => factoryWindows(factory.limits, tier).reduce((max, w) => (w.usedPercent > max ? w.usedPercent : max), 0);
export function captureLimitSnapshot(factory: FactoryState, now: number): LimitSnapshot | undefined {
  if (!factory.connection.connected || factory.connection.rejected || factory.limits.error || factory.limits.fetchedAt === null || !factoryLimitsActive(factory.limits)) return undefined;
  const stdAvail = factoryModelAvailability(factory, { id: 'auto' }, now);
  const coreAvail = factoryModelAvailability(factory, { id: 'glm-5.3-flash' }, now);
  return {
    standardExhausted: stdAvail?.state === 'exhausted' || stdAvail?.state === 'unavailable',
    coreExhausted: coreAvail?.state === 'exhausted' || coreAvail?.state === 'unavailable',
    standardMaxUsed: maxUsed(factory, 'standard'),
    coreMaxUsed: maxUsed(factory, 'core'),
    extraUsageBalanceCents: factory.limits.extraUsageBalanceCents,
    overagePreference: factory.limits.overagePreference,
    extraUsageAllowed: factory.limits.extraUsageAllowed,
  };
}
export function earliestExhaustedReset(factory: FactoryState, tier: FactoryModelTier, now: number): number | undefined {
  if (!factory.connection.connected || factory.connection.rejected || factory.limits.error || factory.limits.fetchedAt === null || !factoryLimitsActive(factory.limits)) return undefined;
  const avail = factoryModelAvailability(factory, { id: tier === 'core' ? 'glm-5.3-flash' : 'auto' }, now);
  return avail?.state === 'exhausted' && avail.until !== null ? avail.until : undefined;
}
export function canResumeTier(params: { tier: FactoryModelTier; modelId: string; factory: FactoryState; hitAt: number; parsedResetAt?: number; snapshot?: LimitSnapshot; now: number }): { ready: boolean; resetsAt?: number } {
  const { tier, modelId, factory, hitAt, parsedResetAt, snapshot, now } = params;
  const s = factory.limits;
  if (factory.connection.connected && !factory.connection.rejected && !s.error && s.fetchedAt !== null && factoryLimitsActive(s) && s.limits[tier]) {
    const windows = factoryWindows(s, tier);
    const pendingResets = windows.filter((w) => w.usedPercent >= 100 && w.resetsAt !== null).map((w) => w.resetsAt!);
    const earliestReset = pendingResets.length ? Math.min(...pendingResets) : parsedResetAt;
    if (s.fetchedAt < hitAt) return { ready: false, ...(earliestReset !== undefined ? { resetsAt: earliestReset } : {}) };
    const avail = factoryModelAvailability(factory, { id: modelId }, now);
    if (!avail) return parsedResetAt !== undefined ? { ready: now >= parsedResetAt, resetsAt: parsedResetAt } : { ready: false };
    if (avail.state !== 'ok') return { ready: false, ...(avail.until !== null ? { resetsAt: avail.until } : earliestReset !== undefined ? { resetsAt: earliestReset } : {}) };
    // Avoid trusting stale windowEnd timestamps that expired before the latest Factory limits fetch.
    const unconfirmedReset = windows.find((w) => w.usedPercent >= 100 && w.resetsAt !== null && s.fetchedAt! < w.resetsAt);
    const extraUsageCovers = tier === 'standard' && s.overagePreference === 'extraUsage' && s.extraUsageAllowed && s.extraUsageBalanceCents > 0;
    if (unconfirmedReset && !extraUsageCovers) return { ready: false, resetsAt: unconfirmedReset.resetsAt! };
    if (extraUsageCovers && snapshot?.overagePreference === 'extraUsage' && snapshot.extraUsageAllowed && snapshot.extraUsageBalanceCents > 0) {
      const balanceGrew = s.extraUsageBalanceCents > snapshot.extraUsageBalanceCents;
      const usedDropped = maxUsed(factory, tier) < snapshot.standardMaxUsed - 0.5;
      const resetConfirmed = parsedResetAt !== undefined && s.fetchedAt >= parsedResetAt;
      if (!balanceGrew && !usedDropped && !resetConfirmed) return { ready: false, ...(parsedResetAt !== undefined ? { resetsAt: parsedResetAt } : {}) };
    }
    if (snapshot) {
      const wasExhausted = tier === 'standard' ? snapshot.standardExhausted : snapshot.coreExhausted;
      const prevMaxUsed = tier === 'standard' ? snapshot.standardMaxUsed : snapshot.coreMaxUsed;
      if (!wasExhausted && (parsedResetAt !== undefined || prevMaxUsed >= 95)) {
        const curMaxUsed = maxUsed(factory, tier);
        const usedDropped = curMaxUsed < prevMaxUsed - 0.5;
        const extraEnabled = tier === 'standard' && s.overagePreference === 'extraUsage' && s.extraUsageAllowed && s.extraUsageBalanceCents > snapshot.extraUsageBalanceCents;
        const resetConfirmed = parsedResetAt !== undefined && s.fetchedAt >= parsedResetAt;
        if (!usedDropped && !extraEnabled && !resetConfirmed) return { ready: false, ...(parsedResetAt !== undefined ? { resetsAt: parsedResetAt } : {}) };
      }
    }
    return { ready: true };
  }
  if (parsedResetAt !== undefined) return { ready: now >= parsedResetAt, resetsAt: parsedResetAt };
  return { ready: false };
}
