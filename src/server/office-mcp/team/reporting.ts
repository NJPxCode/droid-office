import path from 'node:path';
import { z } from 'zod';
import { PROMPT_IMAGES_MAX } from '../../../shared/drops.js';
import { OfficeImageStore, type StoredImageMeta } from '../../office-images.js';
import { officeAccess, officeError, officeResult, ownFloor, type OfficeMcpCaller, type OfficeMcpDeps, type OfficeMcpServer } from '../index.js';
import { changesState, reply, text } from './shared.js';
export function registerReporting(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const resultSchema = z
    .strictObject({
      status: z.enum(['ok', 'blocked', 'failed', 'partial']).describe('ok: finished and verified; partial: incomplete/mid-progress; blocked: waiting on blocker; failed: checks/execution failed.'),
      summary: z.string().trim().min(1).max(2000).describe('Short summary of changes, checks, and outcome.'),
      artifacts: z
        .strictObject({
          prUrl: z.url().max(2000).optional(),
          prNumber: z.number().int().positive().optional(),
          mergeCommit: z
            .string()
            .regex(/^[0-9a-f]{7,64}$/i)
            .optional(),
          commits: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
          files: z.array(z.string().trim().min(1).max(1024)).max(500).optional(),
        })
        .optional()
        .describe('Produced PR, commits, and changed files.'),
      remaining: z.array(z.string().trim().min(1).max(1000)).max(100).optional().describe('Remaining work or open risks.'),
      conflicts: z
        .array(
          z.strictObject({
            path: z.string().trim().min(1).max(1024),
            hunks: z
              .array(z.strictObject({ header: z.string().max(400).optional(), ours: z.string().max(4000).optional(), theirs: z.string().max(4000).optional() }))
              .max(50)
              .optional(),
          }),
        )
        .max(200)
        .optional()
        .describe('Unresolved merge/rebase conflicts.'),
    })
    .describe('Structured task outcome (inferred when omitted: question -> blocked, progress -> partial, else ok).');
  const grokSubagent = (caller: OfficeMcpCaller): string | undefined => {
    const why = officeAccess.subagent(caller);
    if (why) return why;
    return !caller.worker.lead || !deps.remote?.store.isGrokBot(caller.worker.lead) ? 'Only subagents whose lead is a Grok Bot with webhook push enabled use lead_notify; report with team_report instead.' : undefined;
  };
  const reportImagesSchema = z
    .array(z.string().trim().min(1).max(1024))
    .max(PROMPT_IMAGES_MAX)
    .optional()
    .describe('Optional produced image file paths, uploaded image ids, or Whiteboard card ids to return as downloadable Tailnet URLs and ids.');
  const fallbackStores = new WeakMap<object, OfficeImageStore>();
  const resolveSubagentImages = (caller: OfficeMcpCaller, explicit: readonly string[] | undefined, reportText: string | undefined): { ok: true; images: StoredImageMeta[]; store: OfficeImageStore } | { ok: false; error: string } => {
    const floor = ownFloor(caller);
    if (caller.worker.ssh && explicit?.length) return { ok: false, error: 'Picture attachments are not available to SSH workers yet.' };
    let store = deps.images ?? deps.remote?.images ?? fallbackStores.get(floor);
    if (!store) void ((store = new OfficeImageStore(path.join(floor.dir, '.droid-office'))), fallbackStores.set(floor, store));
    const drops = floor.workers.stagedPicture ? { stagedPicture: (id: string) => floor.workers.stagedPicture!(id) } : undefined;
    const res = store.ingestWorkerReportImages({ explicit, text: caller.worker.ssh ? undefined : reportText, cwd: caller.cwd ?? floor.dir, floorDir: floor.dir, workerId: caller.worker.id, drops, whiteboard: floor.whiteboard });
    return res.ok ? { ok: true, images: res.images, store } : res;
  };
  server.tool(
    {
      name: 'lead_notify',
      description:
        'Grok Bot subagents only: push a direct JSON notification to your Grok Bot lead’s webhook immediately without ending your turn (mid-turn checkpoints, early artifact links, screenshots/images, blockers, questions, or a clearly marked test ping). Use team_report for your turn-ending final report or blocking question.',
      inputSchema: z.strictObject({
        text: text.describe('Message, blocker details, question, or test note pushed directly to your Grok Bot lead.'),
        kind: z
          .enum(['update', 'question', 'blocker', 'test'])
          .default('update')
          .describe('update: mid-turn heads-up or artifact; question: non-stopping question; blocker: urgent obstacle; test: connectivity check (not saved in office_inbox).'),
        options: z.array(z.string().trim().min(1).max(200)).min(2).max(9).optional().describe('For kind "question" only: ordered answer choices.'),
        pushedSha: z
          .string()
          .regex(/^[0-9a-f]{40,64}$/)
          .optional()
          .describe('Optional full pushed commit SHA.'),
        prUrl: z.url().max(2000).optional().describe('Optional pull request URL.'),
        images: reportImagesSchema,
      }),
      annotations: changesState,
    },
    grokSubagent,
    async (args, caller) => {
      if (args.options !== undefined && args.kind !== 'question') return officeError('options are only for kind "question": set kind: "question" or omit options.');
      const { images: rawImages, ...notifyArgs } = args;
      if (rawImages?.length && notifyArgs.kind === 'test') return officeError('images are not attached to kind "test" connectivity pings.');
      if (!deps.remote) return officeError('Remote office is not available for lead_notify.');
      const floor = ownFloor(caller);
      const ingested = notifyArgs.kind === 'test' ? { ok: true as const, images: [] as StoredImageMeta[], store: deps.remote.images } : resolveSubagentImages(caller, rawImages, notifyArgs.text);
      if (!ingested.ok) return officeError(ingested.error);
      let quiet = false;
      const leadId = caller.worker.lead;
      if (notifyArgs.kind === 'update' && leadId && deps.wakeFilter?.active() && floor.team.wakeContext) {
        const verdict = await deps.wakeFilter
          .decide({
            channel: 'lead_notify',
            ...floor.team.wakeContext(leadId, caller.worker),
            message: {
              text: notifyArgs.text,
              kind: 'update',
              ...(notifyArgs.pushedSha ? { pushedSha: notifyArgs.pushedSha } : {}),
              ...(notifyArgs.prUrl ? { prUrl: notifyArgs.prUrl } : {}),
              ...(ingested.images.length ? { images: ingested.images.length } : {}),
            },
          })
          .catch(() => undefined);
        if (verdict?.traffic === 'block_and_coach') return officeResult(verdict.coach ?? 'Not delivered: the noise gate read this as chatter.', { kind: args.kind, pushed: false, blocked: true });
        quiet = verdict?.traffic === 'record_silently' || verdict?.traffic === 'hold_for_batch';
      }
      const sent = await deps.remote.notifyLead(
        { worker: caller.worker, floor: { id: floor.id, name: floor.name, dir: floor.dir } },
        { ...notifyArgs, ...(ingested.images.length ? { images: ingested.images } : {}), ...(quiet ? { quiet } : {}) },
      );
      if (sent.deferred)
        return officeResult(`Recorded in ${sent.lead}'s office_inbox (${sent.ackId}) without waking it: the noise gate read this as a routine update, so it rides along with the next webhook push. Continue your task.`, {
          lead: sent.lead,
          kind: args.kind,
          pushed: false,
          deferred: true,
          ...(sent.ackId ? { ackId: sent.ackId } : {}),
          ...(sent.images?.length ? { images: sent.images } : {}),
        });
      if (!sent.ok) {
        const saved = sent.ackId ? ` Saved in ${sent.lead}'s office_inbox (${sent.ackId}), so nothing was lost.` : '';
        return officeError(`Webhook push to ${sent.lead} failed (${sent.error ?? 'delivery failed'}).${saved}`, 'webhook_failed');
      }
      const statusPart = sent.status !== undefined ? ` (HTTP ${sent.status})` : '';
      return officeResult(args.kind === 'test' ? `Sent [TEST] webhook ping to ${sent.lead}${statusPart}.` : `Pushed ${args.kind} to ${sent.lead}'s webhook${statusPart}${sent.ackId ? ` and saved in office_inbox (${sent.ackId})` : ''}.`, {
        lead: sent.lead,
        kind: args.kind,
        pushed: true,
        ...(sent.status !== undefined ? { status: sent.status } : {}),
        ...(sent.ackId ? { ackId: sent.ackId } : {}),
        ...(sent.images?.length ? { images: sent.images } : {}),
      });
    },
  );
  server.tool(
    {
      name: 'team_report',
      description:
        'Subagents only: send your lead results, checks, remaining work, links, screenshots/images, structured result, and any schema/contract changes siblings need (or set question: true for a blocking question, or progress: true before ending your turn while a background job runs), then end your turn.',
      inputSchema: z.object({
        text: text.describe('Results, checks, contract changes, remaining work and links, or the blocking question.'),
        question: z.boolean().optional().describe('True for a blocking question to your lead; omit or false for a report.'),
        options: z.array(z.string().trim().min(1).max(200)).min(2).max(9).optional().describe('Questions only: ordered choices.'),
        progress: z.boolean().optional().describe('True only when ending your turn while a background job you started will wake you on exit; omit on final reports and questions.'),
        pushedSha: z
          .string()
          .regex(/^[0-9a-f]{40,64}$/)
          .optional()
          .describe('Full pushed commit SHA (inferred from upstream ref when omitted).'),
        prUrl: z.url().max(2000).optional().describe('Pull request URL (inferred when omitted).'),
        images: reportImagesSchema,
        result: resultSchema.optional(),
      }),
      annotations: changesState,
    },
    officeAccess.subagent,
    async (args, caller) => {
      const floor = ownFloor(caller);
      const { images: rawImages, ...reportArgs } = args;
      const ingested = resolveSubagentImages(caller, rawImages, reportArgs.text);
      if (!ingested.ok) return officeError(ingested.error);
      const result = await floor.team.handle(caller.worker, { action: 'report', ...reportArgs, ...(ingested.images.length ? { images: ingested.images } : {}) });
      if (result.status >= 400) return reply(result, () => '');
      if (ingested.images.length) result.body.images = ingested.store.withUrls(ingested.images, caller.remoteOrigin);
      const leadId = caller.worker.lead;
      let webhookNote = '';
      if (leadId && deps.remote?.store.isGrokBot(leadId)) {
        const latest = floor.team.reports(leadId, caller.worker.id).at(-1);
        const receipt = await deps.remote.pushTeamReport(floor.id, leadId, latest);
        if (receipt) {
          result.body.webhook = { pushed: receipt.ok, ...(receipt.status !== undefined ? { status: receipt.status } : {}), ...(receipt.error ? { error: receipt.error } : {}) };
          webhookNote = receipt.ok ? ' Pushed to its Grok Bot webhook.' : ` Saved in its inbox (webhook push failed: ${receipt.error ?? 'delivery failed'}).`;
        }
      }
      return reply(result, (body) =>
        args.question
          ? `Asked ${body.lead}.${webhookNote} End your turn now; the answer arrives as a later message.`
          : args.progress
            ? `Sent ${body.lead} a progress report: ${body.lead} sees you are not finished.${webhookNote} End your turn now; your background job wakes you when it exits. Then check its result, carry on, and finish with a final report (progress left out).`
            : `Reported to ${body.lead}.${webhookNote} End your turn now; any reply arrives as a later message.`,
      );
    },
  );
}
