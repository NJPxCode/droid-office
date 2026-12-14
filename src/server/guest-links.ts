import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bearerToken } from './lan.js';
import { cleanDeviceName } from './devices.js';
import {
  GUEST_CLOSE_DISABLED,
  GUEST_CLOSE_ENDED,
  GUEST_ENDED_KEEP_MS,
  GUEST_LABEL_MAX,
  GUEST_LINKS_MAX,
  GUEST_QUERY_KEY,
  GUEST_WS_PROTOCOL,
  guestExpiryMs,
  guestFloorIds,
  guestScope,
  guestSessionOf,
  isGuestExpiry,
  isGuestPreset,
  type GuestLinkFloor,
  type GuestLinkItem,
  type GuestLinkStatus,
  type GuestPreset,
  type GuestSession,
  type GuestUnavailableReason,
} from '../shared/guest-links.js';
export const GUEST_LINKS_FILE = 'guest-links.json';
export const GUEST_FAILS_PER_SOURCE = 20;
export const GUEST_FAIL_WINDOW_MS = 60_000;
const GUEST_FAIL_SOURCES_MAX = 4096;
const MAX_TIMER_MS = 2 ** 31 - 1;
type LinkRecord = { id: string; label: string; preset: GuestPreset; floorId?: string; floorIds?: string[]; workerId?: string; hash: string; createdAt: number; expiresAt?: number; revokedAt?: number };
export type GuestGrant = { linkId: string; label: string; preset: GuestPreset; floorId?: string; floorIds?: string[]; workerId?: string; expiresAt?: number; session: GuestSession };
export type GuestVerify = { ok: true; grant: GuestGrant } | { ok: false; reason: GuestUnavailableReason; retryAfterMs?: number };
export type GuestNames = (target: { floorId?: string; workerId?: string }) => { floorName?: string; workerName?: string };
export type GuestLinkInput = { label: unknown; preset: unknown; floorId?: unknown; floorIds?: unknown; workerId?: unknown; expiry: unknown };
export type GuestCreateResult = { ok: true; link: GuestLinkItem; token: string } | { ok: false; status: 400 | 409; error: string };
export type GuestUpdateResult = { ok: true; link: GuestLinkItem } | { ok: false; status: 400 | 404 | 409; error: string };
export type GuestLinksOptions = { dataDir: string; names?: GuestNames; now?: () => number; timers?: boolean };
type Session = { close(code: number, reason: string): void; update?(grant: GuestGrant): void };
function parseFloorIds(rawIds: unknown, rawId: unknown): string[] | undefined {
  if (rawIds !== undefined) {
    if (!Array.isArray(rawIds)) return undefined;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of rawIds) {
      if (typeof item !== 'string') return undefined;
      const id = item.slice(0, 64);
      if (id && !seen.has(id)) void (seen.add(id), out.push(id));
    }
    return out;
  }
  if (typeof rawId === 'string') {
    const id = rawId.slice(0, 64);
    return id ? [id] : [];
  }
  return [];
}
const sha256 = (text: string) => createHash('sha256').update(text).digest();
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
export const cleanGuestLabel = (raw: unknown): string => Array.from(cleanDeviceName(raw, '')).slice(0, GUEST_LABEL_MAX).join('').trim();
export function guestTokenOf(req: IncomingMessage, url?: URL, query = false): string | undefined {
  const header = bearerToken(req);
  if (header) return header;
  const offered = req.headers['sec-websocket-protocol'];
  if (typeof offered === 'string') {
    const [first, second] = offered.split(',').map((s) => s.trim());
    if (first === GUEST_WS_PROTOCOL && second) return second;
  }
  return query && url ? (url.searchParams.get(GUEST_QUERY_KEY) ?? undefined) : undefined;
}
function sourceOf(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
  return first ? first.slice(0, 64) : 'unknown';
}
export class GuestLinks {
  private readonly file: string;
  private readonly now: () => number;
  private readonly names: GuestNames;
  private sharing = false;
  private links: LinkRecord[] = [];
  private readonly sessions = new Map<string, Set<Session>>();
  private readonly expired = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly fails = new Map<string, { count: number; since: number }>();
  private timer?: NodeJS.Timeout;
  private readonly timers: boolean;
  private stopped = false;
  constructor(opts: GuestLinksOptions) {
    void ((this.file = path.join(opts.dataDir, GUEST_LINKS_FILE)), (this.now = opts.now ?? Date.now), (this.names = opts.names ?? (() => ({}))), (this.timers = opts.timers ?? true), this.load(), this.prune(), this.schedule());
  }
  get on(): boolean {
    return this.sharing;
  }
  setOn(on: boolean): void {
    if (this.sharing === on) return;
    void ((this.sharing = on), this.save());
    if (!on) this.closeAll(GUEST_CLOSE_DISABLED, 'disabled');
    this.emit();
  }
  verify(token: string | null | undefined): GuestVerify {
    if (!this.sharing) return { ok: false, reason: 'disabled' };
    if (!token || !TOKEN_RE.test(token)) return { ok: false, reason: 'unavailable' };
    const candidate = sha256(token);
    let found: LinkRecord | undefined;
    for (const l of this.links) if (timingSafeEqual(candidate, Buffer.from(l.hash, 'hex')) && !found) found = l;
    if (!found) return { ok: false, reason: 'unavailable' };
    const reason = this.ended(found);
    return reason ? { ok: false, reason } : { ok: true, grant: grantOf(found) };
  }
  authenticate(req: IncomingMessage, url?: URL, query = false): GuestVerify {
    if (!this.sharing) return { ok: false, reason: 'disabled' };
    const token = guestTokenOf(req, url, query);
    if (!token) return { ok: false, reason: 'unavailable' };
    const result = this.verify(token);
    if (result.ok || result.reason !== 'unavailable') return result;
    const source = sourceOf(req);
    const now = this.now();
    const bucket = this.fails.get(source);
    if (bucket && now - bucket.since < GUEST_FAIL_WINDOW_MS) {
      if (bucket.count >= GUEST_FAILS_PER_SOURCE) return { ...result, retryAfterMs: Math.max(1000, GUEST_FAIL_WINDOW_MS - (now - bucket.since)) };
      bucket.count++;
    } else this.fails.set(source, { count: 1, since: now });
    if (this.fails.size > GUEST_FAIL_SOURCES_MAX) for (const [k, b] of this.fails) if (now - b.since >= GUEST_FAIL_WINDOW_MS || this.fails.size > GUEST_FAIL_SOURCES_MAX) this.fails.delete(k);
    return result;
  }
  check(linkId: string): GuestUnavailableReason | undefined {
    if (!this.sharing) return 'disabled';
    const link = this.links.find((l) => l.id === linkId);
    return link ? this.ended(link) : 'unavailable';
  }
  create(input: GuestLinkInput): GuestCreateResult {
    const label = cleanGuestLabel(input.label);
    if (!label) return { ok: false, status: 400, error: 'Give the link a label, like “Alex - PR review”.' };
    if (!isGuestPreset(input.preset)) return { ok: false, status: 400, error: 'Pick one of the five access presets.' };
    if (!isGuestExpiry(input.expiry)) return { ok: false, status: 400, error: 'Pick an expiry: until revoked, 1 hour, 24 hours or 7 days.' };
    const preset = input.preset;
    const scope = guestScope(preset);
    let floorId: string | undefined;
    let floorIds: string[] | undefined;
    let workerId: string | undefined;
    if (scope === 'floor') {
      const parsed = parseFloorIds(input.floorIds, input.floorId);
      if (!parsed?.length) return { ok: false, status: 400, error: 'Pick at least one open floor for this link.' };
      if (parsed.some((id) => this.names({ floorId: id }).floorName === undefined)) return { ok: false, status: 400, error: 'Pick open floors for this link.' };
      void ((floorIds = parsed), (floorId = parsed[0]));
    } else if (scope === 'worker') {
      void ((floorId = typeof input.floorId === 'string' ? input.floorId.slice(0, 64) : undefined), (workerId = typeof input.workerId === 'string' ? input.workerId.slice(0, 32) : undefined));
      const names = floorId ? this.names({ floorId, workerId }) : {};
      if (!floorId || names.floorName === undefined) return { ok: false, status: 400, error: 'Pick an open floor for this link.' };
      if (!workerId || names.workerName === undefined) return { ok: false, status: 400, error: 'Pick a worker on that floor for this link.' };
    }
    this.prune();
    if (!this.sharing) return { ok: false, status: 409, error: 'Turn on external sharing first.' };
    if (this.links.filter((l) => !this.ended(l)).length >= GUEST_LINKS_MAX) return { ok: false, status: 409, error: `${GUEST_LINKS_MAX} share links are active already. Revoke one first.` };
    const token = randomBytes(32).toString('base64url');
    let id: string;
    do id = randomBytes(6).toString('hex');
    while (this.links.some((l) => l.id === id));
    const now = this.now();
    const ms = guestExpiryMs(input.expiry);
    const record: LinkRecord = {
      id,
      label,
      preset,
      ...(floorId ? { floorId } : {}),
      ...(floorIds ? { floorIds } : {}),
      ...(workerId ? { workerId } : {}),
      hash: sha256(token).toString('hex'),
      createdAt: now,
      ...(ms ? { expiresAt: now + ms } : {}),
    };
    this.links.push(record);
    if (!this.save()) return (this.links = this.links.filter((l) => l !== record)), { ok: false, status: 409, error: 'The office couldn’t save the link. Check the disk and try again.' };
    return this.schedule(), this.emit(), { ok: true, link: this.item(record), token };
  }
  updateFloors(id: string, rawFloorIds: unknown): GuestUpdateResult {
    const link = this.links.find((l) => l.id === id);
    if (!link || this.ended(link)) return { ok: false, status: 404, error: 'No such active share link.' };
    if (guestScope(link.preset) !== 'floor') return { ok: false, status: 400, error: 'Only floor share links can change their floors.' };
    if (!Array.isArray(rawFloorIds)) return { ok: false, status: 400, error: 'Pick at least one floor for this link.' };
    const parsed = parseFloorIds(rawFloorIds, undefined);
    if (!parsed?.length) return { ok: false, status: 400, error: 'Pick at least one floor for this link.' };
    const existing = new Set(guestFloorIds(link));
    if (parsed.some((fid) => !existing.has(fid) && this.names({ floorId: fid }).floorName === undefined)) return { ok: false, status: 400, error: 'Pick open floors for this link.' };
    const prevId = link.floorId;
    const prevIds = link.floorIds;
    void ((link.floorId = parsed[0]), (link.floorIds = parsed));
    if (!this.save()) return (link.floorId = prevId), (link.floorIds = prevIds), { ok: false, status: 409, error: 'The office couldn’t save the link. Check the disk and try again.' };
    const nextGrant = grantOf(link);
    const set = this.sessions.get(id);
    if (set)
      for (const s of [...set])
        try {
          s.update?.(nextGrant);
        } catch (err) {
          console.error('droid-office: guest link session update failed:', err);
        }
    return this.emit(), { ok: true, link: this.item(link) };
  }
  revoke(id: string): boolean {
    const link = this.links.find((l) => l.id === id);
    return !link || link.revokedAt !== undefined ? false : ((link.revokedAt = this.now()), this.save(), this.closeLink(id, GUEST_CLOSE_ENDED, 'revoked'), this.schedule(), this.emit(), true);
  }
  list(): GuestLinkItem[] {
    return this.prune(), this.links.map((l) => this.item(l)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  }
  get(id: string): GuestLinkItem | undefined {
    const link = this.links.find((l) => l.id === id);
    return link && this.item(link);
  }
  register(grant: Pick<GuestGrant, 'linkId'>, close: (code: number, reason: string) => void, update?: (grant: GuestGrant) => void): () => void {
    const session: Session = { close, ...(update ? { update } : {}) };
    const reason = this.check(grant.linkId);
    if (reason) return close(reason === 'disabled' ? GUEST_CLOSE_DISABLED : GUEST_CLOSE_ENDED, reason), () => undefined;
    let set = this.sessions.get(grant.linkId);
    if (!set) this.sessions.set(grant.linkId, (set = new Set()));
    void (set.add(session), this.emit());
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const current = this.sessions.get(grant.linkId);
      if (!current?.delete(session)) return;
      if (!current.size) this.sessions.delete(grant.linkId);
      this.emit();
    };
  }
  liveCount(linkId?: string): number {
    if (linkId !== undefined) return this.sessions.get(linkId)?.size ?? 0;
    let n = 0;
    for (const set of this.sessions.values()) n += set.size;
    return n;
  }
  onChange(fn: () => void): () => void {
    return this.listeners.add(fn), () => this.listeners.delete(fn);
  }
  sweep(): void {
    let changed = this.prune();
    for (const l of this.links) {
      if (this.ended(l) !== 'expired' || this.expired.has(l.id)) continue;
      void (this.expired.add(l.id), this.closeLink(l.id, GUEST_CLOSE_ENDED, 'expired'), (changed = true));
    }
    if (changed) this.emit();
    this.schedule();
  }
  stop(): void {
    void ((this.stopped = true), clearTimeout(this.timer));
  }
  private ended(link: LinkRecord): 'revoked' | 'expired' | undefined {
    return link.revokedAt !== undefined ? 'revoked' : link.expiresAt !== undefined && link.expiresAt <= this.now() ? 'expired' : undefined;
  }
  private status(link: LinkRecord): GuestLinkStatus {
    return this.ended(link) ?? 'active';
  }
  private item(l: LinkRecord): GuestLinkItem {
    const scope = guestScope(l.preset);
    if (scope === 'floor') {
      const ids = guestFloorIds(l);
      const floors: GuestLinkFloor[] = ids.map((id) => {
        const floorName = this.names({ floorId: id }).floorName;
        return floorName !== undefined ? { id, name: floorName } : { id };
      });
      return {
        id: l.id,
        label: l.label,
        preset: l.preset,
        ...(ids[0] ? { floorId: ids[0] } : {}),
        ...(floors[0]?.name !== undefined ? { floorName: floors[0].name } : {}),
        floorIds: ids,
        floors,
        createdAt: new Date(l.createdAt).toISOString(),
        ...(l.expiresAt !== undefined ? { expiresAt: new Date(l.expiresAt).toISOString() } : {}),
        ...(l.revokedAt !== undefined ? { revokedAt: new Date(l.revokedAt).toISOString() } : {}),
        status: this.status(l),
        guests: this.liveCount(l.id),
      };
    }
    const names = l.floorId ? this.names({ floorId: l.floorId, workerId: l.workerId }) : {};
    return {
      id: l.id,
      label: l.label,
      preset: l.preset,
      ...(l.floorId ? { floorId: l.floorId } : {}),
      ...(l.floorId && names.floorName !== undefined ? { floorName: names.floorName } : {}),
      ...(l.workerId ? { workerId: l.workerId } : {}),
      ...(l.workerId && names.workerName !== undefined ? { workerName: names.workerName } : {}),
      createdAt: new Date(l.createdAt).toISOString(),
      ...(l.expiresAt !== undefined ? { expiresAt: new Date(l.expiresAt).toISOString() } : {}),
      ...(l.revokedAt !== undefined ? { revokedAt: new Date(l.revokedAt).toISOString() } : {}),
      status: this.status(l),
      guests: this.liveCount(l.id),
    };
  }
  private closeLink(id: string, code: number, reason: string) {
    const set = this.sessions.get(id);
    if (!set) return;
    this.sessions.delete(id);
    for (const s of set) s.close(code, reason);
  }
  private closeAll(code: number, reason: string) {
    for (const id of [...this.sessions.keys()]) this.closeLink(id, code, reason);
  }
  private emit() {
    for (const fn of this.listeners)
      try {
        fn();
      } catch (err) {
        console.error('droid-office: guest link listener failed:', err);
      }
  }
  private prune(): boolean {
    const cutoff = this.now() - GUEST_ENDED_KEEP_MS;
    const before = this.links.length;
    this.links = this.links.filter((l) => {
      const endedAt = l.revokedAt ?? (l.expiresAt !== undefined && l.expiresAt <= this.now() ? l.expiresAt : undefined);
      return endedAt === undefined || endedAt > cutoff;
    });
    return this.links.length === before ? false : (this.save(), true);
  }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.timers || this.stopped) return;
    const now = this.now();
    const next = Math.min(...this.links.filter((l) => l.revokedAt === undefined && l.expiresAt !== undefined && l.expiresAt > now).map((l) => l.expiresAt!));
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(() => this.sweep(), Math.min(MAX_TIMER_MS, next - now + 50)).unref();
  }
  private load() {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as { on?: unknown; links?: unknown };
      this.sharing = raw.on === true;
      if (!Array.isArray(raw.links)) return;
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      for (const r of raw.links as Partial<LinkRecord>[]) {
        if (typeof r?.id !== 'string' || !/^[0-9a-f]{12}$/.test(r.id) || typeof r.hash !== 'string' || !/^[0-9a-f]{64}$/.test(r.hash) || !isGuestPreset(r.preset)) continue;
        const scope = guestScope(r.preset);
        const floorIds = scope === 'floor' ? guestFloorIds({ floorId: typeof r.floorId === 'string' ? r.floorId : undefined, floorIds: Array.isArray(r.floorIds) ? r.floorIds : undefined }) : undefined;
        const floorId = scope === 'floor' ? floorIds?.[0] : typeof r.floorId === 'string' ? r.floorId : undefined;
        const workerId = typeof r.workerId === 'string' ? r.workerId : undefined;
        if ((scope === 'floor' && !floorIds?.length) || (scope === 'worker' && (!floorId || !workerId))) continue;
        const createdAt = num(r.createdAt) ?? 0;
        const expiresAt = num(r.expiresAt);
        const revokedAt = num(r.revokedAt);
        this.links.push({
          id: r.id,
          label: cleanGuestLabel(r.label) || 'Share link',
          preset: r.preset,
          ...(scope === 'floor' && floorIds ? { floorId: floorIds[0], floorIds } : {}),
          ...(scope === 'worker' ? { floorId, workerId } : {}),
          hash: r.hash,
          createdAt,
          ...(expiresAt !== undefined ? { expiresAt } : {}),
          ...(revokedAt !== undefined ? { revokedAt } : {}),
        });
      }
    } catch {
      // No links yet, or a mangled file: sharing stays off and the next change writes a good one.
    }
  }
  private save(): boolean {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      return writeFileSync(tmp, `${JSON.stringify({ on: this.sharing, links: this.links }, null, 2)}\n`, { mode: 0o600 }), renameSync(tmp, this.file), true;
    } catch (err) {
      return console.error(`droid-office: couldn't save share links to ${this.file}: ${(err as Error).message}`), false;
    }
  }
}
function grantOf(l: LinkRecord): GuestGrant {
  const scope = guestScope(l.preset);
  const floorIds = scope === 'floor' ? guestFloorIds(l) : undefined;
  const floorId = scope === 'floor' ? floorIds?.[0] : l.floorId;
  return {
    linkId: l.id,
    label: l.label,
    preset: l.preset,
    ...(floorId ? { floorId } : {}),
    ...(floorIds?.length ? { floorIds } : {}),
    ...(l.workerId ? { workerId: l.workerId } : {}),
    ...(l.expiresAt !== undefined ? { expiresAt: l.expiresAt } : {}),
    session: guestSessionOf({ preset: l.preset, floorId, floorIds, workerId: l.workerId, ...(l.expiresAt !== undefined ? { expiresAt: new Date(l.expiresAt).toISOString() } : {}) }),
  };
}
