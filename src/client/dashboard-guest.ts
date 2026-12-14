import {
  GUEST_CLOSE_DISABLED,
  GUEST_CLOSE_ENDED,
  GUEST_FRAGMENT_KEY,
  GUEST_PRESET_INFO,
  GUEST_UNAVAILABLE_TEXT,
  guestFloorIds,
  guestTokenFromHash,
  isGuestPreset,
  type GuestSession,
  type GuestUnavailableReason,
} from '../shared/guest-links';
export type CompanionAbilities = {
  guest: boolean;
  work: boolean;
  missionControl: boolean;
  missionWork: boolean;
  floorSwitch: boolean;
  floorAdmin: boolean;
  building: boolean;
  roster: boolean;
  whiteboard: boolean;
  owner: boolean;
  tty: boolean;
  worker?: string;
  floor?: string;
  floors?: readonly string[];
};
export const OWNER_ABILITIES: Readonly<CompanionAbilities> = { guest: false, work: true, missionControl: true, missionWork: true, floorSwitch: true, floorAdmin: true, building: true, roster: true, whiteboard: true, owner: true, tty: true };
export function guestAbilities(session: GuestSession): CompanionAbilities {
  const info = GUEST_PRESET_INFO[session.preset];
  const write = info.write && session.write;
  const office = info.scope === 'office';
  const single = info.scope === 'worker';
  const floorIds = office ? [] : guestFloorIds(session);
  const multiFloor = office || (info.scope === 'floor' && floorIds.length > 1);
  const mission = office && session.missionControl;
  return {
    guest: true,
    work: write,
    missionControl: mission,
    missionWork: mission && write,
    floorSwitch: multiFloor,
    floorAdmin: false,
    building: multiFloor,
    roster: !single,
    whiteboard: !single,
    owner: false,
    tty: false,
    ...(single && session.workerId ? { worker: session.workerId } : {}),
    ...(!office && floorIds[0] ? { floor: floorIds[0] } : {}),
    ...(!office && floorIds.length ? { floors: floorIds } : {}),
  };
}
export function parseGuestSession(value: unknown): GuestSession | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const s = value as Partial<GuestSession>;
  if (!isGuestPreset(s.preset)) return undefined;
  const info = GUEST_PRESET_INFO[s.preset];
  const id = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const floorId = id(s.floorId);
  const rawFloorIds = Array.isArray(s.floorIds) ? s.floorIds.filter((x): x is string => typeof x === 'string' && x.length > 0) : undefined;
  const floorIds = info.scope === 'floor' ? guestFloorIds({ floorId, floorIds: rawFloorIds }) : undefined;
  const workerId = id(s.workerId);
  if (info.scope === 'floor' && !floorIds?.length) return undefined;
  if (info.scope === 'worker' && (!floorId || !workerId)) return undefined;
  const expires = typeof s.expiresAt === 'string' && Number.isFinite(Date.parse(s.expiresAt)) ? s.expiresAt : undefined;
  return {
    preset: s.preset,
    write: info.write && s.write === true,
    scope: info.scope,
    ...(info.scope === 'floor' && floorIds ? { floorId: floorIds[0], floorIds } : {}),
    ...(info.scope === 'worker' ? { floorId, workerId } : {}),
    missionControl: info.scope === 'office' && s.missionControl === true,
    ...(expires ? { expiresAt: expires } : {}),
  };
}
const REASONS: readonly GuestUnavailableReason[] = ['unavailable', 'expired', 'revoked', 'disabled'];
const isReason = (v: unknown): v is GuestUnavailableReason => typeof v === 'string' && (REASONS as readonly string[]).includes(v);
export type GuestHelloOutcome =
  | { kind: 'ok'; session: GuestSession }
  /** The link opens nothing: say why and stop. */
  | { kind: 'refused'; reason: GuestUnavailableReason }
  /** Too many failed attempts from this address: wait, then ask again. */
  | { kind: 'throttled'; retryMs: number }
  /** The office (or the way to it) isn't answering: keep trying. */
  | { kind: 'offline' };
