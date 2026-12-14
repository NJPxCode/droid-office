import {
  GUEST_AUDIT_ACTION_LABEL,
  GUEST_EXPIRY_CHOICES,
  GUEST_LABEL_MAX,
  GUEST_PRESET_INFO,
  type GuestAuditEntry,
  type GuestAuditTarget,
  type GuestExpiry,
  type GuestLinkCreate,
  type GuestLinkItem,
  type GuestLinkUpdate,
  type GuestLinksState,
  type GuestPreset,
  type GuestTargetFloor,
  type GuestTransportState,
  guestFloorIds,
  guestScope,
} from '../../shared/guest-links';
export type ShareState = GuestLinksState;
export const LIMITED_TEXT = 'Create share links and turn sharing on from the office on its own computer. Here you can watch, revoke links and turn sharing off.';
export const limitedPage = (state: Pick<ShareState, 'manage'>): boolean => state.manage === 'limited';
export const switchEnabled = (state: Pick<ShareState, 'on' | 'transport' | 'manage'>): boolean => (state.on ? true : !state.transport.locked && !limitedPage(state));
export type Tone = 'info' | 'good' | 'warn' | 'bad';
export type TransportView = { pill: string; tone: Tone; text: string; origin?: string; fixUrl?: string };
export function transportView(on: boolean, t: GuestTransportState): TransportView {
  if (t.locked) return { pill: 'Locked', tone: 'warn', text: t.locked };
  if (!on || t.status === 'off') return t.reason ? { pill: 'Off', tone: 'warn', text: t.reason } : { pill: 'Off', tone: 'info', text: 'External sharing is off. No share link opens, and nothing is published to the internet.' };
  if (t.status === 'starting') return { pill: 'Starting', tone: 'info', text: 'Publishing the guest address through Tailscale Funnel…' };
  if (t.status === 'serving') return { pill: 'Live', tone: 'good', text: 'Share links open from anywhere on the internet at this address. Each link only reaches what its permission allows.', ...(t.origin ? { origin: t.origin } : {}) };
  return { pill: 'Unavailable', tone: 'bad', text: t.reason ?? 'Tailscale Funnel isn’t available on this computer, so share links can’t open.', ...(t.fixUrl ? { fixUrl: t.fixUrl } : {}) };
}
export function createBlocked(state: Pick<ShareState, 'on' | 'transport' | 'links' | 'max' | 'manage'>, now = Date.now()): string | undefined {
  if (limitedPage(state)) return LIMITED_TEXT;
  if (state.transport.locked) return 'External sharing is locked for this office.';
  if (!state.on) return 'Turn on external sharing to create a share link.';
  if (state.transport.status === 'starting') return 'Wait for the guest address to finish publishing.';
  if (state.transport.status !== 'serving') return 'Share links can’t be created until Tailscale Funnel is available.';
  const active = state.links.filter((l) => !linkEnded(l, now)).length;
  return active >= state.max ? `You have ${state.max} active share links, the most at once. Revoke one to create another.` : undefined;
}
export function linkEnded(link: Pick<GuestLinkItem, 'status' | 'expiresAt'>, now = Date.now()): boolean {
  return link.status !== 'active' || (!!link.expiresAt && Date.parse(link.expiresAt) <= now);
}
export function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}
export type ExpiryView = { text: string; tone: Tone; ended: boolean };
export function expiryView(link: Pick<GuestLinkItem, 'status' | 'expiresAt'>, now = Date.now()): ExpiryView {
  if (link.status === 'revoked') return { text: 'Revoked', tone: 'bad', ended: true };
  if (link.status === 'expired') return { text: 'Expired', tone: 'warn', ended: true };
  if (!link.expiresAt) return { text: 'Until revoked', tone: 'info', ended: false };
  const left = Date.parse(link.expiresAt) - now;
  return left <= 0 ? { text: 'Expired', tone: 'warn', ended: true } : { text: `Expires in ${countdown(left)}`, tone: left < 60 * 60 * 1000 ? 'warn' : 'info', ended: false };
}
export function tickDelay(links: Pick<GuestLinkItem, 'status' | 'expiresAt'>[], now = Date.now()): number | undefined {
  let soonest: number | undefined;
  for (const l of links) {
    if (l.status !== 'active' || !l.expiresAt) continue;
    const left = Date.parse(l.expiresAt) - now;
    if (left <= 0) continue;
    const step = left <= 60_000 ? left % 1000 || 1000 : left % 60_000 || 60_000;
    soonest = Math.min(soonest ?? step, step);
  }
  return soonest === undefined ? undefined : Math.max(250, soonest + 50);
}
export function scopeText(link: Pick<GuestLinkItem, 'preset' | 'floorId' | 'floorName' | 'floorIds' | 'floors' | 'workerId' | 'workerName'>): string {
  const preset = GUEST_PRESET_INFO[link.preset].label;
  const scope = guestScope(link.preset);
  if (scope === 'office') return preset;
  if (scope === 'floor') {
    const list = link.floors?.length ? link.floors : guestFloorIds(link).map((id, i) => ({ id, ...(i === 0 && link.floorName !== undefined ? { name: link.floorName } : {}) }));
    if (list.length <= 1) return `${preset} · ${list[0]?.name ?? link.floorName ?? 'floor closed'}`;
    const open = list.filter((f) => f.name !== undefined).map((f) => f.name!);
    const closed = list.length - open.length;
    if (!open.length) return `${preset} · ${list.length} floors closed`;
    const parts = closed ? [...open, `${closed} closed`] : open;
    return `${preset} · ${parts.join(', ')}`;
  }
  const floor = link.floorName ?? 'floor closed';
  const worker = link.workerName ?? 'worker left';
  return `${preset} · ${worker}${link.floorName ? ` on ${link.floorName}` : ` (${floor})`}`;
}
export type FloorPickerOption = { id: string; name: string; closed?: boolean };
export function floorPickerSummary(selectedIds: readonly string[], options: readonly FloorPickerOption[]): { text: string; title: string; empty: boolean } {
  const chosen = new Set(selectedIds);
  const picked = options.filter((o) => chosen.has(o.id));
  if (!picked.length) return { text: options.length ? 'Select floors…' : 'No open floors', title: '', empty: true };
  const names = picked.map((o) => (o.closed ? `${o.name} (closed)` : o.name));
  const title = names.join(', ');
  if (names.length === 1) return { text: names[0], title, empty: false };
  if (names.length === 2) return { text: `${names[0]}, ${names[1]}`, title, empty: false };
  const openOptions = options.filter((o) => !o.closed);
  const allOpen = openOptions.length >= 3 && picked.length === openOptions.length && openOptions.every((o) => chosen.has(o.id));
  return { text: allOpen ? `All ${names.length} floors` : `${names.length} floors selected`, title, empty: false };
}
export const canEditLinkFloors = (state: Pick<ShareState, 'manage'>, link: Pick<GuestLinkItem, 'preset' | 'status' | 'expiresAt'>, now = Date.now()): boolean =>
  !limitedPage(state) && !linkEnded(link, now) && guestScope(link.preset) === 'floor';
