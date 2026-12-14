import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { CREDIT_DAYS, type FactoryCredits } from '../../shared/factory-sessions.js';
const DAY_MS = 86_400_000;
const LEDGER_DAYS = 31;
const SEEN_MS = 90 * DAY_MS;
const TOP = 5;
export const dayKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
type Seen = { credits: number; child?: true; at: number; title?: string };
export type LedgerData = { v: 1; since: number; days: Record<string, Record<string, number>>; guessed: Record<string, number>; seen: Record<string, Seen> };
const empty = (): LedgerData => ({ v: 1, since: 0, days: {}, guessed: {}, seen: {} });
function parse(text: string): LedgerData {
  const raw = JSON.parse(text) as Partial<LedgerData>;
  if (raw?.v !== 1 || typeof raw.days !== 'object' || typeof raw.seen !== 'object') return empty();
  return { v: 1, since: typeof raw.since === 'number' ? raw.since : 0, days: raw.days ?? {}, guessed: raw.guessed && typeof raw.guessed === 'object' ? raw.guessed : {}, seen: raw.seen ?? {} };
}
export class CreditLedger {
  private file?: string;
  private now: () => number;
  private officeSessions?: () => ReadonlySet<string>;
  private data: LedgerData = empty();
  private dirty = false;
  constructor(file?: string, now: () => number = Date.now, officeSessions?: () => ReadonlySet<string>) {
    void ((this.file = file), (this.now = now), (this.officeSessions = officeSessions));
    if (file)
      try {
        this.data = parse(readFileSync(file, 'utf8'));
      } catch {}
  }
  snapshot = (): LedgerData => structuredClone(this.data);
  last = (id: string): number | undefined => this.data.seen[id]?.credits;
  observe(id: string, credits: number, updatedAt: number, title?: string, child = false): boolean {
    if (!Number.isFinite(credits) || credits < 0) return false;
    const now = this.now();
    const d = this.data;
    if (!d.since) d.since = now;
    const prev = d.seen[id];
    child ||= !!prev?.child;
    const spent = !prev ? credits : credits > prev.credits ? credits - prev.credits : 0;
    if (spent > 0 && !child) {
      const day = dayKey(!prev ? (updatedAt > 0 ? Math.min(updatedAt, now) : now) : updatedAt > prev.at && updatedAt <= now ? updatedAt : now);
      const per = (d.days[day] ??= {});
      per[id] = (per[id] ?? 0) + spent;
      if (!prev) d.guessed[day] = (d.guessed[day] ?? 0) + spent;
    }
    const titleChanged = !!title && prev?.title !== title;
    d.seen[id] = { credits: Math.max(credits, prev?.credits ?? 0), at: now, ...(child ? { child: true } : {}), ...(title ? { title } : prev?.title ? { title: prev.title } : {}) };
    if (spent > 0 || !prev || titleChanged || (child && !prev.child)) this.dirty = true;
    return spent > 0;
  }
  prune() {
    const now = this.now();
    const oldest = dayKey(now - (LEDGER_DAYS - 1) * DAY_MS);
    for (const day of Object.keys(this.data.days)) if (day < oldest) void (delete this.data.days[day], (this.dirty = true));
    for (const day of Object.keys(this.data.guessed)) if (day < oldest) delete this.data.guessed[day];
    const office = this.officeSessions?.();
    for (const [id, s] of Object.entries(this.data.seen)) if (now - s.at > SEEN_MS && !office?.has(id)) void (delete this.data.seen[id], (this.dirty = true));
  }
  summary(titleOf: (id: string) => string | undefined = () => undefined): FactoryCredits {
    const now = this.now();
    const d = this.data;
    const sinceDay = d.since ? dayKey(d.since) : '';
    const per = new Map<string, number>();
    const days = [];
    for (let i = CREDIT_DAYS - 1; i >= 0; i--) {
      const t = new Date(now);
      void (t.setHours(12, 0, 0, 0), t.setDate(t.getDate() - i));
      const day = dayKey(t.getTime());
      let credits = 0;
      for (const [id, n] of Object.entries(d.days[day] ?? {})) if (!d.seen[id]?.child) void ((credits += n), per.set(id, (per.get(id) ?? 0) + n));
      const guessed = Math.min(credits, d.guessed[day] ?? 0);
      days.push({ day, credits, guessed, estimated: !sinceDay || day < sinceDay || guessed > 0 });
    }
    const top = [...per.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP)
      .map(([id, credits]) => ({ id, title: titleOf(id) ?? d.seen[id]?.title ?? '', credits }));
    return { days, today: days[days.length - 1].credits, week: days.reduce((n, x) => n + x.credits, 0), since: d.since, top };
  }
  save() {
    if (!this.dirty || !this.file) return;
    this.prune();
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      void (writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 }), renameSync(tmp, this.file), (this.dirty = false));
    } catch (err) {
      console.error(`droid-office: couldn't save ${this.file}: ${(err as Error).message}`);
    }
  }
  reset() {
    void ((this.data = empty()), (this.dirty = false));
    if (this.file) rmSync(this.file, { force: true });
  }
}
