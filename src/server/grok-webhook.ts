import { questionDeepLink, workerDeepLink } from '../shared/deep-links.js';
import { DESK_BY_ID } from '../shared/layout.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { withImageOrigin, type OfficeImageRef } from './office-images.js';
import type { OpenQuestion } from './office-mcp/team-events.js';
import type { TeamEvent, TeamMember, WorkerResult } from './team.js';
export type GrokBotCredentials = { webhookUrl: string; webhookToken: string };
export type GrokWebhookItemKind = 'report' | 'progress' | 'question' | 'blocker' | 'pr' | 'needs_input' | 'stopped' | 'done' | 'left' | 'sent_home' | 'update' | 'message' | 'test';
export type GrokWebhookFloor = { id: string; name: string; cwd: string };
export type GrokWebhookWorker = {
  id: string;
  name: string;
  status: string;
  state?: string;
  watched?: true;
  settled?: boolean;
  desk?: string;
  task?: string;
  cwd?: string;
  branch?: string;
  worktree?: string;
  prUrl?: string;
  deepLink?: string;
};
export type GrokWebhookTerminalAsk = {
  kind: 'terminal' | 'permission';
  question: string;
  options?: Array<{ id: string; label: string; description?: string; selected?: boolean }>;
  multiSelect?: boolean;
  takesText?: boolean;
  answerable: boolean;
  why?: string;
};
export type GrokWebhookItem = {
  id: string;
  ackId?: string;
  kind: GrokWebhookItemKind;
  at: string;
  floor?: GrokWebhookFloor;
  worker?: GrokWebhookWorker;
  deepLink?: string;
  text?: string;
  options?: string[];
  questionId?: string;
  terminalAsk?: GrokWebhookTerminalAsk;
  pushedSha?: string;
  prUrl?: string;
  result?: WorkerResult;
  images?: OfficeImageRef[];
  reportId?: string;
  reportPhase?: 'progress' | 'final' | 'question' | 'blocked';
  taskComplete?: boolean;
  actionHint: string;
};
export type GrokWebhookPayload = {
  source: 'droid-office';
  version: 1;
  deliveryId?: string;
  ackIds?: string[];
  event: GrokWebhookItemKind;
  test?: true;
  summary: string;
  sentAt: string;
  lead: { id: string; name: string };
  items: GrokWebhookItem[];
};
export type GrokWebhookResult = { ok: boolean; status?: number; error?: string };
const DEFAULT_TIMEOUT_MS = 15_000;
const TEXT_MAX = 12_000;
const ERROR_MAX = 240;
const PRIORITY: Record<GrokWebhookItemKind, number> = { question: 7, blocker: 6, needs_input: 5, stopped: 4, report: 4, pr: 4, progress: 3, update: 3, message: 3, sent_home: 2, left: 2, done: 1, test: 0 };
function scrubWebhookText(text: string, secrets: (string | undefined)[]): string {
  const variants = [...new Set(secrets.flatMap((secret) => (secret ? [secret, encodeURIComponent(secret)] : [])))].sort((a, b) => b.length - a.length);
  const pattern = variants.map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  let out = pattern ? text.replace(new RegExp(pattern, 'g'), '[redacted]') : text;
  return (out = out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')), out.replace(/\bcrsr_[A-Za-z0-9_-]+/g, '[redacted]');
}
const PROTOCOL_FIELDS = new Set(['source', 'event', 'kind', 'status', 'state', 'reportPhase', 'id', 'ackId', 'ackIds', 'deliveryId', 'reportId', 'questionId', 'at', 'sentAt', 'pushedSha', 'mergeCommit', 'mimeType']);
function scrubWebhookPayload(value: unknown, secrets: string[], field = ''): unknown {
  if (typeof value === 'string') return PROTOCOL_FIELDS.has(field) || (field === 'commits' && /^[0-9a-f]{7,64}$/i.test(value)) ? value : scrubWebhookText(value, secrets);
  if (Array.isArray(value)) return value.map((entry) => scrubWebhookPayload(entry, secrets, field));
  return value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrubWebhookPayload(entry, secrets, key)])) : value;
}
export const redactWebhookSecret = (text: string, secret?: string): string => scrubWebhookText(text, [secret]).replace(/\s+/g, ' ').trim().slice(0, ERROR_MAX);
function clipText(text: string | undefined, reportEventId?: string): string | undefined {
  if (!text) return undefined;
  if (text.length <= TEXT_MAX) return text;
  const more = reportEventId ? `full report available by report id ${reportEventId}` : 'full text in the inbox';
  return `${text.slice(0, TEXT_MAX)}\n… [truncated; ${more}]`;
}
export function webhookWorkerFromMember(m: TeamMember | undefined, w?: WorkerInfo, fallback?: { id: string; name: string }): GrokWebhookWorker | undefined {
  if (m)
    return {
      id: m.id,
      name: m.name,
      status: m.status,
      ...(m.state !== m.status ? { state: m.state } : {}),
      ...(m.watched ? { watched: true as const } : {}),
      settled: m.settled,
      desk: m.desk,
      ...(m.task ? { task: m.task } : {}),
      ...(!m.worktree && m.cwd ? { cwd: m.cwd } : {}),
      ...(m.worktree ? { branch: m.worktree.branch, worktree: m.worktree.path } : m.branch ? { branch: m.branch } : {}),
      ...(m.pr ? { prUrl: m.pr.url } : {}),
    };
  if (w)
    return {
      id: w.id,
      name: w.name,
      status: w.status,
      settled: !['starting', 'working', 'idle'].includes(w.status),
      desk: DESK_BY_ID.get(w.deskId)?.label ?? w.deskId,
      ...(w.task?.name ? { task: w.task.name } : {}),
      ...(w.worktree ? { branch: w.worktree.branch } : {}),
      ...(w.pr ? { prUrl: w.pr.url } : {}),
    };
  return fallback ? { id: fallback.id, name: fallback.name, status: 'exited', settled: true } : undefined;
}
function teamActionHint(item: { kind: GrokWebhookItemKind; questionId?: string; terminalAsk?: GrokWebhookTerminalAsk; hasChanges?: boolean; watched?: boolean; prUrl?: string }): string {
  const ack = "Acknowledge only this item's ackId after handling it, never other runs' inbox items.";
  if (item.kind === 'question' && item.questionId) return `Answer the question identified by questionId, or send guidance to this worker on this floor. ${ack}`;
  if (item.kind === 'needs_input') {
    if (item.terminalAsk?.answerable && item.questionId) return `Answer the waiting terminal question identified by questionId. ${ack}`;
    return `Worker is waiting on a terminal prompt only the person at the desk can approve${item.terminalAsk?.why ? ` (${item.terminalAsk.why})` : ''}: notify the owner. ${ack}`;
  }
  if (item.kind === 'report')
    return item.hasChanges ? `Review the reported changes and checks; record a review before merging. ${ack}` : `Read the outcome and checks, then follow up or dismiss the worker if no further work is needed. ${ack}`;
  if (item.kind === 'pr') return `Pull request update on this floor${item.prUrl ? ` (${item.prUrl})` : ''}: inspect checks or merge status as needed. ${ack}`;
  if (item.kind === 'progress') return `The task is not finished. Follow its progress and step in if help is needed; do not merge or dismiss it yet. ${ack}`;
  if (item.kind === 'stopped' || item.kind === 'blocker') return `Inspect this worker's recent activity and blocker, then help it resume or send guidance. ${ack}`;
  if (item.kind === 'done' && item.watched) return `Watched floor worker finished its turn: inspect worker_log or worker_diff if follow-up is needed. ${ack}`;
  return `Check this worker's status on this floor if action is needed. ${ack}`;
}
export function buildTeamWebhookItem(args: { event: TeamEvent; floor: GrokWebhookFloor; member?: TeamMember; worker?: WorkerInfo; openQuestion?: OpenQuestion; imageOrigin?: string; deepLinkBase?: string }): GrokWebhookItem {
  const { event, floor, member, worker, openQuestion, imageOrigin, deepLinkBase } = args;
  const images = withImageOrigin(event.images, imageOrigin);
  const id = `team:${floor.id}:${event.seq}`;
  let kind: GrokWebhookItemKind = event.kind;
  if (event.kind === 'report')
    if (event.result?.status === 'blocked' || event.result?.status === 'failed') kind = 'blocker';
    else if (event.progress || event.result?.status === 'partial') kind = 'progress';
  const isReport = event.kind === 'report' || event.kind === 'question';
  const terminalAsk: GrokWebhookTerminalAsk | undefined =
    openQuestion && (openQuestion.kind === 'terminal' || openQuestion.kind === 'permission')
      ? {
          kind: openQuestion.kind,
          question: openQuestion.question,
          ...(openQuestion.options.length ? { options: openQuestion.options } : {}),
          ...(openQuestion.multiSelect ? { multiSelect: true } : {}),
          ...(openQuestion.takesText ? { takesText: true } : {}),
          answerable: openQuestion.answerable,
          ...(openQuestion.why ? { why: openQuestion.why } : {}),
        }
      : undefined;
  const questionId = event.kind === 'question' ? id : terminalAsk?.answerable ? openQuestion?.id : undefined;
  const prUrl = event.prUrl ?? event.result?.artifacts?.prUrl ?? member?.pr?.url ?? worker?.pr?.url;
  const taskComplete = kind === 'report' && (!event.result || event.result.status === 'ok');
  const snapshot = webhookWorkerFromMember(member, worker, { id: event.worker, name: event.name });
  if (snapshot && taskComplete) void ((snapshot.status = 'done'), (snapshot.settled = true), delete snapshot.state);
  if (snapshot && deepLinkBase) snapshot.deepLink = workerDeepLink(event.worker, floor.id, deepLinkBase);
  let deepLink: string | undefined;
  if (deepLinkBase) deepLink = kind === 'question' || kind === 'needs_input' ? questionDeepLink(event.worker, floor.id, questionId, deepLinkBase) : workerDeepLink(event.worker, floor.id, deepLinkBase);
  const duplicateQuestion = kind === 'question' && event.result?.status === 'blocked' && event.result.summary.trim() === event.text?.trim() && Object.keys(event.result).every((key) => key === 'summary' || key === 'status');
  const result = duplicateQuestion ? undefined : event.result;
  const hasChanges = Boolean(prUrl || event.result?.artifacts?.prNumber || event.pushedSha || event.result?.artifacts?.commits?.length || event.result?.artifacts?.files?.length);
  return {
    id,
    ackId: id,
    kind,
    at: new Date(event.at).toISOString(),
    floor,
    worker: snapshot,
    ...(deepLink ? { deepLink } : {}),
    ...(event.text && (event.kind !== 'report' || !event.result) ? { text: clipText(event.text, isReport ? id : undefined) } : {}),
    ...(isReport ? { reportId: id, taskComplete } : {}),
    ...(event.options?.length ? { options: [...event.options] } : {}),
    ...(questionId ? { questionId } : {}),
    ...(terminalAsk ? { terminalAsk } : {}),
    ...(event.pushedSha ? { pushedSha: event.pushedSha } : {}),
    ...(prUrl ? { prUrl } : {}),
    ...(result ? { result } : {}),
    ...(images ? { images } : {}),
    actionHint: teamActionHint({ kind, questionId, terminalAsk, hasChanges, watched: event.watched, prUrl }),
  };
}
function itemHeadline(item: GrokWebhookItem, leadName: string): string {
  const who = item.worker ? `${item.worker.name}${item.floor ? ` (${item.floor.name})` : ''}` : item.floor ? item.floor.name : 'Droid Office';
  const outcome = (item.kind === 'question' ? item.text : (item.result?.summary ?? item.text ?? item.terminalAsk?.question))?.replace(/\s+/g, ' ').trim();
  if (outcome && item.kind !== 'test') {
    const label = item.kind === 'report' ? 'Completed' : item.kind === 'progress' ? 'Progress' : item.kind === 'question' ? 'Question' : item.kind === 'pr' ? 'PR' : item.kind;
    const headline = `${label}: ${outcome}`;
    const clipped = headline.length > 180 ? `${headline.slice(0, 179).trimEnd()}…` : headline;
    return `${clipped} (${item.worker?.name ?? item.floor?.name ?? leadName})`;
  }
  switch (item.kind) {
    case 'question':
      return `${who} asked ${leadName} a question.`;
    case 'blocker':
      return `${who} reported a blocker to ${leadName}.`;
    case 'report':
      return `${who} sent a final report to ${leadName}.`;
    case 'pr':
      return `${who} updated a pull request${item.prUrl ? ` (${item.prUrl})` : ''}.`;
    case 'progress':
      return `${who} reported progress to ${leadName}; the task is not finished.`;
    case 'needs_input':
      return `${who} needs terminal input.`;
    case 'stopped':
      return `${who} stopped.`;
    case 'done':
      return item.worker?.watched ? `${who} finished its turn.` : `${who} finished its turn without reporting.`;
    case 'sent_home':
      return `${who} was sent home by the owner.`;
    case 'left':
      return `${who} left the floor.`;
    case 'update':
      return `${who} sent an update to ${leadName}.`;
    case 'message':
      return `Message for ${leadName}${item.floor ? ` from ${item.floor.name}` : ''}.`;
    case 'test':
      return `[TEST] Droid Office webhook verification for ${leadName}.`;
  }
}
export function buildGrokWebhookPayload(lead: { id: string; name: string }, items: GrokWebhookItem[], now = Date.now(), deliveryId?: string): GrokWebhookPayload {
  const primary = items.reduce((best, cur) => (PRIORITY[cur.kind] > PRIORITY[best.kind] ? cur : best), items[0]);
  const test = items.length === 1 && primary.kind === 'test';
  const ackIds = items.flatMap((item) => (item.ackId ? [item.ackId] : []));
  const summary = items.length === 1 ? itemHeadline(primary, lead.name) : `${itemHeadline(primary, lead.name)} (+${items.length - 1} more updates)`;
  return {
    source: 'droid-office',
    version: 1,
    ...(deliveryId ? { deliveryId } : {}),
    ...(ackIds.length ? { ackIds } : {}),
    event: primary.kind,
    ...(test ? { test: true as const } : {}),
    summary,
    sentAt: new Date(now).toISOString(),
    lead,
    items,
  };
}
export async function sendGrokWebhook(target: GrokBotCredentials, payload: GrokWebhookPayload, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<GrokWebhookResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const safe = scrubWebhookPayload(payload, [target.webhookToken, target.webhookUrl]) as GrokWebhookPayload;
    safe.summary = buildGrokWebhookPayload(safe.lead, safe.items, Date.parse(safe.sentAt), safe.deliveryId).summary;
    const res = await fetchImpl(target.webhookUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${target.webhookToken}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'droid-office/1.0' },
      body: JSON.stringify(safe),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 200 && res.status < 300) return await res.arrayBuffer().catch(() => undefined), { ok: true, status: res.status };
    const raw = await res.text().catch(() => '');
    const clean = redactWebhookSecret(scrubWebhookText(raw, [target.webhookUrl]), target.webhookToken);
    return { ok: false, status: res.status, error: clean ? `HTTP ${res.status}: ${clean}` : `HTTP ${res.status}` };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const why = e.name === 'TimeoutError' ? 'Webhook timed out' : (e.cause?.code ?? e.cause?.message ?? e.message ?? 'Webhook request failed');
    return { ok: false, error: redactWebhookSecret(scrubWebhookText(String(why), [target.webhookUrl]), target.webhookToken) || 'Webhook request failed' };
  }
}
