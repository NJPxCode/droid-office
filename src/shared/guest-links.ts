export type GuestPreset = 'view-office' | 'view-worker' | 'view-floor' | 'edit-floor' | 'edit-office';
export const GUEST_PRESETS: readonly GuestPreset[] = ['view-office', 'view-worker', 'view-floor', 'edit-floor', 'edit-office'];
export type GuestScope = 'office' | 'floor' | 'worker';
export type GuestPresetInfo = { id: GuestPreset; label: string; description: string; scope: GuestScope; write: boolean };
export const GUEST_PRESET_INFO: Readonly<Record<GuestPreset, GuestPresetInfo>> = {
  'view-office': { id: 'view-office', label: 'View only (entire office)', description: 'Watch every open floor and Mission Control. Chat on each floor without controlling workers.', scope: 'office', write: false },
  'view-worker': { id: 'view-worker', label: 'View only (single worker)', description: 'Watch one worker’s Thread and status. Join the people in its floor chat.', scope: 'worker', write: false },
  'view-floor': { id: 'view-floor', label: 'View only (selected floors)', description: 'Watch selected floors’ workers and Whiteboards, and chat with the people there.', scope: 'floor', write: false },
  'edit-floor': { id: 'edit-floor', label: 'Selected floors (full read & write)', description: 'Chat and work on selected floors: prompt workers, approve requests, hire, use git and edit Whiteboards.', scope: 'floor', write: true },
  'edit-office': { id: 'edit-office', label: 'Complete access overall', description: 'Chat and work across every floor, Whiteboard and Mission Control. Settings and sharing stay yours.', scope: 'office', write: true },
};
export const isGuestPreset = (value: unknown): value is GuestPreset => typeof value === 'string' && (GUEST_PRESETS as readonly string[]).includes(value);
export const guestCanWrite = (preset: GuestPreset): boolean => GUEST_PRESET_INFO[preset].write;
export const guestOfficeWide = (preset: GuestPreset): boolean => GUEST_PRESET_INFO[preset].scope === 'office';
export const guestIncludesMissionControl = (preset: GuestPreset): boolean => guestOfficeWide(preset);
export const guestScope = (preset: GuestPreset): GuestScope => GUEST_PRESET_INFO[preset].scope;
export type GuestExpiry = 'never' | '1h' | '24h' | '7d';
export const GUEST_EXPIRY_CHOICES: readonly { id: GuestExpiry; label: string; ms?: number }[] = [
  { id: 'never', label: 'Until revoked' },
  { id: '1h', label: '1 hour', ms: 60 * 60 * 1000 },
  { id: '24h', label: '24 hours', ms: 24 * 60 * 60 * 1000 },
  { id: '7d', label: '7 days', ms: 7 * 24 * 60 * 60 * 1000 },
];
export const isGuestExpiry = (value: unknown): value is GuestExpiry => typeof value === 'string' && GUEST_EXPIRY_CHOICES.some((c) => c.id === value);
export const guestExpiryMs = (expiry: GuestExpiry): number | undefined => GUEST_EXPIRY_CHOICES.find((c) => c.id === expiry)?.ms;
export const GUEST_LINKS_MAX = 32;
export const GUEST_LABEL_MAX = 64;
export const GUEST_AUDIT_DETAIL_MAX = 200;
export const GUEST_AUDIT_PAGE_MAX = 100;
export type GuestLinkStatus = 'active' | 'expired' | 'revoked';
export type GuestLinkFloor = { id: string; name?: string };
export function guestFloorIds(link: { floorId?: string; floorIds?: readonly string[] }): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (id: unknown) => {
    if (typeof id === 'string' && id && !seen.has(id)) void (seen.add(id), out.push(id));
  };
  if (Array.isArray(link.floorIds)) for (const id of link.floorIds) add(id);
  if (!out.length) add(link.floorId);
  return out;
}
export type GuestLinkItem = {
  id: string;
  label: string;
  preset: GuestPreset;
  floorId?: string;
  floorName?: string;
  floorIds?: string[];
  floors?: GuestLinkFloor[];
  workerId?: string;
  workerName?: string;
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
  status: GuestLinkStatus;
  guests: number;
};
export type GuestTransportState = { status: 'off' | 'starting' | 'serving' | 'unavailable'; origin?: string; reason?: string; fixUrl?: string; locked?: string };
export type GuestTargetFloor = { id: string; name: string; workers: { id: string; name: string }[] };
export type GuestManage = 'full' | 'limited';
export type GuestLinksState = { manage: GuestManage; on: boolean; transport: GuestTransportState; links: GuestLinkItem[]; guests: number; max: number; targets: GuestTargetFloor[] };
export const GUEST_ENDED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export type GuestLinkCreate = { label: string; preset: GuestPreset; floorId?: string; floorIds?: string[]; workerId?: string; expiry: GuestExpiry };
export type GuestLinkUpdate = { floorIds: string[] };
export type GuestLinkCreated = { link: GuestLinkItem; url: string; state: GuestLinksState };
export type GuestAuditAction = 'prompt' | 'tty' | 'answer' | 'permission.approve' | 'permission.deny' | 'hire' | 'interrupt' | 'dismiss' | 'worker' | 'git' | 'whiteboard' | 'upload' | 'mission' | 'board';
export const GUEST_AUDIT_ACTION_LABEL: Readonly<Record<GuestAuditAction, string>> = {
  prompt: 'Prompt sent',
  tty: 'Terminal input',
  answer: 'Question answered',
  'permission.approve': 'Permission approved',
  'permission.deny': 'Permission denied',
  hire: 'Worker hired',
  interrupt: 'Worker interrupted',
  dismiss: 'Worker sent home',
  worker: 'Worker changed',
  git: 'Git or PR action',
  whiteboard: 'Whiteboard change',
  upload: 'File uploaded',
  mission: 'Mission Control',
  board: 'Board change',
};
export type GuestAuditTarget = { kind: 'floor' | 'worker' | 'missionControl'; floorId?: string; floorName?: string; workerId?: string; workerName?: string };
export type GuestAuditEntry = { id: string; at: string; linkId: string; linkLabel: string; preset: GuestPreset; target: GuestAuditTarget; action: GuestAuditAction; detail?: string; count?: number; until?: string };
export type GuestAuditPage = { entries: GuestAuditEntry[]; next?: string };
export type GuestUnavailableReason = 'unavailable' | 'expired' | 'revoked' | 'disabled';
export const GUEST_UNAVAILABLE_TEXT: Readonly<Record<GuestUnavailableReason, string>> = {
  unavailable: 'This share link isn’t available. Ask the person who shared it for a new one.',
  expired: 'This share link has expired. Ask the person who shared it for a new one.',
  revoked: 'This share link was turned off by the person who shared it.',
  disabled: 'Sharing is turned off for this office right now.',
};
export type GuestSession = { preset: GuestPreset; write: boolean; scope: GuestScope; floorId?: string; floorIds?: string[]; workerId?: string; missionControl: boolean; expiresAt?: string };
export type GuestHello = { ok: true; session: GuestSession };
export type GuestRefusal = { ok: false; reason: GuestUnavailableReason; error: string };
export const GUEST_FRAGMENT_KEY = 'g';
export const GUEST_QUERY_KEY = 'g';
export const GUEST_WS_PROTOCOL = 'droid-office-guest';
export const GUEST_CLOSE_ENDED = 4410;
export const GUEST_CLOSE_DISABLED = 4411;
export const guestWsProtocols = (token: string): string[] => [GUEST_WS_PROTOCOL, token];
export const guestShareUrl = (origin: string, token: string): string => `${origin.replace(/\/+$/, '')}/dashboard#${GUEST_FRAGMENT_KEY}=${token}`;
export function guestTokenFromHash(hash: string): string | undefined {
  const value = new URLSearchParams(hash.replace(/^#/, '')).get(GUEST_FRAGMENT_KEY);
  return value && /^[A-Za-z0-9_-]{20,128}$/.test(value) ? value : undefined;
}
export function guestSessionOf(link: { preset: GuestPreset; floorId?: string; floorIds?: readonly string[]; workerId?: string; expiresAt?: string }): GuestSession {
  const scope = guestScope(link.preset);
  const ids = scope === 'office' ? [] : guestFloorIds(link);
  return {
    preset: link.preset,
    write: guestCanWrite(link.preset),
    scope,
    ...(scope === 'floor' && ids.length ? { floorId: ids[0], floorIds: ids } : {}),
    ...(scope === 'worker' && ids[0] ? { floorId: ids[0] } : {}),
    ...(scope === 'worker' && link.workerId ? { workerId: link.workerId } : {}),
    missionControl: guestIncludesMissionControl(link.preset),
    ...(link.expiresAt ? { expiresAt: link.expiresAt } : {}),
  };
}
