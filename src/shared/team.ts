import type { TeamBadge, TeamEmblem, WorkerInfo } from './protocol.js';
import { needsOwnerAttention } from './status.js';
type Member = Pick<WorkerInfo, 'id' | 'lead' | 'createdAt'>;
type Activity = Pick<WorkerInfo, 'status' | 'acked' | 'lead'>;
export type WorkerTeam<T> = { lead: T; children: T[] };
export function workerTeams<T extends Member>(workers: Iterable<T>): WorkerTeam<T>[] {
  const sorted = [...workers].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const byId = new Map(sorted.map((w) => [w.id, w]));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const w of sorted) {
    const parent = w.lead ? byId.get(w.lead) : undefined;
    if (parent && parent !== w && !parent.lead) {
      const siblings = children.get(parent.id) ?? [];
      void (siblings.push(w), children.set(parent.id, siblings));
    } else roots.push(w);
  }
  return roots.map((lead) => ({ lead, children: children.get(lead.id) ?? [] }));
}
export const teamOf = <T extends Member>(workers: Iterable<T>, leadId: string): T[] => workerTeams(workers).find((team) => team.lead.id === leadId)?.children ?? [];
export const workersByTeam = <T extends Member>(workers: Iterable<T>): T[] => workerTeams(workers).flatMap((team) => [team.lead, ...team.children]);
export const teamCounts = (workers: readonly Activity[]) => ({ working: workers.filter((w) => w.status === 'working' || w.status === 'starting').length, attention: workers.filter(needsOwnerAttention).length });
export function teamSummary(team: readonly Activity[]): string | undefined {
  if (!team.length) return undefined;
  const { working, attention } = teamCounts(team);
  return [`🧭 ${team.length} subagent${team.length === 1 ? '' : 's'}`, working && `${working} working`, attention && `${attention} need${attention === 1 ? 's' : ''} you`].filter(Boolean).join(' · ');
}
export const TEAM_ACCENTS: readonly string[] = ['#2f7dff', '#ff3d7f', '#14c9a0', '#ffb81c', '#9b5cff', '#ff6a2b', '#18c0e8', '#9ccc2a'];
export const TEAM_EMBLEMS: readonly TeamEmblem[] = ['chevron', 'star', 'diamond', 'bolt', 'ring', 'cross', 'hex', 'triangle'];
export const TEAM_MARK: Record<TeamEmblem, string> = { chevron: '⌃', star: '★', diamond: '◆', bolt: 'ϟ', ring: '◎', cross: '✚', hex: '⬢', triangle: '▲' };
type Look = Pick<TeamBadge, 'accent' | 'emblem'>;
function teamsWorn(workers: Iterable<WorkerInfo>): Map<string, TeamBadge> {
  const teams = new Map<string, TeamBadge>();
  for (const w of workers) if (w.team && !teams.has(w.team.id)) teams.set(w.team.id, w.team);
  return teams;
}
export function pickTeamLook(worn: Iterable<Look>): Look {
  const list = [...worn];
  const accents = new Set(list.map((b) => b.accent));
  const emblems = new Set(list.map((b) => b.emblem));
  const pairs = new Set(list.map((b) => `${b.accent}|${b.emblem}`));
  for (let i = 0; i < TEAM_ACCENTS.length; i++) if (!accents.has(TEAM_ACCENTS[i]) && !emblems.has(TEAM_EMBLEMS[i % TEAM_EMBLEMS.length])) return { accent: TEAM_ACCENTS[i], emblem: TEAM_EMBLEMS[i % TEAM_EMBLEMS.length] };
  const freeAccents = TEAM_ACCENTS.filter((a) => !accents.has(a));
  const freeEmblems = TEAM_EMBLEMS.filter((e) => !emblems.has(e));
  for (const accent of freeAccents.length ? freeAccents : TEAM_ACCENTS) for (const emblem of freeEmblems.length ? freeEmblems : TEAM_EMBLEMS) if (!pairs.has(`${accent}|${emblem}`)) return { accent, emblem };
  for (const accent of TEAM_ACCENTS) for (const emblem of TEAM_EMBLEMS) if (!pairs.has(`${accent}|${emblem}`)) return { accent, emblem };
  return { accent: TEAM_ACCENTS[0], emblem: TEAM_EMBLEMS[0] };
}
export function leadBadge(lead: WorkerInfo, workers: Iterable<WorkerInfo>): TeamBadge {
  if (lead.team?.role === 'lead' && lead.team.id === lead.id) return lead.team;
  const others = teamsWorn([...workers].filter((w) => w.id !== lead.id));
  return { id: lead.id, role: 'lead', ...pickTeamLook(others.values()), leadName: lead.name };
}
export const memberBadge = (lead: TeamBadge): TeamBadge => ({ ...lead, role: 'member' });
export function settleTeams(workers: readonly WorkerInfo[]): Map<string, TeamBadge | undefined> {
  const all = [...workers].sort((a, b) => a.createdAt - b.createdAt);
  const byId = new Map(all.map((w) => [w.id, w]));
  const linked = (w: WorkerInfo) => !!w.lead && byId.has(w.lead);
  const out = new Map<string, TeamBadge | undefined>();
  for (const w of all) {
    const b = w.team;
    const wrong = !b || (b.role === 'lead' ? b.id !== w.id : linked(w) ? w.lead !== b.id : byId.has(b.id));
    out.set(w.id, wrong ? undefined : b);
  }
  const leads = new Set(all.filter(linked).map((w) => w.lead!));
  for (const id of leads) {
    if (out.get(id)?.role === 'lead') continue;
    const lead = byId.get(id)!;
    const worn = teamsWorn(all.filter((w) => w.id !== id).map((w) => ({ ...w, team: out.get(w.id) })));
    out.set(id, { id, role: 'lead', ...pickTeamLook(worn.values()), leadName: lead.name });
  }
  for (const w of all) if (linked(w)) out.set(w.id, memberBadge(out.get(w.lead!)!));
  return out;
}
export function teamStanding(w: WorkerInfo, get: (id: string) => WorkerInfo | undefined): { badge: TeamBadge; leadHere: boolean; label: string } | undefined {
  const badge = w.team;
  if (!badge) return undefined;
  if (badge.role === 'lead') return { badge, leadHere: true, label: 'Team lead' };
  const leadHere = w.lead === badge.id && !!get(badge.id);
  return { badge, leadHere, label: `${badge.leadName}'s team · ${leadHere ? 'Follower' : 'Lead has left'}` };
}
export const teamLinks = (workers: Iterable<WorkerInfo>): { lead: WorkerInfo; member: WorkerInfo; team: string; accent: string; moving: boolean }[] =>
  workerTeams(workers).flatMap(({ lead, children }) => children.map((member) => ({ lead, member, team: lead.team?.id ?? lead.id, accent: lead.team?.accent ?? lead.color, moving: member.status === 'working' })));
