import { rmSync } from 'node:fs';
import path from 'node:path';
import type { AgentEffort, WorkerAsk, WorkerInfo, WorkerStatus } from '../../shared/protocol.js';
import type { WorkerLimitPause } from '../../shared/limit-auto-continue.js';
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
type LifecycleDependencies = {
  readonly adopt: (
    w: Worker,
    adopted: Adopted,
    saved: {
      ptyId: string;
      status: WorkerStatus;
      acked: boolean;
      waitingSince?: number | undefined;
      ask?: WorkerAsk | undefined;
      launchPrompt?: { text: string; at: number } | undefined;
      outbox?: string[] | undefined;
      limitPause?: WorkerLimitPause | undefined;
      limitPauseHitAt?: number | undefined;
      limitPauseRestoreEffort?: AgentEffort | undefined;
    },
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
};
export function createLifecycle(ctx: LifecycleDependencies) {
  let spoolTimer: NodeJS.Timeout | undefined;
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
        if (adopted)
          if (ctx.workers.get(w.info.id) !== w || ctx.closing()) adopted.pty.kill();
          else {
            if (w.info.kind === 'agent' && !w.info.ssh) ensureCardFolder(ctx.cwd(w.info), w.info.id);
            void (ctx.adopt(w, adopted, saved), ctx.spool.replay(w), ctx.delivery.flushOutbox(w));
          }
        // A process that didn't make it: its spooled hooks are about a turn that's over.
        else rmSync(ctx.spool.file(w.info.id), { force: true });
      }),
    );
    void ((spoolTimer = setTimeout(() => ctx.replaySpools(), SPOOL_RECHECK_MS)), spoolTimer.unref());
    const shell = ctx.startOfficeShell();
    if (shell) await shell;
    ctx.host.killUnclaimed();
    for (const w of ctx.workers.values()) ctx.checkLost(w);
    void (wakeAll(), void ctx.syncBranches());
  }
  function resume(id: string, prompt?: string, images?: readonly string[]): string | undefined {
    if (ctx.buildingIdentity(id)) return prompt ? ctx.prompt(id, prompt) : 'A building agent is not started from a floor';
    const w = ctx.workers.get(id);
    if (!w) return 'No such worker';
    if (w.info.ssh && images?.length) return 'Pictures are not available to SSH workers yet';
    if (w.pty || w.sshPreparing || w.provisioning) return 'Worker is already running';
    const modelError = w.info.kind === 'agent' ? ctx.modelGate(w.info.activeModel ?? w.info.model) : undefined;
    if (modelError) return modelError;
    if (ctx.checkLost(w, true)) return lostMessage(w.info);
    void (delete w.info.limitPause, delete w.limitPauseHitAt, delete w.limitPauseRestoreEffort);
    void (clockWork(w.info, 'starting'), (w.info.status = 'starting'), (w.info.exitCode = undefined));
    const text = images?.length ? withImages(prompt ?? '', ctx.drops.adopt(id, images)) : prompt;
    const first = w.info.sessionId ? text : ctx.briefed(w, text);
    const shown = (prompt && withoutReminders(prompt)) || (text ? 'See the attached images' : undefined);
    if (shown) void ((w.info.activity = truncate(shown, 80)), ctx.notePrompt(w, shown));
    const carryOn = !text && w.interrupted && w.info.kind === 'agent' && !!w.info.sessionId;
    return (w.interrupted = false), ctx.launch(w, carryOn ? CARRY_ON_PROMPT : first, w.info.sessionId), undefined;
  }
  function halt(id: string): boolean {
    const w = ctx.workers.get(id);
    const proc = w?.pty;
    if (!w || (!proc && !w.provisioning)) return false;
    w.pty = undefined;
    if (w.provisioning) void ((w.provisioning = false), (w.provisionAttempt = (w.provisionAttempt ?? 0) + 1));
    w.launchPrompt = undefined;
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    void (w.inFlight.clear(), w.activeTool.clear(), (w.sentQueue = []), (w.queued = 0));
    try {
      proc?.kill();
    } catch {
      // already gone
    }
    return clockWork(w.info, 'exited'), (w.info.status = 'exited'), (w.info.acked = true), (w.currentTool = undefined), (w.completedTool = undefined), delete w.info.ask, ctx.emitUpdate(w), ctx.persist(), true;
  }
  function forget(id: string): boolean {
    const w = ctx.workers.get(id);
    if (!w) return false;
    void (ctx.workers.delete(id), ctx.subscribers.delete(id), ctx.viewers.delete(id));
    const proc = w.pty;
    void ((w.pty = undefined), (w.provisioning = false), (w.provisionAttempt = (w.provisionAttempt ?? 0) + 1));
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    void (w.inFlight.clear(), clearTimeout(w.outboxTimer));
    try {
      proc?.kill();
    } catch {
      // already gone
    }
    if (w.setupPlan) rmSync(w.setupPlan, { force: true });
    return w.term?.dispose(), ctx.scrollback.remove(id), ctx.drops.remove(id), rmSync(ctx.spool.file(id), { force: true }), ctx.events.remove(id, false, w.info.repos, w.info.kind), ctx.persist(), true;
  }
  function wakeAll() {
    for (const w of ctx.workers.values()) if (!w.pty && !w.sshPreparing && !w.provisioning && !w.info.remote && !ctx.asleep(w.info)) resume(w.info.id);
  }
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
  async function dismissTeam(id: string, pruneWorktree: boolean, keepBranch: boolean): Promise<{ note?: string; error?: string }> {
    const w = ctx.workers.get(id);
    if (!w) return { error: 'Worker is no longer on this floor' };
    if (!pruneWorktree) return kill(id, 'keep');
    if (!w.info.worktree) return { error: 'Refusing to prune the main checkout; this worker has no worktree' };
    const trees = ctx.treesOf(w.info);
    for (const t of trees) {
      const abs = t.ref.path && path.resolve(t.dir, t.ref.path);
      if (!abs || !ctx.trees.owns(abs)) return { error: 'Refusing to prune a worktree outside the owning office' };
      const state = await t.trees.inspect(t.ref);
      if (!state.exists || state.error || state.dirty) return { error: 'Refusing to prune an unavailable or dirty worktree; commit changes or keep it' };
    }
    if (ctx.workers.get(id) !== w) return { error: 'Worker changed during cleanup checks; read status before retrying' };
    // A busy worker is stopped first; removeClean re-checks after it stops, and git refuses to remove a worktree it changed meanwhile.
    await kill(id, 'keep');
    const results = [];
    for (const t of trees) results.push(await t.trees.removeClean(t.ref, keepBranch, ctx.dir, w.worktreeOwnership?.[t.dir]));
    const errors = results.flatMap((r) => (r.error ? [r.error] : []));
    return errors.length ? { error: `Worker dismissed, but worktree cleanup refused: ${errors.join('; ')}` } : { note: results.map((r) => r.note).join('; ') };
  }
  async function kill(id: string, cleanup?: WorktreeCleanup, landed?: string, landedRepos?: Record<string, string | undefined>, shot = false): Promise<{ note?: string; error?: string }> {
    const w = ctx.workers.get(id);
    if (!w) return {};
    void (ctx.workers.delete(id), ctx.subscribers.delete(id), ctx.viewers.delete(id));
    const proc = w.pty;
    void ((w.pty = undefined), (w.provisioning = false), (w.provisionAttempt = (w.provisionAttempt ?? 0) + 1));
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    void (w.inFlight.clear(), clearTimeout(w.outboxTimer));
    try {
      proc?.kill();
    } catch {
      // already gone
    }
    void (w.term?.dispose(), ctx.scrollback.remove(id), ctx.drops.remove(id));
    if (w.info.kind === 'agent')
      try {
        void (rmSync(path.join(ctx.dataDir, `system-${id}.md`), { force: true }), rmSync(ctx.spool.file(id), { force: true }));
        if (w.setupPlan) rmSync(w.setupPlan, { force: true });
        if (w.info.model !== undefined || w.info.effort !== undefined) rmSync(path.join(ctx.dataDir, `droid-${id}.json`), { force: true });
      } catch {
        // a leftover overlay is harmless: the next launch rewrites it
      }
    ctx.events.remove(id, shot, w.info.repos, w.info.kind);
    for (const sub of ctx.workers.values()) {
      if (sub.info.lead !== id) continue;
      void (delete sub.info.lead, ctx.emitUpdate(sub));
    }
    ctx.persist();
    if (!w.info.worktree) return {};
    if (shot) return ctx.dismissWorktrees(w);
    const name = w.info.name;
    if (w.info.repos?.length) return ctx.clearRepos(w.info, cleanup, landed, landedRepos);
    // sendHome follows the live branch itself. Only inspection and keep need it here.
    const wt = cleanup && cleanup !== 'keep' ? w.info.worktree : await ctx.current(w.info.worktree);
    if (!cleanup) {
      const work = describeWork(await ctx.trees.inspect(wt, landed));
      if (work) return { note: `Kept ${name}'s worktree and branch ${wt.branch} — it has ${work}` };
      cleanup = 'all';
    }
    if (cleanup === 'keep') return { note: `Kept ${name}'s worktree and branch ${wt.branch}` };
    const sent = await ctx.trees.sendHome(wt, cleanup);
    return sent.error ? { error: `Couldn't delete ${name}'s worktree: ${sent.error}` } : { note: `Deleted ${name}'s ${sent.note}` };
  }
  return { start, resume, halt, forget, wakeAll, shoot, dismissTeam, kill, stopRecoveryTimer: () => clearTimeout(spoolTimer) };
}
export function stopWorkerTerminals(workers: Iterable<Worker>, keep: boolean, saveScrollback: (w: Worker) => void) {
  for (const w of workers) {
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    void (w.inFlight.clear(), clearTimeout(w.outboxTimer));
    if (w.unsaved) saveScrollback(w);
    if (keep && w.pty?.id) continue;
    if (keep && midTurn(w)) w.interrupted = true;
    try {
      w.pty?.kill();
    } catch {
      // ignore
    }
  }
}
const SCREEN_INTERVAL_MS = 250;
const WATCH_MS = 10_000;
const SCREEN_CHECK_MS = 1000;
const SAVE_SCROLLBACK_MS = 15_000;
export function startWorkerTimers(workers: ReadonlyMap<string, Worker>, terminal: { flushScreens(): void; saveScrollback(w: Worker): void }, watchFolder: (w: Worker) => void, reconcile: () => void) {
  const screen = setInterval(terminal.flushScreens, SCREEN_INTERVAL_MS);
  const watch = setInterval(() => {
    for (const w of workers.values()) watchFolder(w);
  }, WATCH_MS);
  const status = setInterval(reconcile, SCREEN_CHECK_MS);
  const save = setInterval(() => {
    for (const w of workers.values()) if (w.unsaved) terminal.saveScrollback(w);
  }, SAVE_SCROLLBACK_MS);
  return () => void (clearInterval(screen), clearInterval(watch), clearInterval(status), clearInterval(save));
}
