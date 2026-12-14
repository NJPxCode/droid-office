import path from 'node:path';
import { z } from 'zod';
import { floorNamed } from '../../remote-office.js';
import type { TeamMember, TeamReply, WorkerReview } from '../../team.js';
import { officeAccess, officeError, officeResult, ownFloor, type OfficeMcpDeps, type OfficeMcpServer } from '../index.js';
import { floorArg } from '../team-events.js';
import { memberText } from './presentation.js';
import { attachImagesSchema, changesState, reply, teamCommands, text, worker } from './shared.js';

/** `main` and `origin/main` are one base: hiring fetches origin and resolves both to the branch `main`. */
const sameBase = (a: string, b: string) => a.replace(/^origin\//, '') === b.replace(/^origin\//, '');

function integrationReply(result: TeamReply) {
  if (result.status < 400 || !result.body.status) return reply(result, (body) => String(body.summary));
  const body = result.body;
  const hint = (body.remaining as string[] | undefined)?.join('\n') ?? String(body.summary);
  const code = (body.conflicts as unknown[] | undefined)?.length ? 'merge_conflict' : body.status === 'blocked' ? 'integration_blocked' : 'integration_failed';
  return { ...officeResult(`${body.summary}\n${hint}`, { ...body, code, hint }), isError: true };
}

export function registerIntegration(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const { command } = teamCommands(deps);
  server.tool(
    {
      name: 'team_merge',
      description:
        'Integrate a reviewed subagent’s committed branch into your branch or a local target (building agents pass target; uncommitted files are excluded). Returns a landed summary, or structured conflict hunks with the Git state left open for resolution. Land foundational branches first, and merge only after team_review approve.',
      inputSchema: z.strictObject({
        worker,
        floor: floorArg,
        target: z.string().trim().min(1).max(200).optional().describe('Local target branch (required for building agents; a floor lead omits it to integrate into its current branch).'),
        mode: z.enum(['merge', 'cherry-pick']).optional().describe('Default merge; cherry-pick replays non-merge commits.'),
        commits: z.array(z.string().trim().min(1).max(200)).min(1).max(1000).optional().describe('Cherry-pick commits in order.'),
      }),
      annotations: changesState,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      return integrationReply(await command(caller, { action: 'merge', ...args }));
    },
  );
  server.tool(
    {
      name: 'team_pr',
      description: 'Open a GitHub PR or GitLab MR from a subagent’s pushed branch (call only when owner-authorized; does not push or merge).',
      inputSchema: z.strictObject({
        worker,
        floor: floorArg,
        title: z.string().trim().min(1).max(200),
        body: z.string().max(20_000).optional().describe('PR description and checks.'),
        base: z.string().trim().min(1).max(200).optional().describe('Forge base branch (omit for recorded/floor branch).'),
      }),
      annotations: { ...changesState, openWorldHint: true },
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      return integrationReply(await command(caller, { action: 'pr', ...args }));
    },
  );
}

export function registerHire(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const { command, replyFor } = teamCommands(deps);
  server.tool(
    {
      name: 'team_hire',
      description:
        'Hire a fresh subagent in its own terminal (and isolated Git worktree on Git floors). Pass top-level title + brief, or structured task for baseBranch, branch, prNumber, or acceptanceCriteria (building agents set floor or task.repo).',
      inputSchema: z.strictObject({
        title: z.string().trim().min(1).max(80).optional().describe('Short task title (use with top-level brief; omit when passing task).'),
        brief: text.optional().describe('Ticket: goal, context, exact owned files, checks, and delivery (omit when passing task).'),
        floor: z.string().trim().min(1).max(4096).optional().describe('Building agents only (floor workers omit): floor id, name, or path.'),
        task: z
          .strictObject({
            title: z.string().trim().min(1).max(80),
            brief: text,
            repo: z.string().trim().min(1).max(4096).optional().describe('Optional floor checkout path (never "."), or floor id/name/path for building agents; omit to use your floor or top-level floor.'),
            baseBranch: z.string().trim().min(1).max(4096).optional().describe('The same setting as from: ref, your subagent as worker:<name/id>, or its absolute worktree path; committed state only. Omit for lead HEAD/floor base.'),
            branch: z.string().trim().min(1).max(200).optional().describe('New local branch name.'),
            prNumber: z.number().int().positive().optional(),
            acceptanceCriteria: z.array(z.string().trim().min(1).max(2000)).max(30).optional(),
          })
          .optional()
          .describe('Structured ticket with optional branch/PR/criteria metadata (overrides top-level title/brief; repo is optional and works on non-git floors too).'),
        model: z.string().trim().min(1).optional().describe('Exact model id from team_models.'),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Effort from team_models.'),
        from: z
          .string()
          .trim()
          .min(1)
          .max(4096)
          .optional()
          .describe('The same setting as task.baseBranch: ref, your subagent as worker:<name/id>, or its absolute worktree path. Pins committed HEAD without moving the source; requires a worktree. Omit for lead HEAD/floor base.'),
        images: attachImagesSchema,
        worktree: z.boolean().optional().describe('Structured task defaults true on Git floors (false on non-Git floors); otherwise follows owner settings. True: isolated worktree; false: shared checkout (omit baseBranch/branch/from).'),
      }),
      annotations: changesState,
    },
    officeAccess.mayHire,
    async ({ brief, task, ...args }, caller) => {
      const title = task?.title ?? args.title;
      const ticket = task?.brief ?? brief;
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if (caller.building && !args.floor && !task?.repo) {
        return officeError('A building agent names the floor to hire on: pass floor with the open floor’s id, name or path from office_floors, or set task.repo.');
      }
      if (!title || !ticket) return officeError('team_hire needs title and brief, either at the top level or in task.');
      if (task && args.from && task.baseBranch && !sameBase(args.from, task.baseBranch)) {
        return officeError(`from (${args.from}) and task.baseBranch (${task.baseBranch}) name different bases. They set the same thing, so give only one.`);
      }
      if (task && args.worktree === false && (task.baseBranch || task.branch))
        return officeError('A structured task with baseBranch or branch requires a fresh worktree: leave worktree out, or omit baseBranch and branch for read-only work in the checkout.');
      if (task?.repo !== undefined && !caller.building && path.resolve(task.repo) !== path.resolve(ownFloor(caller).dir)) return officeError('task.repo must name your floor repository.');
      const pickedFloor = task && caller.building && deps.remote ? floorNamed(deps.remote.floors(), task.repo ?? args.floor!) : undefined;
      const repoLabel = task ? (typeof pickedFloor === 'object' ? pickedFloor.dir : (task.repo ?? (caller.building ? args.floor : ownFloor(caller).dir))) : undefined;
      const prompt = task
        ? `${ticket}${repoLabel ? `\n\nRepository: ${repoLabel}` : ''}${task.baseBranch ? `\nBase branch: ${task.baseBranch}` : ''}${task.branch ? `\nTask branch: ${task.branch}` : ''}${task.prNumber ? `\nPull request: #${task.prNumber}` : ''}${task.acceptanceCriteria?.length ? `\nAcceptance criteria:\n${task.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}` : ''}`
        : ticket;
      if (prompt.length > 20_000) return officeError('The complete structured task ticket must fit in 20,000 characters.');
      return replyFor(
        caller,
        await command(caller, {
          action: 'hire',
          ...args,
          title,
          task: prompt,
          ...(task ? { structured: true, ...(task.repo ? { repo: task.repo } : {}), from: task.baseBranch ?? args.from, branch: task.branch } : {}),
          worktree: args.worktree,
        }),
        (body) => `Hired ${memberText(body.worker as TeamMember)}\nReview its report and commits before integration. Call team_dismiss as soon as this subagent's work is merged, delivered, or no longer needed.`,
      );
    },
  );
}

export function registerReview(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const { command, replyFor } = teamCommands(deps);
  server.tool(
    {
      name: 'team_review',
      description:
        'Record approve, request_changes or comment on a subagent’s latest report after checking worker_diff (also works after the subagent was dismissed). request_changes notifies an active subagent by default to fix and re-report; approve/comment do not wake it by default. Approval is the lead’s workflow gate, not a server-enforced merge lock. Re-review changed work.',
      inputSchema: z.strictObject({
        worker,
        verdict: z.enum(['approve', 'request_changes', 'comment']).describe('approve: verified ready; request_changes: fixes needed; comment: notes.'),
        notes: text.describe('Review findings, verified checks, or rationale.'),
        notify: z.boolean().optional().describe('Notify subagent (default true on request_changes).'),
        floor: floorArg,
      }),
      annotations: changesState,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      return replyFor(caller, await command(caller, { action: 'review', ...args }), (body) => {
        const member = body.worker as TeamMember;
        const review = body.review as WorkerReview;
        const delivery = body.notified ? ` Sent findings to ${member.name} to address.` : typeof body.notifyNote === 'string' ? ` Not sent to ${member.name} (${body.notifyNote}).` : '';
        return `Recorded ${review.verdict} review on ${member.name}'s report.${delivery}`;
      });
    },
  );
}
