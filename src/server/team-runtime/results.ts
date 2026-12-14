import type { WorkerInfo } from '../../shared/protocol.js';
import { RESULT_STATUSES, REVIEW_VERDICTS, TASK_MAX, type ResultStatus, type ReviewVerdict, type TeamEvent, type WorkerResult, type WorkerReview } from './types.js';
const RESULT_SUMMARY_MAX = 2000;
const RESULT_ITEM_MAX = 1000;
const HUNK_TEXT_MAX = 4000;
export const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').slice(0, max) : '');
export const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export function prNumberFromUrl(url: string | undefined): number | undefined {
  if (!url) return undefined;
  const n = Number(/\/(?:pull|merge_requests)\/(\d+)(?:$|[/?#])/.exec(url)?.[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}
export function parseStringList(value: unknown, label: string, maxItems: number, maxLen: number): string[] | string {
  if (!Array.isArray(value) || value.length > maxItems) return `${label} takes an array of at most ${maxItems} strings.`;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return `${label} takes strings only.`;
    const trimmed = str(item, maxLen).trim();
    if (!trimmed) return `${label} entries cannot be empty.`;
    out.push(trimmed);
  }
  return out;
}
export function parseWorkerResult(raw: unknown): WorkerResult | string {
  if (!isPlainObject(raw)) return 'result must be an object with status and summary.';
  if (typeof raw.status !== 'string' || !(RESULT_STATUSES as readonly string[]).includes(raw.status)) return `result.status must be one of ${RESULT_STATUSES.join(', ')}.`;
  const summary = str(raw.summary, RESULT_SUMMARY_MAX).trim();
  if (!summary) return 'result.summary requires a non-empty string.';
  let artifacts: WorkerResult['artifacts'];
  if (raw.artifacts !== undefined) {
    if (!isPlainObject(raw.artifacts)) return 'result.artifacts must be an object.';
    const a = raw.artifacts;
    if (a.prUrl !== undefined && (typeof a.prUrl !== 'string' || a.prUrl.length > 2000 || !URL.canParse(a.prUrl))) return 'result.artifacts.prUrl takes a valid URL of at most 2000 characters.';
    if (a.prNumber !== undefined && (typeof a.prNumber !== 'number' || !Number.isSafeInteger(a.prNumber) || a.prNumber < 1)) return 'result.artifacts.prNumber takes a positive integer.';
    if (a.mergeCommit !== undefined && (typeof a.mergeCommit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(a.mergeCommit))) return 'result.artifacts.mergeCommit takes a hexadecimal commit SHA.';
    const commits = a.commits === undefined ? undefined : parseStringList(a.commits, 'result.artifacts.commits', 200, 200);
    if (typeof commits === 'string') return commits;
    const files = a.files === undefined ? undefined : parseStringList(a.files, 'result.artifacts.files', 500, 1024);
    if (typeof files === 'string') return files;
    const built: NonNullable<WorkerResult['artifacts']> = {
      ...(typeof a.prUrl === 'string' ? { prUrl: a.prUrl } : {}),
      ...(typeof a.prNumber === 'number' ? { prNumber: a.prNumber } : {}),
      ...(typeof a.mergeCommit === 'string' ? { mergeCommit: a.mergeCommit.toLowerCase() } : {}),
      ...(commits?.length ? { commits } : {}),
      ...(files?.length ? { files } : {}),
    };
    if (Object.keys(built).length) artifacts = built;
  }
  const remaining = raw.remaining === undefined ? undefined : parseStringList(raw.remaining, 'result.remaining', 100, RESULT_ITEM_MAX);
  if (typeof remaining === 'string') return remaining;
  let conflicts: WorkerResult['conflicts'];
  if (raw.conflicts !== undefined) {
    if (!Array.isArray(raw.conflicts) || raw.conflicts.length > 200) return 'result.conflicts takes an array of at most 200 conflict entries.';
    const parsedConflicts: NonNullable<WorkerResult['conflicts']> = [];
    for (const entry of raw.conflicts) {
      if (!isPlainObject(entry)) return 'Each result.conflicts entry must be an object with path.';
      const filePath = str(entry.path, 1024).trim();
      if (!filePath) return 'Each result.conflicts entry requires a non-empty path.';
      let hunks: NonNullable<WorkerResult['conflicts']>[number]['hunks'];
      if (entry.hunks !== undefined) {
        if (!Array.isArray(entry.hunks) || entry.hunks.length > 50) return 'result.conflicts[].hunks takes at most 50 hunks.';
        hunks = [];
        for (const h of entry.hunks) {
          if (!isPlainObject(h)) return 'Each conflict hunk must be an object.';
          if ((h.header !== undefined && typeof h.header !== 'string') || (h.ours !== undefined && typeof h.ours !== 'string') || (h.theirs !== undefined && typeof h.theirs !== 'string'))
            return 'Conflict hunk fields header, ours and theirs must be strings.';
          hunks.push({
            ...(typeof h.header === 'string' ? { header: str(h.header, 400) } : {}),
            ...(typeof h.ours === 'string' ? { ours: str(h.ours, HUNK_TEXT_MAX) } : {}),
            ...(typeof h.theirs === 'string' ? { theirs: str(h.theirs, HUNK_TEXT_MAX) } : {}),
          });
        }
      }
      parsedConflicts.push({ path: filePath, ...(hunks?.length ? { hunks } : {}) });
    }
    if (parsedConflicts.length) conflicts = parsedConflicts;
  }
  return { status: raw.status as ResultStatus, summary, ...(artifacts ? { artifacts } : {}), ...(remaining?.length ? { remaining } : {}), ...(conflicts ? { conflicts } : {}) };
}
export function buildWorkerResult(explicit: WorkerResult | undefined, fallback: { status: ResultStatus; summary: string; prUrl?: string; prNumber?: number; sha?: string }): WorkerResult {
  const base = explicit ?? { status: fallback.status, summary: fallback.summary };
  const prev = base.artifacts;
  const prUrl = prev?.prUrl ?? fallback.prUrl;
  const prNumber = prev?.prNumber ?? fallback.prNumber;
  const commits = prev?.commits ?? (fallback.sha ? [fallback.sha] : undefined);
  const artifacts: NonNullable<WorkerResult['artifacts']> = {
    ...(prUrl ? { prUrl } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
    ...(prev?.mergeCommit ? { mergeCommit: prev.mergeCommit } : {}),
    ...(commits?.length ? { commits: [...commits] } : {}),
    ...(prev?.files?.length ? { files: [...prev.files] } : {}),
  };
  return {
    status: base.status,
    summary: base.summary,
    ...(Object.keys(artifacts).length ? { artifacts } : {}),
    ...(base.remaining?.length ? { remaining: [...base.remaining] } : {}),
    ...(base.conflicts?.length ? { conflicts: base.conflicts.map((c) => ({ path: c.path, ...(c.hunks ? { hunks: c.hunks.map((h) => ({ ...h })) } : {}) })) } : {}),
  };
}
export const cloneWorkerResult = (r: WorkerResult): WorkerResult => buildWorkerResult(r, { status: r.status, summary: r.summary });
export const cloneTeamEvent = (e: TeamEvent): TeamEvent => ({ ...e, ...(e.options ? { options: [...e.options] } : {}), ...(e.result ? { result: cloneWorkerResult(e.result) } : {}), ...(e.review ? { review: { ...e.review } } : {}) });
export function restoreWorkerResult(raw: unknown): WorkerResult | undefined {
  const parsed = parseWorkerResult(raw);
  return typeof parsed === 'string' ? undefined : parsed;
}
export function restoreWorkerReview(raw: unknown): WorkerReview | undefined {
  if (!isPlainObject(raw)) return undefined;
  if (typeof raw.verdict !== 'string' || !(REVIEW_VERDICTS as readonly string[]).includes(raw.verdict)) return undefined;
  const notes = str(raw.notes, TASK_MAX).trim();
  const by = str(raw.by, 200).trim();
  return !notes || !by || typeof raw.at !== 'number' || !Number.isFinite(raw.at) ? undefined : { verdict: raw.verdict as ReviewVerdict, notes, by, at: raw.at };
}
export const settled = (w: WorkerInfo): boolean => w.status !== 'starting' && w.status !== 'working' && w.status !== 'idle';
