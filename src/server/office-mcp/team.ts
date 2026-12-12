import { z } from 'zod';
import { MESSAGE_DELIVERY, MESSAGE_REPLY } from '../../shared/prompts.js';
import { teamBoardText, type TeamBoardMember, type TeamMember } from '../team.js';
import { cardFolder, ensureCardFolder } from '../whiteboard/card-files.js';
import { floorDeepLink, mcpDeepLinkBase, workerDeepLink } from './deep-links.js';
import { officeAccess, officeError, officeResult, ownFloor, type OfficeMcpCaller, type OfficeMcpDeps, type OfficeMcpServer } from './index.js';
import { hasOwnerAccess } from './owner.js';
import { floorArg } from './team-events.js';
import { registerHire, registerIntegration, registerReview } from './team/actions.js';
import { registerAlias, registerInspection, registerStatus } from './team/inspection.js';
import { registerModelsList, registerTeamModels } from './team/models.js';
import { registerReporting } from './team/reporting.js';
import { attachImagesSchema, changesState, readOnly, reply, teamCommands, text, worker } from './team/shared.js';

export const ACTIVE_LEAD_GUIDE = `Subagents are real workers with their own terminals and (by default) git worktrees reporting to you, their lead.
Have task-authored prerequisites committed BEFORE hiring (worktrees see committed state only; leave unrelated changes untouched). Hire one fresh subagent per task, only as many as independent scopes need. Independent scopes touch separate files: assign single-writer edit ownership in each brief, plus goal, dependency context, boundaries, checks and delivery; sibling files can be referenced as read-only context. Subagents share areas/findings via team_board and team_note. Continue a subagent's committed work via from / task.baseBranch set to worker:<name/id> or its absolute worktree path; floor leads omit from for their own current HEAD.
Hiring and waiting is not enough: run the team as its connective tissue. On wakes/check-ins read team_status and questions_list, inspect relevant worker_diff/worker_log and full reports with team_report_get. Steer drift and relay contract changes via team_message (images attaches uploaded image ids; workers/all: true broadcasts; inspect per-recipient errors). ${MESSAGE_DELIVERY.join(' ')} ${MESSAGE_REPLY} Answer technical questions within the owner's intent; escalate unclear decisions and leave workers at permission prompts untouched for the owner. Record team_review approve before merging (a lead workflow gate, not a server-enforced lock; request_changes routes fixes back). Integrate via team_merge (building agents name target), land foundations first, then have dependent siblings rebase/align and re-verify. Resolve returned conflict hunks in the reported worktree, run combined target checks after review and integration, and dismiss finished subagents with team_dismiss. team_pr requires authorization and a pushed branch. With Wake the lead on, end your turn when nothing else remains; otherwise use team_wait. Subagents can attach produced screenshots/images (or Whiteboard card ids) on team_report so you receive downloadable image ids and Tailnet URLs.`;

export const MODEL_SELECTION_GUIDE = `Model selection: call team_models once per batch and pass an exact model id. Honor owner notes first. Droid Core fallback does not make an exhausted Standard model runnable; Extra Usage only applies when allowed with a positive balance. Use worker_model to switch models (team_message cannot run slash commands).`;

export const soloInstructions = [
  'Subagents are optional: handle focused tasks yourself. Before delegating independent scopes via team_hire, commit task-authored prerequisites first, call team_models once, and assign disjoint single-writer scopes; relay contract changes to working siblings, rebase dependent work onto landed foundations, and dismiss finished subagents.',
  MODEL_SELECTION_GUIDE,
].join('\n');

export const instructions = [ACTIVE_LEAD_GUIDE, MODEL_SELECTION_GUIDE].join('\n');

export const subagentInstructions = `You are a subagent reporting to your lead.
Read team_board before editing shared areas to inspect sibling tasks, status, branches, edit areas and notes, and post short findings or updated edit areas with team_note ([] clears areas; never replaces team_report). Incorporate mid-turn steering from your lead at your next step.
Finish by calling team_report with your results, verified checks, remaining work, links, optional structured result, and any contract or schema changes your lead must relay to siblings (pass question: true for a blocking question, or progress: true only when ending your turn while a background job you started will wake you on exit), then end your turn. Attach produced screenshots/images (or Whiteboard card ids) via images on team_report and lead_notify so your lead receives downloadable image ids and Tailnet URLs. When your lead is a Grok Bot (office_whoami shows leadPush: true), team_report pushes straight to its webhook on turn end and lead_notify sends immediate mid-turn updates, questions, blockers, or test pings without ending your turn.`;

