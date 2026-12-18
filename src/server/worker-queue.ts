import { CLEAR_DROID_QUEUE, DELETE_DROID_QUEUE_ITEM, DROID_QUEUE_DOWN, DROID_QUEUE_UP, REVIEW_DROID_QUEUE, readDroidPending, showsAs, type DroidPendingGroup, type DroidPendingSnapshot } from '../shared/droid-queue.js';
import { QUEUE_GRACE_MS } from '../shared/thread-queue.js';
import type { WorkerStatus } from '../shared/protocol.js';
export type QueuedMessageDelivery = 'next_step' | 'steering' | 'after_turn';
export type QueuedMessageSource = 'outbox' | 'droid';
export type QueuedMessageItem = { index: number; text: string; preview: boolean; moreLines: number; source: QueuedMessageSource; delivery: QueuedMessageDelivery };
export type WorkerQueueState = { count: number; items: QueuedMessageItem[]; moreSteering: number; moreQueued: number };
export type BlockingToolState = { tool: string; command?: string; runningForMs: number; reason: 'watch_command' | 'long_running' };
export type ActiveToolCall = { tool: string; input: unknown; startedAt: number };
export type SentPendingMessage = { id: number; text: string; group: DroidPendingGroup; at: number; seen?: number };
export const BLOCKING_TOOL_MS = 15_000;
const WATCH_COMMAND_RE =
  /\bgh\s+(?:run\s+watch\b|pr\s+checks\b[^\n;|&]*--watch\b)|\bglab\s+ci\s+(?:status|trace)\b[^\n;|&]*--(?:wait|live)\b|\bkubectl\s+(?:wait\b|logs\b[^\n;|&]*-f\b|rollout\s+status\b)|\bdocker\s+(?:compose\s+)?logs\b[^\n;|&]*-f\b|\btail\s+(?:-[^\n;|&]*f\b|--follow\b)|(?:^|[;&|]\s*)watch\s+\S|(?:^|[;&|]\s*)sleep\s+(?:[5-9]|\d{2,})(?:\.\d+)?\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|watch)\b/;
