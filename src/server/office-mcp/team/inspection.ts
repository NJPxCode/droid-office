import { z } from 'zod';
import { formatOtherFloorWorkers, type OtherFloorWorker } from '../../floor-watch.js';
import type { TeamEvent, TeamMember } from '../../team.js';
import { formatWorkerInspection, slimWorkerInspection, type WorkerInspection } from '../../worker-status.js';
import { mcpDeepLinkBase, workerDeepLink } from '../deep-links.js';
import { officeAccess, officeError, officeResult, ownFloor, type OfficeMcpCaller, type OfficeMcpDeps, type OfficeMcpServer } from '../index.js';
import {
  compactEvent,
  compactEventText,
  compactFloorWorker,
  compactFloorWorkersText,
  compactWorker,
  compactWorkerText,
  cursorOf,
  DEFAULT_STATUS_SECTIONS,
  DETAIL_LEVELS,
  EVENT_FILTERS,
  eventKinds,
  floorArg,
  parseCursor,
  resolveDetail,
  STATUS_INCLUDE_GROUPS,
  STATUS_SECTIONS,
  type CompactOptions,
  type DetailLevel,
  type StatusIncludeGroup,
  type StatusSection,
} from '../team-events.js';
import { eventText, memberText } from './presentation.js';
import { changesState, readOnly, reply, teamCommands, text, worker } from './shared.js';

async function status(
  deps: OfficeMcpDeps,
  caller: OfficeMcpCaller,
  args: {
    worker?: string;
    floor?: string;
    lines?: number;
    detail?: DetailLevel;
    include?: StatusIncludeGroup[];
    sections?: StatusSection[];
    verbose?: boolean;
    since?: string;
    kinds?: (typeof EVENT_FILTERS)[number][];
  },
) {
  const own = caller.floor?.id ?? '';
  const cursor = args.since === undefined ? undefined : parseCursor(args.since, caller.floor?.id);
  if (args.since !== undefined && !cursor) return officeError('since takes the cursor from an earlier team status or team_wait, or one team:<floor>:<seq> event id.');
  const kinds = eventKinds(args.kinds);
  const effectiveLines = args.lines && args.lines > 0 ? (args.worker ? args.lines : Math.min(args.lines, 40)) : undefined;
  const request = { action: 'status', worker: args.worker, lines: effectiveLines, floor: args.floor, ...(kinds ? { kinds: [...kinds] } : {}) };
  const remote = caller.building ? deps.remote : undefined;
  const imageOrigin = caller.remoteOrigin ?? (deps.images ?? deps.remote?.images)?.origin();
  const result = remote
    ? await remote.team(caller.worker, { ...request, ...(cursor ? { since: Object.fromEntries(cursor) } : {}) })
    : await ownFloor(caller).team.handle(caller.worker, { ...request, ...(cursor ? { since: cursor.get(own) } : {}) });
  if (result.status >= 400) return reply(result, () => '');
  const { team, events, latest, otherWorkers } = result.body as {
    team: (TeamMember & { floor?: string; terminal?: string; terminalUnavailable?: string })[];
    otherWorkers?: OtherFloorWorker[];
    events: (TeamEvent & { floor?: string })[];
    latest: number | Record<string, number>;
  };
  const detail = resolveDetail(args.detail, args.verbose);
  const full = detail === 'full';
  const sections = new Set<StatusSection>(args.sections ?? DEFAULT_STATUS_SECTIONS);
  const multiFloor = Boolean(caller.building) || (typeof latest === 'object' && Object.keys(latest).length > 1);
  const linkBase = mcpDeepLinkBase(deps);
  const compactOpts: CompactOptions = { detail, include: args.include, multiFloor, imageOrigin, linkBase };
  const workers = sections.has('workers') ? team.map((m) => compactWorker(m, m.floor ?? own, compactOpts)) : undefined;
  const visibleOtherWorkers = sections.has('floor') ? otherWorkers : otherWorkers?.filter((o) => o.warnings?.length);
  const floorWorkers = visibleOtherWorkers?.length ? visibleOtherWorkers.map((o) => compactFloorWorker(o, own || undefined, compactOpts)) : undefined;
  const news = sections.has('news') ? events.map((e) => compactEvent(e, e.floor ?? own, compactOpts)) : undefined;
  const position = cursorOf(typeof latest === 'number' ? { [own]: latest } : latest);
  const structured = {
    ...(workers !== undefined ? { workers } : {}),
    ...(floorWorkers?.length ? { floorWorkers } : {}),
    ...(news !== undefined ? { news } : {}),
    cursor: position,
  };
  if (full) {
    const blocks: string[] = [];
    if (sections.has('workers')) blocks.push(...(team.length ? team.map((m) => memberText(m, imageOrigin)) : ['You have no subagents.']));
    if (visibleOtherWorkers?.length) blocks.push(formatOtherFloorWorkers(visibleOtherWorkers, true).join('\n'));
    if (sections.has('news')) blocks.push(events.length ? `News since your last status call:\n${events.map((e) => eventText(e, imageOrigin)).join('\n\n')}` : 'No unread team news.');
    blocks.push(`Cursor: ${position}`);
    return officeResult(blocks.join('\n\n'), structured);
  }
  return officeResult(
    [
      ...(workers !== undefined ? (workers.length ? workers.map(compactWorkerText) : ['You have no subagents.']) : []),
      ...(floorWorkers?.length ? compactFloorWorkersText(floorWorkers) : []),
      ...(news !== undefined ? (news.length ? news.map(compactEventText) : ['No team news.']) : []),
      `Cursor: ${position}`,
    ].join('\n'),
    structured,
  );
}