/** A building agent: Mission Control, no floor or desk, its teams across every floor and the owner's access. */
function buildingWhoami(deps: OfficeMcpDeps, caller: OfficeMcpCaller) {
  const s = caller.settings;
  const floors = deps.remote?.floors() ?? [];
  const teams = floors.map((f) => ({ floor: f.id, name: f.def.name, subagents: f.workers.list().filter((w) => w.lead === caller.worker.id).length })).filter((t) => t.subagents);
  const subagents = teams.reduce((n, t) => n + t.subagents, 0);
  const owner = hasOwnerAccess(caller, deps.owner);
  const kind = caller.worker.remote ? 'external' : 'orchestrator';
  const grokBot = Boolean(caller.worker.remote && deps.remote?.store.isGrokBot(caller.worker.id));
  const linkBase = mcpDeepLinkBase(deps);
  const identity = {
    you: { id: caller.worker.id, name: caller.worker.name, role: subagents ? 'lead' : 'worker', building: kind },
    room: 'Mission Control',
    floor: null,
    deepLink: workerDeepLink(caller.worker.id, undefined, linkBase),
    ...(caller.cwd ? { cwd: caller.cwd, cardFolder: cardFolder(caller.cwd, caller.worker.id) } : {}),
    canHire: true,
    subagents,
    teams,
    worktree: s.worktree,
    wakeLead: (!caller.worker.remote && s.wakeLead) || grokBot,
    ...(grokBot ? { grokBot: true } : {}),
    canVisit: false,
    ownerAccess: owner,
  };
  return officeResult(
    [
      `${caller.worker.name} (${caller.worker.id}), ${kind === 'external' ? (grokBot ? 'a Grok Bot' : 'an external bot') : "the office's Orchestrator"} in Mission Control: no floor or desk.`,
      ...(caller.cwd ? [`Working folder: ${caller.cwd} (scratch space, not a checkout).`, `Card folder: ${ensureCardFolder(caller.cwd, caller.worker.id)} (write Whiteboard card files here; git ignores it).`] : []),
      `May hire: yes, on any open floor, with no team size limit. Subagents: ${subagents}${teams.length ? ` (${teams.map((t) => `${t.subagents} on ${t.name}`).join(', ')})` : ''}.`,
      caller.worker.remote
        ? grokBot
          ? 'Wake webhook: on (subagent reports, questions, terminal blockers and lead_notify push JSON to your webhook and remain in office_inbox until acknowledged).'
          : 'Wake notes: none; poll office_inbox or team_wait.'
        : `Wake notes: ${s.wakeLead ? 'on' : 'off'}.`,
      'May visit: no. Reach any worker with office_worker_prompt.',
      ...(owner ? ['Owner access: yes. Focused office_* tools act across the building as the owner does. Use team_* for your subagents.'] : []),
    ].join('\n'),
    identity,
  );
}

