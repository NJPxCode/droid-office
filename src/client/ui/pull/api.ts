import type { GhIssue, GhMergeMethod, GhPull, ServerMsg } from '../../../shared/protocol';
import { mergeCommand, pullPromptVars } from '../../../shared/prompts';
import { store } from '../../state';
import { withToken } from '../../token';
import { issueVars } from '../boards';
import { repoUrlOf } from '../markdown';
import { officePrompt } from '../prompts';
export const MERGE_KEY = 'droid-office.merge';
export const FILES_KEY = 'droid-office.pr-files';
export const TAB_KEY = 'droid-office.pr-tab';
export const DRAFT_KEY = 'droid-office.comment:';
export function onFloor(url: string): string {
  const u = store.floor ? `${url}${url.includes('?') ? '&' : '?'}floor=${encodeURIComponent(store.floor)}` : url;
  return withToken(u);
}
export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(onFloor(url), { credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return r.json() as Promise<T>;
}
export async function getText(url: string): Promise<string> {
  const r = await fetch(onFloor(url), { credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return r.text();
}
export const mergeWaiters = new Map<number, (msg: Extract<ServerMsg, { t: 'gh.merged' }>) => void>();
export const commentWaiters = new Map<string, (msg: Extract<ServerMsg, { t: 'gh.commented' }>) => void>();
export const closeWaiters = new Map<string, (msg: Extract<ServerMsg, { t: 'gh.closed' }>) => void>();
export const labelWaiters = new Map<string, (msg: Extract<ServerMsg, { t: 'gh.labeled' }>) => void>();
export function routePullMessage(msg: ServerMsg) {
  if (msg.t === 'gh.merged') mergeWaiters.get(msg.number)?.(msg);
  if (msg.t === 'gh.commented') commentWaiters.get(`${msg.kind}#${msg.number}`)?.(msg);
  if (msg.t === 'gh.closed') closeWaiters.get(`${msg.kind}:${msg.number}`)?.(msg);
  if (msg.t === 'gh.labeled') labelWaiters.get(`${msg.kind}:${msg.number}`)?.(msg);
}
export function pref<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}
export function savePref(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // storage blocked
  }
}
export function nameWithOwner(url: string): string {
  return repoUrlOf(url).replace(/^https?:\/\/[^/]+\//, '');
}
export const repoArg = (url: string): string => (store.project?.forge === 'gitlab' ? repoUrlOf(url) : nameWithOwner(url));
export const pullVars = (it: GhPull) => pullPromptVars(store.project?.forge, it, nameWithOwner(it.url), repoArg(it.url));
export const reviewPrompt = (it: GhPull) => officePrompt('pull.review', pullVars(it));
const mergeVars = (it: GhPull, method: GhMergeMethod, deleteBranch: boolean) => ({ ...pullVars(it), merge: mergeCommand(store.project?.forge, it.number, method, deleteBranch, nameWithOwner(it.url), repoArg(it.url)) });
export const fixAndMergePrompt = (it: GhPull, method: GhMergeMethod, deleteBranch: boolean) => officePrompt('pull.fixMerge', mergeVars(it, method, deleteBranch));
export const fixConflictsPrompt = (it: GhPull, method: GhMergeMethod, deleteBranch: boolean) => officePrompt('pull.fixConflicts', mergeVars(it, method, deleteBranch));
export const pullContext = (it: GhPull) => officePrompt('pull.ask', pullVars(it));
export const issueContext = (it: GhIssue) => officePrompt('issue.ask', issueVars(it));
