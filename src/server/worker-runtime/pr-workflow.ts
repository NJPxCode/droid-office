import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { WorkerInfo } from '../../shared/protocol.js';
import { Worktrees } from '../worktrees.js';
import { checkoutDirty, choosePullBase, pushBranch } from '../open-pull.js';
import { normalizeRepo } from '../../shared/floors.js';
import { DESK_BY_ID } from '../../shared/layout.js';
import { isBusy } from '../../shared/status.js';
import type { PullHost, PullRef } from '../forge.js';
import { forgeWords, type Forge } from '../../shared/floors.js';
import type { Worker } from './state.js';
import { truncate } from './activity.js';
import type { OpenedPr } from './contracts.js';
import { runCommand } from './process.js';
const PR_TITLE_MAX = 72;
const PR_TASK_MAX = 2500;
const RELATED_START = '<!-- agent-office:related -->';
const RELATED_END = '<!-- /agent-office:related -->';
type PullRequestsDependencies = {
  readonly closing: () => boolean;
  readonly configuredBase: string | undefined;
  readonly dir: string;
  readonly emitUpdate: (w: Worker) => void;
  readonly forge: Forge;
  readonly persist: (onShutdown?: boolean) => void;
  readonly pulls: PullHost & { forge?: Forge };
  readonly syncBranch: (w: Worker) => Promise<void>;
  readonly trees: Worktrees;
  readonly workers: Map<string, Worker>;
};
export function createPullRequests(ctx: PullRequestsDependencies) {
  function recordPull(id: string, pr: PullRef) {
    const w = ctx.workers.get(id);
    if (!w || ctx.closing()) return;
    void ((w.info.pr = pr), ctx.emitUpdate(w), ctx.persist());
  }
  async function openPr(id: string, by: string): Promise<{ prs: OpenedPr[]; failed: string[] } | string> {
    const w = ctx.workers.get(id);
    if (!w) return 'No such worker';
    const { info } = w;
    const wt = info.worktree;
    const words = forgeWords(ctx.forge);
    if (info.ssh) return `${info.name} works on ${info.ssh.computerName}: ask it to commit and open the ${words.pr} there`;
    if (!wt) return `${info.name} works in the main checkout — only workers with their own worktree can open a ${words.pr}`;
    if (info.prOpening) return `${info.name}'s ${words.pull} is already being opened`;
    if (isBusy(info.status)) return `${info.name} is still ${info.status === 'needs_input' ? 'waiting on input' : info.status} — wait until it's done`;
    if (info.repos?.length) return openPrs(w, by);
    const cwd = path.join(ctx.dir, wt.path);
    if (!existsSync(cwd)) return `${info.name}'s worktree is gone (${wt.path})`;
    void ((info.prOpening = true), ctx.emitUpdate(w));
    try {
      await ctx.syncBranch(w);
      const branch = info.worktree?.branch ?? wt.branch;
      const commits = (await runCommand('git', ['log', '--reverse', '--format=%h %s', `${wt.base}..${branch}`], cwd)).split('\n').filter(Boolean);
      const dirty = await checkoutDirty(cwd);
      if (!commits.length) return dirty ? `${info.name} hasn't committed anything yet — ask it to commit first` : `${info.name} has no commits on ${branch} yet`;
      const open = await ctx.pulls.findOpenPull(branch, cwd);
      if (open) return (info.pr = open), ctx.persist(), { prs: [{ ...open, existed: true, dirty }], failed: [] };
      await pushBranch(cwd, branch, 90_000);
      const base = await choosePullBase(ctx.trees, branch, { from: wt.from, configured: ctx.trees.selectedBranch() ?? ctx.configuredBase, current: ctx.trees.currentBranch(), defaultBranch: ctx.trees.defaultBranch() });
      const { title, body } = draftPr(info, commits, by);
      const { number, url } = await ctx.pulls.createPull(cwd, branch, base, title, body);
      return (info.pr = { number, url }), ctx.persist(), { prs: [{ number, url, existed: false, dirty }], failed: [] };
    } catch (err) {
      return `Couldn't open a ${words.pr} for ${info.name}: ${(err as Error).message}`;
    } finally {
      info.prOpening = false;
      if (ctx.workers.get(id) === w) ctx.emitUpdate(w);
    }
  }
  async function openPrs(w: Worker, by: string): Promise<{ prs: OpenedPr[]; failed: string[] } | string> {
    const { info } = w;
    const wt = info.worktree!;
    const home = originRepo(ctx.dir);
    const parts = [
      { name: path.basename(wt.path), dir: ctx.dir, path: wt.path, branch: wt.branch, base: wt.base, from: wt.from, pr: info.pr, own: true, set: (pr: { number: number; url: string }) => (info.pr = pr) },
      ...info.repos!.map((r) => ({ ...r, own: false, set: (pr: { number: number; url: string }) => (r.pr = pr) })),
    ];
    const gone = parts.filter((p) => !existsSync(path.join(ctx.dir, p.path)));
    if (gone.length) return `${info.name}'s worktree${gone.length > 1 ? 's' : ''} of ${gone.map((p) => p.name).join(', ')} ${gone.length > 1 ? 'are' : 'is'} gone`;
    void ((info.prOpening = true), ctx.emitUpdate(w));
    const prs: (OpenedPr & { cwd: string })[] = [];
    const failed: string[] = [];
    const uncommitted: string[] = [];
    try {
      for (const p of parts) {
        const cwd = path.join(ctx.dir, p.path);
        try {
          const dirty = await checkoutDirty(cwd);
          const known = p.pr ?? (await ctx.pulls.findOpenPull(p.branch, cwd));
          if (known) {
            void (p.set(known), prs.push({ repo: p.name, ...known, existed: true, dirty, cwd }));
            continue;
          }
          const commits = (await runCommand('git', ['log', '--reverse', '--format=%h %s', `${p.base}..${p.branch}`], cwd)).split('\n').filter(Boolean);
          if (!commits.length) {
            if (dirty) uncommitted.push(p.name);
            continue;
          }
          await pushBranch(cwd, p.branch, 90_000);
          const repo = new Worktrees(p.dir);
          const base = await choosePullBase(repo, p.branch, { from: p.from, configured: repo.selectedBranch() ?? (p.own ? ctx.configuredBase : undefined), current: repo.currentBranch(), defaultBranch: repo.defaultBranch() });
          const { title, body } = draftPr(info, commits, by, p.own ? undefined : { home });
          const pr = await ctx.pulls.createPull(cwd, p.branch, base, title, body);
          void (p.set(pr), ctx.persist(), prs.push({ repo: p.name, ...pr, existed: false, dirty, cwd }));
        } catch (err) {
          failed.push(`Couldn't open a PR in ${p.name}: ${(err as Error).message}`);
        }
      }
      if (!prs.length) {
        if (failed.length) return failed.join('; ');
        return uncommitted.length ? `${info.name} hasn't committed anything yet in ${uncommitted.join(', ')} — ask it to commit first` : `${info.name} has no commits on ${wt.branch} yet in any of its repositories`;
      }
      if (prs.length > 1 && prs.some((p) => !p.existed))
        for (const p of prs)
          try {
            const ref = { number: p.number, url: p.url };
            const body = ctx.pulls.pullBody ? await ctx.pulls.pullBody(ref, p.cwd) : undefined;
            if (body === undefined || !ctx.pulls.setPullBody) {
              failed.push(`Couldn't list the other pull requests on ${p.repo} #${p.number}: this forge can't edit a pull request's description`);
              continue;
            }
            const next = withRelated(body, relatedBlock(prs, p.url, wt.branch));
            if (next !== body) await ctx.pulls.setPullBody(ref, p.cwd, next);
          } catch (err) {
            failed.push(`Couldn't list the other pull requests on ${p.repo} #${p.number}: ${(err as Error).message}`);
          }
      return ctx.persist(), { prs: prs.map(({ cwd: _cwd, ...p }) => p), failed };
    } finally {
      info.prOpening = false;
      if (ctx.workers.get(info.id) === w) ctx.emitUpdate(w);
    }
  }
  return { recordPull, openPr };
}
export function originRepo(dir: string): string | undefined {
  try {
    return normalizeRepo(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim());
  } catch {
    return undefined;
  }
}
function prRef(url: string): string {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return m ? `${m[1]}#${m[2]}` : url;
}
export function relatedBlock(prs: { repo?: string; url: string }[], self: string, branch: string): string {
  const lines = prs.map((p) => `- ${p.repo ? `**${p.repo}**: ` : ''}${prRef(p.url)}${p.url === self ? ' (this one)' : ''}`);
  return [RELATED_START, `**One change across ${prs.length} repositories**, each on \`${branch}\`: review and merge them together.`, '', ...lines, RELATED_END].join('\n');
}
export function withRelated(body: string, block: string): string {
  const at = body.indexOf(RELATED_START);
  const end = at < 0 ? -1 : body.indexOf(RELATED_END, at);
  return end >= 0 ? body.slice(0, at) + block + body.slice(end + RELATED_END.length) : body.trim() ? `${body.trimEnd()}\n\n${block}` : block;
}
function draftPr(info: WorkerInfo, commits: string[], by: string, other?: { home?: string }): { title: string; body: string } {
  const task = (info.prompt ?? '').replace(/\r\n?/g, '\n').trim();
  const firstLine =
    task
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  const issue = /\bissue #(\d+):\s*["“](.+?)["”]\.?\s*$/i.exec(firstLine);
  const title = truncate(issue?.[2] || firstLine.replace(/[.:;,]+$/, '') || commits[0]?.replace(/^\S+\s+/, '') || info.worktree?.branch || info.name, PR_TITLE_MAX);
  const closes = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[^\n]{0,40}?#(\d+)/i.exec(task)?.[1] ?? issue?.[1];
  const parts: string[] = [];
  if (task) parts.push(`## Task\n\n${task.length > PR_TASK_MAX ? `${task.slice(0, PR_TASK_MAX)}…` : task}`);
  parts.push(`## Commits\n\n${commits.map((c) => `- \`${c.slice(0, c.indexOf(' '))}\` ${c.slice(c.indexOf(' ') + 1)}`).join('\n')}`);
  if (closes && !other) parts.push(`Closes #${closes}`);
  else if (closes && other?.home) parts.push(`Part of ${other.home}#${closes}`);
  return parts.push(`_Opened from Droid Office by ${by} · ${info.name} at ${DESK_BY_ID.get(info.deskId)?.label ?? info.deskId}_`), { title, body: parts.join('\n\n') };
}
