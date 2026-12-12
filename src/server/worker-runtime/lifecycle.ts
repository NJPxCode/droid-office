import { rmSync } from 'node:fs';
import path from 'node:path';
import type { WorkerAsk, WorkerInfo, WorkerStatus } from '../../shared/protocol.js';
import { withImages } from '../../shared/drops.js';
import { type Worktrees, describeWork, type WorktreeCleanup, type WorktreeRef } from '../worktrees.js';
import { withoutReminders } from '../../shared/prompts.js';
import type { PtyHost, Adopted } from '../ptys.js';
import type { ScrollbackStore } from '../history.js';
import type { DropStore } from '../drops.js';
import { midTurn, type Worker } from './state.js';
import type { WorkerDelivery } from './delivery.js';
import { type WorkerHookSpool, SPOOL_RECHECK_MS } from './hook-transport.js';
import { truncate } from './activity.js';
import { ensureCardFolder } from '../whiteboard/card-files.js';

import { CARRY_ON_PROMPT, type WorkerEvents } from './contracts.js';
import { lostMessage, clockWork } from './clock-and-banners.js';

interface LifecycleDependencies {
  readonly adopt: (
    w: Worker,
    adopted: Adopted,
    saved: { ptyId: string; status: WorkerStatus; acked: boolean; waitingSince?: number | undefined; ask?: WorkerAsk | undefined; launchPrompt?: { text: string; at: number } | undefined; outbox?: string[] | undefined },
  ) => void;
  readonly asleep: (info: WorkerInfo) => boolean | undefined;
  readonly briefed: (w: Worker, prompt: string | undefined) => string | undefined;
  readonly buildingIdentity: (id: string) => WorkerInfo | undefined;
  readonly checkLost: (w: Worker, recheck?: boolean) => boolean;
  readonly clearRepos: (
    info: WorkerInfo,
    cleanup: WorktreeCleanup | undefined,
    landed?: string | undefined,
    landedRepos?: Record<string, string | undefined> | undefined,
  ) => Promise<{ note?: string | undefined; error?: string | undefined }>;
  readonly closing: () => boolean;
  readonly cwd: (info: WorkerInfo) => string;
  readonly current: (wt: { path: string; branch: string; base: string; from?: string | undefined; made?: string | undefined }) => Promise<{ path: string; branch: string; base: string; from?: string | undefined; made?: string | undefined }>;
  readonly dataDir: string;
  readonly delivery: WorkerDelivery;
  readonly dir: string;
  readonly dismissWorktrees: (w: Worker) => Promise<{ note?: string | undefined; error?: string | undefined }>;
  readonly drops: DropStore;
  readonly emitUpdate: (w: Worker) => void;
  readonly events: WorkerEvents;
  readonly host: PtyHost;
  readonly launch: (w: Worker, prompt: string | undefined, resumeSessionId: string | undefined) => void;
  readonly modelGate: (model: string | undefined) => string | undefined;
  readonly notePrompt: (w: Worker, prompt: string) => void;
  readonly startOfficeShell: () => Promise<void> | undefined;
  readonly persist: (onShutdown?: boolean) => void;
  readonly prompt: (id: string, text: string, images?: readonly string[] | undefined, queue?: boolean) => string | undefined;
  readonly replaySpools: () => void;
  readonly scrollback: ScrollbackStore;
  readonly spool: WorkerHookSpool;
  readonly subscribers: Map<string, Set<string>>;
  readonly syncBranches: () => Promise<void>;
  readonly trees: Worktrees;
  readonly treesOf: (info: WorkerInfo, landed?: string | undefined, landedRepos?: Record<string, string | undefined> | undefined) => { name: string; dir: string; trees: Worktrees; ref: WorktreeRef; landed?: string | undefined }[];
  readonly viewers: Map<string, Set<string>>;
  readonly workers: Map<string, Worker>;
}

