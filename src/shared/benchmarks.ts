import { AGENT_EFFORTS, type AgentEffort } from './protocol.js';
export const ARTIFICIAL_ANALYSIS_URL = 'https://artificialanalysis.ai';
export const ARTIFICIAL_ANALYSIS_KEYS_URL = 'https://artificialanalysis.ai/api-key-management-redirect';
export type BenchmarkEffort = AgentEffort | 'reasoning' | 'non-reasoning';
export type BenchmarkVariant = { effort?: BenchmarkEffort; intelligence: number | null; engineering: number | null; costPerTask: number | null; tokensPerSecond: number | null };
export type BenchmarkModel = { name: string; variants: BenchmarkVariant[] };
export type BenchmarksState = { connected: boolean; fingerprint?: string; at?: number; fetchedAt?: number; models: number; checking?: boolean; error?: string };
export const emptyBenchmarksState = (): BenchmarksState => ({ connected: false, models: 0 });
export const BENCHMARK_EFFORTS: readonly BenchmarkEffort[] = [...AGENT_EFFORTS, 'reasoning', 'non-reasoning'];
const EFFORT_WORDS = new Set<string>(BENCHMARK_EFFORTS);
export const isBenchmarkEffort = (v: unknown): v is BenchmarkEffort => typeof v === 'string' && EFFORT_WORDS.has(v);
export function benchmarkName(name: string): { base: string; effort?: BenchmarkEffort } {
  const trimmed = name.trim();
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(trimmed);
  if (!m) return { base: trimmed };
  const base = m[1].trim();
  const word = m[2].split(',')[0].trim().toLowerCase();
  return base && isBenchmarkEffort(word) ? { base, effort: word } : { base: trimmed };
}
const BRANDS = new Set(['claude', 'anthropic', 'openai', 'google', 'xai', 'meta']);
const GATEWAYS = /^(?:[^:()]*:\s*)+/;
const ID_EFFORTS = new Set<string>(['low', 'medium', 'high', 'xhigh']);
const TRAILING_PARENTHESIS = /\s*\([^()]*\)\s*$/;
function keyWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (words.length > 2 && BRANDS.has(words[0])) words.shift();
  return words;
}
function idWords(id: string): { words: string[]; effort?: BenchmarkEffort } {
  const parts = id.toLowerCase().split(/[_-]+/).filter(Boolean);
  const last = parts.at(-1);
  const effort = parts.length > 1 && last && ID_EFFORTS.has(last) && isBenchmarkEffort(last) ? last : undefined;
  if (effort) parts.pop();
  const words: string[] = [];
  for (const part of parts) {
    const prev = words.at(-1);
    if (prev !== undefined && /^\d+$/.test(part) && /^\d+(?:\.\d+)*$/.test(prev)) words[words.length - 1] = `${prev}.${part}`;
    else words.push(part);
  }
  if (words.length > 2 && BRANDS.has(words[0])) words.shift();
  return { words, ...(effort ? { effort } : {}) };
}
export type ModelNameKey = { exact: string; loose: string; effort?: BenchmarkEffort };
export function readModelName(name: string): ModelNameKey {
  const own = name.trim().replace(GATEWAYS, '').trim();
  if (own && !/\s/.test(own) && /[-_]/.test(own)) {
    const { words, effort } = idWords(own);
    const key = words.join(' ');
    return { exact: key, loose: key, ...(effort ? { effort } : {}) };
  }
  const { base, effort } = benchmarkName(own);
  let bare = base;
  while (TRAILING_PARENTHESIS.test(bare)) bare = bare.replace(TRAILING_PARENTHESIS, '');
  return { exact: keyWords(base).join(' '), loose: keyWords(bare).join(' '), ...(effort ? { effort } : {}) };
}
export const nameKey = (name: string): string => readModelName(name).exact;
const sortedWords = (key: string) => key.split(' ').sort().join(' ');
const withoutPreview = (key: string) => key.replace(/\s+\(?preview\)?$/, '');
export function matchBenchmark(displayName: string, models: readonly BenchmarkModel[]): BenchmarkModel | undefined {
  const name = readModelName(displayName);
  if (!name.exact) return undefined;
  const families = models.map((model) => ({ model, key: nameKey(model.name) }));
  const exact = families.find((f) => f.key === name.exact);
  if (exact) return exact.model;
  const only = (fits: (key: string) => boolean) => {
    const hits = families.filter((f) => fits(f.key));
    return hits.length === 1 ? hits[0].model : undefined;
  };
  return only((key) => key === name.loose) ?? only((key) => withoutPreview(key) === name.loose) ?? only((key) => sortedWords(key) === sortedWords(name.loose));
}
const versions = (key: string) => (key.match(/\d+(?:\.\d+)*/g) ?? []).sort().join(' ');
export const sameVersions = (displayName: string, family: string): boolean => versions(readModelName(displayName).loose) === versions(nameKey(family));
const score = (n: number | null) => (n === null ? '?' : String(Math.round(n * 10) / 10));
const dollars = (n: number | null) => (n === null ? '$?' : `$${n.toFixed(n < 10 ? 2 : 1)}`);
const variantWords = (v: BenchmarkVariant) => `${score(v.intelligence)}/${score(v.engineering)} ${dollars(v.costPerTask)}`;
const PRUNED_EFFORTS = new Set<BenchmarkEffort>(['low', 'max']);
export function benchmarkWords(m: BenchmarkModel, efforts?: readonly string[], defaultEffort?: string): string {
  if (!m.variants.length) return '';
  if (m.variants.length === 1 && !m.variants[0].effort) return variantWords(m.variants[0]);
  const rank = (v: BenchmarkVariant) => (v.effort ? BENCHMARK_EFFORTS.indexOf(v.effort) : -1);
  const taken = m.variants.filter((v) => v.effort && (!efforts?.length || efforts.includes(v.effort)));
  const mid = taken.filter((v) => !v.effort || !PRUNED_EFFORTS.has(v.effort));
  const pool = mid.length ? mid : taken.length ? taken : m.variants;
  const shown = [...pool].sort((a, b) => ((a.effort === defaultEffort) !== (b.effort === defaultEffort) ? (a.effort === defaultEffort ? -1 : 1) : rank(a) - rank(b)));
  return shown.map((v) => `${v.effort ? `${v.effort}${v.effort === defaultEffort ? '*' : ''} ` : ''}${variantWords(v)}`).join(' · ');
}
