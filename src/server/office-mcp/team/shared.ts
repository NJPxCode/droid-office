import { z } from 'zod';
import { PROMPT_IMAGE_ID, PROMPT_IMAGES_MAX } from '../../../shared/drops.js';
import type { TeamReply } from '../../team.js';
import { enrichTeamReplyBody, mcpDeepLinkBase } from '../deep-links.js';
import { markFailure, splitFailure } from '../failure.js';
import { officeError, officeResult, ownFloor, type OfficeMcpCaller, type OfficeMcpDeps } from '../index.js';
export const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const changesState = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
export const text = z.string().trim().min(1).max(20_000);
export const worker = z.string().trim().min(1).max(200).describe('Worker name or id.');
export const attachImagesSchema = z.array(z.string().regex(PROMPT_IMAGE_ID)).max(PROMPT_IMAGES_MAX).optional().describe('Image ids from POST /office/images.');

export function reply(result: TeamReply, describe: (body: Record<string, unknown>) => string) {
  if (result.status >= 400) {
    const error = officeError(
      typeof result.body.error === 'string' ? result.body.error : 'The team could not finish this action. Read team status before retrying.',
      result.status === 404 || result.status === 410 ? 'unknown_worker' : result.status === 403 ? 'permission_denied' : result.status === 409 ? 'conflict' : 'bad_argument',
    );
    const { reason, body } = splitFailure(result.body);
    return markFailure({ ...error, structuredContent: { ...(error.structuredContent as Record<string, unknown>), ...body } }, reason);
  }
  return officeResult(describe(result.body), result.body);
}
export function teamCommands(deps: OfficeMcpDeps) {
  const command = (caller: OfficeMcpCaller, args: { action: string; worker?: string; floor?: string; [key: string]: unknown }) =>
    caller.building && deps.remote ? deps.remote.team(caller.worker, args) : ownFloor(caller).team.handle(caller.worker, args);
  const replyFor = (caller: OfficeMcpCaller, result: TeamReply, describe: (body: Record<string, unknown>) => string) =>
    result.status >= 400 ? reply(result, describe) : reply({ ...result, body: enrichTeamReplyBody(result.body, caller.floor?.id, mcpDeepLinkBase(deps)) }, describe);
  return { command, replyFor };
}
