import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readFile, readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { editedFilePaths } from '../shared/thread-diff.js';
import { IMAGE_PLACEHOLDER, pageRows, presentThread, THREAD_MODEL_VERSION, type ThreadFileText, type ThreadPresentation, type ThreadRow } from '../shared/thread-presentation.js';
import type { ThreadEntry, ThreadImage } from '../shared/worker-thread.js';
import { LABEL_TEXT_CHARS } from '../shared/worker-labels.js';
import { hideOfficeText, OFFICE_SAYS } from '../shared/prompts.js';
import { DROID_SESSIONS_DIR } from './droid-session.js';
import { imageAddress, imageAt, imageRef, IMAGES_PER_ENTRY, promptPictures } from './thread-images.js';
import { entryBytes, pageEntries } from './thread-page.js';
import { WorkspaceTexts } from './thread-workspace.js';
const FIELD_CHARS = 12_000;
const LINE_BYTES = 4 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
const TRUNCATED = '\n[… truncated]';
const SESSION_ID = /^[a-zA-Z0-9-]{1,160}$/;
const OFFICE_MESSAGE = /^Droid Office (?:notice|delivery)\b/;
export type ThreadSession = { sessionId: string; cwd: string; since?: number; drops?: string; transcript?: string };
export type ThreadPage = { sessionId?: string; entries: ThreadEntry[]; hasMore: boolean; presentation?: ThreadPresentation; error?: string };
export type ThreadNarrationRecord = { id: string; role: 'user' | 'assistant'; text: string; at?: number };
export type ThreadNarrationRead = { file?: string; rebuilt: boolean; records: ThreadNarrationRecord[] };
type Projection = { text: string; since: number; entries: ThreadEntry[]; tools: Map<string, ThreadEntry>; bytes: number; seq: number; dropped: boolean; before: number; drops?: string; blocked?: string; lastAt?: number };
type CachedSession = {
  file?: string;
  fileStamp?: string;
  stamp?: string;
  inode?: string;
  size: number;
  position: number;
  pending: Buffer;
  pendingBytes: number;
  oversized: boolean;
  head: Buffer;
  tail: Buffer;
  projection: Projection;
  refresh?: Promise<void>;
  pages: Map<number, Promise<ThreadPage>>;
  rows?: { key: string; rows: ThreadRow[] };
  editedPaths?: { stamp: string; paths: string[] };
  latestPage?: { key: string; page: ThreadPage; checkedAt: number };
  linked?: { at: number; count: number };
};
const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
function clean(value: unknown, limit = FIELD_CHARS, byOwner = false): string {
  if (typeof value !== 'string') return '';
  const text = hideOfficeText(value, byOwner)
    .replace(/data:[^\s"'<>]*;base64,[a-zA-Z0-9+/=\s]+/gi, '[attachment omitted]')
    .replace(/[a-zA-Z0-9+/]{256,}={0,2}/g, '[binary data omitted]')
    .trim();
  return text.length > limit ? text.slice(0, limit) + TRUNCATED : text;
}
const pretty = (value: unknown): string =>
  clean(JSON.stringify(value, (key, item: unknown) => (/^(signature|signatureProvider|encrypted.*|system.?prompt|systemInfo.*|hook.*|userMessageSource|data)$/i.test(key) ? undefined : typeof item === 'string' ? clean(item) : item), 2));
function contentText(content: unknown): string {
  if (typeof content === 'string') return clean(content);
  if (!Array.isArray(content)) return '';
  return clean(
    content
      .slice(0, 1024)
      .map((part) => {
        const p = object(part);
        return p.type === 'text' ? clean(p.text) : p.type === 'image' ? IMAGE_PLACEHOLDER : '';
      })
      .filter(Boolean)
      .join('\n'),
  );
}
function pictureStandIn(content: unknown): boolean {
  if (typeof content !== 'string' || !content.startsWith('{"type":"image"')) return false;
  try {
    const part = object(JSON.parse(content));
    return part.type === 'image' && object(part.source).type === 'base64';
  } catch {
    return false;
  }
}
function stamp(row: Record<string, unknown>): { at?: number } {
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
  return Number.isFinite(at) ? { at } : {};
}
const leaf = (name = '') => name.split(/[.:/]/).at(-1)?.toLowerCase() ?? '';
const projection = (before = Infinity, since = 0, drops?: string): Projection => ({ text: '', since, entries: [], tools: new Map(), bytes: 0, seq: 0, dropped: false, before, drops });
function visibleMessage(row: Record<string, unknown>): { message: Record<string, unknown>; role: 'user' | 'assistant' } | undefined {
  if (row.type !== 'message') return;
  const message = object(row.message);
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return;
  if ([message, row].some((item) => Object.keys(item).some((key) => key.startsWith('hook')))) return;
  if ([message.visibility, row.visibility].some((value) => value !== undefined && value !== 'both' && value !== 'user_only')) return;
  if (message.userMessageSource && message.userMessageSource !== 'cli_tui') return;
  if (role === 'user' && message.visibility === 'user_only' && /^Skill "[^"\r\n]+" activated$/.test(contentText(message.content))) return;
  return { message, role };
}
export class WorkerThreadReader {
  private sessions = new Map<string, CachedSession>();
  private discoveries = new Map<string, Promise<string | undefined>>();
  private childScans = new Map<string, Promise<Map<string, string>>>();
  private revision = 0;
  private files = new WorkspaceTexts();
  private heads = new Map<string, { calling?: string; tool?: string }>();
  constructor(
    private root = DROID_SESSIONS_DIR,
    private limits = { sessions: 16, entries: 1000, bytes: 2 * 1024 * 1024 },
    private textOnly = false,
  ) {}
  sessionPathsSync(source: ThreadSession): { file?: string; dir: string; root: string } | undefined {
    const { sessionId, cwd, transcript } = source;
    if (!SESSION_ID.test(sessionId) || !path.isAbsolute(cwd)) return undefined;
    const name = `${sessionId}.jsonl`;
    const key = JSON.stringify([cwd, sessionId, source.since ?? 0]);
    const cached = this.sessions.get(key)?.file;
    if (cached && existsSync(cached)) return { file: cached, dir: path.dirname(cached), root: this.root };
    if (transcript && path.basename(transcript) === name) {
      const rel = path.relative(this.root, transcript);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return { ...(existsSync(transcript) ? { file: transcript } : {}), dir: path.dirname(transcript), root: this.root };
    }
    const dir = path.join(this.root, cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
    const guess = path.join(dir, name);
    return { ...(existsSync(guess) ? { file: guess } : {}), dir, root: this.root };
  }
  async sessionPaths(source: ThreadSession): Promise<{ file?: string; dir: string; root: string } | undefined> {
    const { sessionId, cwd, transcript } = source;
    if (!SESSION_ID.test(sessionId) || !path.isAbsolute(source.cwd)) return undefined;
    const known = this.sessions.get(JSON.stringify([cwd, sessionId, source.since ?? 0]))?.file;
    const file = known && existsSync(known) ? known : await this.find(source);
    if (file) return { file, dir: path.dirname(file), root: this.root };
    const name = `${sessionId}.jsonl`;
    if (transcript && path.basename(transcript) === name) {
      const rel = path.relative(this.root, transcript);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return { dir: path.dirname(transcript), root: this.root };
    }
    const canonical = await realpath(cwd).catch(() => cwd);
    const dirs = [cwd, canonical].map((p) => path.join(this.root, p.replace(/[^a-zA-Z0-9-]/g, '-')));
    return { dir: dirs.find((d) => existsSync(d)) ?? dirs[1], root: this.root };
  }
  async readText(source: ThreadSession): Promise<string | undefined> {
    const page = await this.read(source);
    if (page.error) return;
    return this.sessions.get(JSON.stringify([source.cwd, source.sessionId, source.since ?? 0]))?.projection.text;
  }
  async readTextWithStamp(source: ThreadSession): Promise<{ text: string; stamp?: string } | undefined> {
    const page = await this.read(source);
    if (page.error) return;
    const cached = this.sessions.get(JSON.stringify([source.cwd, source.sessionId, source.since ?? 0]));
    return !cached?.projection.text ? undefined : { text: cached.projection.text, stamp: cached.stamp };
  }
  narrationCursor(source: ThreadSession) {
    const state = this.empty(source.since);
    const occurrences = new Map<string, number>();
    return async (): Promise<ThreadNarrationRead> => {
      const records: (ThreadNarrationRecord & { synthetic?: true })[] = [];
      const collect = (line: string) => {
        let row: Record<string, unknown>;
        try {
          row = object(JSON.parse(line));
        } catch {
          return;
        }
        const visible = visibleMessage(row);
        if (!visible) return;
        const { message, role } = visible;
        const when = stamp(row);
        const { at } = when;
        if (source.since && (at ?? 0) < source.since) return;
        const parts =
          typeof message.content === 'string'
            ? [message.content]
            : Array.isArray(message.content)
              ? message.content
                  .slice(0, 1024)
                  .map(object)
                  .filter((part) => part.type === 'text')
                  .map((part) => part.text)
              : [];
        const text = clean(
          parts
            .map((part) => clean(part, FIELD_CHARS, role === 'user'))
            .filter(Boolean)
            .join('\n'),
        );
        if (!text || (role === 'user' && OFFICE_MESSAGE.test(text))) return;
        const id = clean(row.id, 160);
        const hash = () =>
          createHash('sha256')
            .update(JSON.stringify([row.seq, row.parentId, at, role, text]))
            .digest('base64url');
        records.push({ id: id || hash(), role, text, ...when, ...(!id ? { synthetic: true } : {}) });
      };
      const rebuilt = await this.refresh(state, source, collect);
      if (rebuilt) occurrences.clear();
      return {
        file: state.file,
        rebuilt,
        records: records.map(({ synthetic, ...record }) => {
          if (!synthetic) return record;
          const n = (occurrences.get(record.id) ?? 0) + 1;
          occurrences.set(record.id, n);
          return { ...record, id: `record:${record.id}:${n}` };
        }),
      };
    };
  }
  async read(source: ThreadSession, before?: number, busy = false, deferWorkspace?: (delayMs: number) => void): Promise<ThreadPage> {
    const { sessionId, cwd } = source;
    if (!SESSION_ID.test(sessionId) || !path.isAbsolute(cwd)) return this.unavailable();
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) return this.unavailable('Invalid conversation page.');
    const key = JSON.stringify([cwd, sessionId, source.since ?? 0]);
    let cached = this.sessions.get(key);
    if (!cached) {
      while (this.sessions.size >= this.limits.sessions) {
        const idle = [...this.sessions].find(([, item]) => !item.refresh && !item.pages.size);
        if (!idle) return this.unavailable('Conversation reader is busy. Try again shortly.');
        this.sessions.delete(idle[0]);
      }
      void ((cached = this.empty(source.since, source.drops)), this.sessions.set(key, cached));
    }
    void (this.sessions.delete(key), this.sessions.set(key, cached));
    const state = cached;
    try {
      if (!state.refresh)
        state.refresh = this.refresh(state, source)
          .then(() => undefined)
          .finally(() => (state.refresh = undefined));
      await state.refresh;
      if (!state.file) return this.unavailable('The local conversation file is not available yet.');
      const oldest = state.projection.entries[0]?.seq ?? Infinity;
      if (before === undefined || !state.projection.dropped || before > oldest) {
        if (!this.textOnly) await this.linkChildren(state, sessionId);
        const revision = `${state.stamp}:${busy}:${state.linked?.count ?? 0}:`;
        // PTY frames update the live phase much more often than diff anchors.
        // Recheck the transcript on every frame, and workspace files at least
        // once a second during a burst. Explicit reads always validate both.
        const latest = state.latestPage;
        if (deferWorkspace && before === undefined && latest?.key.startsWith(revision)) {
          const remaining = latest.checkedAt + 1000 - performance.now();
          if (remaining > 0) {
            if (state.editedPaths?.paths.length) deferWorkspace(remaining);
            return latest.page;
          }
        }
        let files: Awaited<ReturnType<WorkspaceTexts['read']>> | undefined;
        if (!this.textOnly) {
          const stampKey = state.stamp ?? '';
          if (state.editedPaths?.stamp !== stampKey) state.editedPaths = { stamp: stampKey, paths: editedFilePaths(state.projection.entries) };
          files = await this.files.read(cwd, state.editedPaths.paths);
        }
        const key = revision + (files?.key ?? '');
        if (state.rows?.key !== key) state.rows = { key, rows: presentThread(state.projection.entries, busy, { fileText: files?.text }) };
        if (before === undefined) {
          if (state.latestPage?.key !== key) state.latestPage = { key, checkedAt: performance.now(), page: { sessionId, ...this.page(state.projection, undefined, state.rows.rows) } };
          else state.latestPage.checkedAt = performance.now();
          return state.latestPage.page;
        }
        return { sessionId, ...this.page(state.projection, before, state.rows.rows) };
      }
      let page = state.pages.get(before);
      if (!page) {
        if (state.pages.size >= 4) return this.unavailable('Conversation reader is busy. Try again shortly.');
        void ((page = this.older(state.file, sessionId, before, source.drops, cwd).finally(() => state.pages.delete(before))), state.pages.set(before, page));
      }
      return await page;
    } catch {
      if (this.sessions.get(key) === state) this.sessions.delete(key);
      return this.unavailable('The local conversation could not be read. Try again shortly.');
    }
  }
  private async linkChildren(state: CachedSession, sessionId: string, now = Date.now()): Promise<void> {
    if (!state.file) return;
    const open = state.projection.entries.filter((e) => e.kind === 'tool' && leaf(e.name) === 'task' && !e.child);
    const count = state.projection.entries.length - open.length;
    if (!open.length || (state.linked && now - state.linked.at < 1000 && state.linked.count === count)) return;
    const file = state.file;
    const projection = state.projection;
    let scan = this.childScans.get(file);
    if (!scan) {
      scan = this.children(path.dirname(file), sessionId).finally(() => this.childScans.delete(file));
      this.childScans.set(file, scan);
    }
    const found = await scan;
    if (state.projection !== projection) return;
    let linked = 0;
    for (const entry of open) {
      const child = found.get(entry.id.slice('tool:'.length));
      if (!child) continue;
      void ((state.projection.bytes -= entryBytes(entry)), (entry.child = child), (state.projection.bytes += entryBytes(entry)), linked++);
    }
    state.linked = { at: now, count: count + linked };
  }
  private async children(dir: string, sessionId: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const names = await readdir(dir).catch(() => [] as string[]);
    // Collect hits before admitting misses, or a directory larger than the cache evicts every hit in turn.
    const files = names.filter((name) => name.endsWith('.jsonl') && name !== `${sessionId}.jsonl` && SESSION_ID.test(name.slice(0, -'.jsonl'.length))).map((name) => path.join(dir, name));
    const heads = files.map((file) => this.heads.get(file));
    const missing = heads.flatMap((head, i) => (head ? [] : [i]));
    for (let i = 0; i < missing.length; i += 8) {
      await Promise.all(
        missing.slice(i, i + 8).map(async (index) => {
          heads[index] = await this.head(files[index]);
        }),
      );
    }
    for (const [i, head] of heads.entries()) {
      if (head?.calling === sessionId && head.tool) out.set(head.tool, path.basename(files[i], '.jsonl'));
    }
    return out;
  }
  private async head(file: string): Promise<{ calling?: string; tool?: string } | undefined> {
    const known = this.heads.get(file);
    if (known) return known;
    const handle = await open(file, 'r').catch(() => undefined);
    if (!handle) return undefined;
    try {
      let chunk = await this.bytes(handle, 0, 4096);
      if (chunk.length === 4096 && !chunk.includes(10)) chunk = await this.bytes(handle, 0, CHUNK_BYTES);
      const newline = chunk.indexOf(10);
      if (newline < 0) return undefined;
      let start: Record<string, unknown>;
      try {
        start = object(JSON.parse(chunk.subarray(0, newline).toString('utf8')));
      } catch {
        start = {};
      }
      const head = start.type === 'session_start' ? { calling: clean(start.callingSessionId, 160) || undefined, tool: clean(start.callingToolUseId, 160) || undefined } : {};
      if (this.heads.size >= 4096) this.heads.delete(this.heads.keys().next().value!);
      return this.heads.set(file, head), head;
    } finally {
      await handle.close();
    }
  }
  async childSession(source: ThreadSession, child: string): Promise<ThreadSession | undefined> {
    if (!SESSION_ID.test(child) || child === source.sessionId || !SESSION_ID.test(source.sessionId) || !path.isAbsolute(source.cwd)) return undefined;
    const parent = this.sessions.get(JSON.stringify([source.cwd, source.sessionId, source.since ?? 0]))?.file ?? (await this.find(source));
    if (!parent) return undefined;
    const file = path.join(path.dirname(parent), `${child}.jsonl`);
    const head = await this.head(file);
    return head?.calling !== source.sessionId ? undefined : { sessionId: child, cwd: source.cwd, transcript: file, ...(source.drops ? { drops: source.drops } : {}) };
  }
  async rewindPoint(source: ThreadSession, entryId: string): Promise<{ number: number; preview: string; text: string } | undefined> {
    const selected = /^(.*):(?:text|\d+)$/.exec(entryId);
    if (!selected || entryId.length > 170) return undefined;
    const recordId = selected[1];
    const file = await this.find(source);
    if (!file) return undefined;
    const raw = await readFile(file, 'utf8').catch(() => undefined);
    if (!raw) return undefined;
    let found: { number: number; preview: string; text: string } | undefined;
    for (const line of raw.split('\n')) {
      if (!line.includes(recordId)) continue;
      let row: Record<string, unknown>;
      try {
        row = object(JSON.parse(line));
      } catch {
        continue;
      }
      if (row.type !== 'message' || clean(row.id, 160) !== recordId) continue;
      const message = object(row.message);
      if (message.role !== 'user' || Object.keys(message).some((key) => key.startsWith('hook'))) return undefined;
      if (message.visibility !== undefined && message.visibility !== 'both' && message.visibility !== 'user_only') return undefined;
      const suffix = entryId.slice(recordId.length + 1);
      if (suffix === 'text' ? typeof message.content !== 'string' : object(Array.isArray(message.content) ? message.content[Number(suffix)] : undefined).type !== 'text') return undefined;
      const full = clean(contentText(message.content), FIELD_CHARS, true);
      const sent = await promptPictures(full, source.drops);
      const text = sent ? sent.text : full;
      const preview = clean(full, 1000).replace(/\s+/g, ' ').trim();
      if (!preview) return undefined;
      if (typeof row.seq !== 'number' || !Number.isSafeInteger(row.seq) || row.seq < 0 || found) return undefined;
      found = { number: row.seq + 1, preview, text };
    }
    return found;
  }
  private unavailable(error = 'Conversation is unavailable for this worker.'): ThreadPage {
    return { entries: [], hasMore: false, error };
  }
  private empty(since = 0, drops?: string): CachedSession {
    return {
      size: 0,
      position: 0,
      pending: Buffer.alloc(0),
      pendingBytes: 0,
      oversized: false,
      head: Buffer.alloc(0),
      tail: Buffer.alloc(0),
      projection: projection(Infinity, since, drops),
      pages: new Map(),
      rows: undefined,
      editedPaths: undefined,
      latestPage: undefined,
      linked: undefined,
    };
  }
  private find(source: ThreadSession): Promise<string | undefined> {
    const key = JSON.stringify([source.cwd, source.sessionId, source.transcript]);
    const pending = this.discoveries.get(key);
    if (pending) return pending;
    const lookup = this.locate(source).finally(() => this.discoveries.delete(key));
    this.discoveries.set(key, lookup);
    return lookup;
  }
  private async locate({ sessionId, cwd, transcript }: ThreadSession): Promise<string | undefined> {
    const name = `${sessionId}.jsonl`;
    if (transcript && path.basename(transcript) === name) {
      const rel = path.relative(this.root, transcript);
      const inside = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      if (
        inside &&
        (await stat(transcript).then(
          (s) => s.isFile(),
          () => false,
        ))
      )
        return transcript;
    }
    const canonical = await realpath(cwd).catch(() => cwd);
    for (const directory of new Set([cwd, canonical])) {
      const guess = path.join(this.root, directory.replace(/[^a-zA-Z0-9-]/g, '-'), name);
      if (
        await stat(guess).then(
          (s) => s.isFile(),
          () => false,
        )
      )
        return guess;
    }
    for (const directory of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!directory.isDirectory()) continue;
      const file = path.join(this.root, directory.name, name);
      const handle = await open(file, 'r').catch(() => undefined);
      if (!handle) continue;
      try {
        const head = await this.bytes(handle, 0, CHUNK_BYTES);
        const newline = head.indexOf(10);
        if (newline < 0) continue;
        const start = object(JSON.parse(head.subarray(0, newline).toString('utf8')));
        if (start.type === 'session_start' && typeof start.cwd === 'string' && (start.cwd === cwd || (await realpath(start.cwd).catch(() => start.cwd)) === canonical)) return file;
      } catch {
        // An incomplete header can be retried on the next read.
      } finally {
        await handle.close();
      }
    }
    return undefined;
  }
  private async refresh(state: CachedSession, source: ThreadSession, record?: (line: string, offset: number) => void): Promise<boolean> {
    state.file ??= await this.find(source);
    if (!state.file) return false;
    const handle = await open(state.file, 'r');
    try {
      const info = await handle.stat({ bigint: true });
      const size = Number(info.size);
      const inode = `${info.dev}:${info.ino}`;
      const stamp = `${inode}:${size}:${info.mtimeNs}:${info.ctimeNs}`;
      // Even nanosecond timestamps can coincide on a coarse filesystem.
      let reset = state.inode !== inode || size < state.size || (size === state.size && stamp !== state.fileStamp);
      if (!reset) {
        const [head, tail] = await Promise.all([this.bytes(handle, 0, state.head.length), this.bytes(handle, state.position - state.tail.length, state.tail.length)]);
        reset = !head.equals(state.head) || !tail.equals(state.tail);
        if (!reset && stamp === state.fileStamp) return false;
      }
      if (reset) {
        state.position = state.pendingBytes = 0;
        state.pending = Buffer.alloc(0);
        state.oversized = false;
        state.linked = undefined;
        state.projection = projection(Infinity, state.projection.since, state.projection.drops);
      }
      void (await this.consume(handle, state, size, record), (state.head = await this.bytes(handle, 0, Math.min(256, state.position))));
      state.tail = await this.bytes(handle, Math.max(0, state.position - 256), Math.min(256, state.position));
      state.inode = inode;
      state.size = size;
      state.fileStamp = stamp;
      state.stamp = `${stamp}:${++this.revision}`;
      return reset;
    } finally {
      await handle.close();
    }
  }
  private async bytes(handle: FileHandle, position: number, size: number): Promise<Buffer> {
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, position);
    return buffer.subarray(0, bytesRead);
  }
  private async consume(handle: FileHandle, state: CachedSession, end: number, record?: (line: string, offset: number) => void): Promise<void> {
    while (state.position < end) {
      const chunk = await this.bytes(handle, state.position, Math.min(CHUNK_BYTES, end - state.position));
      if (!chunk.length) break;
      const chunkStart = state.position;
      state.position += chunk.length;
      let start = 0;
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, start)) {
        const part = chunk.subarray(start, at);
        if (!state.oversized && state.pendingBytes + part.length <= LINE_BYTES) {
          const line = state.pendingBytes ? Buffer.concat([state.pending.subarray(0, state.pendingBytes), part]).toString('utf8') : part.toString('utf8');
          const offset = chunkStart + start - state.pendingBytes;
          if (record) record(line, offset);
          else await this.record(state.projection, line, offset);
        } else if (!record) this.add(state.projection, { id: `oversized:${state.projection.seq}`, role: 'system', kind: 'notice', text: 'A conversation record was too large to display.' });
        if (state.pendingBytes) state.pending = Buffer.alloc(0);
        void ((state.pendingBytes = 0), (state.oversized = false), (start = at + 1));
      }
      if (start === chunk.length || state.oversized) continue;
      const needed = state.pendingBytes + chunk.length - start;
      if (needed > LINE_BYTES) {
        void ((state.pending = Buffer.alloc(0)), (state.pendingBytes = 0), (state.oversized = true));
        continue;
      }
      // Grow geometrically instead of recopying a multi-MiB image for each chunk.
      if (needed > state.pending.length) {
        const buffer = Buffer.alloc(Math.min(LINE_BYTES, Math.max(needed, state.pending.length * 2)));
        state.pending.copy(buffer, 0, 0, state.pendingBytes);
        state.pending = buffer;
      }
      chunk.copy(state.pending, state.pendingBytes, start);
      state.pendingBytes = needed;
    }
    // The final unterminated record stays pending, and is never parsed until its newline arrives.
  }
  private trim(state: Projection): void {
    while (state.entries.length > this.limits.entries || state.bytes > this.limits.bytes) {
      const removed = state.entries.shift();
      if (!removed) break;
      state.bytes -= entryBytes(removed);
      if (removed.kind === 'tool') state.tools.delete(removed.id);
      state.dropped = true;
    }
  }
  private add(state: Projection, value: Omit<ThreadEntry, 'seq'>): void {
    const entry = { ...value, seq: state.seq++ };
    if (entry.seq >= state.before) return;
    void (state.entries.push(entry), (state.bytes += entryBytes(entry)));
    if (entry.kind === 'tool') state.tools.set(entry.id, entry);
    this.trim(state);
  }
  private async record(state: Projection, line: string, offset: number): Promise<void> {
    let row: Record<string, unknown>;
    try {
      row = object(JSON.parse(line));
    } catch {
      return;
    }
    if (this.textOnly && row.type !== 'message') return;
    const id = clean(row.id, 160) || `record:${state.seq}`;
    const before = state.lastAt;
    const { at } = stamp(row);
    if (at !== undefined) state.lastAt = at;
    const when = at !== undefined ? { at } : {};
    if (row.type === 'agent_turn_outcome') {
      const reason = clean(row.reason, 80);
      const end = at ?? before;
      this.add(state, {
        id: `turn:${clean(row.turnId, 160) || id}:${reason}`,
        role: 'system',
        kind: 'notice',
        text: reason === 'cancelled' ? 'Turn cancelled' : reason ? `Turn ended · ${reason}` : 'Turn ended',
        ...(end !== undefined ? { at: end } : {}),
      });
      return;
    }
    if (row.type === 'todo_state') {
      const todos = object(row.todos).todos;
      if (Array.isArray(todos)) {
        const text = clean(
          todos
            .slice(0, 100)
            .map((todo, index) => {
              const item = object(todo);
              const status = item.status === 'completed' ? 'completed' : item.status === 'in_progress' ? 'in progress' : 'pending';
              return `${index + 1}. [${status}] ${clean(item.content)}`;
            })
            .join('\n'),
        );
        if (text) this.add(state, { id: `${id}:todo`, role: 'system', kind: 'todo', text, ...when });
      }
      return;
    }
    if (row.type === 'compaction_state') {
      if (row.summaryKind !== 'provider_switch_serialization') this.add(state, { id: `compaction:${id}`, role: 'system', kind: 'notice', name: 'compaction', text: 'Compacted', ...when });
      return;
    }
    if (row.type !== 'message') return;
    const visible = visibleMessage(row);
    if (!visible) {
      const message = object(row.message);
      if (!this.textOnly && (message.role === 'user' || message.role === 'assistant')) this.officeHook(state, message);
      return;
    }
    const { message, role } = visible;
    const timestamp = at ?? NaN;
    if (this.textOnly && (!state.since || (Number.isFinite(timestamp) && timestamp >= state.since))) {
      const parts =
        typeof message.content === 'string'
          ? [message.content]
          : Array.isArray(message.content)
            ? message.content
                .slice(0, 1024)
                .filter((part) => object(part).type === 'text')
                .map((part) => object(part).text)
            : [];
      for (const part of parts) {
        const text = clean(part, Infinity, role === 'user').slice(-LABEL_TEXT_CHARS);
        if (text) state.text = `${state.text}\n\n${role}: ${text}`.slice(-LABEL_TEXT_CHARS);
      }
    }
    if (this.textOnly) return;
    if (typeof message.content === 'string') {
      await this.text(state, `${id}:text`, role, clean(message.content, FIELD_CHARS, role === 'user'), at);
      return;
    }
    if (!Array.isArray(message.content)) return;
    const scriptCalls = object(message.scriptCalls);
    for (const [index, value] of message.content.slice(0, 1024).entries()) {
      const part = object(value);
      const partId = `${id}:${index}`;
      if (part.type === 'tool_result') {
        const toolId = clean(part.tool_use_id, 160);
        const tool = state.tools.get(`tool:${toolId}`);
        if (!tool) continue;
        void ((state.bytes -= entryBytes(tool)), (tool.output = pictureStandIn(part.content) ? IMAGE_PLACEHOLDER : contentText(part.content)), (tool.error = part.is_error === true));
        const images = Array.isArray(part.content)
          ? part.content
              .slice(0, 1024)
              .map((item, sub) => imageRef(item, `${offset}.${index}.${sub}`))
              .filter((image): image is ThreadImage => !!image)
              .slice(0, IMAGES_PER_ENTRY)
          : [];
        if (images.length) tool.images = images;
        else delete tool.images;
        tool.resultSeq = state.seq;
        if (at !== undefined) tool.doneAt = at;
        state.bytes += entryBytes(tool);
        if (images.length && leaf(tool.name) === 'script') this.givePictures(state, tool, images);
        this.trim(state);
      } else if (part.type === 'tool_use') {
        const toolId = clean(part.id, 160);
        if (!toolId) continue;
        const exec = object(part.script_execution);
        const outerId = clean(exec.outer_tool_use_id, 160) || clean(exec.run_id, 160);
        const step = object(object(scriptCalls[toolId]).step);
        const stepText = clean(step.text, 500).replace(/\s+/g, ' ');
        const stepOffset = Number.isFinite(step.offset) ? (step.offset as number) : 0;
        this.add(state, {
          id: `tool:${toolId}`,
          role: 'assistant',
          kind: 'tool',
          name: clean(part.name, 160),
          input: pretty(part.input),
          ...(outerId ? { scriptId: `tool:${outerId}` } : {}),
          ...(stepText ? { stepId: `${outerId || id}:${stepOffset}`, stepText } : {}),
          ...when,
        });
      } else if (part.type === 'image') {
        const image = imageRef(part, `${offset}.${index}.x`);
        this.add(state, { id: partId, role, kind: 'notice', text: IMAGE_PLACEHOLDER, ...(image ? { images: [image] } : {}), ...when });
      } else if (part.type === 'text') await this.text(state, partId, role, clean(part.text, FIELD_CHARS, role === 'user'), at);
      else if (part.type === 'thinking') {
        const text = clean(part.thinking);
        const took = at !== undefined && before !== undefined && at >= before ? { tookMs: at - before } : {};
        if (text) this.add(state, { id: partId, role, kind: 'thinking', text, ...when, ...took });
      }
    }
  }
  private givePictures(state: Projection, script: ThreadEntry, images: ThreadImage[]): void {
    let scope = state.entries.filter((entry) => entry.kind === 'tool' && entry.scriptId === script.id);
    if (!scope.length) {
      const after = state.entries.slice(state.entries.indexOf(script) + 1);
      const next = after.findIndex((entry) => entry.kind === 'tool' && leaf(entry.name) === 'script');
      scope = next < 0 ? after : after.slice(0, next);
    }
    const calls = scope.filter((entry) => entry.kind === 'tool' && !entry.images && entry.output === IMAGE_PLACEHOLDER);
    if (!calls.length) return;
    const give = (entry: ThreadEntry, pictures: ThreadImage[]) => void ((state.bytes -= entryBytes(entry)), (entry.images = pictures), (state.bytes += entryBytes(entry)));
    if (calls.length === images.length) calls.forEach((entry, i) => give(entry, [images[i]]));
    else give(calls[calls.length - 1], images);
    void ((state.bytes -= entryBytes(script)), delete script.images, (state.bytes += entryBytes(script)));
  }
  private officeHook(state: Projection, message: Record<string, unknown>): void {
    if (message.hookEventName !== 'Stop') return;
    const results = Array.isArray(message.hookResults) ? message.hookResults.slice(0, 16) : [];
    for (const result of results) {
      const stdout = object(result).stdout;
      if (typeof stdout !== 'string' || !stdout.trimStart().startsWith('{')) continue;
      let out: Record<string, unknown>;
      try {
        out = object(JSON.parse(stdout));
      } catch {
        continue;
      }
      if (out.decision === 'block' && typeof out.reason === 'string' && out.reason.startsWith(OFFICE_SAYS)) state.blocked = clean(out.reason);
    }
  }
  private async text(state: Projection, id: string, role: 'user' | 'assistant', text: string, at?: number): Promise<void> {
    const when = at !== undefined ? { at } : {};
    // What the office typed in (or held a Stop for) stays out of the Thread, but leaves a blank mark where it
    // steered the turn: what the worker wrote before it answered something else (voice calls read it as a boundary).
    const office = role === 'user' && ((state.blocked !== undefined && text === state.blocked) || OFFICE_MESSAGE.test(text));
    if (office && text === state.blocked) state.blocked = undefined;
    if (office) return void this.add(state, { id: `office:${id}`, role: 'system', kind: 'notice', text: '', ...when });
    const sent = role === 'user' ? await promptPictures(text, state.drops) : undefined;
    if (sent) this.add(state, { id, role, kind: 'text', text: sent.text, images: sent.images, ...when });
    else if (text) this.add(state, { id, role, kind: 'text', text, ...when });
  }
  async image(source: ThreadSession, id: string): Promise<{ type: ThreadImage['type']; body: Buffer } | undefined> {
    const address = imageAddress(id);
    if (!address || !SESSION_ID.test(source.sessionId) || !path.isAbsolute(source.cwd)) return undefined;
    const key = JSON.stringify([source.cwd, source.sessionId, source.since ?? 0]);
    const file = this.sessions.get(key)?.file ?? (await this.find(source));
    if (!file) return undefined;
    const handle = await open(file, 'r').catch(() => undefined);
    if (!handle) return undefined;
    try {
      const parts: Buffer[] = [];
      let length = 0;
      for (let at = address.offset; length <= LINE_BYTES; ) {
        const chunk = await this.bytes(handle, at, 256 * 1024);
        if (!chunk.length) return undefined;
        const newline = chunk.indexOf(10);
        void (parts.push(newline < 0 ? chunk : chunk.subarray(0, newline)), (length += chunk.length));
        if (newline >= 0)
          try {
            return imageAt(JSON.parse(Buffer.concat(parts).toString('utf8')), address);
          } catch {
            return undefined;
          }
        at += chunk.length;
      }
      return undefined;
    } finally {
      await handle.close();
    }
  }
  private page(state: Projection, before = Infinity, rows?: readonly ThreadRow[], fileText?: ThreadFileText): Omit<ThreadPage, 'sessionId'> {
    const candidates = before === Infinity ? state.entries : state.entries.filter((entry) => entry.seq < before);
    const entries = pageEntries(candidates, state.bytes);
    const presentation: ThreadPresentation = { version: THREAD_MODEL_VERSION, rows: pageRows(rows ?? presentThread(state.entries, false, { fileText }), entries, before) };
    return { entries, hasMore: candidates.length > entries.length || (state.dropped && before > 0), presentation };
  }
  private async older(file: string, sessionId: string, before: number, drops: string | undefined, cwd: string): Promise<ThreadPage> {
    const state = this.empty();
    state.projection = projection(before, 0, drops);
    const handle = await open(file, 'r');
    try {
      await this.consume(handle, state, (await handle.stat()).size);
      const files = this.textOnly ? undefined : await this.files.read(cwd, editedFilePaths(state.projection.entries));
      return { sessionId, ...this.page(state.projection, before, undefined, files?.text) };
    } finally {
      await handle.close();
    }
  }
}