export function createLifecycle(ctx: LifecycleDependencies) {
  let spoolTimer: NodeJS.Timeout | undefined;

  /**
   * Picks every worker whose terminal outlived the last office (a dev-server reload, an upgrade)
   * back up where it is, mid-turn or not. Whoever else was at a desk when the office stopped (a
   * restart, a crash) gets straight back to work, carrying on with whatever it was in the middle of.
   * Call once, before anyone can walk in.
   */
  async function start() {
    if (ctx.closing()) return;
    await ctx.host.connect();
    if (ctx.closing()) return;
    await Promise.all(
      [...ctx.workers.values()].map(async (w) => {
        if (w.info.remote) return;
        const saved = w.saved;
        w.saved = undefined;
        const adopted = saved && (await ctx.host.attach(saved.ptyId));
        if (adopted) {
          if (ctx.workers.get(w.info.id) !== w || ctx.closing()) adopted.pty.kill();
          else {
            if (w.info.kind === 'agent' && !w.info.ssh) ensureCardFolder(ctx.cwd(w.info), w.info.id);
            ctx.adopt(w, adopted, saved);
            // Its droid kept running while the office was down: what it said meanwhile, before any live hook.
            ctx.spool.replay(w);
            // Notices from the last office: typed in if it's at rest by now, else handed over by its hooks.
            ctx.delivery.flushOutbox(w);
          }
        }
        // A process that didn't make it: its spooled hooks are about a turn that's over.
        else rmSync(ctx.spool.file(w.info.id), { force: true });
      }),
    );
    // A hook that failed while this office was coming up (before its worker was picked back up) spooled meanwhile.
    spoolTimer = setTimeout(() => ctx.replaySpools(), SPOOL_RECHECK_MS);
    spoolTimer.unref();
    // Before unclaimed sessions are ended, so a shell the host kept is not taken for a leftover.
    const shell = ctx.startOfficeShell();
    if (shell) await shell;
    // Terminals nobody saved a claim on (their worker was sent home as the office went down).
    ctx.host.killUnclaimed();
    // Whoever's worktree was deleted while the office was down stays asleep, marked lost, rather than failing to start.
    for (const w of ctx.workers.values()) ctx.checkLost(w);
    wakeAll();
    // It may have switched branches while the office was down, its terminal still going.
    void ctx.syncBranches();
  }

  /**
   * Starts a worker that isn't running again, carrying on its session, with `prompt` as its next
   * message and any staged pictures listed after it.
   */
  function resume(id: string, prompt?: string, images?: readonly string[]): string | undefined {
    if (ctx.buildingIdentity(id)) return prompt ? ctx.prompt(id, prompt) : 'A building agent is not started from a floor';
    const w = ctx.workers.get(id);
    if (!w) return 'No such worker';
    if (w.info.ssh && images?.length) return 'Pictures are not available to SSH workers yet';
    if (w.pty || w.sshPreparing || w.provisioning) return 'Worker is already running';
    const modelError = w.info.kind === 'agent' ? ctx.modelGate(w.info.activeModel ?? w.info.model) : undefined;
    if (modelError) return modelError;
    if (ctx.checkLost(w, true)) return lostMessage(w.info);
    clockWork(w.info, 'starting');
    w.info.status = 'starting';
    w.info.exitCode = undefined;
    const text = images?.length ? withImages(prompt ?? '', ctx.drops.adopt(id, images)) : prompt;
    // A subagent with no session to carry on starts over, so it needs telling what it's for again.
    const first = w.info.sessionId ? text : ctx.briefed(w, text);
    const shown = (prompt && withoutReminders(prompt)) || (text ? 'See the attached images' : undefined);
    if (shown) {
      w.info.activity = truncate(shown, 80);
      ctx.notePrompt(w, shown);
    }
    // Cut off mid-turn by a restart: it gets on with it, as whoever was watching would have told it to.
    const carryOn = !text && w.interrupted && w.info.kind === 'agent' && !!w.info.sessionId;
    w.interrupted = false;
    ctx.launch(w, carryOn ? CARRY_ON_PROMPT : first, w.info.sessionId);
    return undefined;
  }

  /** Stops a worker's process (or cancels in-flight provisioning) and keeps it, conversation and all, to resume later. */
  function halt(id: string): boolean {
    const w = ctx.workers.get(id);
    const proc = w?.pty;
    if (!w || (!proc && !w.provisioning)) return false;
    w.pty = undefined;
    if (w.provisioning) {
      w.provisioning = false;
      w.provisionAttempt = (w.provisionAttempt ?? 0) + 1;
    }
    w.launchPrompt = undefined;
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    w.inFlight.clear();
    w.activeTool.clear();
    w.sentQueue = [];
    w.queued = 0;
    try {
      proc?.kill();
    } catch {
      // already gone
    }
    clockWork(w.info, 'exited');
    w.info.status = 'exited';
    w.info.acked = true;
    w.currentTool = undefined;
    w.completedTool = undefined;
    delete w.info.ask;
    ctx.emitUpdate(w);
    ctx.persist();
    return true;
  }

  /** Stops a worker and forgets it and its conversation, but not who it leads: a new conversation for the same agent. */
  function forget(id: string): boolean {
    const w = ctx.workers.get(id);
    if (!w) return false;
    ctx.workers.delete(id);
    ctx.subscribers.delete(id);
    ctx.viewers.delete(id);
    const proc = w.pty;
    w.pty = undefined;
    w.provisioning = false;
    w.provisionAttempt = (w.provisionAttempt ?? 0) + 1;
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    w.inFlight.clear();
    clearTimeout(w.outboxTimer);
    try {
      proc?.kill();
    } catch {
      // already gone
    }
    w.term?.dispose();
    ctx.scrollback.remove(id);
    ctx.drops.remove(id);
    rmSync(ctx.spool.file(id), { force: true });
    ctx.events.remove(id, false, w.info.repos, w.info.kind);
    ctx.persist();
    return true;
  }

  /** Starts every worker that isn't running: nobody should be found asleep at their desk. */
  function wakeAll() {
    for (const w of ctx.workers.values()) if (!w.pty && !w.sshPreparing && !w.provisioning && !w.info.remote && !ctx.asleep(w.info)) resume(w.info.id);
  }

  /** Normal hits only open terminals in the client. A fully charged shot dismisses immediately. */
  function shoot(id: string, superShot = false): string | undefined {
    const w = ctx.workers.get(id);
    if (!w) return 'No such worker';
    if (ctx.closing()) return 'The office is closing';
    if (!superShot) return undefined;
    void kill(id, undefined, undefined, undefined, true).then(
      ({ note, error }) => {
        if (note) ctx.events.toast(note, 'info', id, [w.info]);
        if (error) ctx.events.toast(error, 'warn', id, [w.info]);
      },
      (err: Error) => ctx.events.toast(`Couldn't dismiss ${w.info.name}: ${err.message}`, 'warn', id, [w.info]),
    );
    return undefined;
  }

  /** MCP's opt-in cleanup preflights before dismissing and never forces removal. */
  async function dismissTeam(id: string, pruneWorktree: boolean, keepBranch: boolean): Promise<{ note?: string; error?: string }> {
    const w = ctx.workers.get(id);
    if (!w) return { error: 'Worker is no longer on this floor' };
    if (!pruneWorktree) return kill(id, 'keep');
    if (!w.info.worktree) return { error: 'Refusing to prune the main checkout; this worker has no worktree' };
    if (w.info.status === 'working' || w.info.status === 'starting' || w.info.status === 'needs_input') return { error: 'Wait for the worker to finish before pruning its worktree' };
    const trees = ctx.treesOf(w.info);
    for (const t of trees) {
      const abs = t.ref.path && path.resolve(t.dir, t.ref.path);
      if (!abs || !ctx.trees.owns(abs)) return { error: 'Refusing to prune a worktree outside the owning office' };
      const state = await t.trees.inspect(t.ref);
      if (!state.exists || state.error || state.dirty) return { error: 'Refusing to prune an unavailable or dirty worktree; commit changes or keep it' };
    }
    if (ctx.workers.get(id) !== w || ['working', 'starting', 'needs_input'].includes(w.info.status)) return { error: 'Worker changed during cleanup checks; read status before retrying' };
    // Stop the PTY before removal. Keep the existing cleanup path from ever forcing deletion.
    await kill(id, 'keep');
    const results = [];
    for (const t of trees) results.push(await t.trees.removeClean(t.ref, keepBranch, ctx.dir, w.worktreeOwnership?.[t.dir]));
    const errors = results.flatMap((r) => (r.error ? [r.error] : []));
    return errors.length ? { error: `Worker dismissed, but worktree cleanup refused: ${errors.join('; ')}` } : { note: results.map((r) => r.note).join('; ') };
  }

  /**
   * Sends a worker home. For one with its own worktree, `cleanup` says what becomes of it; with no
   * choice given, the worktree and branch go only when they hold no work, where `landed` (its merged
   * pull request's head commit) is work delivered. Resolves once that's done, with a line for the team
   * about the worktree.
   */
  async function kill(id: string, cleanup?: WorktreeCleanup, landed?: string, landedRepos?: Record<string, string | undefined>, shot = false): Promise<{ note?: string; error?: string }> {
    const w = ctx.workers.get(id);
    if (!w) return {};
    ctx.workers.delete(id);
    ctx.subscribers.delete(id);
    ctx.viewers.delete(id);
    const proc = w.pty;
    w.pty = undefined; // so the exit handler knows this worker is gone and stays quiet
    w.provisioning = false;
    w.provisionAttempt = (w.provisionAttempt ?? 0) + 1;
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    w.inFlight.clear();
    clearTimeout(w.outboxTimer);
    try {
      proc?.kill();
    } catch {
      // already gone
    }
    w.term?.dispose();
    ctx.scrollback.remove(id);
    ctx.drops.remove(id);
    if (w.info.kind === 'agent') {
      try {
        rmSync(path.join(ctx.dataDir, `system-${id}.md`), { force: true });
        rmSync(ctx.spool.file(id), { force: true });
        if (w.info.model !== undefined || w.info.effort !== undefined) rmSync(path.join(ctx.dataDir, `droid-${id}.json`), { force: true });
      } catch {
        // a leftover overlay is harmless: the next launch rewrites it
      }
    }
    ctx.events.remove(id, shot, w.info.repos, w.info.kind);
    // Its subagents stay at their desks, working for nobody now.
    for (const sub of ctx.workers.values()) {
      if (sub.info.lead !== id) continue;
      delete sub.info.lead;
      ctx.emitUpdate(sub);
    }
    ctx.persist();
    if (!w.info.worktree) return {};
    if (shot) return ctx.dismissWorktrees(w);
    // On the branch its work is on, should it have switched since it last came to rest.
    const wt = await ctx.current(w.info.worktree);
    const name = w.info.name;
    if (w.info.repos?.length) return ctx.clearRepos(w.info, cleanup, landed, landedRepos);
    if (!cleanup) {
      const work = describeWork(await ctx.trees.inspect(wt, landed));
      if (work) return { note: `Kept ${name}'s worktree and branch ${wt.branch} — it has ${work}` };
      cleanup = 'all';
    }
    if (cleanup === 'keep') return { note: `Kept ${name}'s worktree and branch ${wt.branch}` };
    const sent = await ctx.trees.sendHome(wt, cleanup);
    if (sent.error) return { error: `Couldn't delete ${name}'s worktree: ${sent.error}` };
    return { note: `Deleted ${name}'s ${sent.note}` };
  }

  return { start, resume, halt, forget, wakeAll, shoot, dismissTeam, kill, stopRecoveryTimer: () => clearTimeout(spoolTimer) };
}

