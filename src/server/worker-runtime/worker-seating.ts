import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { AgentChoice, AgentEffort, TeamBadge, WorkerInfo, WorkerKind, WorkerRepo } from '../../shared/protocol.js';
import type { SshWorker } from '../../shared/factory-cloud.js';
import { leadBadge, memberBadge } from '../../shared/team.js';
import { withImages } from '../../shared/drops.js';
import type { Worktrees, WorktreeRef, WorktreeStart } from '../worktrees.js';
import { DESK_BY_ID } from '../../shared/layout.js';
import { officePrompt, type PromptSource } from '../prompts.js';
import { forgeVars, placeholders, PROMPTS, withoutReminders, workerMessageVars } from '../../shared/prompts.js';
import type { Forge } from '../../shared/floors.js';
import { validateWorkerEffort, validateWorkerModel } from '../agents.js';
import type { DropStore } from '../drops.js';
import type { Capacity } from '../machine.js';
import { pickUniqueWorkerName } from '../floor-watch.js';
import { newWorker, type Worker } from './state.js';
import { truncate } from './activity.js';

import type { RepoSource, WorkerEvents, WorkerHolds } from './contracts.js';
import { NAMES, COLORS, DEFAULT_COLS, DEFAULT_ROWS, MAX_REPOS } from './contracts.js';

const PLAIN_FLOOR = 'This floor is a plain folder, not a git checkout';

interface SeatingDependencies {
  readonly buildingIdentity: (id: string) => WorkerInfo | undefined;
  readonly capacity: Capacity | undefined;
  readonly closing: () => boolean;
  readonly dir: string;
  readonly drops: DropStore;
  readonly emitUpdate: (w: Worker) => void;
  readonly events: WorkerEvents;
  readonly forge: Forge;
  readonly freshBase: () => boolean;
  readonly freshenCheckout: (name: string) => void;
  readonly get: (id: string) => WorkerInfo | undefined;
  readonly holds: () => WorkerHolds | undefined;
  readonly launch: (w: Worker, prompt: string | undefined, resumeSessionId: string | undefined) => void;
  readonly leadStart: (lead: WorkerInfo, from: string | undefined) => string | { commit: string; branch?: string | undefined };
  readonly list: () => WorkerInfo[];
  readonly localDeskOccupied: (deskId: string) => boolean;
  readonly makeWorkspace: (
    slug: string,
    repos: RepoSource[],
    start?: WorktreeStart,
  ) => string | { worktree: { path: string; branch: string; base: string; from?: string | undefined; made?: string | undefined }; repos: WorkerRepo[]; notes: string[] };
  readonly modelGate: (model: string | undefined) => string | undefined;
  readonly notePrompt: (w: Worker, prompt: string) => void;
  readonly officeDefault: () => AgentChoice | undefined;
  readonly persist: (onShutdown?: boolean) => void;
  readonly plain: boolean;
  readonly planSetup: (id: string, wt: { path: string; branch: string; base: string; from?: string | undefined; made?: string | undefined }, others: WorkerRepo[] | undefined, source?: WorkerInfo | undefined) => string | undefined;
  readonly prompts: PromptSource | undefined;
  readonly selectingBranch: () => boolean;
  readonly subagentContext: (info: WorkerInfo) => string | undefined;
  readonly trees: Worktrees;
  readonly treesOf: (info: WorkerInfo, landed?: string | undefined, landedRepos?: Record<string, string | undefined> | undefined) => { name: string; dir: string; trees: Worktrees; ref: WorktreeRef; landed?: string | undefined }[];
  readonly workers: Map<string, Worker>;
}

