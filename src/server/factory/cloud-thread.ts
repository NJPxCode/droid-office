import { cloudEntries } from '../../shared/cloud-thread.js';
import { NEW_SESSION_GRACE_MS, mergeMessages, messageOf, type FactoryMessage } from '../../shared/factory-sessions.js';
import { pageRows, presentThread, THREAD_MODEL_VERSION, type ThreadRow } from '../../shared/thread-presentation.js';
import type { ThreadEntry } from '../../shared/worker-thread.js';
import type { ThreadPage } from '../worker-thread.js';
import { FactoryError, type FactoryApi } from './api.js';
import { CloudStreamMessages } from './cloud-stream-messages.js';
const PAGE_SIZE = 500;
const RESPONSE_BYTES = 900_000;
const FIRST_PAGE = 100;
const TAIL_PAGE = 30;
const SESSIONS = 8;
const MESSAGES_MAX = 1500;
const HISTORY_MAX = 3000;
const WALK_PAGES = 35;
export type CloudThreadSource = { sessionId: string; createdAt: number; busy: boolean };
export type CloudThreadOptions = { streaming?: (sessionId: string) => boolean; now?: () => number; busyEveryMs?: number; idleEveryMs?: number; waitMs?: number };
type Held = {
  messages: FactoryMessage[];
  older?: string;
  readAt: number;
  refresh?: Promise<void>;
  view?: { busy: boolean; entries: ThreadEntry[]; rows: ThreadRow[]; latest?: Omit<ThreadPage, 'sessionId'> };
  live?: CloudStreamMessages;
  history?: boolean;
  trimmed?: boolean;
  cap: number;
};
type Answer = { messages?: unknown[]; pagination?: { hasMore?: boolean; nextCursor?: string | null } };
const unavailable = (error: string): ThreadPage => ({ entries: [], hasMore: false, error });
const empty = (sessionId: string): ThreadPage => ({ sessionId, entries: [], hasMore: false, presentation: { version: THREAD_MODEL_VERSION, rows: [] } });
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export class CloudThreadReader {
  private sessions = new Map<string, Held>();
  private api: () => FactoryApi | undefined;
  private opts: CloudThreadOptions;
  private now: () => number;
  private busyEveryMs: number;
  private idleEveryMs: number;
  private waitMs: number;
  constructor(api: () => FactoryApi | undefined, opts: CloudThreadOptions = {}) {
    void ((this.api = api), (this.opts = opts), (this.now = opts.now ?? Date.now), (this.busyEveryMs = opts.busyEveryMs ?? 2500), (this.idleEveryMs = opts.idleEveryMs ?? 15_000), (this.waitMs = opts.waitMs ?? 2500));
  }
  async read(source: CloudThreadSource, before?: number): Promise<ThreadPage> {
    const { sessionId } = source;
    const api = this.api();
    if (!api) return unavailable("The office isn't connected to Factory: connect it in ⚙️ Settings → Connections to read this worker's session.");
    const held = this.hold(sessionId);
    try {
      if (before === undefined) {
        if (held.history) void this.refresh(api, sessionId, held).catch(() => {});
        const streaming = this.opts.streaming?.(sessionId) === true;
        if (!held.readAt || this.now() - held.readAt >= (streaming ? 60_000 : source.busy ? this.busyEveryMs : this.idleEveryMs)) {
          const refresh = this.refresh(api, sessionId, held);
          if (streaming) void refresh.catch(() => {});
          else await Promise.race([refresh, new Promise<void>((r) => setTimeout(r, this.waitMs).unref?.())]);
        }
      } else await this.backfill(api, sessionId, held, before);
    } catch (err) {
      if (err instanceof FactoryError && err.status === 404 && !held.messages.length && this.now() - source.createdAt < NEW_SESSION_GRACE_MS) return empty(sessionId);
      if (!held.messages.length) return unavailable(`Couldn't read its session on Factory: ${(err as Error).message}`);
    }
    return { sessionId, ...this.page(held, source.busy, before) };
  }
  absorb(sessionId: string, raw: readonly unknown[]): void {
    const held = this.sessions.get(sessionId);
    if (!held?.messages.length) return;
    const page = raw.map(messageOf).filter((m): m is FactoryMessage => !!m);
    const known = new Set(held.messages.map((m) => m.id));
    if (page.some((m) => known.has(m.id))) void (this.merge(held, page), (held.readAt = this.now()));
  }
  streamSnapshot(sessionId: string, raw: readonly unknown[], hasOlderMessages = false): void {
    const held = this.hold(sessionId);
    void ((held.messages = this.live(held).snapshot(raw)), this.trimmed(held), (held.readAt = this.now()), (held.history = hasOlderMessages && !held.older), (held.view = undefined));
  }
  streamEvent(sessionId: string, notification: unknown): void {
    const held = this.hold(sessionId);
    const messages = this.live(held).event(notification);
    if (messages === held.messages) return;
    void ((held.messages = messages), this.trimmed(held), (held.view = undefined));
  }
  private live = (held: Held) => (held.live ??= new CloudStreamMessages(held.messages, this.now, (older) => (older ? HISTORY_MAX : held.cap)));
  private trimmed = (held: Held) => {
    if (held.live?.takeTrimmed()) void ((held.older = undefined), (held.trimmed = true));
  };
  messages = (sessionId: string): readonly FactoryMessage[] => this.sessions.get(sessionId)?.messages ?? [];
  clear = () => this.sessions.clear();
  forget = (sessionId: string) => void this.sessions.delete(sessionId);
  private hold(sessionId: string): Held {
    let held = this.sessions.get(sessionId);
    if (held) this.sessions.delete(sessionId);
    else {
      held = { messages: [], readAt: 0, cap: MESSAGES_MAX };
      while (this.sessions.size >= SESSIONS) {
        const idle = [...this.sessions].find(([, h]) => !h.refresh && !h.live);
        if (!idle) break;
        this.sessions.delete(idle[0]);
      }
    }
    return this.sessions.set(sessionId, held), held;
  }
  private async get(api: FactoryApi, sessionId: string, limit: number, cursor?: string) {
    const r = await api.get<Answer>(`/sessions/${encodeURIComponent(sessionId)}/messages`, { limit, ...(cursor ? { cursor } : {}) });
    return { messages: (Array.isArray(r?.messages) ? r.messages : []).map(messageOf).filter((m): m is FactoryMessage => !!m), next: r?.pagination?.hasMore && r.pagination.nextCursor ? r.pagination.nextCursor : undefined };
  }
  private refresh(api: FactoryApi, sessionId: string, held: Held): Promise<void> {
    held.refresh ??= (async () => {
      const first = !held.messages.length || held.history;
      const page = await this.get(api, sessionId, first ? FIRST_PAGE : TAIL_PAGE);
      const known = new Set(held.messages.map((m) => m.id));
      if (!first && page.next && !page.messages.some((m) => known.has(m.id))) {
        const full = await this.get(api, sessionId, FIRST_PAGE);
        if (!held.live) void ((held.messages = []), (held.cap = MESSAGES_MAX));
        void ((held.older = full.next), this.merge(held, full.messages));
      } else {
        if (first) held.older = page.next;
        this.merge(held, page.messages);
      }
      void ((held.readAt = this.now()), (held.history = false));
    })().finally(() => (held.refresh = undefined));
    return held.refresh;
  }
  private async backfill(api: FactoryApi, sessionId: string, held: Held, before: number): Promise<void> {
    if (!held.messages.length || held.history) await this.refresh(api, sessionId, held);
    if (held.trimmed && !held.older && this.view(held, false).entries.filter((e) => e.seq < before).length < PAGE_SIZE) await this.findOlder(api, sessionId, held);
    for (let tries = 0; tries < 3 && held.older; tries++) {
      if (this.view(held, false).entries.filter((e) => e.seq < before).length >= PAGE_SIZE) return;
      const page = await this.get(api, sessionId, FIRST_PAGE, held.older);
      void ((held.older = page.next), this.merge(held, page.messages, true));
    }
  }
  private async findOlder(api: FactoryApi, sessionId: string, held: Held): Promise<void> {
    const oldest = held.messages[0]?.id;
    let cursor: string | undefined;
    for (let pages = 0; pages < WALK_PAGES; pages++) {
      const page = await this.get(api, sessionId, FIRST_PAGE, cursor);
      if (page.messages.some((m) => m.id === oldest)) return void ((held.trimmed = false), (held.older = page.next), this.merge(held, page.messages, true));
      if (!page.next) break;
      cursor = page.next;
    }
    held.trimmed = false;
  }
  private merge(held: Held, page: readonly FactoryMessage[], older = false): void {
    if (held.live) void ((held.messages = held.live.merge(page, older)), this.trimmed(held));
    else {
      held.messages = mergeMessages(held.messages, page);
      const max = older ? HISTORY_MAX : held.cap;
      if (held.messages.length > max) {
        held.messages = held.messages.slice(-max);
        if (!older) void ((held.older = undefined), (held.trimmed = true));
      }
    }
    if (older) {
      held.cap = HISTORY_MAX;
      if (held.messages.length >= HISTORY_MAX) void ((held.older = undefined), (held.trimmed = false));
    }
    held.view = undefined;
  }
  private view(held: Held, busy: boolean): NonNullable<Held['view']> {
    if (held.view?.busy !== busy) {
      const entries = cloudEntries(held.messages);
      held.view = { busy, entries, rows: presentThread(entries, busy) };
    }
    return held.view;
  }
  private page(held: Held, busy: boolean, before = Infinity): Omit<ThreadPage, 'sessionId'> {
    const view = this.view(held, before === Infinity && busy);
    const latest = before === Infinity;
    const more = !!held.older || !!held.trimmed || !!held.history;
    if (latest && view.latest) return { ...view.latest, hasMore: view.latest.hasMore || more };
    const candidates = latest ? view.entries : view.entries.filter((e) => e.seq < before);
    const entries = candidates.slice(-PAGE_SIZE).map((e) => ({ ...e }));
    let size = bytes(entries);
    while (size > RESPONSE_BYTES && entries.length > 1) {
      const r = entries.shift();
      if (r) size -= bytes(r) + 1;
    }
    const page: Omit<ThreadPage, 'sessionId'> = { entries, hasMore: candidates.length > entries.length, presentation: { version: THREAD_MODEL_VERSION, rows: pageRows(view.rows, entries, before) } };
    if (latest) view.latest = page;
    return { ...page, hasMore: page.hasMore || more };
  }
}