export const GUEST_THROTTLE_MIN_MS = 5_000;
export const GUEST_THROTTLE_MAX_MS = 60_000;
export function guestHelloOutcome(status: number, body: unknown, retryAfter?: string | null): GuestHelloOutcome {
  if (status === 429) {
    const seconds = Number(retryAfter);
    const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 10_000;
    return { kind: 'throttled', retryMs: Math.min(GUEST_THROTTLE_MAX_MS, Math.max(GUEST_THROTTLE_MIN_MS, ms)) };
  }
  const b = body && typeof body === 'object' ? (body as { ok?: unknown; reason?: unknown; session?: unknown }) : {};
  if (status === 200 && b.ok === true) {
    const session = parseGuestSession(b.session);
    return session ? { kind: 'ok', session } : { kind: 'offline' };
  }
  return (status === 401 || status === 403 || status === 410) && b.ok === false && isReason(b.reason) ? { kind: 'refused', reason: b.reason } : { kind: 'offline' };
}
export type GuestCloseOutcome = { kind: 'ended'; reason: GuestUnavailableReason } | { kind: 'reconnect' };
export function guestCloseOutcome(code: number, reason: string): GuestCloseOutcome {
  if (code === GUEST_CLOSE_DISABLED) return { kind: 'ended', reason: 'disabled' };
  return code === GUEST_CLOSE_ENDED ? { kind: 'ended', reason: reason === 'expired' || reason === 'revoked' ? reason : 'unavailable' } : { kind: 'reconnect' };
}
export const guestRefusalFinal = (reason: GuestUnavailableReason): boolean => reason !== 'disabled';
export const GUEST_UNAVAILABLE_TITLE: Readonly<Record<GuestUnavailableReason, string>> = { unavailable: 'This link isn’t available', expired: 'This link has expired', revoked: 'This link was turned off', disabled: 'Sharing is turned off' };
export const guestUnavailableView = (reason: GuestUnavailableReason): { title: string; text: string } => ({ title: GUEST_UNAVAILABLE_TITLE[reason], text: GUEST_UNAVAILABLE_TEXT[reason] });
export const GUEST_WRITE_ONLY_PATHS: ReadonlySet<string> = new Set(['/api/agents/droid/models', '/api/agents/droid/commands', '/api/thread/file', '/api/thread/files', '/api/prompt/image', '/api/whiteboard/blob', '/api/gh/labels']);
export const guestMayFetch = (pathname: string, write: boolean): boolean => write || !GUEST_WRITE_ONLY_PATHS.has(pathname);
export const GUEST_ORCHESTRATOR_BLOCKED = 'Not available right now';
export const orchestratorBlockedFor = (why: string | undefined, owner: boolean): string | undefined => (why && !owner ? GUEST_ORCHESTRATOR_BLOCKED : why);
export const GUEST_TAB_KEY = 'droid-office.guest-link';
type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export function guestTokenAtBoot(hash: string, tab: TabStorage | undefined): string | undefined {
  const fromHash = guestTokenFromHash(hash);
  if (fromHash) {
    try {
      tab?.setItem(GUEST_TAB_KEY, fromHash);
    } catch {
      /* Blocked storage: this load still works, a refresh won't. */
    }
    return fromHash;
  }
  let kept: string | null | undefined;
  try {
    kept = tab?.getItem(GUEST_TAB_KEY);
  } catch {
    return undefined;
  }
  return kept ? guestTokenFromHash(`#${GUEST_FRAGMENT_KEY}=${kept}`) : undefined;
}
export function forgetGuestToken(tab: TabStorage | undefined) {
  try {
    tab?.removeItem(GUEST_TAB_KEY);
  } catch {
    /* blocked */
  }
}
export const GUEST_ORIGIN_TAB_KEY = 'droid-office.guest-origin';
export function markGuestOrigin(tab: TabStorage | undefined) {
  try {
    tab?.setItem(GUEST_ORIGIN_TAB_KEY, '1');
  } catch {
    /* blocked: a refresh asks the owner's hello first, which the guest backend's 404 still leads back here */
  }
}
export function guestOriginMarked(tab: TabStorage | undefined): boolean {
  try {
    return tab?.getItem(GUEST_ORIGIN_TAB_KEY) === '1';
  } catch {
    return false;
  }
}
export function clearGuestOrigin(tab: TabStorage | undefined) {
  try {
    tab?.removeItem(GUEST_ORIGIN_TAB_KEY);
  } catch {
    /* blocked */
  }
}
export const mayBeGuestOrigin = (ownerHelloStatus: number): boolean => ownerHelloStatus === 404;
export function tokenlessGuestHello(status: number, body: unknown): GuestUnavailableReason | 'offline' | 'other' {
  const outcome = guestHelloOutcome(status, body);
  return outcome.kind === 'refused' ? outcome.reason : status === 429 || status >= 500 ? 'offline' : 'other';
}
export function hashWithoutGuestToken(hash: string): string {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has(GUEST_FRAGMENT_KEY)) return hash;
  params.delete(GUEST_FRAGMENT_KEY);
  const rest = params.toString();
  return rest ? `#${rest}` : '';
}
export function guestBadge(session: GuestSession, format: (iso: string) => string = defaultExpiry): { label: string; mode: string; expires?: string; title: string } {
  const mode = session.write ? 'Can edit' : 'View only';
  const expires = session.expiresAt ? `Until ${format(session.expiresAt)}` : undefined;
  const floorCount = session.scope === 'floor' ? guestFloorIds(session).length : 0;
  const scope = session.scope === 'worker' ? 'one worker' : session.scope === 'floor' ? (floorCount > 1 ? `${floorCount} floors` : 'one floor') : 'the office';
  return {
    label: 'Shared view',
    mode,
    ...(expires ? { expires } : {}),
    title: [`Shared view of ${scope}`, session.write ? 'you can work here' : 'view only', session.expiresAt ? `the link ends ${format(session.expiresAt)}` : 'the link lasts until it is turned off'].join(' · '),
  };
}
function defaultExpiry(iso: string): string {
  const at = new Date(iso);
  const sameDay = at.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
}
