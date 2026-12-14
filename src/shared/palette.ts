export type PaletteItem = { title: string; detail?: string; keywords?: (string | undefined)[] };
export type TextMatch = { score: number; hits: number[] };
export type PaletteMatch<T extends PaletteItem> = { item: T; score: number; field: 'title' | 'detail' | 'keyword'; hits: number[] };
export const PALETTE_MAX = 50;
const EXACT = 1000;
const PREFIX = 900;
const WORD_START = 800;
const INSIDE = 600;
const WORDS = 500;
const SCATTERED = 300;
const WEIGHT = { title: 1, detail: 0.9, keyword: 0.85 } as const;
function fold(text: string): string {
  let out = '';
  for (const c of text) {
    const l = c.toLowerCase();
    out += l.length === c.length ? l : c;
  }
  return out;
}
const wordStart = (text: string, i: number): boolean => i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]);
const range = (from: number, n: number) => Array.from({ length: n }, (_, k) => from + k);
function findWord(text: string, word: string, from = 0): number {
  let first = -1;
  for (let at = text.indexOf(word, from); at >= 0; at = text.indexOf(word, at + 1)) {
    if (wordStart(text, at)) return at;
    if (first < 0) first = at;
  }
  return first;
}
export function matchText(query: string, text: string): TextMatch | null {
  const q = fold(query.replace(/\s+/g, ' ').trim());
  if (!q) return { score: 0, hits: [] };
  const t = fold(text);
  const short = 50 / (10 + t.length);
  const whole = t.trim() === q;
  if (whole) return { score: EXACT + short, hits: range(t.indexOf(q), q.length) };
  const at = findWord(t, q);
  if (at >= 0) return { score: (at === 0 ? PREFIX : wordStart(t, at) ? WORD_START : INSIDE) + short, hits: range(at, q.length) };
  const words = q.split(' ');
  if (words.length > 1) {
    const hits: number[] = [];
    let starts = 0;
    for (const w of words) {
      const i = findWord(t, w);
      if (i < 0) {
        hits.length = 0;
        break;
      }
      if (wordStart(t, i)) starts++;
      hits.push(...range(i, w.length));
    }
    if (hits.length) return { score: WORDS + (50 * starts) / words.length + short, hits: [...new Set(hits)].sort((a, b) => a - b) };
  }
  const letters = q.replace(/ /g, '');
  const hits: number[] = [];
  let from = 0;
  for (const c of letters) {
    let i = t.indexOf(c, from);
    if (i < 0) return null;
    if (!wordStart(t, i) && hits[hits.length - 1] !== i - 1)
      for (let j = t.indexOf(c, i + 1); j >= 0; j = t.indexOf(c, j + 1))
        if (wordStart(t, j)) {
          if (subsequenceFrom(t, letters.slice(hits.length + 1), j + 1)) i = j;
          break;
        }
    void (hits.push(i), (from = i + 1));
  }
  let score = SCATTERED;
  for (let k = 0; k < hits.length; k++) {
    if (wordStart(t, hits[k])) score += 12;
    if (k > 0) score -= hits[k] - hits[k - 1] === 1 ? -6 : Math.min(8, hits[k] - hits[k - 1] - 1);
  }
  return { score: Math.max(1, Math.min(INSIDE - 1, score - hits[0] * 0.5 + short)), hits };
}
function subsequenceFrom(t: string, letters: string, from: number): boolean {
  for (const c of letters) {
    const i = t.indexOf(c, from);
    if (i < 0) return false;
    from = i + 1;
  }
  return true;
}
export function matchItem<T extends PaletteItem>(query: string, item: T): PaletteMatch<T> | null {
  let best: PaletteMatch<T> | null = null;
  const consider = (text: string | undefined, field: PaletteMatch<T>['field']) => {
    if (!text) return;
    const m = matchText(query, text);
    if (!m) return;
    const score = m.score * WEIGHT[field];
    if (!best || score > best.score) best = { item, score, field, hits: m.hits };
  };
  void (consider(item.title, 'title'), consider(item.detail, 'detail'));
  for (const k of item.keywords ?? []) consider(k, 'keyword');
  return best;
}
export function rankItems<T extends PaletteItem>(query: string, items: readonly T[], limit = PALETTE_MAX): PaletteMatch<T>[] {
  const found: { m: PaletteMatch<T>; i: number }[] = [];
  return (
    items.forEach((item, i) => {
      const m = matchItem(query, item);
      if (m) found.push({ m, i });
    }),
    found.sort((a, b) => b.m.score - a.m.score || a.i - b.i),
    found.slice(0, limit).map((f) => f.m)
  );
}
export type PaletteKey = { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean };
export const isPaletteKey = (e: PaletteKey, mac: boolean): boolean =>
  e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) ? false : e.key.toLowerCase() === 'k' || (e.code === 'KeyK' && !/^[ -~]$/.test(e.key));
