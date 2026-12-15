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
      'May visit: no.',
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
      description: 'Read sibling tasks, status, edit areas, notes and report summaries without consuming lead news.',
      inputSchema: z.strictObject({}),
      annotations: readOnly,
    },
    officeAccess.subagent,
    async (_args, caller) => reply(await ownFloor(caller).team.handle(caller.worker, { action: 'board' }), (body) => teamBoardText(body.members as TeamBoardMember[]) || 'No teammates yet.'),
  );
  server.tool(
    {
      name: 'team_note',
      description: 'Share a finding with siblings on the team board. Active siblings can receive the note mid-turn.',
      inputSchema: z.strictObject({ text: z.string().trim().min(1).max(1000).describe('Finding to share.'), areas: z.array(z.string().trim().min(1).max(200)).max(20).optional().describe('Files or edit areas ([] clears).') }),
      annotations: changesState,
    },
    officeAccess.subagent,
    async (args, caller) =>
      reply(await ownFloor(caller).team.handle(caller.worker, { action: 'note', ...args }), (body) => {
        if (body.blocked) return String(body.coach ?? 'Not shared: the noise gate read this as chatter.');
        if (body.traffic === 'record_silently') return 'Posted on the team board without interrupting working siblings (the noise gate read it as a routine update).';
        return 'Shared with your siblings.';
      }),
  );
  registerIntegration(server, deps);
  server.tool(
    {
      name: 'team_watch',
      description: 'Follow or unfollow independent workers without interrupting them. Their events can notify you. Choose one target: worker, workers, or all.',
      inputSchema: z.strictObject({
        worker: worker.optional(),
        workers: z.array(worker).min(1).max(100).optional(),
        all: z.literal(true).optional().describe('Watch (or unwatch) every independent worker on the floor.'),
        watch: z.boolean().default(true).describe('False to stop watching.'),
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
      description: ['Send a message to one worker, a list, or all hired subagents. Choose exactly one target.', ...MESSAGE_DELIVERY, MESSAGE_REPLY, 'Delivery can differ by recipient. Permission prompts are for the owner.'].join(' '),
      inputSchema: z.strictObject({
        worker: worker.optional(),
        workers: z.array(worker).min(1).max(100).optional(),
        all: z.literal(true).optional(),
        text,
        images: attachImagesSchema,
        floor: floorArg,
        urgent: z.boolean().optional().describe('Attempt to interrupt a running turn or blocking command before delivery.'),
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
      description: 'Switch a subagent’s model, or a watched worker’s model for building agents. Applies live or at next launch. Sending /model as a message does not switch models.',
      inputSchema: z.strictObject({
        worker,
        model: z.string().trim().min(1).max(200).describe('Model id, display name, or word prefixes. Prefix matches prefer Factory models unless a gateway is named.'),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Reasoning effort supported by the chosen model.'),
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
      description: 'Send a subagent home. Its worktree and branch are kept by default.',
      inputSchema: z.strictObject({
        worker,
        floor: floorArg,
        pruneWorktree: z.boolean().optional().describe('Remove the clean worktree.'),
        keepBranch: z.boolean().optional().describe('False also deletes the merged branch; requires pruneWorktree.'),
      }),
      annotations: { ...changesState, destructiveHint: true },
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if (args.keepBranch === false && !args.pruneWorktree) return officeError('keepBranch: false requires pruneWorktree: true.');
      return reply(await command(caller, { action: 'dismiss', ...args, pruneWorktree: args.pruneWorktree ?? false }), (body) => `Sent ${body.name} home.${body.note ? ` ${body.note}.` : ''}`);
    },
  );
  void (registerModelsList(server, deps), registerInspection(server, deps));
  server.tool(
    {
      name: 'office_whoami',
      description: 'Read your Office identity, floor, working directory, permissions and team settings.',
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
          ...(leadPush ? [`Grok Bot lead: ${lead} (webhook enabled).`] : []),
          ...(typeof body.why === 'string' ? [body.why] : []),
          `May visit: ${visitRefusal ? `no. ${visitRefusal}` : 'yes'}.`,
        ].join('\n'),
        identity,
      );
    },
  );
  void (registerTeamModels(server, deps), registerHire(server, deps), registerAlias(server, deps), registerReview(server, deps), registerReporting(server, deps));
}
