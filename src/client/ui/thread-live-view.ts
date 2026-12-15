import { threadContextUsage, type ThreadContextUsage } from '../../shared/thread-live';
import type { ThreadEntry } from '../../shared/worker-thread';
export type LiveTool = { id?: string; session?: string; name: string; startedAt: number; phase: 'running' | 'waiting_permission'; output?: string; more?: number };
export type LiveSettings = { model?: string; modelName?: string; reasoningEffort?: string; interactionMode?: string };
export type LiveView = {
  rev: number;
  at: number;
  skew: number;
  status: string;
  working: string;
  label?: string;
  context?: ThreadContextUsage;
  contextPercent?: number;
  turnStartedAt?: number;
  phaseSince?: number;
  after?: string;
  stream?: { kind: 'thinking'; text: string; since: number };
  tools: LiveTool[];
  waiting?: { kind: string; toolId?: string };
  settings?: LiveSettings;
  side?: { text: string };
};
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
function settingsOf(raw: unknown): LiveSettings | undefined {
  const s = obj(raw);
  return !s ? undefined : { model: str(s.model), modelName: str(s.modelName), reasoningEffort: str(s.reasoningEffort), interactionMode: str(s.interactionMode) };
}
export function liveFrom(msg: unknown, workerId: string, sessionId: string | undefined, previous: LiveView | undefined, now = Date.now()): LiveView | undefined {
  const m = obj(msg);
  if (m?.t !== 'thread.live' || m.workerId !== workerId) return undefined;
  if (m.sessionId !== sessionId) return undefined;
  const live = obj(m.live);
  const rev = num(live?.rev);
  const at = num(live?.at);
  const status = str(live?.status);
  if (!live || rev === undefined || at === undefined || !status) return undefined;
  if (previous && rev <= previous.rev) return undefined;
  const stream = obj(live.stream);
  const thought = stream?.kind === 'thinking' ? str(stream.text) : undefined;
  const waiting = obj(live.waiting);
  const context = obj(live.context);
  const sideText = str(obj(live.side)?.text);
  const tools = Array.isArray(live.tools)
    ? live.tools.flatMap((raw): LiveTool[] => {
        const t = obj(raw);
        const name = str(t?.name);
        const startedAt = num(t?.startedAt);
        if (!t || !name || startedAt === undefined) return [];
        const session = str(t.session);
        return [{ id: str(t.id), ...(session ? { session } : {}), name, startedAt, phase: t.phase === 'waiting_permission' ? 'waiting_permission' : 'running', output: str(t.output), more: num(t.more) }];
      })
    : [];
  return {
    rev,
    at,
    skew: now - at,
    status,
    working: str(live.working) ?? 'idle',
    label: str(live.label),
    context: threadContextUsage(context?.used, context?.limit),
    contextPercent: num(live.contextPercent),
    turnStartedAt: num(live.turnStartedAt),
    phaseSince: num(live.phaseSince),
    after: str(live.after),
    ...(thought !== undefined ? { stream: { kind: 'thinking' as const, text: thought, since: num(stream?.since) ?? at } } : {}),
    tools,
    ...(waiting ? { waiting: { kind: str(waiting.kind) ?? 'other', toolId: str(waiting.toolId) } } : {}),
    settings: settingsOf(live.settings),
    ...(sideText !== undefined ? { side: { text: sideText } } : {}),
  };
}
export const entryAt = (entry: ThreadEntry | undefined): number | undefined => num((entry as { at?: unknown } | undefined)?.at);
export const entryTook = (entry: ThreadEntry | undefined): number | undefined => num((entry as { tookMs?: unknown } | undefined)?.tookMs);