export const guestCountText = (n: number): string => (n === 0 ? 'No guests connected' : `${n} guest${n === 1 ? '' : 's'} connected`);
export type ShareDraft = { label: string; preset: GuestPreset | ''; floorId: string; floorIds?: readonly string[]; workerId: string; expiry: GuestExpiry };
export type DraftCheck = { ok: true; body: GuestLinkCreate } | { ok: false; field: 'label' | 'preset' | 'floor' | 'worker'; error: string };
export function checkDraft(draft: ShareDraft, targets: GuestTargetFloor[]): DraftCheck {
  const label = draft.label.replace(/\s+/g, ' ').trim();
  if (!label) return { ok: false, field: 'label', error: 'Give the link a label, like who it’s for.' };
  if (label.length > GUEST_LABEL_MAX) return { ok: false, field: 'label', error: `Keep the label to ${GUEST_LABEL_MAX} characters.` };
  if (!draft.preset) return { ok: false, field: 'preset', error: 'Choose what the link lets someone see and do.' };
  const expiry = GUEST_EXPIRY_CHOICES.some((c) => c.id === draft.expiry) ? draft.expiry : 'never';
  const scope = guestScope(draft.preset);
  if (scope === 'office') return { ok: true, body: { label, preset: draft.preset, expiry } };
  if (scope === 'floor') {
    if (!targets.length) return { ok: false, field: 'floor', error: 'No floor is open to share.' };
    const open = new Set(targets.map((f) => f.id));
    const chosen = guestFloorIds(draft).filter((id) => open.has(id));
    return !chosen.length ? { ok: false, field: 'floor', error: 'Choose at least one floor.' } : { ok: true, body: { label, preset: draft.preset, floorId: chosen[0], floorIds: chosen, expiry } };
  }
  const floor = targets.find((f) => f.id === draft.floorId);
  if (!floor) return { ok: false, field: 'floor', error: targets.length ? 'Choose a floor.' : 'No floor is open to share.' };
  const worker = floor.workers.find((w) => w.id === draft.workerId);
  if (!worker) return { ok: false, field: 'worker', error: floor.workers.length ? 'Choose a worker.' : `No workers are on ${floor.name}.` };
  return { ok: true, body: { label, preset: draft.preset, floorId: floor.id, workerId: worker.id, expiry } };
}
export type FloorUpdateCheck = { ok: true; body: GuestLinkUpdate } | { ok: false; error: string };
export function checkFloorUpdate(selectedIds: readonly string[], link: Pick<GuestLinkItem, 'floorId' | 'floorIds'>, targets: GuestTargetFloor[]): FloorUpdateCheck {
  const allowed = new Set([...targets.map((f) => f.id), ...guestFloorIds(link)]);
  const chosen = guestFloorIds({ floorIds: selectedIds }).filter((id) => allowed.has(id));
  return !chosen.length ? { ok: false, error: 'Choose at least one floor.' } : { ok: true, body: { floorIds: chosen } };
}
export function auditTargetText(t: GuestAuditTarget): string {
  if (t.kind === 'missionControl') return 'Mission Control';
  const floor = t.floorName ?? t.floorId ?? 'a floor';
  return t.kind === 'floor' ? floor : `${t.workerName ?? t.workerId ?? 'a worker'} on ${floor}`;
}
export function auditActionText(e: Pick<GuestAuditEntry, 'action' | 'count'>): string {
  const label = GUEST_AUDIT_ACTION_LABEL[e.action] ?? e.action;
  return e.count && e.count > 1 ? `${label} ×${e.count}` : label;
}
export function appendAudit(shown: GuestAuditEntry[], page: GuestAuditEntry[]): GuestAuditEntry[] {
  const seen = new Set(shown.map((e) => e.id));
  return [...shown, ...page.filter((e) => !seen.has(e.id))];
}
export function refreshAudit(shown: GuestAuditEntry[], newest: GuestAuditEntry[]): { entries: GuestAuditEntry[]; reset: boolean } {
  const fresh = new Set(newest.map((e) => e.id));
  const overlaps = shown.some((e) => fresh.has(e.id));
  if (!overlaps && shown.length && newest.length) return { entries: newest, reset: true };
  return !shown.length ? { entries: newest, reset: true } : { entries: [...newest, ...shown.filter((e) => !fresh.has(e.id))], reset: false };
}
