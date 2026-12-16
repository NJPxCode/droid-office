import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { HireSession } from '../shared/hire-session.js';
import { hideOfficeText } from '../shared/prompts.js';
import { searchKey } from '../shared/search.js';
import { DROID_SESSIONS_DIR, sessionModel } from './droid-session.js';
import { NAMES } from './worker-runtime/contracts.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEADER = 4096;
// The opening hidden context often puts the first human prompt tens of KiB into the transcript.
const HEAD = 96 * 1024;
const TAIL = 32 * 1024;
type Entry = {
  file: string;
  id: string;
  stat: Stats;
  cwd?: Promise<string | undefined>;
  preview?: Promise<HireSession | undefined>;
};
type Query = { cwd?: string; alias?: string; q: string; offset: number; limit: number };
type Row = Record<string, unknown>;

function parse(line: string): Row | undefined {
  try {
    return JSON.parse(line);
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
function message(line: string, role: 'user' | 'assistant'): string {
  const row = parse(line);
  if (row?.type !== 'message' || !visible(row)) return '';
  const m = row.message as Row | undefined;
  if (m?.role !== role || !visible(m) || (m.userMessageSource && m.userMessageSource !== 'cli_tui' && m.userMessageSource !== 'desktop')) return '';
  if (!Array.isArray(m.content)) return clean(m.content);
  return m.content
    .filter((part) => part?.type === 'text' && visible(part))
    .map((part) => clean(part.text))
    .filter(Boolean)
    .join(' ')
    .slice(0, 320);
}
async function chunk(handle: FileHandle, start: number, length: number) {
  const buffer = Buffer.allocUnsafe(length);
  const { bytesRead } = await handle.read(buffer, 0, length, start);
  return buffer.toString('utf8', 0, bytesRead);
}
function header(head: string, id: string) {
  const row = parse(head.split('\n', 1)[0]);
  if (row?.type !== 'session_start' || row.id !== id || row.callingSessionId || typeof row.cwd !== 'string' || !path.isAbsolute(row.cwd) || row.cwd.includes('\0')) return;
  return { cwd: row.cwd, title: clean(row.title), manual: row.isSessionTitleManuallySet === true };
}
async function preview(handle: FileHandle, entry: Entry): Promise<HireSession | undefined> {
  const { id, stat } = entry;
  const split = stat.size > HEAD + TAIL;
  const head = await chunk(handle, 0, split ? HEAD : stat.size);
  const start = header(head, id);
  if (!start) return;
  const first = head.split('\n').slice(1);
  let last = first;
  if (split) {
    // A window boundary can cut through a JSONL record. Never parse a fragment as a message.
    first.pop();
    last = (await chunk(handle, stat.size - TAIL - 1, TAIL + 1)).split('\n').slice(1);
  }
  let request = '';
  for (const line of first) if ((request = message(line, 'user'))) break;
  let reply = '';
  for (let i = last.length - 1; i >= 0; i--) {
    if (!request) request = message(last[i], 'user');
    if (!reply) reply = message(last[i], 'assistant');
    if (request && reply) break;
  }
  if (!request && !reply && (!split || !start.title)) return;
  const prompt = request.replace(/^(?:\/[\w-]+\s+)+/, '').trim();
  const generic = NAMES.includes(start.title) || /^(?:New Session|Untitled)$/i.test(start.title);
  const usePrompt = !start.manual && (generic || prompt.toLowerCase().startsWith(start.title.toLowerCase()));
  const title = (usePrompt && prompt.slice(0, 100)) || start.title || (request || reply).slice(0, 100);
  return { id, cwd: start.cwd, title, updatedAt: Math.floor(stat.mtimeMs), request, reply };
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
async function withSettings(entry: Entry, session: HireSession): Promise<HireSession> {
  const file = path.join(path.dirname(entry.file), `${session.id}.settings.json`);
  const stat = await lstat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 1024 * 1024) return session;
  const choice = await read({ file, stat, id: session.id }, async (handle) => sessionModel(await chunk(handle, 0, stat.size)));
  return { ...session, ...choice };
}
async function summary(entry: Entry, cwd?: string, alias?: string) {
  // Project names are lossy encodings and can outlive the checkout. Match the original header instead.
  if (cwd && !entry.preview) {
    entry.cwd ??= read(entry, async (handle) => {
      const head = await chunk(handle, 0, HEADER);
      return header(head.includes('\n') ? head : await chunk(handle, 0, HEAD), entry.id)?.cwd;
    });
    const dir = await entry.cwd;
    if (!dir || (dir !== cwd && dir !== alias)) return;
  }
  const session = await (entry.preview ??= read(entry, preview));
  return !cwd || session?.cwd === cwd || session?.cwd === alias ? session : undefined;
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

  private async scan() {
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
    this.cache = entries;
    return [...entries.values()].sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || a.file.localeCompare(b.file));
  }
  private index() {
    return (this.pending ??= this.scan().finally(() => (this.pending = undefined)));
  }
  async resolve(id: string): Promise<HireSession | undefined> {
    if (typeof id !== 'string' || !UUID.test(id)) return;
    const entry = (await this.index()).find((item) => item.id === id);
    if (!entry) return;
    const session = await read(entry, preview);
    if (session) return withSettings(entry, session);
  }
  async list({ cwd, alias, q, offset, limit }: Query) {
    const sessions: Promise<HireSession>[] = [];
    const seen = new Set<string>();
    const needle = searchKey(q);
    for (const batch of batches(await this.index())) {
      const summaries = await Promise.all(batch.map((entry) => summary(entry, cwd, alias)));
      for (const [index, session] of summaries.entries()) {
        if (!session || seen.has(session.id)) continue;
        if (needle && ![session.title, session.cwd, session.request, session.reply].some((s) => searchKey(s).includes(needle))) continue;
        seen.add(session.id);
        if (seen.size <= offset) continue;
        if (sessions.length === limit) return { sessions: await Promise.all(sessions), more: true };
        sessions.push(withSettings(batch[index], session));
      }
    }
    return { sessions: await Promise.all(sessions), more: false };
  }
}
export const hireSessions = new HireSessions();
export async function resolveHireSession(id: string): Promise<HireSession | undefined> {
  return hireSessions.resolve(id);
}