export function registerStatus(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const statusOptions = {
    detail: z.enum(DETAIL_LEVELS).optional().describe('compact (default) or full (includes all field groups and full report/event text).'),
    include: z.array(z.enum(STATUS_INCLUDE_GROUPS)).min(1).max(STATUS_INCLUDE_GROUPS.length).optional().describe('Extra field groups in compact mode: tools, forge, notes, paths, reports, links.'),
    sections: z.array(z.enum(STATUS_SECTIONS)).min(1).max(STATUS_SECTIONS.length).optional().describe('Sections to return (default: workers, news; add floor for other floor workers; checkout warnings always surface).'),
    verbose: z.boolean().optional().describe('Deprecated alias for detail (true -> full, false -> compact).'),
    since: z.string().trim().min(1).max(4000).optional().describe('Cursor or team:<floor>:<seq> id.'),
    kinds: z.array(z.enum(EVENT_FILTERS)).min(1).max(EVENT_FILTERS.length).optional().describe('Event kind filter (reuse cursor with same kinds).'),
  };
  server.tool(
    {
      name: 'team_status',
      description:
        'Compact snapshot of subagents and unread news by default (pass detail: "full", include: ["tools","forge","notes","paths","reports","links"], or sections: ["workers","news","floor"] as needed; team_report_get for full reports). Pair with worker_diff/worker_log on check-ins to verify claims, steer drift early, and spot contract changes for siblings.',
      inputSchema: z.strictObject({
        worker: worker.optional(),
        floor: floorArg,
        lines: z.number().int().min(0).max(400).optional().describe('Recent terminal lines (0–400, default 0; capped at 40 per worker when worker is omitted).'),
        ...statusOptions,
      }),
      annotations: readOnly,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      return status(deps, caller, args);
    },
  );
}

export function registerInspection(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const { command } = teamCommands(deps);
  server.tool(
    {
      name: 'worker_diff',
      description:
        'Read your subagent’s bounded Git stat and diff (recorded base vs tracked working tree, or pass base or commits; also works after dismissal while its worktree or branch exists). Inspect during check-ins and before accepting "done", relaying contract changes, or merging.',
      inputSchema: z.strictObject({ worker, floor: floorArg, base: z.string().trim().min(1).max(200).optional(), commits: z.number().int().min(1).max(1000).optional() }),
      annotations: readOnly,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if (args.base !== undefined && args.commits !== undefined) return officeError('Choose base or commits, not both.');
      return reply(await command(caller, { action: 'diff', ...args }), (body) => `${body.stat}\n${body.diff}${body.truncated ? '\n[Truncated: diff exceeds the output limit.]' : ''}`);
    },
  );
  server.tool(
    {
      name: 'worker_log',
      description:
        'Read your subagent’s structured state (plan, tool, model cooldown, PR/CI) and optional terminal tail (default tail: 0 = structured state only; pass tail: 1–400 for raw terminal output in text, capped at 48,000 characters), read-only.',
      inputSchema: z.strictObject({
        worker,
        floor: floorArg,
        tail: z.number().int().min(0).max(400).default(0).describe('Recent terminal lines (default 0 = structured state only, max 400).'),
        detail: z.enum(['compact', 'full']).default('compact').describe('compact (default) or full inspection fields.'),
        include: z
          .array(z.enum(['steps', 'links']))
          .max(2)
          .optional()
          .describe('Optional extra fields in compact mode: steps (plan.steps[] with tail > 0), links (deepLink).'),
      }),
      annotations: readOnly,
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      const result = await command(caller, { action: 'log', worker: args.worker, floor: args.floor, tail: args.tail });
      if (result.status >= 400) return reply(result, () => '');
      const body = result.body;
      const full = args.detail === 'full';
      const wantLinks = full || Boolean(args.include?.includes('links'));
      const wantSteps = full || args.tail === 0 || Boolean(args.include?.includes('steps'));
      const rawInspection = body.inspection as WorkerInspection | undefined;
      const queuedMessages = body.queuedMessages;
      const blockingTool = body.blockingTool;
      const rawTerminal = typeof body.terminal === 'string' ? body.terminal : null;
      const truncated = body.truncated === true;
      const inspection = rawInspection ? slimWorkerInspection(rawInspection, { detail: args.detail, includeSteps: wantSteps, omitQueued: Boolean(queuedMessages) }) : undefined;
      const textOut =
        args.tail === 0 && inspection
          ? formatWorkerInspection(inspection, { includeSteps: wantSteps, detail: args.detail })
          : inspection
            ? `${formatWorkerInspection(inspection, { includeSteps: wantSteps, detail: args.detail })}\n\nTerminal:\n${rawTerminal ?? 'Terminal unavailable.'}${truncated ? '\n[Truncated]' : ''}`
            : `${body.activity ? `Doing: ${body.activity}\n` : ''}${rawTerminal ?? 'Terminal unavailable.'}${truncated ? '\n[Truncated]' : ''}`;
      const bodyFloor = typeof body.floor === 'string' && body.floor ? body.floor : caller.floor?.id;
      const workerId = typeof body.worker === 'string' ? body.worker : undefined;
      return officeResult(textOut, {
        ...(workerId ? { worker: workerId } : {}),
        ...(typeof body.floor === 'string' ? { floor: body.floor } : {}),
        tail: args.tail,
        ...(args.tail > 0 ? { truncated, terminalBytes: rawTerminal !== null ? Buffer.byteLength(rawTerminal, 'utf8') : 0 } : {}),
        ...(queuedMessages ? { queuedMessages } : {}),
        ...(blockingTool ? { blockingTool } : {}),
        ...(inspection ? { inspection } : {}),
        ...(wantLinks && workerId ? { deepLink: workerDeepLink(workerId, bodyFloor || undefined, mcpDeepLinkBase(deps)) } : {}),
      });
    },
  );
}

