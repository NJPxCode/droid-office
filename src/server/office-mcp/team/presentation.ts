import { formatImageLines } from '../../office-images.js';
import type { TeamEvent, TeamMember } from '../../team.js';
import { formatBlockingSummary, formatQueueBrief } from '../../worker-queue.js';
import { briefAge, formatForgeLines, formatTaskTag } from '../../worker-status.js';
import { resultDetailLines, withImageOrigin } from '../team-events.js';
const PROGRESS_REST = 'Not finished: its turn ended after a progress report, and it waits on its own background work (such as a long job) to wake it. If that has run far longer than the report expects, check it with worker_log.';
export function memberText(member: TeamMember & { terminal?: string; terminalUnavailable?: string }, imageOrigin?: string): string {
  const forgeLines = formatForgeLines({ pr: member.prStatus, ci: member.ci, releaseRun: member.releaseRun });
  const queueBrief = member.queuedMessages ? formatQueueBrief(member.queuedMessages) : undefined;
  return [
    `${member.name} (${member.id})${member.watched ? ' [watching]' : ''}, ${member.status}, ${member.desk}${member.model ? `, ${member.model}${member.effort ? ` ${member.effort}` : ''}` : ''}.`,
    ...(member.idleForMs !== undefined ? [`Idle for ${Math.floor(member.idleForMs / 60_000)} minutes.`] : []),
    ...(member.awaitingJob ? [PROGRESS_REST] : []),
    ...(member.task ? [`Task: ${member.task}${formatTaskTag(member.taskLabel)}`] : []),
    ...(member.modelStatus && member.modelStatus.state !== 'ok' ? [`${member.modelStatus.state === 'cooldown' ? 'Model cooldown' : 'Model alert'}: ${member.modelStatus.summary}`] : []),
    ...(member.retryingModel && member.modelStatus?.state !== 'retrying' ? [`Retrying model: ${member.retryingModel.detail}`] : []),
    ...(member.modelError && member.modelStatus?.state !== 'rate_limited' ? [`Model error: ${member.modelError}`] : []),
    ...(member.plan ? [`Plan: ${member.plan.done}/${member.plan.total} completed${member.plan.current ? ` — current: ${member.plan.current}` : ''}`] : []),
    ...(member.currentTool ? [`Current tool: ${member.currentTool.summary} (running ${briefAge(member.currentTool.runningForMs)})`] : []),
    ...(member.activity ? [`Doing: ${member.activity}`] : []),
    ...(member.silentForMs !== undefined
      ? [`Last hook: ${briefAge(member.silentForMs)} ago (${member.lastActivityAt})${member.lastTool && !member.currentTool ? `; last tool ${member.lastTool.summary} (${briefAge(member.lastTool.agoMs)} ago)` : ''}`]
      : []),
    ...(member.blockingTool ? [`Blocking command: ${formatBlockingSummary(member.blockingTool)} (steers wait until this finishes; pass urgent: true to interrupt).`] : []),
    ...(member.queued ? [`Queued: ${member.queued.terminal} terminal message${member.queued.terminal === 1 ? '' : 's'}, ${member.queued.notices} next-step notice${member.queued.notices === 1 ? '' : 's'}`] : []),
    ...(queueBrief ? [queueBrief] : []),
    ...(member.areas?.length ? [`Areas: ${member.areas.join(', ')}`] : []),
    ...(member.note ? [`Note: ${member.note.text}`] : []),
    member.worktree
      ? `Worktree: ${member.worktree.path} on ${member.worktree.branch}${member.worktree.from ? ` from ${member.worktree.from}` : ''}.`
      : `Working in the main checkout${member.cwd ? ` (${member.cwd})` : ''}${member.branch ? ` on ${member.branch}` : ''}.`,
    ...(member.warnings?.length ? [`Warning: ${member.warnings.join('; ')}`] : []),
    ...(forgeLines.length ? forgeLines : member.pr ? [`Pull request: ${member.pr.url}`] : []),
    ...(member.report
      ? [
          `Last ${member.report.question ? 'question' : member.report.progress ? 'progress report' : 'report'}:\n${member.report.text}`,
          ...resultDetailLines(member.report.result, member.report.review),
          ...formatImageLines(withImageOrigin(member.report.images, imageOrigin)),
        ]
      : []),
    ...(member.terminal !== undefined ? [`Terminal:\n${member.terminal || '(empty)'}`] : []),
    ...(member.terminalUnavailable ? [member.terminalUnavailable] : []),
  ].join('\n');
}
export function eventText(event: TeamEvent, imageOrigin?: string): string {
  const at = `[${new Date(event.at).toISOString()}]`;
  const imgSuffix = event.images?.length ? `\n${formatImageLines(withImageOrigin(event.images, imageOrigin)).join('\n')}` : '';
  if (event.progress) return `${at} Worker progress report from ${event.name} (not finished; its turn ended waiting on its own background work, which wakes it):\n${event.text ?? ''}${imgSuffix}`;
  if (event.kind === 'report' || event.kind === 'question') return `${at} Worker ${event.kind} from ${event.name}:\n${event.text ?? ''}${imgSuffix}`;
  if (event.kind === 'pr') return `${at} Pull request update from ${event.name}:\n${event.text ?? ''}`;
  const status = {
    done: event.watched ? 'finished its turn' : 'finished its turn without reporting',
    needs_input: 'needs someone to answer in its own terminal',
    stopped: 'stopped',
    left: 'left the floor',
    sent_home: 'was sent home by the owner',
  };
  return `${at} Office status: ${event.name} ${status[event.kind]}${event.text ? `: ${event.text}` : ''}.${event.kind === 'needs_input' ? ' Tell whoever asked you; someone must answer at its desk.' : ''}`;
}
