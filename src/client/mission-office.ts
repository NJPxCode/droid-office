import { GLASS_ROOM, GLASS_ROOM_CHAIRS, MISSION_HEAD, deskSeat } from '../shared/layout';
import { ORCHESTRATOR_COLOR, ORCHESTRATOR_ID, ORCHESTRATOR_NAME, orchestratorNeedsOwner, type MissionAgent, type MissionControlState, type MissionTeamMember } from '../shared/mission-control';
import type { TeamBadge, WorkerInfo, WorkerStatus } from '../shared/protocol';
import { isAsleep } from '../shared/status';
import { teamCounts } from '../shared/team';
import { buildingAgent } from './mission';
import type { TeamLink } from './world/team-lines';
export type MissionSpot = { x: number; z: number; rotY: number };
export const ORCHESTRATOR_SPOT: MissionSpot = { x: MISSION_HEAD.x, z: MISSION_HEAD.z, rotY: MISSION_HEAD.rotY };
export function chairSpot(i: number): MissionSpot | undefined {
  const def = GLASS_ROOM_CHAIRS[i];
  if (!def) return undefined;
  const at = deskSeat(def, 0.88);
  return { x: at.x, z: at.z, rotY: def.rotY + Math.PI };
}
export type MissionStand = { at: { x: number; y: number; z: number }; face: { x: number; y: number; z: number } };
const WALL_GAP = 0.4;
const ORCHESTRATOR_STAND = { x: 0.7, z: -1.45 };
const ORCHESTRATOR_FACE = 1.1;
const BOT_STAND = 0.6;
const BOT_FACE = 1.05;
export function missionStand(it: { kind: 'orchestrator' | 'bot'; x: number; z: number }): MissionStand {
  if (it.kind === 'orchestrator')
    return { at: { x: ORCHESTRATOR_SPOT.x + ORCHESTRATOR_STAND.x, y: 0, z: ORCHESTRATOR_SPOT.z + ORCHESTRATOR_STAND.z }, face: { x: ORCHESTRATOR_SPOT.x, y: MISSION_HEAD.height + ORCHESTRATOR_FACE, z: ORCHESTRATOR_SPOT.z } };
  const spot = GLASS_ROOM_CHAIRS.map((_, i) => chairSpot(i)!).reduce((a, b) => (Math.hypot(b.x - it.x, b.z - it.z) < Math.hypot(a.x - it.x, a.z - it.z) ? b : a));
  const back = { x: -Math.sin(spot.rotY), z: -Math.cos(spot.rotY) };
  const side = { x: Math.cos(spot.rotY), z: -Math.sin(spot.rotY) };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo + WALL_GAP, Math.min(hi - WALL_GAP, v));
  const x = clamp(it.x + (back.x + side.x) * BOT_STAND, GLASS_ROOM.minX, GLASS_ROOM.maxX);
  const z = clamp(it.z + (back.z + side.z) * BOT_STAND, GLASS_ROOM.minZ, GLASS_ROOM.maxZ);
  return { at: { x, y: 0, z }, face: { x: it.x, y: BOT_FACE, z: it.z } };
}
export type OrchestratorPhase = 'off' | 'blocked' | 'fresh' | WorkerStatus;
export function orchestratorPhase(state: MissionControlState | null | undefined): OrchestratorPhase {
  const o = state?.orchestrator;
  if (!o?.settings.on) return 'off';
  const w = o.agent?.worker;
  return o.blocked && (!w || isAsleep(w.status)) ? 'blocked' : w ? w.status : 'fresh';
}
export const PHASE_WORD: Record<OrchestratorPhase, string> = {
  off: 'off',
  blocked: "can't start",
  fresh: 'ready',
  starting: 'starting',
  idle: 'ready',
  working: 'working',
  needs_input: 'needs you',
  done: 'done',
  exited: 'asleep',
  offline: 'asleep',
};
export function missionAgents(state: MissionControlState | null | undefined): MissionAgent[] {
  if (!state) return [];
  const o = buildingAgent(state, ORCHESTRATOR_ID);
  return [...(o ? [o] : []), ...state.bots];
}
export function orchestratorAwake(state: MissionControlState | null | undefined): WorkerInfo | undefined {
  const w = state?.orchestrator.settings.on ? state.orchestrator.agent?.worker : undefined;
  return w && !isAsleep(w.status) ? w : undefined;
}
export function botChairs(state: MissionControlState | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  return (state?.bots ?? []).slice(0, GLASS_ROOM_CHAIRS.length).forEach((b, i) => out.set(b.worker.id, i)), out;
}
export const orchestratorWaiting = (state: MissionControlState | null | undefined): WorkerInfo | undefined => (state && orchestratorNeedsOwner(state) ? state.orchestrator.agent?.worker : undefined);
export function missionBadge(w: Pick<WorkerInfo, 'id' | 'name' | 'color' | 'team' | 'lead'>, floorWorkers: Iterable<WorkerInfo>): TeamBadge {
  if (w.team?.role === 'lead') return missionTeamBadge(w)!;
  for (const m of floorWorkers) if (m.lead === w.id && m.team) return { ...missionTeamBadge(m)!, role: 'lead' };
  const orchestrator = w.id === ORCHESTRATOR_ID;
  return { id: w.id, role: 'lead', accent: orchestrator ? ORCHESTRATOR_COLOR : w.color, emblem: orchestrator ? 'star' : 'hex', leadName: w.name };
}
export function missionTeamBadge(w: Pick<WorkerInfo, 'id' | 'lead' | 'team'>): TeamBadge | undefined {
  return w.team && (w.id === ORCHESTRATOR_ID || w.lead === ORCHESTRATOR_ID) ? { ...w.team, accent: ORCHESTRATOR_COLOR } : w.team;
}
export function missionTeamLine(team: readonly MissionTeamMember[]): string | undefined {
  if (!team.length) return undefined;
  const floors = new Set(team.map((m) => m.floor)).size;
  const { working, attention } = teamCounts(team.map((m) => ({ status: m.status, acked: true, lead: 'x' })));
  return [`🧭 ${team.length} subagent${team.length === 1 ? '' : 's'}${floors > 1 ? ` on ${floors} floors` : ''}`, working && `${working} working`, attention && `${attention} need${attention === 1 ? 's' : ''} you`]
    .filter(Boolean)
    .join(' · ');
}
export function lastUsedWords(at: number | undefined, now: number): string {
  if (!at) return 'never';
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86_400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}
type Point = { x: number; y: number; z: number };
const DOOR_X = (GLASS_ROOM.door.x0 + GLASS_ROOM.door.x1) / 2;
const DOOR_IN = GLASS_ROOM.minZ + 0.5;
const DOOR_OUT = GLASS_ROOM.minZ - 0.7;
const LANE = 0.16;
const HUB = { x: MISSION_HEAD.x - 0.75, z: MISSION_HEAD.z };
export function missionLinks(state: MissionControlState | null | undefined, floorWorkers: readonly WorkerInfo[], seat: (deskId: string) => Point | undefined): TeamLink[] {
  const agents = missionAgents(state);
  const chairs = botChairs(state);
  const teams = agents
    .map((a) => {
      const w = a.worker;
      const spot = w.id === ORCHESTRATOR_ID ? ORCHESTRATOR_SPOT : chairs.has(w.id) ? chairSpot(chairs.get(w.id)!) : undefined;
      const members = floorWorkers.flatMap((m) => {
        const at = m.lead === w.id ? seat(m.deskId) : undefined;
        return at ? [{ m, at }] : [];
      });
      return { w, spot, members };
    })
    .filter((t) => t.spot && t.members.length);
  const out: TeamLink[] = [];
  teams.forEach(({ w, spot, members }, i) => {
    const badge = missionBadge(w, floorWorkers);
    const lane = (i - (teams.length - 1) / 2) * LANE;
    const y = members[0].at.y;
    const junction = { x: DOOR_X + lane, y, z: DOOR_OUT };
    const moving = members.some(({ m }) => m.status === 'working');
    const from = { x: spot!.x, y, z: spot!.z };
    const via = [...(w.id === ORCHESTRATOR_ID ? [] : [{ x: HUB.x + lane, y, z: HUB.z }]), { x: DOOR_X + lane, y, z: DOOR_IN }];
    out.push({ from, to: junction, via, color: badge.accent, team: badge.id, moving });
    for (const { m, at } of members) out.push({ from: junction, to: at, color: badge.accent, team: badge.id, moving: m.status === 'working' });
  });
  return out;
}
export type RosterAgent = { id: string; name: string; kind: 'orchestrator' | 'bot'; status: OrchestratorPhase; accent: string; team: { name: string; floor: string; status: WorkerStatus }[] };
export type MissionView = { phase: OrchestratorPhase; title?: string; activity?: string; todos?: { done: number; total: number; current?: string }; model?: string; blocked?: string; teamLine?: string; agents: RosterAgent[] };
export function missionView(state: MissionControlState | null | undefined, floorWorkers: readonly WorkerInfo[], words: { model(w: WorkerInfo): string | undefined; activity(w: WorkerInfo): string | undefined }): MissionView {
  const phase = orchestratorPhase(state);
  const o = state?.orchestrator;
  const w = o?.settings.on ? o.agent?.worker : undefined;
  const roster: RosterAgent[] = [];
  if (o?.settings.on) {
    const team = o.team;
    roster.push({
      id: ORCHESTRATOR_ID,
      name: w?.name ?? ORCHESTRATOR_NAME,
      kind: 'orchestrator',
      status: phase,
      accent: w ? missionBadge(w, floorWorkers).accent : ORCHESTRATOR_COLOR,
      team: team.map((m) => ({ name: m.name, floor: m.floorName, status: m.status })),
    });
  }
  for (const b of state?.bots ?? [])
    roster.push({ id: b.worker.id, name: b.worker.name, kind: 'bot', status: b.worker.status, accent: missionBadge(b.worker, floorWorkers).accent, team: b.team.map((m) => ({ name: m.name, floor: m.floorName, status: m.status })) });
  const t = w?.todos;
  return {
    phase,
    title: w?.task?.name,
    activity: w ? words.activity(w) : undefined,
    todos: t?.total ? { done: t.done, total: t.total, ...(t.current ? { current: t.current } : {}) } : undefined,
    model: w ? words.model(w) : undefined,
    blocked: o?.blocked,
    teamLine: missionTeamLine(o?.settings.on ? o.team : []),
    agents: roster,
  };
}
