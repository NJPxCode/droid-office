import { threadDeliverable } from '../thread-diff.js';
import { turnDuration } from '../thread-status.js';
import type { ThreadEntry } from '../worker-thread.js';
import { IMAGE_PLACEHOLDER } from './tool-entry.js';
import type { ThreadRow, ThreadTurnFold } from './types.js';
function threadStop(reason: string): string {
  const copy: Record<string, string> = {
    error: 'The turn stopped on an error',
    model_authentication_failed: "The turn stopped: the model's sign-in failed",
    model_provider_unavailable: "The turn stopped: the model's provider couldn't be reached",
    model_provider_unreachable: "The turn stopped: the model's provider couldn't be reached",
    model_rate_limited: 'The turn stopped: the model was rate limited',
    model_request_rejected: 'The turn stopped: the model rejected the request',
    model_usage_exhausted: "The turn stopped: the model's usage ran out",
    permission_rejected: 'The turn stopped: a permission was refused',
  };
  return copy[reason] ?? `The turn stopped: ${reason.replace(/_/g, ' ')}`;
}
export function notice(entry: ThreadEntry): Extract<ThreadRow, { kind: 'notice' }> | undefined {
  const text = entry.text?.trim() || entry.name || '';
  const row = (text: string, tone: 'quiet' | 'danger' | 'attachment'): Extract<ThreadRow, { kind: 'notice' }> => ({ kind: 'notice', id: entry.id, from: entry.seq, to: entry.seq, role: entry.role, text, tone });
  if (entry.id.startsWith('turn:') || text.startsWith('Turn ended') || text === 'Turn cancelled') {
    const reason = entry.id.startsWith('turn:') ? entry.id.split(':').at(-1) : text.split('·')[1]?.trim();
    return text === 'Turn cancelled' || reason === 'cancelled' ? row('Turn cancelled', 'quiet') : !reason || reason === 'completed' ? undefined : row(threadStop(reason), 'danger');
  }
  return text === IMAGE_PLACEHOLDER ? row('Image attached', 'attachment') : text ? row(text, entry.error ? 'danger' : 'quiet') : undefined;
}
export function closeChangeFiles(rows: ThreadRow[]): void {
  for (const row of rows) {
    if (row.kind !== 'activity') continue;
    for (const block of row.blocks) {
      if (block.kind !== 'tools' || block.card !== 'change') continue;
      for (const action of block.actions) for (const change of action.changes ?? []) change.open = false;
    }
  }
}
type ActivityRow = Extract<ThreadRow, { kind: 'activity' }>;
function outcomeOf(entry: ThreadEntry): { turnId?: string; reason: string } | undefined {
  if (entry.kind !== 'notice') return undefined;
  if (entry.id.startsWith('turn:')) {
    const rest = entry.id.slice('turn:'.length);
    const at = rest.lastIndexOf(':');
    return { turnId: rest.slice(0, at), reason: rest.slice(at + 1) };
  }
  const text = entry.text?.trim() ?? '';
  return text === 'Turn cancelled' ? { reason: 'cancelled' } : text.startsWith('Turn ended') ? { reason: text.split('·')[1]?.trim() ?? '' } : undefined;
}
const recordOf = (id: string) => id.slice(0, Math.max(0, id.lastIndexOf(':'))) || id;
type Turn = { id: string; record?: string; startAt?: number; whole: boolean; end?: { reason: string; at?: number; matched: boolean }; rows: ThreadRow[] };
function turnLabel(first: boolean, outcome: ThreadTurnFold['outcome'], durationMs: number | undefined): string {
  if (!first) return 'Work details';
  const took = durationMs !== undefined ? turnDuration(durationMs) : undefined;
  return outcome === 'cancelled' ? (took ? `Stopped after ${took}` : 'Stopped') : outcome === 'failed' ? (took ? `Turn failed after ${took}` : 'Turn failed') : took ? `Worked for ${took}` : 'Work details';
}
function pinnedActions(row: ActivityRow): string[] {
  const out: string[] = [];
  for (const block of row.blocks) {
    if (block.kind !== 'tools') continue;
    for (const action of block.actions) {
      const failed = action.state === 'failed' && !action.causedBy;
      const handoff = action.card === 'delegate' && !!(action.delegation?.workerId || action.delegation?.workerName);
      const deliverable = action.state === 'complete' && (action.changes ?? []).some((change) => change.kind === 'added' && threadDeliverable(change.path));
      if (failed || handoff || deliverable) out.push(action.id);
    }
  }
  return out;
}
export function annotateTurns(rows: ThreadRow[], entries: readonly ThreadEntry[], busy: boolean): void {
  const outcomes = new Set(entries.flatMap((entry) => outcomeOf(entry)?.turnId ?? []));
  const turns: Turn[] = [];
  const turnAt = new Map<number, Turn>();
  let turn: Turn | undefined;
  for (const entry of entries) {
    if (entry.kind === 'text' && entry.role === 'user') {
      const record = recordOf(entry.id);
      const steer = !!turn && !turn.end && !!turn.record && outcomes.has(turn.record) && !outcomes.has(record);
      if (turn?.record !== record && !steer) void ((turn = { id: entry.id, record, ...(entry.at !== undefined ? { startAt: entry.at } : {}), whole: true, rows: [] }), turns.push(turn));
    } else if (!turn) void ((turn = { id: `partial:${entry.id}`, whole: false, rows: [] }), turns.push(turn));
    if (!turn) continue;
    turnAt.set(entry.seq, turn);
    const outcome = outcomeOf(entry);
    if (outcome && !turn.end) turn.end = { reason: outcome.reason, ...(entry.at !== undefined ? { at: entry.at } : {}), matched: !!turn.record && outcome.turnId === turn.record };
  }
  for (const row of rows) turnAt.get(row.from)?.rows.push(row);
  const latest = turns.at(-1);
  const said = new Set<ThreadRow>();
  for (const t of turns) {
    const current = busy && !t.end && t === latest;
    const outcome: ThreadTurnFold['outcome'] = !t.end ? undefined : !t.end.reason || t.end.reason === 'completed' ? 'completed' : t.end.reason === 'cancelled' ? 'cancelled' : 'failed';
    const durationMs = t.end?.matched && t.startAt !== undefined && t.end.at !== undefined && t.end.at >= t.startAt ? t.end.at - t.startAt : undefined;
    let first = t.whole;
    for (const row of t.rows) {
      if (row.kind !== 'activity') continue;
      if (!first && row.blocks.every((block) => block.kind === 'thought')) continue;
      row.turn = { id: t.id, first, current, ...(outcome ? { outcome } : {}), ...(first && durationMs !== undefined ? { durationMs } : {}), label: turnLabel(first, outcome, first ? durationMs : undefined), pinned: pinnedActions(row) };
      first = false;
    }
    if (outcome === 'cancelled' && t.rows.some((row) => row.kind === 'activity' && row.turn?.first)) for (const row of t.rows) if (row.kind === 'notice' && row.text === 'Turn cancelled') said.add(row);
  }
  if (said.size) rows.splice(0, rows.length, ...rows.filter((row) => !said.has(row)));
}
