import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AskedQuestion, TeamBadge, TeamEmblem, WorkerAsk, WorkerInfo, WorkerRepo, WorkerStatus, WorkerTask } from '../../shared/protocol.js';
import type { WorkerLimitPause } from '../../shared/limit-auto-continue.js';
import { isAgentEffort } from '../../shared/protocol.js';
import { TEAM_EMBLEMS, settleTeams } from '../../shared/team.js';
import { DESK_BY_ID } from '../../shared/layout.js';
import { validTodoProgress } from '../../shared/todos.js';
import type { WorktreeOwnership } from '../worktrees.js';
import { planFile } from '../worktree-setup.js';
import { isValidDroidModel } from '../agents.js';
import { midTurn, newWorker, type Worker } from './state.js';
type RecoveryContext = { deskless: boolean; cols: number; rows: number; color: string; buildingKnown(id: string): boolean; heldDesk(id: string): boolean };
type SaveState = { closing: boolean; stopping: boolean; onShutdown: boolean };
export class WorkerStateStore {
  private statePath: string;
  private retired: unknown[] = [];
  constructor(
    dataDir: string,
    private context: RecoveryContext,
  ) {
    this.statePath = path.join(dataDir, 'workers.json');
  }
  save(workers: Iterable<Worker>, state: SaveState) {
    if (state.closing && !state.onShutdown) return;
    const saved = [...workers]
      .filter((w) => !w.info.remote)
      .map(({ info, hookToken, pty, bootBlocked, stopAt, interrupted, worktreeOwnership, launchPrompt, hiredSession, pendingFork, outbox, setupPlan, settingUp, limitPauseHitAt, limitPauseRestoreEffort }) => ({
        id: info.id,
        kind: info.kind,
        model: info.model,
        effort: info.effort,
        deskId: info.deskId,
        name: info.name,
        color: info.color,
        createdBy: info.createdBy,
        createdAt: info.createdAt,
        prompt: info.prompt,
        worktree: info.worktree,
        ssh: info.ssh,
        worktreeOwnership,
        ...(setupPlan ? { pendingSetup: true } : {}),
        ...(pty && settingUp ? { settingUp: true } : {}),
        repos: info.repos,
        title: info.title,
        sessionId: info.sessionId,
        hiredSession,
        forkedFrom: info.forkedFrom,
        pendingFork,
        activity: info.activity,
        task: info.task,
        taskSince: info.taskSince,
        todos: info.todos,
        pr: info.pr,
        lead: info.lead,
        team: info.team,
        hookToken,
        pty: pty?.id
          ? {
              id: pty.id,
              status: info.status,
              acked: info.acked,
              waitingSince: info.waitingSince,
              ...(info.status === 'needs_input' && info.ask ? { ask: info.ask } : {}),
              launchPrompt,
              ...(outbox.length ? { outbox } : {}),
              ...(info.limitPause ? { limitPause: info.limitPause } : {}),
              ...(info.limitPause && limitPauseHitAt !== undefined ? { limitPauseHitAt } : {}),
              ...(info.limitPause && limitPauseRestoreEffort !== undefined ? { limitPauseRestoreEffort } : {}),
            }
          : undefined,
        midTurn: !state.stopping && (!!interrupted || midTurn({ info, bootBlocked, stopAt })),
      }));
    try {
      writeFileSync(this.statePath, JSON.stringify([...saved, ...this.retired], null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
  restore(workers: Map<string, Worker>) {
    if (!existsSync(this.statePath)) return;
    try {
      const saved = JSON.parse(readFileSync(this.statePath, 'utf8')) as (Partial<WorkerInfo> & {
        hookToken?: unknown;
        pty?: any;
        midTurn?: unknown;
        worktreeOwnership?: Record<string, WorktreeOwnership>;
        pendingSetup?: boolean;
        settingUp?: boolean;
        hiredSession?: boolean;
        pendingFork?: Worker['pendingFork'];
        lastInput?: unknown;
      })[];
      for (const s of saved) {
        const seated = (this.context.deskless ? s.deskId === '' : !!s.deskId && DESK_BY_ID.has(s.deskId)) && !(s.id && this.context.buildingKnown(s.id));
        if (s.id && typeof s.deskId === 'string' && !seated) this.retired.push(s);
        if (!s.id || typeof s.deskId !== 'string' || !seated || (!this.context.deskless && ([...workers.values()].some((w) => w.info.deskId === s.deskId) || this.context.heldDesk(s.deskId)))) continue;
        const shell = s.kind === 'shell';
        const info: WorkerInfo = {
          id: s.id,
          kind: shell ? 'shell' : 'agent',
          model: shell ? undefined : restoredModel(s.model),
          effort: shell ? undefined : isAgentEffort(s.effort) ? s.effort : undefined,
          deskId: s.deskId,
          name: s.name ?? 'Worker',
          color: s.color ?? this.context.color,
          status: 'offline',
          acked: true,
          createdBy: s.createdBy ?? '?',
          createdAt: s.createdAt ?? Date.now(),
          prompt: s.prompt,
          worktree: s.worktree,
          ssh: validSsh(s.ssh),
          repos: s.worktree ? validRepos(s.repos) : undefined,
          title: s.title,
          sessionId: s.sessionId,
          forkedFrom: s.forkedFrom && typeof s.forkedFrom.workerId === 'string' && typeof s.forkedFrom.name === 'string' && typeof s.forkedFrom.sessionId === 'string' ? s.forkedFrom : undefined,
          activity: s.activity,
          task: validTask(s.task),
          taskSince: typeof s.taskSince === 'number' && Number.isFinite(s.taskSince) && s.taskSince > 0 ? s.taskSince : undefined,
          ...(!shell && validTodoProgress(s.todos) ? { todos: validTodoProgress(s.todos) } : {}),
          pr: s.pr && typeof s.pr.number === 'number' && typeof s.pr.url === 'string' ? { number: s.pr.number, url: s.pr.url } : undefined,
          cols: this.context.cols,
          rows: this.context.rows,
          open: false,
          lastInputAt: legacyLastInputAt(s.lastInput),
          ...(typeof s.lead === 'string' && s.kind !== 'shell' ? { lead: s.lead } : {}),
          ...(s.kind !== 'shell' && validTeam(s.team) ? { team: validTeam(s.team) } : {}),
        };
        const w = newWorker(info, typeof s.hookToken === 'string' && s.hookToken ? s.hookToken : undefined);
        w.worktreeOwnership = s.worktreeOwnership;
        if (info.worktree && s.pendingSetup && /^[a-f0-9]{12}$/.test(info.id)) {
          const file = planFile(path.dirname(this.statePath), info.id);
          if (existsSync(file)) w.setupPlan = file;
        }
        if (info.worktree && s.pty?.id && s.settingUp === true) w.settingUp = true;
        if (!info.sessionId && typeof s.pendingFork?.sessionId === 'string') w.pendingFork = { sessionId: s.pendingFork.sessionId, prompt: typeof s.pendingFork.prompt === 'string' ? s.pendingFork.prompt : undefined };
        if ((info.sessionId || w.pendingFork) && s.hiredSession === true) w.hiredSession = true;
        w.screenDirty = false;
        if (typeof s.pty?.id === 'string') {
          const status: WorkerStatus = RUNNING.has(s.pty.status) ? s.pty.status : 'idle';
          const launch = s.pty.launchPrompt;
          const limitPause = validLimitPause(s.pty.limitPause);
          w.saved = {
            ptyId: s.pty.id,
            status,
            acked: s.pty.acked !== false,
            waitingSince: typeof s.pty.waitingSince === 'number' ? s.pty.waitingSince : undefined,
            ask: status === 'needs_input' ? validAsk(s.pty.ask) : undefined,
            launchPrompt: typeof launch?.text === 'string' && launch.text && typeof launch.at === 'number' ? { text: launch.text, at: launch.at } : undefined,
            outbox: Array.isArray(s.pty.outbox) ? s.pty.outbox.filter((n: unknown): n is string => typeof n === 'string' && !!n) : undefined,
            ...(limitPause ? { limitPause } : {}),
            ...(limitPause && typeof s.pty.limitPauseHitAt === 'number' && Number.isFinite(s.pty.limitPauseHitAt) && s.pty.limitPauseHitAt > 0 ? { limitPauseHitAt: s.pty.limitPauseHitAt } : {}),
            ...(limitPause && isAgentEffort(s.pty.limitPauseRestoreEffort) ? { limitPauseRestoreEffort: s.pty.limitPauseRestoreEffort } : {}),
          };
        }
        void ((w.interrupted = typeof s.midTurn === 'boolean' ? s.midTurn : s.pty?.status === 'working' || s.pty?.status === 'needs_input'), workers.set(info.id, w));
      }
      for (const w of workers.values()) {
        if (!w.info.lead || (!workers.has(w.info.lead) && this.context.buildingKnown(w.info.lead))) continue;
        const lead = workers.get(w.info.lead)?.info;
        if (!lead || lead.lead) delete w.info.lead;
      }
      const teams = settleTeams([...workers.values()].map((w) => w.info));
      for (const w of workers.values()) {
        const badge = teams.get(w.info.id);
        if (badge) w.info.team = badge;
        else delete w.info.team;
      }
    } catch {
      // corrupt state file: start fresh
    }
  }
}
function validSsh(value: WorkerInfo['ssh']): WorkerInfo['ssh'] {
  if (!value || typeof value.computerId !== 'string' || !value.computerId || typeof value.computerName !== 'string' || !value.computerName) return undefined;
  return {
    computerId: value.computerId,
    computerName: value.computerName,
    ...(typeof value.provider === 'string' ? { provider: value.provider } : {}),
    ...(typeof value.cwd === 'string' && value.cwd ? { cwd: value.cwd } : {}),
    ...(typeof value.remoteUser === 'string' && value.remoteUser ? { remoteUser: value.remoteUser } : {}),
    ...(typeof value.environmentId === 'string' ? { environmentId: value.environmentId } : {}),
    ...(typeof value.environmentName === 'string' ? { environmentName: value.environmentName } : {}),
    ...(value.instance === true ? { instance: true } : {}),
  };
}
const RUNNING = new Set<unknown>(['starting', 'idle', 'working', 'done', 'needs_input'] satisfies WorkerStatus[]);
function legacyLastInputAt(lastInput: unknown): number | undefined {
  const at = (lastInput as { at?: unknown } | null)?.at;
  return typeof at === 'number' && Number.isFinite(at) ? at : undefined;
}
function restoredModel(model: unknown): string | undefined {
  return isValidDroidModel(model) ? model : undefined;
}
function validLimitPause(raw: unknown): WorkerLimitPause | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  if ((v.tier !== 'standard' && v.tier !== 'core') || (v.reason !== 'limit_hit' && v.reason !== 'core_blocked' && v.reason !== 'switched_core') || typeof v.autoContinue !== 'boolean') return undefined;
  const resetsAt = typeof v.resetsAt === 'number' && Number.isFinite(v.resetsAt) && v.resetsAt > 0 ? v.resetsAt : undefined;
  const restoreModel = restoredModel(v.restoreModel);
  return {
    tier: v.tier,
    reason: v.reason,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(restoreModel ? { restoreModel } : {}),
    autoContinue: v.autoContinue,
  };
}
function validTeam(t: unknown): TeamBadge | undefined {
  const v = t as Partial<TeamBadge> | undefined;
  if (!v || typeof v.id !== 'string' || !v.id || (v.role !== 'lead' && v.role !== 'member') || typeof v.leadName !== 'string') return undefined;
  if (typeof v.accent !== 'string' || !/^#[0-9a-f]{6}$/i.test(v.accent) || !TEAM_EMBLEMS.includes(v.emblem as TeamEmblem)) return undefined;
  return { id: v.id, role: v.role, accent: v.accent, emblem: v.emblem as TeamEmblem, leadName: v.leadName.slice(0, 80) };
}
function validAsk(a: unknown): WorkerAsk | undefined {
  const v = a as Record<string, unknown> | null | undefined;
  if (!v || typeof v !== 'object') return undefined;
  const sub = v.sub === true ? { sub: true as const } : {};
  if (v.kind === 'question' && Array.isArray(v.questions)) {
    const questions = v.questions.flatMap((q: Partial<AskedQuestion> | null) =>
      q && typeof q.question === 'string' && Array.isArray(q.options) && q.options.every((o) => typeof o === 'string') && typeof q.multiSelect === 'boolean'
        ? [{ question: q.question, ...(typeof q.topic === 'string' ? { topic: q.topic } : {}), options: [...q.options], multiSelect: q.multiSelect }]
        : [],
    );
    return questions.length ? { kind: 'question', questions, ...sub } : undefined;
  }
  if (v.kind !== 'permission' || typeof v.tool !== 'string') return undefined;
  const text = (key: 'command' | 'file' | 'risk' | 'summary') => (typeof v[key] === 'string' ? { [key]: v[key] as string } : {});
  return { kind: 'permission', tool: v.tool, ...text('command'), ...text('file'), ...text('risk'), ...text('summary'), ...sub };
}
function validTask(t: unknown): WorkerTask | undefined {
  const v = t as Partial<WorkerTask> | undefined;
  return typeof v?.name === 'string' && typeof v.summary === 'string'
    ? {
        name: v.name,
        summary: v.summary,
        ...(v.generated === true
          ? {
              generated: true,
              ...(typeof v.textHash === 'string' && /^[a-f0-9]{64}$/.test(v.textHash) ? { textHash: v.textHash } : {}),
              ...(typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) && v.updatedAt > 0 ? { updatedAt: v.updatedAt } : {}),
            }
          : {}),
      }
    : undefined;
}
function validRepos(raw: unknown): WorkerRepo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const repos = raw.flatMap((row): WorkerRepo[] => {
    if (!row || typeof row !== 'object') return [];
    const r = row as { floor?: unknown; name?: unknown; repo?: unknown; dir?: unknown; path?: unknown; branch?: unknown; base?: unknown; from?: unknown; pr?: { number?: unknown; url?: unknown } };
    const floor = str(r.floor);
    const name = str(r.name);
    const dir = str(r.dir);
    const rel = str(r.path);
    const branch = str(r.branch);
    const base = str(r.base);
    if (!floor || !name || !dir || !rel || !branch || !base) return [];
    const pr = r.pr && typeof r.pr.number === 'number' && typeof r.pr.url === 'string' ? { number: r.pr.number, url: r.pr.url } : undefined;
    return [{ floor, name, repo: str(r.repo), dir, path: rel, branch, base, from: str(r.from), pr }];
  });
  return repos.length ? repos : undefined;
}