function clipOneLine(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
function extractToolCommand(tool: string, input: unknown): string | undefined {
  if (tool !== 'Execute' && tool !== 'Bash') return undefined;
  if (!input || typeof input !== 'object') return undefined;
  const obj = input as Record<string, unknown>;
  const raw = typeof obj.command === 'string' ? obj.command : typeof obj.cmd === 'string' ? obj.cmd : undefined;
  return !raw?.trim() ? undefined : clipOneLine(raw, 120);
}
const isWatchCommand = (command: string | undefined): boolean => !!command && WATCH_COMMAND_RE.test(command);
export function detectBlockingTool(status: WorkerStatus, activeTools: ReadonlyMap<string, ActiveToolCall>, now = Date.now()): BlockingToolState | undefined {
  if (status !== 'working' || !activeTools.size) return undefined;
  let picked: BlockingToolState | undefined;
  for (const call of activeTools.values()) {
    const runningForMs = Math.max(0, now - call.startedAt);
    const command = extractToolCommand(call.tool, call.input);
    const watch = (call.tool === 'Execute' || call.tool === 'Bash') && isWatchCommand(command);
    if (!watch && runningForMs < BLOCKING_TOOL_MS) continue;
    const candidate: BlockingToolState = { tool: call.tool, ...(command ? { command } : {}), runningForMs, reason: watch ? 'watch_command' : 'long_running' };
    if (!picked || (candidate.reason === 'watch_command' && picked.reason !== 'watch_command') || candidate.runningForMs > picked.runningForMs) picked = candidate;
  }
  return picked;
}
export function formatDurationShort(ms: number): string {
  const secs = Math.max(1, Math.round(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}
export function formatBlockingSummary(b: BlockingToolState): string {
  const what = b.command ? `${b.tool}: \`${b.command}\`` : b.tool;
  return `${what} (${formatDurationShort(b.runningForMs)})`;
}
export const formatBlockingSteerWarning = (name: string, b: BlockingToolState): string =>
  `${name} is inside a blocking command (${formatBlockingSummary(b)}) — steers wait until this tool call finishes. Pass urgent: true (or call office_worker_interrupt) to interrupt it now.`;
/** Plain spoken note when a voice message queues behind a blocking tool call (no shell flags, backticks, or tool IDs). */
export function formatVoiceBlockingNote(name: string, b: BlockingToolState): string {
  const what = b.reason === 'watch_command' ? 'running a watch command' : b.tool === 'Execute' || b.tool === 'Bash' ? 'running a command' : b.tool === 'Task' ? 'running a subagent' : 'in a long-running step';
  return `Queued for ${name}, who is ${what} (${formatDurationShort(b.runningForMs)}) and won't see it until that finishes unless you stop them first.`;
}
export function formatQueueBrief(queue: WorkerQueueState): string | undefined {
  if (!queue.count) return undefined;
  const previews = queue.items.slice(0, 3).map((item) => {
    const tag = item.delivery === 'after_turn' ? 'after turn' : item.delivery === 'steering' ? 'steering' : 'next step';
    return `#${item.index} [${tag}] "${clipOneLine(item.text, 60)}"`;
  });
  const extra = queue.count - previews.length;
  return `Queued (${queue.count}): ${previews.join('; ')}${extra > 0 ? ` (+${extra} more)` : ''}`;
}
export type BuildQueueInput = { outbox: readonly string[]; sent: readonly SentPendingMessage[]; inFlight: readonly { text: string; queued: boolean }[]; rows?: readonly string[]; now?: number };
export type ResolvedQueueItem = QueuedMessageItem & { outboxIndex?: number; droidIndex?: number; sentId?: number; inFlightIndex?: number };
export type ResolvedWorkerQueue = WorkerQueueState & { items: QueuedMessageItem[]; resolved: ResolvedQueueItem[]; keptSent: SentPendingMessage[]; droid?: DroidPendingSnapshot };
export function resolveWorkerQueue(input: BuildQueueInput): ResolvedWorkerQueue {
  const now = input.now ?? Date.now();
  const droid = input.rows ? readDroidPending(input.rows) : undefined;
  const resolved: ResolvedQueueItem[] = [];
  const clonedSent: SentPendingMessage[] = input.sent.map((it) => ({ ...it }));
  for (let i = 0; i < input.outbox.length; i++) resolved.push({ index: resolved.length + 1, text: input.outbox[i], preview: false, moreLines: 0, source: 'outbox', delivery: 'next_step', outboxIndex: i });
  const inFlightTexts = new Set(input.inFlight.map((f) => f.text));
  let keptSent = clonedSent;
  if (droid) {
    const used = new Set<SentPendingMessage>();
    const matchedByRow = new Array<SentPendingMessage | undefined>(droid.items.length);
    for (let d = 0; d < droid.items.length; d++) {
      const row = droid.items[d];
      const exactGroup = clonedSent.find((it) => !used.has(it) && it.group === row.group && showsAs(row, it.text));
      if (exactGroup) void (used.add(exactGroup), (matchedByRow[d] = exactGroup));
    }
    const unmatchedRows = droid.items.map((row, d) => ({ row, d })).filter(({ d }) => !matchedByRow[d]);
    for (const { row, d } of unmatchedRows) {
      const candidates = clonedSent.filter((it) => (used.has(it) ? false : (it.group === 'steering' && droid.moreSteering > 0) || (it.group === 'queued' && droid.moreQueued > 0) ? false : showsAs(row, it.text)));
      if (candidates.length !== 1) continue;
      const candidate = candidates[0];
      const matchingRows = unmatchedRows.filter((u) => showsAs(u.row, candidate.text));
      if (matchingRows.length !== 1) continue;
      void (used.add(candidate), (matchedByRow[d] = candidate));
    }
    for (let d = 0; d < droid.items.length; d++) {
      const row = droid.items[d];
      const matched = matchedByRow[d];
      if (matched) void ((matched.seen = now), (matched.group = row.group));
      resolved.push({
        index: resolved.length + 1,
        text: matched ? matched.text : row.text,
        preview: matched ? false : row.cut || row.more > 0,
        moreLines: matched ? 0 : row.more,
        source: 'droid',
        delivery: row.group === 'queued' ? 'after_turn' : 'steering',
        droidIndex: d,
        ...(matched ? { sentId: matched.id } : {}),
      });
    }
    keptSent = clonedSent.filter((it) => {
      if (used.has(it) || inFlightTexts.has(it.text)) return true;
      return (it.group === 'steering' && droid.moreSteering > 0) || (it.group === 'queued' && droid.moreQueued > 0) ? true : it.seen === undefined && now - it.at < QUEUE_GRACE_MS;
    });
    for (const it of keptSent) {
      if (used.has(it) || inFlightTexts.has(it.text)) continue;
      if ((it.group === 'steering' && droid.moreSteering > 0) || (it.group === 'queued' && droid.moreQueued > 0)) continue;
      resolved.push({ index: resolved.length + 1, text: it.text, preview: false, moreLines: 0, source: 'droid', delivery: it.group === 'queued' ? 'after_turn' : 'steering', sentId: it.id });
    }
  } else
    for (const it of keptSent) {
      if (inFlightTexts.has(it.text)) continue;
      resolved.push({ index: resolved.length + 1, text: it.text, preview: false, moreLines: 0, source: 'droid', delivery: it.group === 'queued' ? 'after_turn' : 'steering', sentId: it.id });
    }
  for (let f = 0; f < input.inFlight.length; f++) {
    const item = input.inFlight[f];
    resolved.push({ index: resolved.length + 1, text: item.text, preview: false, moreLines: 0, source: 'droid', delivery: item.queued ? 'after_turn' : 'steering', inFlightIndex: f });
  }
  const moreSteering = droid?.moreSteering ?? 0;
  const moreQueued = droid?.moreQueued ?? 0;
  const items: QueuedMessageItem[] = resolved.map(({ index, text, preview, moreLines, source, delivery }) => ({ index, text, preview, moreLines, source, delivery }));
  return { count: items.length + moreSteering + moreQueued, items, moreSteering, moreQueued, resolved, keptSent, droid };
}
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export type QueueDriveTarget = { group: DroidPendingGroup; text: string };
export async function driveDroidQueueItem(io: { write(data: string): void; rows(): readonly string[] | undefined }, droidIndex: number, totalOnScreen: number, action: 'promote' | 'delete', target?: QueueDriveTarget): Promise<boolean> {
  const before = io.rows();
  const snap = before ? readDroidPending(before) : undefined;
  const wasActive = snap?.reviewActive === true;
  let reviewSnap = wasActive ? snap : undefined;
  if (!reviewSnap) {
    io.write(REVIEW_DROID_QUEUE);
    for (let attempt = 0; attempt < 20 && !reviewSnap; attempt++) {
      await pause(20);
      const cur = io.rows();
      const parsed = cur ? readDroidPending(cur) : undefined;
      if (parsed?.reviewActive) reviewSnap = parsed;
    }
    if (!reviewSnap) return false;
  }
  if (wasActive) {
    const rewind = Math.max(reviewSnap.items.length, totalOnScreen) - 1;
    for (let step = 0; step < rewind; step++) void (io.write(DROID_QUEUE_UP), await pause(10));
  }
  let navIndex = droidIndex;
  if (target) {
    const atIndex = reviewSnap.items[navIndex];
    if (!atIndex || atIndex.group !== target.group || !showsAs(atIndex, target.text)) {
      const found = reviewSnap.items.findIndex((it) => it.group === target.group && showsAs(it, target.text));
      if (found < 0) return io.write(REVIEW_DROID_QUEUE), await pause(20), false;
      navIndex = found;
    }
  } else if (navIndex >= reviewSnap.items.length) return io.write(REVIEW_DROID_QUEUE), await pause(20), false;
  for (let step = 0; step < navIndex; step++) void (io.write(DROID_QUEUE_DOWN), await pause(15));
  if (action === 'promote') {
    io.write('\r');
    for (let attempt = 0; attempt < 15; attempt++) {
      await pause(20);
      const cur = io.rows();
      const after = cur ? readDroidPending(cur) : undefined;
      if (!after?.reviewActive) return true;
    }
    return io.write(REVIEW_DROID_QUEUE), await pause(20), false;
  }
  const effectiveTotal = Math.max(totalOnScreen, reviewSnap.items.length);
  void (io.write(DELETE_DROID_QUEUE_ITEM), await pause(25));
  if (effectiveTotal > 1) {
    const after = io.rows();
    if (!after || readDroidPending(after)?.reviewActive !== false) void (io.write(REVIEW_DROID_QUEUE), await pause(15));
  }
  return true;
}
export async function clearDroidPendingAll(io: { write(data: string): void; rows(): readonly string[] | undefined }): Promise<boolean> {
  const rows = io.rows();
  const snap = rows ? readDroidPending(rows) : undefined;
  if (!snap || (!snap.items.length && !snap.moreQueued && !snap.moreSteering)) return false;
  if (snap.reviewActive) void (io.write(REVIEW_DROID_QUEUE), await pause(20));
  return io.write('\x15'), await pause(15), io.write(CLEAR_DROID_QUEUE), await pause(25), true;
}