export function stopWorkerTerminals(workers: Iterable<Worker>, keep: boolean, saveScrollback: (w: Worker) => void) {
  for (const w of workers) {
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    w.inFlight.clear();
    clearTimeout(w.outboxTimer);
    // Before the process goes, so the next office shows what it was doing, not how it was stopped.
    if (w.unsaved) saveScrollback(w);
    if (keep && w.pty?.id) continue;
    // A restart only takes this one down because it runs in-process: the next office carries on its turn.
    if (keep && midTurn(w)) w.interrupted = true;
    try {
      w.pty?.kill();
    } catch {
      // ignore
    }
  }
}

const SCREEN_INTERVAL_MS = 250;
/** How often every worker's folder is checked for having been deleted. */
const WATCH_MS = 10_000;
/** How often each agent's screen is checked against its status (see reconcile). */
const SCREEN_CHECK_MS = 1000;
/** How often a terminal with new output is saved to disk, so even a crash loses at most this much. */
const SAVE_SCROLLBACK_MS = 15_000;

/** Start the floor's recurring worker maintenance in poll order. */
export function startWorkerTimers(workers: ReadonlyMap<string, Worker>, terminal: { flushScreens(): void; saveScrollback(w: Worker): void }, watchFolder: (w: Worker) => void, reconcile: () => void) {
  const screen = setInterval(terminal.flushScreens, SCREEN_INTERVAL_MS);
  const watch = setInterval(() => {
    for (const w of workers.values()) watchFolder(w);
  }, WATCH_MS);
  const status = setInterval(reconcile, SCREEN_CHECK_MS);
  const save = setInterval(() => {
    for (const w of workers.values()) if (w.unsaved) terminal.saveScrollback(w);
  }, SAVE_SCROLLBACK_MS);
  return () => {
    clearInterval(screen);
    clearInterval(watch);
    clearInterval(status);
    clearInterval(save);
  };
}