export function register(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const { command, replyFor } = teamCommands(deps);
  server.tool(
    {
      name: 'team_board',
      description: 'Subagents only: read sibling context (tasks, status, branches, edit areas, notes, report summaries) without reading terminals or consuming lead news.',
      inputSchema: z.strictObject({}),
      annotations: readOnly,
    },
    officeAccess.subagent,
    async (_args, caller) => reply(await ownFloor(caller).team.handle(caller.worker, { action: 'board' }), (body) => teamBoardText(body.members as TeamBoardMember[]) || 'No teammates yet.'),
  );
  server.tool(
    {
      name: 'team_note',
      description: 'Subagents only: post a short finding and optionally update edit areas ([] clears). Active siblings receive notes at tool steps when possible; others read team_board. Never replaces team_report.',
      inputSchema: z.strictObject({
        text: z.string().trim().min(1).max(1000).describe('Short finding (1–1000 chars).'),
        areas: z.array(z.string().trim().min(1).max(200)).max(20).optional().describe('Files or edit areas ([] clears).'),
      }),
      annotations: changesState,
    },
    officeAccess.subagent,
    async (args, caller) =>
      reply(await ownFloor(caller).team.handle(caller.worker, { action: 'note', ...args }), (body) => {
        if (body.blocked) return String(body.coach ?? 'Not shared: the noise gate read this as chatter.');
        if (body.traffic === 'record_silently') {
          return 'Posted on the team board without interrupting working siblings (the noise gate read it as a routine update). Continue your task; report results to your lead with team_report.';
        }
        return 'Shared with your siblings. Continue your task; report results to your lead with team_report.';
      }),
  );
  registerIntegration(server, deps);
  server.tool(
    {
      name: 'team_watch',
      description:
        'Follow or unfollow independent floor workers without re-hiring or interrupting them. Watched workers appear in team_status, team_wait and questions_list, and wake you on turn completion, terminal questions, stops, departures, and PR updates.',
      inputSchema: z.strictObject({
        worker: worker.optional(),
        workers: z.array(worker).min(1).max(100).optional(),
        all: z.literal(true).optional().describe('Watch (or unwatch) every independent worker on the floor.'),
        watch: z.boolean().default(true).describe('Default true to watch; false to stop watching.'),
        floor: floorArg,
      }),
      annotations: changesState,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if ([args.worker !== undefined, args.workers !== undefined, args.all === true].filter(Boolean).length !== 1) return officeError('Choose exactly one of worker, workers, or all: true.');
      return replyFor(caller, await command(caller, { action: 'watch', ...args }), (body) => {
        const results = (body.results as Array<Record<string, unknown>> | undefined) ?? [];
        if (!results.length) return String(body.note ?? (args.watch === false ? 'Stopped watching.' : 'No workers matched.'));
        const lines = results
          .map((r) => {
            const label = `${r.name ?? r.id}${r.floor ? ` (${r.floor})` : ''}`;
            if (r.error) return `${label}: ${r.error}`;
            if (r.note) return `${label}: ${r.note}`;
            const w = r.worker as TeamMember | undefined;
            return r.watching === false
              ? `${label}: stopped watching`
              : `${label}: watching${w ? ` (${w.status}${w.cwd ? `, ${w.cwd}` : ''}${w.branch ? ` on ${w.branch}` : ''}${w.pr ? `, PR ${w.pr.url}` : ''}${w.warnings?.length ? `; Warning: ${w.warnings.join('; ')}` : ''})` : ''}`;
          })
          .join('\n');
        return lines;
      });
    },
  );
  registerStatus(server, deps);
  server.tool(
    {
      name: 'team_message',
      description: [
        'Choose exactly one target: worker, workers, or all: true. Send course corrections, contract updates or rebase instructions (plus optional uploaded image ids in images).',
        ...MESSAGE_DELIVERY,
        MESSAGE_REPLY,
        'Inspect per-recipient errors and blocking warnings. Never message workers at permission prompts.',
      ].join(' '),
      inputSchema: z.strictObject({
        worker: worker.optional(),
        workers: z.array(worker).min(1).max(100).optional(),
        all: z.literal(true).optional(),
        text,
        images: attachImagesSchema,
        floor: floorArg,
        urgent: z.boolean().optional().describe('True: interrupt a running turn or blocking command via Escape and deliver immediately.'),
      }),
      annotations: changesState,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if ([args.worker !== undefined, args.workers !== undefined, args.all === true].filter(Boolean).length !== 1) return officeError('Choose exactly one of worker, workers, or all: true.');
      return replyFor(caller, await command(caller, { action: 'send', ...args }), (body) =>
        body.results
          ? (body.results as Record<string, unknown>[]).map((r) => `${r.name ?? r.id}${r.floor ? ` (${r.floor})` : ''}: ${r.error ?? r.delivery}${r.warning ? ` — Warning: ${r.warning}` : ''}`).join('\n')
          : `${(body.worker as TeamMember).name}: ${body.delivery}${body.warning ? `\nWarning: ${body.warning}` : ''}`,
      );
    },
  );
  server.tool(
    {
      name: 'worker_model',
      description:
        'Change Model: switch a subagent\'s model (building agents: also watched floor workers). Filter matches whole words/prefixes and prefix selects gateway ("Sol" = Factory, "droidproxy sol" = DroidProxy), or pass an exact team_models id. Running sessions switch live; asleep ones switch on next launch. Same allowlist and quota gates as team_hire.',
      inputSchema: z.strictObject({
        worker,
        model: z.string().trim().min(1).max(200).describe('Filter words or an exact team_models id/name.'),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe("Effort from team_models to pick with the model; omit to keep Droid's selection for it."),
        floor: floorArg,
      }),
      annotations: { ...changesState, title: 'Change Model' },
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      return replyFor(caller, await command(caller, { action: 'switch_model', ...args }), (body) => {
        const model = body.model as { id: string; name: string };
        const others = body.otherMatches as { id: string; name: string }[] | undefined;
        const name = (body.worker as TeamMember).name;
        return [
          body.applied === 'now'
            ? `${name} now runs ${model.name} (${model.id})${body.effort ? ` at ${body.effort} effort` : ''}.`
            : `${name} is asleep: it launches on ${model.name} (${model.id})${body.effort ? ` at ${body.effort} effort` : ''} when it next wakes.`,
          ...(others?.length ? [`Other matches: ${others.map((m) => `${m.name} (${m.id})`).join(', ')}. Pass one of those ids to pick it instead.`] : []),
        ].join('\n');
      });
    },
  );
  server.tool(
    {
      name: 'team_dismiss',
      description: 'Dismiss a subagent after review and integration (keeps worktree/branch by default; pruneWorktree: true removes clean worktree; keepBranch: false deletes merged branch). Keep workers alive while fixes or rebases remain.',
      inputSchema: z.strictObject({ worker, floor: floorArg, pruneWorktree: z.boolean().optional(), keepBranch: z.boolean().optional() }),
      annotations: { ...changesState, destructiveHint: true },
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if (args.keepBranch === false && !args.pruneWorktree) return officeError('keepBranch: false requires pruneWorktree: true.');
      return reply(await command(caller, { action: 'dismiss', ...args, pruneWorktree: args.pruneWorktree ?? false }), (body) => `Sent ${body.name} home.${body.note ? ` ${body.note}.` : ''}`);
    },
  );
  registerModelsList(server, deps);
  registerInspection(server, deps);
  server.tool(
    {
      name: 'office_whoami',
      description: 'Read your office identity, floor/room, permissions (hire, visit, owner), team count, worktree default, and wake setting. Skip when your role is already known.',
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    officeAccess.worker,
    async (_args, caller) => {
      if (caller.building) return buildingWhoami(deps, caller);
      const floor = ownFloor(caller);
      const { body } = await floor.team.handle(caller.worker, { action: 'whoami' });
      const visitRefusal = floor.visits.cannotVisit(caller.worker);
      const leadPush = Boolean(caller.worker.lead && deps.remote?.store.isGrokBot(caller.worker.lead));
      const linkBase = mcpDeepLinkBase(deps);
      // SSH workers' files are on another machine: they keep inline Whiteboard content.
      const folder = caller.cwd && !caller.worker.ssh ? ensureCardFolder(caller.cwd, caller.worker.id) : undefined;
      const identity = {
        ...body,
        floor: { id: floor.id, name: floor.name },
        deepLink: workerDeepLink(caller.worker.id, floor.id, linkBase),
        floorDeepLink: floorDeepLink(floor.id, linkBase),
        cwd: caller.cwd,
        ...(folder ? { cardFolder: folder } : {}),
        canVisit: !visitRefusal,
        ...(visitRefusal ? { visitRefusal } : {}),
        ...(leadPush ? { leadPush: true } : {}),
        ownerAccess: false,
      };
      const lead = caller.worker.lead ? (floor.workers.get(caller.worker.lead)?.name ?? deps.remote?.store.identity(caller.worker.lead)?.name ?? caller.worker.lead) : undefined;
      return officeResult(
        [
          `${caller.worker.name} (${caller.worker.id}), ${floor.name}, ${lead ? `subagent of ${lead}` : 'independent worker'}.`,
          `Working folder: ${caller.cwd}`,
          ...(folder ? [`Card folder: ${folder} (write Whiteboard card files here; git ignores it).`] : []),
          `May hire: ${body.canHire ? 'yes' : 'no'}. Subagents: ${body.subagents ?? 0}${typeof body.max === 'number' ? `/${body.max}` : ', no limit'}. Wake the lead: ${body.wakeLead ? 'on' : 'off'}.`,
          ...(leadPush ? [`Grok Bot push: on (team_report and lead_notify wake ${lead} immediately by webhook).`] : []),
          ...(typeof body.why === 'string' ? [body.why] : []),
          `May visit: ${visitRefusal ? `no. ${visitRefusal}` : 'yes'}.`,
        ].join('\n'),
        identity,
      );
    },
  );
  registerTeamModels(server, deps);
  registerHire(server, deps);
  registerAlias(server, deps);
  registerReview(server, deps);
  registerReporting(server, deps);
}
