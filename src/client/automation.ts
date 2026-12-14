import { DESK_BY_ID } from '../shared/layout';
import type { FloorInfo, WorkerInfo } from '../shared/protocol';
import { ROOF, ROOF_NAME } from '../shared/rooftop';
import type { Visit } from '../shared/visits';
import { deskApproach, type ApproachPose } from './approach';
import { missionStand } from './mission-office';
import type { FrameReport } from './frame-stats';
import { waitingOnSomeone } from './notify';
import { EYE_HEIGHT } from './player';
import { readTerminal } from './term-engine/wterm-search-read';
import type { InteractKind, Interactable } from './world/office';
import type { VisitorInfo } from './world/visitors';
const AUTOMATION_KEYS = ['E', 'P', 'R', 'X', 'B', 'C', 'O'] as const;
export type AutomationKey = (typeof AUTOMATION_KEYS)[number];
const CAMERA_PRESETS = ['first'] as const;
export type CameraPreset = (typeof CAMERA_PRESETS)[number];
const AUTOMATION_COMMANDS = ['goTo', 'interact', 'open', 'closeAll', 'ride', 'teleport', 'camera', 'height', 'frameStats', 'presenterStats', 'state', 'list', 'commands', 'visits'] as const;
export type AutomationCommand = (typeof AUTOMATION_COMMANDS)[number];
const BOARD_KINDS = new Set<InteractKind>(['issues', 'pulls', 'actions', 'ci', 'whiteboard', 'computers']);
const UNNAMED_KINDS = new Set<InteractKind>(['desk', 'seat', 'decor', 'bot']);
const PLACE_LABEL: Partial<Record<InteractKind, string>> = {
  issues: 'Issues board',
  pulls: 'Pull request board',
  actions: 'Pipelines board',
  ci: 'CI automations board',
  whiteboard: 'Whiteboard',
  computers: 'Compute wall',
  elevator: 'Elevator',
  gong: 'Merge gong',
  jukebox: 'Jukebox',
  ladder: 'Ladder',
  bookshelf: 'Bookshelf',
  orchestrator: 'Orchestrator',
};
export type TargetKind = 'desk' | 'board' | 'place' | 'floor';
export type TargetInfo = { id: string; kind: TargetKind; label: string; deskId?: string; worker?: { id: string; name: string; status: string }; here?: boolean };
export type TargetContext = { workers: Pick<WorkerInfo, 'id' | 'name' | 'deskId' | 'status'>[]; spots: Interactable[]; floors: Pick<FloorInfo, 'id' | 'name'>[]; agents?: Pick<WorkerInfo, 'id' | 'name' | 'status'>[]; floor: string | null };
export type ResolvedTarget = TargetInfo & { spot?: Interactable };
type Point = { x: number; z: number };
type Point3 = { x: number; y: number; z: number };
const deskSpotOf = (spots: Interactable[], deskId: string) => spots.find((s) => s.deskId === deskId && !s.off);
export function listTargets(ctx: TargetContext): TargetInfo[] {
  const out: TargetInfo[] = [];
  const byDesk = new Map(ctx.workers.map((w) => [w.deskId, w]));
  const seen = new Set<string>();
  for (const spot of ctx.spots) {
    if (spot.off || !spot.deskId || seen.has(spot.deskId)) continue;
    const desk = DESK_BY_ID.get(spot.deskId);
    if (!desk) continue;
    const w = byDesk.get(desk.id);
    void (seen.add(desk.id), out.push({ id: desk.id, kind: 'desk', label: desk.label, deskId: desk.id, ...(w ? { worker: { id: w.id, name: w.name, status: w.status } } : {}) }));
  }
  const kinds = new Set<InteractKind>();
  for (const spot of ctx.spots) {
    if (spot.off || UNNAMED_KINDS.has(spot.kind) || kinds.has(spot.kind)) continue;
    void (kinds.add(spot.kind), out.push({ id: spot.kind, kind: BOARD_KINDS.has(spot.kind) ? 'board' : 'place', label: PLACE_LABEL[spot.kind] ?? spot.kind }));
  }
  for (const spot of ctx.spots) {
    if (spot.off || spot.kind !== 'bot' || !spot.agentId) continue;
    const bot = ctx.agents?.find((a) => a.id === spot.agentId);
    out.push({ id: spot.agentId, kind: 'place', label: bot?.name ?? spot.agentId, ...(bot ? { worker: { id: bot.id, name: bot.name, status: bot.status } } : {}) });
  }
  for (const f of ctx.floors) out.push({ id: f.id, kind: 'floor', label: f.name, ...(f.id === ctx.floor ? { here: true } : {}) });
  if (ctx.floors.length) out.push({ id: ROOF, kind: 'floor', label: ROOF_NAME, ...(ctx.floor === ROOF ? { here: true } : {}) });
  return out;
}
export function resolveTarget(query: string, ctx: TargetContext): { ok: true; target: ResolvedTarget } | { ok: false; error: string } {
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q) return { ok: false, error: 'goTo needs a target: a desk id, a worker name, a board or a place (see office.list())' };
  const targets = listTargets(ctx);
  const done = (t: TargetInfo) => ({ ok: true as const, target: withSpot(t, ctx.spots) });
  const exact = targets.find((t) => t.id === q) ?? targets.find((t) => t.worker?.id === q);
  if (exact) return done(exact);
  const low = q.toLowerCase();
  if (low === 'roof') {
    const roof = targets.find((t) => t.id === ROOF);
    return roof ? done(roof) : { ok: false, error: 'There is no roof yet: the building has no floors' };
  }
  const names = (t: TargetInfo) => [t.id, t.label, t.worker?.name].filter((n): n is string => !!n).map((n) => n.toLowerCase());
  const hits = targets.filter((t) => names(t).includes(low));
  if (hits.length === 1) return done(hits[0]);
  if (hits.length > 1) return { ok: false, error: `"${q}" could be ${hits.map((t) => `${t.label} (${t.id})`).join(' or ')}: use the id` };
  const desk = DESK_BY_ID.get(q) ?? [...DESK_BY_ID.values()].find((d) => d.label.toLowerCase() === low);
  if (desk) return { ok: false, error: `${desk.label} isn't somewhere to go on this floor right now${ctx.floor === ROOF ? ' (you are up on the roof)' : ''}` };
  return { ok: false, error: `No such target "${q}": see office.list() for desks, workers, boards, places and floors` };
}
function withSpot(t: TargetInfo, spots: Interactable[]): ResolvedTarget {
  if (t.kind === 'floor') return t;
  const spot = t.deskId ? deskSpotOf(spots, t.deskId) : spots.find((s) => (s.kind === t.id || (s.kind === 'bot' && s.agentId === t.id)) && !s.off);
  return spot ? { ...t, spot } : t;
}
export function standFor(t: ResolvedTarget, blocked: (x: number, z: number, y: number) => boolean, center?: Point3 | null): ApproachPose | null {
  const desk = t.deskId ? DESK_BY_ID.get(t.deskId) : undefined;
  if (desk) return deskApproach(desk);
  const spot = t.spot;
  if (!spot) return null;
  if (spot.kind === 'orchestrator' || spot.kind === 'bot') {
    const { at, face } = missionStand({ kind: spot.kind, x: spot.x, z: spot.z });
    if (!blocked(at.x, at.z, at.y)) return { at, facing: facingToward(at, face), lookPitch: pitchToward({ x: at.x, y: at.y + EYE_HEIGHT, z: at.z }, face), face, pitchFixed: false };
  }
  const y = spot.y ?? 0;
  const free = freeSpotNear({ x: spot.x, z: spot.z }, y, Math.max(0.6, spot.radius - 0.2), blocked);
  if (!free) return null;
  const at = { x: free.x, y, z: free.z };
  const face = center ?? { x: spot.x, y: y + 1.2, z: spot.z };
  return { at, facing: facingToward(at, face), lookPitch: pitchToward({ x: at.x, y: at.y + EYE_HEIGHT, z: at.z }, face), face, pitchFixed: false };
}
export function freeSpotNear(p: Point, y: number, radius: number, blocked: (x: number, z: number, y: number) => boolean): Point | null {
  if (!blocked(p.x, p.z, y)) return { x: p.x, z: p.z };
  for (let r = 0.3; r <= radius + 1e-9; r += 0.3)
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const x = p.x + Math.sin(a) * r;
      const z = p.z + Math.cos(a) * r;
      if (!blocked(x, z, y)) return { x, z };
    }
  return null;
}
export function facingToward(from: Point, to: Point): number {
  return Math.atan2(to.x - from.x, to.z - from.z);
}
export function pitchToward(eye: Point3, to: Point3): number {
  const flat = Math.hypot(to.x - eye.x, to.z - eye.z);
  return Math.max(-1.2, Math.min(1.2, Math.atan2(to.y - eye.y, flat)));
}
export type CameraPose = { camYaw: number; lookPitch: number };
export const cameraPose = (_preset: CameraPreset, facing: number): CameraPose => ({ camYaw: facing - Math.PI, lookPitch: -0.08 });
export type RawState = {
  floor: string | null;
  floors: Pick<FloorInfo, 'id' | 'name' | 'waiting'>[];
  riding: boolean;
  player: { x: number; y: number; z: number; eyeHeight: number; facing: number; lookPitch: number; seat: string | null; enabled: boolean; walking: boolean; climbing: boolean };
  camera: { x: number; y: number; z: number };
  using: Interactable | null;
  modals: { label: string; doing?: string }[];
  terminal: string | null;
  workers: WorkerInfo[];
  agents?: WorkerInfo[];
  carrying: number | null;
  hanging: boolean;
  gun: boolean;
  gunMove: string | null;
  sidearm: 'wand' | 'magnum';
};
export type Snapshot = {
  floor: { id: string; name: string } | null;
  onRoof: boolean;
  riding: boolean;
  player: {
    x: number;
    y: number;
    z: number;
    eyeHeight: number;
    facing: number;
    lookPitch: number;
    seat: string | null;
    controls: boolean;
    walking: boolean;
    climbing: boolean;
    carrying: number | null;
    hanging: boolean;
    gun: boolean;
    gunMove: string | null;
    sidearm: 'wand' | 'magnum';
  };
  camera: { x: number; y: number; z: number };
  using: { kind: InteractKind; id: string; label: string } | null;
  modals: { label: string; doing?: string }[];
  terminal: { workerId: string; name: string } | null;
  workers: { id: string; name: string; kind: string; deskId: string; desk: string; status: string; waiting: boolean; task?: string }[];
  floors: { id: string; name: string; waiting: number; here: boolean }[];
  agents?: { id: string; name: string; remote: boolean; status: string; waiting: boolean; task?: string }[];
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const angle = (a: number) => r2(Math.atan2(Math.sin(a), Math.cos(a)));
export function buildSnapshot(raw: RawState): Snapshot {
  const floorName = (id: string) => (id === ROOF ? ROOF_NAME : (raw.floors.find((f) => f.id === id)?.name ?? id));
  const p = raw.player;
  const u = raw.using;
  const usingId = u ? (u.deskId ?? (UNNAMED_KINDS.has(u.kind) ? (u.seatId ?? u.decorId ?? u.agentId ?? u.kind) : u.kind)) : '';
  const term = raw.terminal ? [...raw.workers, ...(raw.agents ?? [])].find((w) => w.id === raw.terminal) : undefined;
  return {
    floor: raw.floor ? { id: raw.floor, name: floorName(raw.floor) } : null,
    onRoof: raw.floor === ROOF,
    riding: raw.riding,
    player: {
      x: r2(p.x),
      y: r2(p.y),
      z: r2(p.z),
      eyeHeight: r2(p.eyeHeight),
      facing: angle(p.facing),
      lookPitch: r2(p.lookPitch),
      seat: p.seat,
      controls: p.enabled,
      walking: p.walking,
      climbing: p.climbing,
      carrying: raw.carrying,
      hanging: raw.hanging,
      gun: raw.gun,
      gunMove: raw.gunMove,
      sidearm: raw.sidearm,
    },
    camera: { x: r2(raw.camera.x), y: r2(raw.camera.y), z: r2(raw.camera.z) },
    using: u ? { kind: u.kind, id: usingId, label: (u.deskId && DESK_BY_ID.get(u.deskId)?.label) || (u.agentId && raw.agents?.find((a) => a.id === u.agentId)?.name) || PLACE_LABEL[u.kind] || u.kind } : null,
    modals: raw.modals.map((m) => (m.doing ? { label: m.label, doing: m.doing } : { label: m.label })),
    terminal: raw.terminal ? { workerId: raw.terminal, name: term?.name ?? raw.terminal } : null,
    workers: raw.workers.map((w) => ({
      id: w.id,
      name: w.name,
      kind: w.kind,
      deskId: w.deskId,
      desk: DESK_BY_ID.get(w.deskId)?.label ?? w.deskId,
      status: w.status,
      waiting: waitingOnSomeone(w),
      ...(w.task?.name ? { task: w.task.name } : {}),
    })),
    floors: raw.floors.map((f) => ({ id: f.id, name: f.name, waiting: f.waiting, here: f.id === raw.floor })),
    ...(raw.agents ? { agents: raw.agents.map((w) => ({ id: w.id, name: w.name, remote: !!w.remote, status: w.status, waiting: !w.remote && waitingOnSomeone(w), ...(w.task?.name ? { task: w.task.name } : {}) })) } : {}),
  };
}
export type CommandInfo = { id: string; label: string; shown: boolean; blocked?: string };
export type PacingReport = FrameReport & { renderer: string; backend: string; pace: string; output: { width: number; height: number }; rawMouse: boolean | null };
export type VisitWorker = { id: string; name: string; deskId: string; visit: VisitorInfo | null; says: string | null };
export type VisitsReport = { visits: Visit[]; workers: VisitWorker[] };
const roundVisits = (report: VisitsReport): VisitsReport => ({
  visits: report.visits,
  workers: report.workers.map((w) => ({ ...w, visit: w.visit && { ...w.visit, x: r2(w.visit.x), z: r2(w.visit.z), facing: angle(w.visit.facing), lean: r2(w.visit.lean) } })),
});
export type AutomationHost = {
  context(): TargetContext;
  raw(): RawState;
  busy(): string | null;
  blocked(x: number, z: number, y: number): boolean;
  centerOf(spot: Interactable): Point3 | null;
  place(pose: ApproachPose): void;
  aim(pose: ApproachPose): void;
  walk(at: Point3, label: string, done: (why: 'arrived' | 'cancelled' | 'stuck') => void): void;
  near(): Interactable | null;
  use(spot: Interactable, key: AutomationKey): void;
  letGo(): string | null;
  commands(): CommandInfo[];
  run(id: string): void;
  closeAll(): void;
  ride(floor: string): void;
  teleport(floor: string): void;
  setCamera(pose: CameraPose): void;
  setHeight(scale: number): void;
  frames(): number;
  frameStats(reset: boolean): PacingReport;
  presenterStats(reset: boolean, samples: boolean): Promise<unknown | null>;
  wait(ms: number): Promise<void>;
  visits(): VisitsReport;
};
export type GoToOptions = { walk?: boolean; timeout?: number };
export type OfficeAutomation = {
  readTerminal: typeof readTerminal;
  goTo(target: string, opts?: GoToOptions): Promise<Snapshot>;
  interact(key?: AutomationKey): Promise<Snapshot>;
  open(id: string): Promise<Snapshot>;
  closeAll(): Promise<Snapshot>;
  ride(floor: string, opts?: { timeout?: number }): Promise<Snapshot>;
  teleport(floor: string, opts?: { timeout?: number }): Promise<Snapshot>;
  camera(preset: CameraPreset): Promise<Snapshot>;
  height(scale: number): Promise<Snapshot>;
  frameStats(opts?: { reset?: boolean }): PacingReport;
  presenterStats(opts?: { reset?: boolean; samples?: boolean }): Promise<unknown | null>;
  state(): Snapshot;
  list(): TargetInfo[];
  commands(): CommandInfo[];
  visits(): VisitsReport;
};
const SETTLE_FRAMES = 2;
export function createAutomation(host: AutomationHost): OfficeAutomation {
  let at: { id: string; spot?: Interactable; x: number; z: number } | null = null;
  const here = () => {
    const p = host.raw().player;
    return at && Math.hypot(p.x - at.x, p.z - at.z) < 0.5 ? at : null;
  };
  const using = (): Interactable | null => here()?.spot ?? host.near();
  const state = (): Snapshot => buildSnapshot({ ...host.raw(), using: using() });
  async function until(done: () => boolean, ms: number, fail?: () => string | null): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (done()) return true;
      const why = fail?.();
      if (why) throw new Error(why);
      await host.wait(30);
    }
    return done();
  }
  async function settle(): Promise<Snapshot> {
    const from = host.frames();
    return await until(() => host.frames() >= from + SETTLE_FRAMES, 1000), state();
  }
  async function ride(query: string, opts: { timeout?: number } = {}): Promise<Snapshot> {
    const ctx = host.context();
    const q = typeof query === 'string' ? query.trim() : '';
    const low = q.toLowerCase();
    const floor = low === 'roof' || q === ROOF ? (ctx.floors.length ? ROOF : undefined) : (ctx.floors.find((f) => f.id === q) ?? ctx.floors.find((f) => f.name.toLowerCase() === low))?.id;
    if (!floor) throw new Error(`No such floor "${q}": one of ${[...ctx.floors.map((f) => `${f.name} (${f.id})`), ...(ctx.floors.length ? ['roof'] : [])].join(', ') || 'none yet'}`);
    if (floor === ctx.floor) return settle();
    const busy = host.busy();
    if (busy) throw new Error(`Can't ride now: ${busy}`);
    return (at = null), host.ride(floor), arrive(floor, opts.timeout);
  }
  async function teleport(query: string, opts: { timeout?: number } = {}): Promise<Snapshot> {
    const ctx = host.context();
    const q = typeof query === 'string' ? query.trim() : '';
    const floor = ctx.floors.find((f) => f.id === q) ?? ctx.floors.find((f) => f.name.toLowerCase() === q.toLowerCase());
    if (!floor) throw new Error(`No such numbered floor "${q}"`);
    if (floor.id === ctx.floor) return settle();
    if (host.raw().riding) throw new Error("Can't teleport while traveling to another floor");
    return (at = null), host.teleport(floor.id), arrive(floor.id, opts.timeout);
  }
  async function arrive(floor: string | null, timeout = 20_000): Promise<Snapshot> {
    const there = () => {
      const r = host.raw();
      return !r.riding && (floor === null || r.floor === floor) && (r.player.enabled || r.modals.length > 0);
    };
    const failed = () => {
      const r = host.raw();
      return !r.riding && floor !== null && r.floor !== floor ? `The ride to ${floor} didn't get there: you're on ${r.floor ?? 'no floor'}` : null;
    };
    if (!(await until(there, timeout, failed))) throw new Error(`Still riding after ${Math.round(timeout / 1000)}s`);
    return settle();
  }
  async function goTo(query: string, opts: GoToOptions = {}): Promise<Snapshot> {
    const ctx = host.context();
    const found = resolveTarget(query, ctx);
    if (!found.ok) throw new Error(found.error);
    const t = found.target;
    if (t.kind === 'floor') return ride(t.id, opts);
    const busy = host.busy();
    if (busy) throw new Error(`Can't go to ${t.label} now: ${busy}`);
    const spot = t.spot;
    const stand = standFor(t, host.blocked, spot && !t.deskId ? host.centerOf(spot) : null);
    if (!stand) throw new Error(`Nowhere free to stand at ${t.label}`);
    if (!opts.walk) return host.place(stand), (at = { id: t.id, spot, x: stand.at.x, z: stand.at.z }), settle();
    if (ctx.floor === ROOF) throw new Error('Walking needs an office floor: leave out { walk: true } up on the roof');
    const timeout = opts.timeout ?? 60_000;
    await new Promise<void>((resolve, reject) => {
      let over = false;
      const timer = setTimeout(() => void ((over = true), reject(new Error(`Still walking to ${t.label} after ${Math.round(timeout / 1000)}s`))), timeout);
      host.walk(stand.at, t.label, (why) => {
        if (over) return;
        clearTimeout(timer);
        if (why === 'arrived') resolve();
        else reject(new Error(why === 'stuck' ? `Stuck on the way to ${t.label}` : `The walk to ${t.label} was cancelled`));
      });
    });
    host.aim(stand);
    const p = host.raw().player;
    return (at = { id: t.id, spot, x: p.x, z: p.z }), settle();
  }
  async function interact(key: AutomationKey = 'E'): Promise<Snapshot> {
    if (!AUTOMATION_KEYS.includes(key)) throw new Error(`interact takes one of ${AUTOMATION_KEYS.join(' ')}, not "${key}"`);
    const r = host.raw();
    if (key === 'E' && r.player.climbing && !r.riding) {
      const why = host.letGo();
      if (why) throw new Error(`Can't get off now: ${why}`);
      const off = () => {
        const p = host.raw().player;
        return !p.climbing && p.y <= 0.01;
      };
      if (!(await until(off, 5000))) throw new Error('Still on the ladder after 5s');
      return settle();
    }
    const busy = host.busy();
    if (busy) throw new Error(`Can't use anything now: ${busy}`);
    const spot = using();
    if (!spot) throw new Error('Nothing to use here: goTo a desk, a board or a place first');
    host.use(spot, key);
    const s = await settle();
    return host.raw().riding ? arrive(null) : s;
  }
  async function open(id: string): Promise<Snapshot> {
    const all = host.commands();
    const c = all.find((x) => x.id === id);
    if (!c) throw new Error(`No command "${id}": one of ${all.map((x) => x.id).join(', ')}`);
    if (!c.shown) throw new Error(`"${id}" isn't offered here right now`);
    if (c.blocked) throw new Error(`"${id}" can't be used now: ${c.blocked}`);
    if (id === 'roof') return ride('roof');
    host.run(id);
    const s = await settle();
    return host.raw().riding ? arrive(null) : s;
  }
  async function closeAll(): Promise<Snapshot> {
    return host.closeAll(), settle();
  }
  async function camera(preset: CameraPreset): Promise<Snapshot> {
    if (!CAMERA_PRESETS.includes(preset)) throw new Error(`camera takes one of ${CAMERA_PRESETS.join(', ')}, not "${preset}"`);
    return host.setCamera(cameraPose(preset, host.raw().player.facing)), settle();
  }
  async function height(scale: number): Promise<Snapshot> {
    if (!Number.isFinite(scale) || scale < 1 || scale > 3) throw new Error('Height takes a scale from 1 to 3');
    if (!host.raw().player.enabled) throw new Error('Height needs the player controls');
    host.setHeight(scale);
    if (!(await until(() => Math.abs(host.raw().player.eyeHeight - scale * EYE_HEIGHT) < 0.0001, 5000))) throw new Error('Height did not settle');
    return settle();
  }
  return {
    goTo,
    readTerminal,
    interact,
    open,
    closeAll,
    ride,
    teleport,
    camera,
    height,
    frameStats: (opts = {}) => host.frameStats(opts?.reset === true),
    presenterStats: (opts = {}) => host.presenterStats(opts?.reset === true, opts?.samples === true),
    state,
    list: () => listTargets(host.context()),
    commands: () => host.commands(),
    visits: () => roundVisits(host.visits()),
  };
}
export async function runCommand(office: OfficeAutomation, cmd: string, args: unknown[]): Promise<unknown> {
  if (!(AUTOMATION_COMMANDS as readonly string[]).includes(cmd)) throw new Error(`No command "${cmd}": one of ${AUTOMATION_COMMANDS.join(', ')}`);
  const fn = office[cmd as AutomationCommand] as (...a: unknown[]) => unknown;
  return await fn(...(Array.isArray(args) ? args : []));
}
