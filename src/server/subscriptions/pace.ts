import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isSubscriptionProvider, windowCovers, type SubscriptionAccount, type SubscriptionProvider, type SubscriptionProviderKey, type UsagePace, type UsagePaceWindow, type UsageWindow } from '../../shared/subscriptions.js';
export const PACE_HISTORY_MS = 7 * 24 * 60 * 60_000;
export const PACE_MIN_HOURS = 0.5;
const MAX_STEP_MS = 3 * 60_000;
const OWN_SHARE = 0.9;
const MAX_INTERVALS = 6000;
const HOUR = 60 * 60_000;
export type BusyWorker = { provider: SubscriptionProviderKey; model: string };
export type PaceInterval = { provider: SubscriptionProviderKey; from: number; to: number; busy: Record<string, number>; used: Record<string, number> };
type AccountSnap = { stamp: number | undefined; windows: Map<string, { used: number; resetsAt: number | null }> };
type ProviderSnap = { at: number; accounts: Map<string, AccountSnap> };
const live = (p: SubscriptionProvider): SubscriptionAccount[] => p.accounts.filter((a) => !a.expired && !a.disabled && a.windows.length);
const total = (busy: Record<string, number>) => Object.values(busy).reduce((s, ms) => s + ms, 0);
const snapshot = (accounts: readonly SubscriptionAccount[], at: number): ProviderSnap => ({
  at,
  accounts: new Map(accounts.map((a) => [a.id, { stamp: a.usageUpdatedAt, windows: new Map(a.windows.filter((w) => Number.isFinite(w.usedPercent)).map((w) => [w.name, { used: w.usedPercent, resetsAt: w.resetsAt }])) }])),
});
function moved(prev: ProviderSnap, next: ProviderSnap): boolean {
  if (prev.accounts.size !== next.accounts.size) return true;
  for (const [id, a] of next.accounts) {
    const b = prev.accounts.get(id);
    if (!b) return true;
    if (a.stamp !== b.stamp) return true;
    if (a.stamp !== undefined) continue;
    if (b.windows.size !== a.windows.size) return true;
    for (const [name, w] of a.windows) {
      const was = b.windows.get(name);
      if (!was || was.used !== w.used || was.resetsAt !== w.resetsAt) return true;
    }
  }
  return false;
}
const safeKey = (k: string): boolean => k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
const isCountMap = (v: unknown): v is Record<string, number> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && !Object.hasOwn(v, '__proto__') && Object.entries(v).every(([k, n]) => safeKey(k) && typeof n === 'number' && Number.isFinite(n) && n >= 0);
function isInterval(v: unknown): v is PaceInterval {
  const i = v as PaceInterval;
  return !!i && typeof i === 'object' && isSubscriptionProvider(i.provider) && Number.isFinite(i.from) && Number.isFinite(i.to) && isCountMap(i.busy) && isCountMap(i.used);
}
export class UsagePaceTracker {
  revision = 0;
  private intervals: PaceInterval[] = [];
  private readonly snaps = new Map<SubscriptionProviderKey, ProviderSnap>();
  private readonly pending = new Map<SubscriptionProviderKey, Record<string, number>>();
  private readonly lastBusy = new Map<SubscriptionProviderKey, boolean>();
  private busyNow: readonly BusyWorker[] = [];
  private observedAt?: number;
  private tempCount = 0;
  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { intervals?: unknown };
      if (Array.isArray(raw?.intervals)) this.intervals = raw.intervals.filter(isInterval).slice(-MAX_INTERVALS);
    } catch {
      // A fresh office, or an unreadable file: start learning again.
    }
  }
  observe(busy: readonly BusyWorker[], at: number): void {
    if (this.observedAt !== undefined) {
      const step = Math.min(Math.max(0, at - this.observedAt), MAX_STEP_MS);
      if (step > 0)
        for (const w of this.busyNow) {
          if (!safeKey(w.model)) continue;
          const acc = this.pending.get(w.provider) ?? {};
          void ((acc[w.model] = (Object.hasOwn(acc, w.model) ? acc[w.model] : 0) + step), this.pending.set(w.provider, acc));
        }
    }
    void ((this.observedAt = at), (this.busyNow = [...busy]));
  }
  sample(providers: readonly SubscriptionProvider[], at: number): void {
    let changed = false;
    const seen = new Set<SubscriptionProviderKey>();
    for (const p of providers) {
      const accounts = live(p);
      if (!accounts.length) continue;
      seen.add(p.key);
      const next = snapshot(accounts, at);
      const prev = this.snaps.get(p.key);
      if (prev && !moved(prev, next)) continue;
      this.snaps.set(p.key, next);
      const busy = this.pending.get(p.key) ?? {};
      this.pending.delete(p.key);
      if (!prev) continue;
      const used: Record<string, number> = {};
      const reset = new Set<string>();
      for (const [id, a] of next.accounts) {
        const b = prev.accounts.get(id);
        if (!b) continue;
        for (const [name, w] of a.windows) {
          if (!safeKey(name)) continue;
          const was = b.windows.get(name);
          if (!was) continue;
          const crossedReset = was.resetsAt !== null && was.resetsAt <= at && (was.resetsAt > prev.at || w.resetsAt !== was.resetsAt);
          if (w.used < was.used - 0.5 || crossedReset) reset.add(name);
          else used[name] = (Object.hasOwn(used, name) ? used[name] : 0) + Math.max(0, w.used - was.used);
        }
      }
      for (const name of reset) delete used[name];
      const busyMs = total(busy);
      const wasBusy = this.lastBusy.get(p.key) ?? false;
      this.lastBusy.set(p.key, busyMs > 0);
      if (busyMs > 0) void (this.intervals.push({ provider: p.key, from: prev.at, to: at, busy, used }), (changed = true));
      else if (wasBusy)
        for (let i = this.intervals.length - 1; i >= 0; i--) {
          const prior = this.intervals[i];
          if (prior.provider !== p.key) continue;
          for (const [name, n] of Object.entries(used)) if (n > 0 && Object.hasOwn(prior.used, name)) void ((prior.used[name] += n), (changed = true));
          break;
        }
    }
    for (const key of [...this.snaps.keys(), ...this.pending.keys()]) if (!seen.has(key)) void (this.snaps.delete(key), this.pending.delete(key), this.lastBusy.delete(key));
    const before = this.intervals.length;
    this.intervals = this.intervals.filter((i) => i.to >= at - PACE_HISTORY_MS).slice(-MAX_INTERVALS);
    if (changed || this.intervals.length !== before) void (this.revision++, this.persist());
  }
  estimate(provider: SubscriptionProvider, model: string | undefined, at: number): UsagePace | undefined {
    const accounts = live(provider);
    if (!accounts.length) return undefined;
    const recent = this.intervals.filter((i) => i.provider === provider.key && i.to >= at - PACE_HISTORY_MS);
    const hours = (list: readonly PaceInterval[]) => list.reduce((s, i) => s + total(i.busy), 0) / HOUR;
    const own = model
      ? recent.filter((i) => {
          const busyMs = total(i.busy);
          return busyMs > 0 && (Object.hasOwn(i.busy, model) ? i.busy[model] : 0) >= OWN_SHARE * busyMs;
        })
      : [];
    const basis = hours(own) >= PACE_MIN_HOURS ? 'model' : 'provider';
    const pool = basis === 'model' ? own : recent;
    const poolHours = hours(pool);
    if (poolHours < PACE_MIN_HOURS) return { state: 'learning', workerHours: poolHours, needHours: PACE_MIN_HOURS };
    const metered = new Map<string, UsageWindow>();
    for (const a of accounts) for (const w of a.windows) if ((!model || windowCovers(w, model)) && !metered.has(w.name)) metered.set(w.name, w);
    const windows: UsagePaceWindow[] = [];
    let bestHours = 0;
    for (const [name, spec] of metered) {
      const exposed = (i: PaceInterval) => Object.entries(i.busy).reduce((s, [m, ms]) => s + (windowCovers(spec, m) ? ms : 0), 0);
      const counted = pool.filter((i) => Object.hasOwn(i.used, name) && exposed(i) > 0);
      const h = counted.reduce((s, i) => s + exposed(i), 0) / HOUR;
      if (h > bestHours) bestHours = h;
      if (h < PACE_MIN_HOURS) continue;
      const perHour = counted.reduce((s, i) => s + i.used[name], 0) / h;
      const leftPercent = accounts.reduce((s, a) => {
        const w = a.windows.find((x) => x.name === name);
        return s + (w && Number.isFinite(w.usedPercent) ? Math.max(0, 100 - w.usedPercent) : 0);
      }, 0);
      windows.push({ name, perHour, leftPercent, hoursLeft: perHour >= 0.05 ? leftPercent / perHour : null });
    }
    return !windows.length ? { state: 'learning', workerHours: bestHours, needHours: PACE_MIN_HOURS } : { state: 'measured', basis, workerHours: poolHours, accounts: accounts.length, windows };
  }
  private persist(): void {
    if (!this.file) return;
    const temp = `${this.file}.${process.pid}.${this.tempCount++}.tmp`;
    try {
      void (mkdirSync(path.dirname(this.file), { recursive: true }), writeFileSync(temp, JSON.stringify({ intervals: this.intervals }), { flag: 'wx' }), renameSync(temp, this.file));
    } catch {
      try {
        unlinkSync(temp);
      } catch {}
    }
  }
}
