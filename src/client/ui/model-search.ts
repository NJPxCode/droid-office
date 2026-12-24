import { availabilityWords, cannotRun, modelAvailability, type SubscriptionsState } from '../../shared/subscriptions';
import type { FactoryState } from '../../shared/factory';
import { factoryModelAvailability } from '../../shared/factory-limits';
export type PickerModel = {
  custom?: boolean;
  id: string;
  name: string;
  scope: string;
  group: string;
  provider?: string;
  cost?: number;
  glyph?: boolean;
  tags?: string[];
  detail?: string;
  unavailable?: boolean;
  unlisted?: boolean;
  reason?: string;
  note?: string;
};
export const canPick = (m: PickerModel | undefined): boolean => !(m?.unavailable && m.reason);
export function availabilityOf(id: string | undefined, s: SubscriptionsState, now: number, factory?: FactoryState, model?: { id: string; custom?: boolean; displayName?: string }): { reason?: string; note?: string } {
  const hosted = id && factory ? factoryModelAvailability(factory, model ?? { id, custom: id.startsWith('custom:') }, now) : undefined;
  if (hosted && hosted.state !== 'ok') {
    const hint = hosted.overageHint && !hosted.reason.includes(hosted.overageHint) ? hosted.overageHint : '';
    return { reason: [hosted.reason, hint].filter(Boolean).join(' · ') };
  }
  const a = modelAvailability(s, id);
  const words = availabilityWords(a, now);
  return !words ? {} : cannotRun(a) ? { reason: words } : { note: words };
}
export const withAvailability = (models: PickerModel[], s: SubscriptionsState, now: number, factory?: FactoryState): PickerModel[] =>
  models.map((m) => {
    const { reason, note } = availabilityOf(m.id, s, now, factory, { id: m.id, custom: m.custom, displayName: m.name });
    return reason ? { ...m, unavailable: true, reason } : note ? { ...m, note } : m;
  });
export const offersSubscriptions = (s: SubscriptionsState): boolean => s.proxy.phase !== 'unsupported' && s.providers.every((p) => p.accounts.length === 0);
export type Section = { key: string; label: string; models: PickerModel[]; flat?: boolean };
export type Scope = { key: string; count: number };
export const multiplierLabel = (n: number): string => `×${Number(n.toFixed(3))}`;
export const squash = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function words(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}
const nameStartBonus = (name: string, at: number): number => (at === 0 ? 6 : /[^\p{L}\p{N}]/u.test(name[at - 1]) ? 4 : 0);
export function scoreModel(m: PickerModel, query: string): number {
  const want = words(query);
  if (!want.length) return 1;
  const name = m.name.toLowerCase();
  const squashed = squash(m.name);
  const elsewhere = `${m.id} ${m.provider ?? ''} ${m.group} ${m.scope}`.toLowerCase();
  let score = 0;
  for (const w of want) {
    const at = name.indexOf(w);
    if (at >= 0) score += 6 + nameStartBonus(name, at);
    else if (squash(w) && squashed.includes(squash(w))) score += 4;
    else if (elsewhere.includes(w)) score += 2;
    else if (squash(w) && squash(elsewhere).includes(squash(w))) score += 1;
    else return 0;
  }
  return score + (name === query.trim().toLowerCase() ? 20 : 0);
}
const SCOPE_RANK = new Map([
  ['Yours', -1],
  ['Other', 1],
  ['Legacy', 2],
  ['Not listed', 2],
]);
export function scopesOf(models: PickerModel[]): Scope[] {
  const seen = new Map<string, number>();
  for (const m of models) seen.set(m.scope, (seen.get(m.scope) ?? 0) + 1);
  return [...seen].map(([key, count]) => ({ key, count })).sort((a, b) => (SCOPE_RANK.get(a.key) ?? 0) - (SCOPE_RANK.get(b.key) ?? 0));
}
export function sectionsFor(models: PickerModel[], opts: { query: string; scope: string; recents: string[] }): Section[] {
  const inScope = opts.scope ? models.filter((m) => m.scope === opts.scope) : models;
  if (opts.query.trim()) {
    const hits = inScope
      .map((m, i) => ({ m, i, score: scoreModel(m, opts.query) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map((x) => x.m);
    return hits.length ? [{ key: 'matches', label: `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`, models: hits, flat: true }] : [];
  }
  const out: Section[] = [];
  const recent = opts.scope ? [] : opts.recents.flatMap((id) => models.find((m) => m.id === id && !m.unavailable) ?? []);
  if (recent.length) out.push({ key: 'recent', label: 'Recent', models: recent });
  for (const m of inScope) {
    let s = out.find((x) => x.key === `g:${m.group}`);
    if (!s) out.push((s = { key: `g:${m.group}`, label: m.group, models: [] }));
    s.models.push(m);
  }
  const yours = (s: Section) => s.models[0]?.scope === 'Yours';
  const rest = out.filter((s) => s.key !== 'recent');
  return [...out.filter((s) => s.key === 'recent'), ...rest.filter(yours).sort((a, b) => b.models.length - a.models.length), ...rest.filter((s) => !yours(s))];
}
export function highlightRanges(text: string, query: string): [number, number][] {
  const lower = text.toLowerCase();
  const found: [number, number][] = [];
  for (const w of words(query)) {
    const at = lower.indexOf(w);
    if (at >= 0) found.push([at, at + w.length]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of found) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
export function splitFamily(name: string): { family?: string; rest: string } {
  const at = name.indexOf(': ');
  return at > 0 && at < 24 ? { family: name.slice(0, at), rest: name.slice(at + 2) } : { rest: name };
}
export const pushRecent = (recents: string[], id: string, max = 4): string[] => [id, ...recents.filter((r) => r !== id)].slice(0, max);
