import { existsSync } from 'node:fs';
import path from 'node:path';
import type { GhPull, WorkerInfo } from '../../shared/protocol.js';
import type { Worktrees, WorktreeStart } from '../worktrees.js';
import { isBusy } from '../../shared/status.js';
import type { Worker } from './state.js';
import type { WorkerEvents } from './contracts.js';
type FloorCheckoutDependencies = {
  readonly buildingIdentity: (id: string) => WorkerInfo | undefined;
  readonly dir: string;
  readonly events: WorkerEvents;
  readonly freshMain: () => boolean | undefined;
  readonly get: (id: string) => WorkerInfo | undefined;
  readonly pullList: () => GhPull[] | undefined;
  readonly trees: Worktrees;
  readonly workers: Map<string, Worker>;
};
export function createFloorCheckout(ctx: FloorCheckoutDependencies) {
  let selectingBranch = false;
  let settling = false;
  function fetchBase(checkout = false): Promise<void> | undefined {
    const fresh = freshBase();
    return checkout && !fresh ? undefined : ctx.trees.fetch(fresh ? 'main' : 'checkout');
  }
  function freshBase(): boolean {
    return !!ctx.trees.selectedBranch() || (ctx.freshMain() ?? false);
  }
  function branchState() {
    return { branches: ctx.trees.branches(), defaultBranch: ctx.trees.defaultBranch(), selectedBranch: ctx.trees.selectedBranch() };
  }
  async function selectBranch(branch: string | null): Promise<string | undefined> {
    if (selectingBranch) return 'A floor branch switch is already in progress';
    if (branch !== null && (!ctx.trees.validBranch(branch) || !ctx.trees.branches().includes(branch))) return 'Choose an existing local or origin branch';
    const target = branch ?? ctx.trees.defaultBranch();
    if (!target) return 'This floor has no default branch';
    selectingBranch = true;
    try {
      await ctx.trees.fetchRef(`origin/${target}`);
      const r = freshenWith(false, target);
      if (r.kept && r.branch !== target) return `Couldn't switch the floor to ${target}: ${r.kept}`;
      void (ctx.trees.saveBranch(branch), ctx.events.checkout?.(r.branch ?? target));
      return ctx.events.toast(`🌿 Floor branch set to ${target}${branch === null ? ' (repository default)' : ''}${r.kept ? `: ${r.kept}` : ''}`, 'info'), undefined;
    } catch (err) {
      return `Couldn't switch the floor branch: ${(err as Error).message}`;
    } finally {
      selectingBranch = false;
    }
  }
  function fetchStart(lead: string, from?: string): Promise<void> | undefined {
    const boss = ctx.get(lead) ?? ctx.buildingIdentity(lead);
    if (!boss) return undefined;
    const cwd = boss.worktree ? path.join(ctx.dir, boss.worktree.path) : ctx.dir;
    const where = existsSync(cwd) ? cwd : ctx.dir;
    if (from !== undefined) return ctx.trees.fetchRef(from, where);
    const branch = ctx.trees.resolve('HEAD', where)?.branch;
    return branch ? ctx.trees.refresh(branch) : undefined;
  }
  function leadStart(lead: WorkerInfo, from: string | undefined): WorktreeStart | string {
    const cwd = lead.worktree ? path.join(ctx.dir, lead.worktree.path) : ctx.dir;
    const at = ctx.trees.resolve(from ?? 'HEAD', existsSync(cwd) ? cwd : ctx.dir);
    return at ? (from === undefined ? ctx.trees.caughtUp(at) : at) : from === undefined ? `${lead.name}'s checkout has no commit to start from` : `There's no branch, tag or commit called ${from} here`;
  }
  function freshenCheckout(name: string) {
    const r = freshenWith(ctx.trees.delivered(ctx.pullList() ?? []));
    if (r.switchedFrom) void (ctx.events.checkout?.(r.branch ?? r.main ?? ''), ctx.events.toast(`🌿 Switched the checkout from ${r.switchedFrom} to ${r.main} for ${name}`, 'info'));
    if (r.kept) ctx.events.toast(`🌿 ${name} starts on ${r.branch ?? 'the checkout'} as it is, not the latest ${r.main}: ${r.kept}`, 'info');
  }
  function freshenWith(delivered: boolean, target?: string) {
    const there = [...ctx.workers.values()].filter((w) => w.pty && !w.info.worktree && !w.info.ssh);
    const active = there.filter((w) => isBusy(w.info.status)).map((w) => w.info.name);
    const resting = delivered ? [] : there.filter((w) => !isBusy(w.info.status)).map((w) => w.info.name);
    return ctx.trees.freshen(active, resting, target);
  }
  async function settleCheckout(): Promise<void> {
    if (settling || selectingBranch || !freshBase()) return;
    const landed = () => ctx.trees.delivered(ctx.pullList() ?? []);
    if (!landed()) return;
    settling = true;
    try {
      await ctx.trees.fetch('main');
      if (selectingBranch) return;
      if (!landed()) return;
      const r = freshenWith(true);
      if (!r.switchedFrom) return;
      void (ctx.events.checkout?.(r.branch ?? r.main ?? ''), ctx.events.toast(`🌿 Switched the checkout from ${r.switchedFrom} to ${r.main}: its pull request merged`, 'info'));
    } finally {
      settling = false;
    }
  }
  return {
    fetchBase,
    freshBase,
    branchState,
    selectBranch,
    fetchStart,
    leadStart,
    freshenCheckout,
    settleCheckout,
    get selectingBranch() {
      return selectingBranch;
    },
  };
}