export function registerAlias(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const { command, replyFor } = teamCommands(deps);
  server.tool(
    {
      name: 'team',
      description: 'Deprecated alias: prefer team_status, team_message and team_dismiss.',
      inputSchema: z.object({
        action: z.enum(['status', 'message', 'dismiss']),
        floor: floorArg,
        name: z.string().trim().min(1).optional().describe('Subagent name or id (omit on status for all; required for message/dismiss).'),
        detail: z.enum(DETAIL_LEVELS).optional().describe('Status only: compact (default) or full.'),
        include: z.array(z.enum(STATUS_INCLUDE_GROUPS)).min(1).max(STATUS_INCLUDE_GROUPS.length).optional().describe('Status only: extra field groups in compact mode.'),
        sections: z.array(z.enum(STATUS_SECTIONS)).min(1).max(STATUS_SECTIONS.length).optional().describe('Status only: sections to return (default: workers, news).'),
        verbose: z.boolean().optional().describe('Status only: deprecated alias for detail (true -> full, false -> compact).'),
        since: z.string().trim().min(1).max(4000).optional().describe('Status only: event cursor or id.'),
        kinds: z.array(z.enum(EVENT_FILTERS)).min(1).max(EVENT_FILTERS.length).optional().describe('Status only: event kind filter.'),
        lines: z.number().int().min(0).max(400).optional().describe('Status only: recent terminal lines (0–400).'),
        text: text.optional().describe('Message only: message text.'),
      }),
      annotations: { ...changesState, destructiveHint: true },
    },
    officeAccess.team,
    async (args, caller) => {
      if (args.action !== 'status' && !args.name) return officeError(`team action ${args.action} needs name. Read team with action status to see your subagents.`);
      if (args.action === 'message' && !args.text) return officeError('team action message needs text: provide the answer or follow-up.');
      if (args.action !== 'status' && args.lines !== undefined) return officeError('lines is only for team action status. Leave it out for message or dismiss.');
      if (args.action !== 'message' && args.text !== undefined) return officeError('text is only for team action message. Leave it out for status or dismiss.');
      if (args.floor && !caller.building) return officeError('Floor workers manage only their own floor');
      if (args.action !== 'status' && (args.detail !== undefined || args.include !== undefined || args.sections !== undefined || args.verbose !== undefined || args.since !== undefined || args.kinds !== undefined))
        return officeError('detail, include, sections, verbose, since and kinds are only for team action status.');
      if (args.action === 'status')
        return status(deps, caller, { worker: args.name, floor: args.floor, lines: args.lines, detail: args.detail, include: args.include, sections: args.sections, verbose: args.verbose, since: args.since, kinds: args.kinds });
      return replyFor(caller, await command(caller, { action: args.action === 'message' ? 'send' : args.action, worker: args.name, text: args.text, floor: args.floor }), (body) =>
        args.action === 'message' ? `Sent to ${(body.worker as TeamMember).name}.` : `Sent ${body.name} home.${body.note ? ` ${body.note}.` : ''}`,
      );
    },
  );
}
