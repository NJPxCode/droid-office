import type { DroidModelOption } from './droid-models.js';
export type ModelMatch = { model: DroidModelOption; others: DroidModelOption[] } | { error: string };
const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[\s:()[\]_/,|-]+/)
    .filter(Boolean);
const gatewayOf = (m: DroidModelOption) => (m.custom ? /^custom:([^:]+):/.exec(m.id)?.[1]?.toLowerCase() : undefined);
export function matchModel(query: string, models: readonly DroidModelOption[]): ModelMatch {
  const want = query.trim();
  if (!want) return { error: 'Name the model: what you would type after /model in Droid, or an exact id from team_models.' };
  const lower = want.toLowerCase();
  const exactId = models.find((m) => m.id.toLowerCase() === lower);
  if (exactId) return { model: exactId, others: [] };
  const named = models.filter((m) => m.displayName.toLowerCase() === lower).sort((a, b) => Number(!!a.custom) - Number(!!b.custom));
  if (named.length) return { model: named[0], others: named.slice(1) };
  const asked = words(want);
  if (!asked.length) return { error: `No model Droid offers here matches "${want}". Call team_models for the ids and names.` };
  const scored = models.flatMap((m, index) => {
    const name = words(m.displayName);
    const pool = [...name, ...words(m.id)];
    if (!asked.every((w) => pool.some((p) => p.startsWith(w)))) return [];
    const gateway = gatewayOf(m);
    const namesGateway = !!gateway && asked.some((w) => gateway.startsWith(w));
    const partial = asked.filter((w) => !pool.includes(w)).length;
    const extra = name.filter((n) => !asked.some((w) => n.startsWith(w))).length;
    return [{ m, rank: [m.custom && !namesGateway ? 1 : 0, partial, extra, index] }];
  });
  if (!scored.length) return { error: `No model Droid offers here matches "${want}". Call team_models for the ids and names.` };
  return (
    scored.sort((a, b) => {
      const at = a.rank.findIndex((r, i) => r !== b.rank[i]);
      return at < 0 ? 0 : a.rank[at] - b.rank[at];
    }),
    { model: scored[0].m, others: scored.slice(1).map((s) => s.m) }
  );
}