export function createSeating(ctx: SeatingDependencies) {
  /**
   * Hires a worker at a desk. `repos` are other floors' repositories a worker in its own worktree
   * works in too (see makeWorkspace).
   * `lead` hires a subagent for that worker (see team.ts): it's told who hired it and how to report back.
   * A subagent's worktree starts where its lead is, or from `from` (a branch, tag or commit) when the
   * lead names one; nobody else's freshMain applies to it, and its checkout is never moved for it.
   */
  function spawn(
    deskId: string,
    by: string,
    prompt?: string,
    worktree = false,
    kind: Exclude<WorkerKind, 'cloud'> = 'agent',
    model?: string,
    effort?: AgentEffort,
    repos: RepoSource[] = [],
    lead?: string,
    /** Pictures staged for its first prompt (see stageImage), listed after it. */
    images?: readonly string[],
    from?: string,
    branch?: string,
    ssh?: SshWorker,
  ): WorkerInfo | string {
    if (ctx.closing()) return 'The office is closing';
    if (ssh && (kind !== 'agent' || worktree || repos.length || lead !== undefined || from !== undefined || branch !== undefined)) return 'An SSH worker uses one existing remote folder, without worktrees or subagents';
    if (ssh && images?.length) return 'Pictures are not available to SSH workers yet: send text, or paste the picture on the remote computer';
    if (ctx.selectingBranch()) return 'Wait for the floor branch switch to finish before hiring';
    // Nobody picked a model: inherit the office's default model, and its default effort unless one was picked.
    const picked = kind === 'agent' && model === undefined ? ctx.officeDefault() : undefined;
    if (picked) {
      model = picked.model;
      effort ??= picked.effort;
    }
    const modelError = validateWorkerModel(kind, model);
    if (modelError) return modelError;
    const effortError = validateWorkerEffort(kind, effort);
    if (effortError) return effortError;
    const gated = kind === 'agent' ? ctx.modelGate(model) : undefined;
    if (gated) return gated;
    const seat = DESK_BY_ID.get(deskId);
    if (!seat) return 'Unknown desk';
    // Only this floor's occupants count: a seat the office picks avoids other floors' live workers
    // before it gets here (pickSeat), while a seat someone names is theirs whatever other floors hold.
    if (ctx.localDeskOccupied(deskId)) return `That ${seat.beanbag ? 'bean bag' : 'desk'} is taken`;
    if (ctx.plain && worktree) return `${PLAIN_FLOOR}, so workers can't have worktrees`;
    if (repos.length && (kind !== 'agent' || !worktree)) return 'Only a worker in its own worktree can work in other repositories too';
    if (repos.length > MAX_REPOS) return `A worker can take on at most ${MAX_REPOS} other repositories`;
    const fresh = !ctx.plain && ctx.freshBase();
    let start: WorktreeStart = fresh ? 'main' : 'checkout';
    if (from !== undefined && (lead === undefined || !worktree)) return 'Only a subagent in its own worktree starts from a branch its lead picks';
    if (branch !== undefined && (lead === undefined || !worktree || repos.length)) return 'A named branch requires a subagent with one fresh worktree';
    if (lead !== undefined) {
      const boss = ctx.get(lead) ?? ctx.buildingIdentity(lead);
      if (!boss) return 'Its lead has left';
      if (boss.lead) return "A subagent can't hire subagents of its own";
      if (kind !== 'agent') return 'A subagent is an agent at a desk or a bean bag';
      if (worktree) {
        const at = ctx.leadStart(boss, from);
        if (typeof at === 'string') return at;
        start = at;
      }
    }
    const full = ctx.capacity?.full();
    if (full) return full;
    const sameFloorNames = [...ctx.workers.values()].map((w) => w.info.name).concat([...(ctx.holds()?.names() ?? [])]);
    const name = pickUniqueWorkerName(NAMES, sameFloorNames, ctx.holds()?.liveNamesElsewhere?.() ?? [], ctx.holds()?.allNamesElsewhere?.() ?? []);
    const id = randomBytes(6).toString('hex');
    let wt: WorkerInfo['worktree'];
    let others: WorkerRepo[] | undefined;
    let primaryOwnership: ReturnType<Worktrees['ownership']> | undefined;
    if (!worktree && fresh && kind === 'agent' && lead === undefined && !ssh) ctx.freshenCheckout(name);
    if (worktree) {
      const slug = `${name.toLowerCase()}-${id.slice(0, 4)}`;
      const made = repos.length ? ctx.makeWorkspace(slug, repos, start) : ctx.trees.createOwned(slug, undefined, ctx.dir, start, branch);
      if (typeof made === 'string') return made;
      if ('repos' in made) {
        ({ worktree: wt, repos: others } = made);
        for (const note of made.notes) ctx.events.toast(`🌿 ${name}'s worktree of ${note}`, 'info', undefined, [{ id, repos: others }]);
      } else {
        const { note, ownership, ...ref } = made;
        wt = ref;
        primaryOwnership = ownership;
        if (note) ctx.events.toast(`🌿 ${name}'s worktree ${note}`, 'info');
      }
    }
    const team = lead !== undefined ? formTeam(lead) : undefined;
    const text = kind === 'agent' && images?.length ? withImages(prompt ?? '', ctx.drops.adopt(id, images)) : prompt?.trim();
    // What the card shows when the prompt was pictures alone.
    const shown = prompt?.trim() || (text ? 'See the attached images' : undefined);
    const info: WorkerInfo = {
      id,
      kind,
      model,
      effort,
      deskId,
      name: kind === 'shell' ? `${name} 🐚` : name,
      color: kind === 'shell' ? '#8d99ae' : COLORS[Math.floor(Math.random() * COLORS.length)],
      status: 'starting',
      acked: true,
      createdBy: by,
      createdAt: Date.now(),
      prompt: kind === 'shell' ? undefined : shown,
      worktree: wt,
      repos: others,
      ...(ssh ? { ssh } : {}),
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      open: false,
      activity: shown && kind !== 'shell' ? truncate(shown, 80) : prompt ? truncate(prompt, 80) : undefined,
      ...(lead !== undefined ? { lead } : {}),
      ...(team ? { team: memberBadge(team) } : {}),
    };
    const w = newWorker(info);
    ctx.notePrompt(w, shown ?? '');
    if (info.worktree) {
      w.worktreeOwnership =
        primaryOwnership && !others?.length ? { [ctx.dir]: primaryOwnership } : Object.fromEntries(ctx.treesOf(info).map((t) => [t.dir, t.dir === ctx.dir && primaryOwnership ? primaryOwnership : t.trees.ownership(t.ref.branch)]));
    }
    if (wt) w.setupPlan = ctx.planSetup(id, wt, others);
    ctx.workers.set(id, w);
    ctx.launch(w, briefed(w, kind === 'shell' ? undefined : text || undefined), undefined);
    ctx.persist();
    return info;
  }

  /** The team `leadId` leads, which it starts wearing the markings of with its first hire. */
  function formTeam(leadId: string): TeamBadge | undefined {
    const lead = ctx.workers.get(leadId);
    if (!lead) {
      const agent = ctx.buildingIdentity(leadId);
      if (!agent) return undefined;
      // A building agent sits on no floor: its team here wears what its subagents here already wear, else a look new to this floor.
      const worn = [...ctx.workers.values()].find((w) => w.info.lead === leadId && w.info.team?.id === leadId)?.info.team;
      return worn ? { ...worn, role: 'lead' } : leadBadge(agent, ctx.list());
    }
    const badge = leadBadge(
      lead.info,
      [...ctx.workers.values()].map((w) => w.info),
    );
    if (lead.info.team !== badge) {
      lead.info.team = badge;
      ctx.emitUpdate(lead);
    }
    return badge;
  }

  /**
   * A first prompt with what the agent is told ahead of it, for a session starting from nothing: a
   * subagent who hired it and how to report back. What shows on
   * its card is the prompt alone.
   */
  function briefed(w: Worker, prompt: string | undefined): string | undefined {
    if (!prompt) return prompt;
    const lead = w.info.lead ? (ctx.get(w.info.lead) ?? ctx.buildingIdentity(w.info.lead)) : undefined;
    if (!lead) return prompt;
    const wt = w.info.worktree;
    const where = wt
      ? `Your session starts in your own git worktree, ${path.join(ctx.dir, wt.path)}, on the branch ${wt.branch} made for this task from ${wt.from ?? wt.base.slice(0, 7)}.`
      : ctx.plain
        ? "Your session starts in the floor's folder, which isn't a git checkout and which other people and workers use too: don't undo or overwrite anyone else's files."
        : "Your session starts in the project's main checkout, which other people and workers use too: don't switch branches, stash, reset or commit in it unless your task says to.";
    const template = ctx.prompts?.text('subagent.brief') ?? PROMPTS['subagent.brief'].text;
    const brief = officePrompt(ctx.prompts, 'subagent.brief', { name: w.info.name, lead: lead.name, where, ...forgeVars(ctx.forge), ...workerMessageVars(prompt) });
    const taskBrief = placeholders(template).includes('text') ? brief : `${brief}\n\n${prompt}`;
    const context = ctx.subagentContext(w.info);
    return context ? `${taskBrief}\n\n${context}` : taskBrief;
  }

  /**
   * Starts an agent that has no desk, under a fixed id (the Orchestrator, in its own manager). Its first
   * prompt is typed in once its droid is ready.
   */
  function spawnDeskless(id: string, name: string, color: string, by: string, prompt: string, model?: string, effort?: AgentEffort, images?: readonly string[]): WorkerInfo | string {
    if (ctx.closing()) return 'The office is closing';
    if (ctx.workers.has(id)) return 'Already started';
    const modelError = validateWorkerModel('agent', model) ?? validateWorkerEffort('agent', effort) ?? ctx.modelGate(model);
    if (modelError) return modelError;
    const typed = prompt.replace(/\r\n?/g, '\n').trim();
    const text = images?.length ? withImages(typed, ctx.drops.adopt(id, images)) : typed;
    if (!text) return 'Empty prompt';
    const shown = withoutReminders(typed) || 'See the attached images';
    const info: WorkerInfo = {
      id,
      kind: 'agent',
      model,
      effort,
      deskId: '',
      name,
      color,
      status: 'starting',
      acked: true,
      createdBy: by,
      createdAt: Date.now(),
      prompt: shown,
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      open: false,
      activity: truncate(shown, 80),
    };
    const w = newWorker(info);
    ctx.notePrompt(w, shown);
    ctx.workers.set(id, w);
    ctx.launch(w, text, undefined);
    ctx.persist();
    return info;
  }

  return { spawn, briefed, spawnDeskless };
}
