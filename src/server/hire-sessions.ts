import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { HireSession } from '../shared/hire-session.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { hideOfficeText } from '../shared/prompts.js';
import { searchKey } from '../shared/search.js';
import { DROID_SESSIONS_DIR, sessionModel } from './droid-session.js';
import { NAMES } from './worker-runtime/contracts.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEADER = 4096;
// The opening hidden context often puts the first human prompt tens of KiB into the transcript.
const HEAD = 96 * 1024;
const TAIL = 32 * 1024;
const REVIEW = /^Review only\b/i;
const SUBAGENT = /^(?:Droid Office role: [^\n]+, subagent of [^\n]+ \(|# Task Tool Invocation\b)/;
type Entry = {
  file: string;
  id: string;
  stat: Stats;
  cwd?: Promise<string | undefined>;
  preview?: Promise<Preview | undefined>;
};
type Preview = { session: HireSession; search: string };
type Query = {
  cwd?: string;
  alias?: string;
  q: string;
  offset: number;
  limit: number;
  recent?: boolean;
  library?: boolean;
  crew?: boolean;
  workers?: ReadonlyMap<string, Pick<WorkerInfo, 'task' | 'lead'>>;
};
type Page = {
  sessions: HireSession[];
  more: boolean;
  total?: number;
  matching?: number;
  folders?: { cwd: string; count: number; onFloor?: boolean }[];
  allCount?: number;
};
type Row = Record<string, unknown>;

function parse(line: string): Row | undefined {
  try {
    const row = JSON.parse(line);
    if (typeof row?.type === 'string') return row;
  } catch {
    return undefined;
  }
}
function visible(row: Row) {
  return (row.visibility === undefined || row.visibility === 'both' || row.visibility === 'user_only') && !Object.keys(row).some((k) => k.startsWith('hook'));
}
function clean(text: unknown): string {
  if (typeof text !== 'string') return '';
  const plain = hideOfficeText(text, true)
    .replace(/!?\[([^\]\n]{1,256})\]\([^\s)]+\)/g, '$1')
    .replace(/data:[^\s"'<>]*;base64,[a-zA-Z0-9+/=]+|[a-zA-Z0-9+/]{256,}={0,2}/gi, '[attachment]')
    .replace(/\s+/g, ' ')
    .trim();
  if (UUID.test(plain) || /^(?:Droid Office (?:notice|delivery|role)\b|Skill "[^"]+" activated$|<system_instructions>|\[Request interrupted)/i.test(plain)) return '';
  return plain.slice(0, 320);
}
function textParts(m: Row): string[] {
  if (!Array.isArray(m.content)) return typeof m.content === 'string' ? [m.content] : [];
  return m.content.filter((part) => part?.type === 'text' && typeof part.text === 'string' && visible(part)).map((part) => part.text);
}
function outcome(reason: unknown) {
  switch (reason) {
    case 'completed':
    case 'stop':
      return 'Finished';
    case 'cancelled':
      return 'You stopped it';
    case 'process_exit':
      return 'Left mid-task';
    case 'model_provider_unreachable':
      return 'Provider unreachable';
    case 'model_request_rejected':
      return 'Request rejected';
    case 'model_authentication_failed':
      return 'Authentication failed';
    case 'model_rate_limited':
      return 'Rate limited';
    case 'model_usage_exhausted':
      return 'Usage exhausted';
    case 'error':
      return 'Turn failed';
  }
}
function timestamp(row: Row) {
  const ms = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}
async function chunk(handle: FileHandle, start: number, length: number) {
  const buffer = Buffer.allocUnsafe(length);
  const { bytesRead } = await handle.read(buffer, 0, length, start);
  return buffer.toString('utf8', 0, bytesRead);
}
function header(head: string, id: string) {
  const row = parse(head.split('\n', 1)[0]);
  if (row?.type !== 'session_start' || row.id !== id || row.callingSessionId || typeof row.cwd !== 'string' || !path.isAbsolute(row.cwd) || row.cwd.includes('\0')) return;
  return { cwd: row.cwd, title: clean(row.title), manual: row.isSessionTitleManuallySet === true, startedAt: timestamp(row) };
}
async function preview(handle: FileHandle, entry: Entry): Promise<Preview | undefined> {
  const { id, stat } = entry;
  const split = stat.size > HEAD + TAIL;
  const head = await chunk(handle, 0, split ? HEAD : stat.size);
  const start = header(head, id);
  if (!start) return;
  const lines = head.split('\n').slice(1);
  let tailStart = 0;
  if (split) {
    // A window boundary can cut through a JSONL record. Never parse a fragment as a message.
    lines.pop();
    tailStart = lines.length;
    lines.push(...(await chunk(handle, stat.size - TAIL - 1, TAIL + 1)).split('\n').slice(1));
  }
  const texts: string[] = [];
  const tail: NonNullable<HireSession['tail']> = [];
  let complete = !split;
  let { startedAt } = start;
  let updatedAt = Math.floor(stat.mtimeMs);
  let crew = REVIEW.test(start.title);
  let request = '';
  let lastRequest = '';
  let reply = '';
  let ended: string | undefined;
  for (const [i, line] of lines.entries()) {
    if (!line) continue;
    const row = parse(line);
    if (!row) {
      complete = false;
      ended = undefined;
      continue;
    }
    const inHead = !split || i < tailStart;
    const inTail = i >= tailStart;
    if (row.type === 'agent_turn_outcome' && inTail && visible(row)) ended = outcome(row.reason);
    if (row.type !== 'message') continue;
    if (inHead) startedAt ??= timestamp(row);
    const m = row.message as Row | undefined;
    if (!visible(row) || (m?.role !== 'user' && m?.role !== 'assistant') || !visible(m)) continue;
    if (m.userMessageSource && m.userMessageSource !== 'cli_tui' && m.userMessageSource !== 'desktop') continue;
    const parts = textParts(m);
    if (inHead && !request && m.role === 'user' && parts.some((part) => SUBAGENT.test(part.trimStart()))) crew = true;
    const text = parts.map(clean).filter(Boolean).join(' ').slice(0, 320);
    // A resumed turn can begin with a tool call before it produces any text.
    if (text || m.role === 'assistant') ended = undefined;
    if (!text) continue;
    texts.push(text);
    if (inTail) {
      updatedAt = timestamp(row) ?? updatedAt;
      tail.push({ role: m.role, text });
    }
    if (m.role === 'user') {
      if (inHead) request ||= text;
      if (inTail) lastRequest = text;
    } else if (inTail) reply = text;
  }
  if (!request && !lastRequest && !reply && (!split || !start.title)) return;
  const prompt = request.replace(/^(?:\/[\w-]+\s+)+/, '').trim();
  const generic = NAMES.includes(start.title) || /^(?:New Session|Untitled)$/i.test(start.title);
  const usePrompt = !start.manual && (generic || prompt.toLowerCase().startsWith(start.title.toLowerCase()));
  const title = (usePrompt && prompt.slice(0, 100)) || start.title || (request || lastRequest || reply).slice(0, 100);
  const session: HireSession = { id, cwd: start.cwd, title, updatedAt, request, reply };
  if (crew || REVIEW.test(request)) session.crew = true;
  if (tail.length) session.tail = tail.slice(-4);
  if (startedAt !== undefined) session.startedAt = startedAt;
  if (lastRequest) session.lastRequest = lastRequest;
  if (complete) session.messages = texts.length;
  if (ended) session.outcome = ended;
  return { session, search: searchKey([title, start.cwd, ...texts].join('\n')) };
}

async function read<T>(entry: Entry, fn: (handle: FileHandle, entry: Entry) => Promise<T>): Promise<T | undefined> {
  const handle = await open(entry.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== entry.stat.ino || stat.dev !== entry.stat.dev || (await realpath(entry.file)) !== entry.file) return;
    return await fn(handle, entry);
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}
async function settings(entry: Entry) {
  const file = path.join(path.dirname(entry.file), `${entry.id}.settings.json`);
  const stat = await lstat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 1024 * 1024) return;
  return read({ file, stat, id: entry.id }, async (handle) => sessionModel(await chunk(handle, 0, stat.size)));
}
async function details(entry: Entry, session: HireSession): Promise<HireSession> {
  // A worktree may disappear without the transcript changing. Check only the returned page.
  const exists = stat(session.cwd).then(
    (s) => s.isDirectory(),
    (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? false : undefined),
  );
  const [choice, cwdExists] = await Promise.all([settings(entry), exists]);
  return { ...session, ...choice, ...(cwdExists !== undefined ? { cwdExists } : {}) };
}
async function scopedPreview(entry: Entry, cwd?: string, alias?: string) {
  // Project names are lossy encodings and can outlive the checkout. Match the original header instead.
  if (cwd && !entry.preview) {
    entry.cwd ??= read(entry, async (handle) => {
      const head = await chunk(handle, 0, HEADER);
      return header(head.includes('\n') ? head : await chunk(handle, 0, HEAD), entry.id)?.cwd;
    });
    const dir = await entry.cwd;
    if (!dir || (dir !== cwd && dir !== alias)) return;
  }
  const item = await (entry.preview ??= read(entry, preview));
  return !cwd || item?.session.cwd === cwd || item?.session.cwd === alias ? item : undefined;
}
function* batches<T>(items: T[]) {
  for (let i = 0; i < items.length; i += 24) yield items.slice(i, i + 24);
}
async function children(dir: string) {
  return readdir(dir, { withFileTypes: true }).catch(() => []);
}

export class HireSessions {
  private cache = new Map<string, Entry>();
  private pending?: Promise<Entry[]>;
  constructor(private root = DROID_SESSIONS_DIR) {}

  private async scan(wanted?: string) {
    const entries = new Map<string, Entry>();
    for (const dir of [path.dirname(this.root), this.root]) if (!(await lstat(dir).catch(() => undefined))?.isDirectory()) return [];
    const root = await realpath(this.root).catch(() => undefined);
    if (!root) return [];
    const dirs = (await children(root)).filter((d) => d.isDirectory());
    const files: { file: string; id: string }[] = [];
    for (const batch of batches(dirs)) {
      await Promise.all(
        batch.map(async (dir) => {
          const folder = path.join(root, dir.name);
          if (wanted) {
            files.push({ file: path.join(folder, `${wanted}.jsonl`), id: wanted });
            return;
          }
          for (const child of await children(folder)) {
            if (!child.isFile() || !child.name.endsWith('.jsonl')) continue;
            const id = child.name.slice(0, -6);
            if (UUID.test(id)) files.push({ file: path.join(folder, child.name), id });
          }
        }),
      );
    }
    for (const batch of batches(files)) {
      await Promise.all(
        batch.map(async ({ file, id }) => {
          const stat = await lstat(file).catch(() => undefined);
          if (!stat?.isFile() || !stat.size) return;
          const old = this.cache.get(file);
          const unchanged = old && old.stat.ino === stat.ino && old.stat.ctimeMs === stat.ctimeMs && old.stat.mtimeMs === stat.mtimeMs && old.stat.size === stat.size;
          entries.set(file, unchanged ? old : { file, id, stat });
        }),
      );
    }
    if (!wanted) this.cache = entries;
    return [...entries.values()].sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || a.file.localeCompare(b.file));
  }
  private index() {
    return (this.pending ??= this.scan().finally(() => (this.pending = undefined)));
  }
  async resolve(id: string): Promise<HireSession | undefined> {
    if (typeof id !== 'string' || !UUID.test(id)) return;
    // Probe one filename per project, still choosing the newest copy if the UUID occurs twice.
    const entry = this.pending ? (await this.pending).find((item) => item.id === id) : (await this.scan(id))[0];
    if (!entry) return;
    const item = await read(entry, preview);
    if (item) return details(entry, item.session);
  }
  async list({ cwd, alias, q, offset, limit, recent, library, crew, workers }: Query): Promise<Page> {
    const matches: { entry: Entry; session: HireSession }[] = [];
    const folders = library ? new Map<string, number>() : undefined;
    const seen = new Set<string>();
    const words = searchKey(q).split(' ').filter(Boolean);
    let total = 0;
    for (const batch of batches(await this.index())) {
      const previews = await Promise.all(batch.map((entry) => scopedPreview(entry, library ? undefined : cwd, alias)));
      for (const [index, item] of previews.entries()) {
        if (!item || seen.has(item.session.id)) continue;
        const { session, search } = item;
        const worker = workers?.get(session.id);
        const isCrew = session.crew || !!worker?.lead;
        if (isCrew && !crew) continue;
        seen.add(session.id);
        if (folders) folders.set(session.cwd, (folders.get(session.cwd) ?? 0) + 1);
        if (cwd && session.cwd !== cwd && session.cwd !== alias) continue;
        total++;
        const summary = clean(worker?.task?.summary);
        const haystack = summary ? `${search} ${searchKey(summary)}` : search;
        if (!words.every((word) => haystack.includes(word))) continue;
        matches.push({ entry: batch[index], session: worker ? { ...session, ...(summary && { summary }), ...(isCrew && { crew: true }) } : session });
      }
      if (recent && matches.length > limit) break;
    }
    // File mtimes can change on sync, so order actual activity before slicing the requested page.
    matches.sort((a, b) => b.session.updatedAt - a.session.updatedAt);
    const sessions = await Promise.all(matches.slice(offset, offset + limit).map(({ entry, session }) => details(entry, session)));
    const page: Page = { sessions, more: matches.length > offset + limit };
    if (recent && page.more) return page;
    page.total = total;
    page.matching = matches.length;
    if (folders) {
      page.folders = Array.from(folders, ([cwd, count]) => ({ cwd, count }));
      page.allCount = seen.size;
    }
    return page;
  }
}
export const hireSessions = new HireSessions();
export async function resolveHireSession(id: string): Promise<HireSession | undefined> {
  return hireSessions.resolve(id);
}
