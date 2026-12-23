import { isDeepStrictEqual } from 'node:util';
import { setImmediate } from 'node:timers/promises';
import type { TerminalHit, WorkerAsk, WorkerInfo, WorkerStatus } from '../../shared/protocol.js';
import type { TerminalSnapshot } from '../../shared/terminal-snapshot.js';
import { readDroidQueue } from '../../shared/droid-queue.js';
import type { WorkerRuntimeSnapshot } from '../worker-status.js';
import { SCROLLBACK, type Adopted, type Pty } from '../ptys.js';
import { type ScrollbackStore, periodicTail, searchTerminal, terminalTail } from '../history.js';
import { ServerTerminal, setTerminalResponder } from '../screen.js';
import { snapshotScreen, visibleRuns, type ScreenFrame } from '../screen-frame.js';
import { readScreenMenu } from '../../shared/asks.js';
import { midTurn, screenRows, type Worker } from './state.js';
import { truncate } from './activity.js';
import { emptyComposer, MEMORY_REMINDER, watchReplies, type MemoryChecks } from './memory.js';
import { readDroidScreen } from '../droid-screen.js';
import { readSideChat } from '../../shared/thread-live.js';
import type { WorkerEvents } from './contracts.js';
import { offlineBanner, clamp, BOOT_BLOCKED, BOOT_BLOCKED_MS } from './clock-and-banners.js';
const KEYFRAME_MS = 8000;
type TerminalDependencies = {
  readonly memoryChecks: () => MemoryChecks | undefined;
  readonly steer: (id: string, text: string) => string | undefined;
  readonly closing: () => boolean;
  readonly command: (info: WorkerInfo) => string;
  readonly emitUpdate: (w: Worker) => void;
  readonly events: WorkerEvents;
  readonly persist: (onShutdown?: boolean) => void;
  readonly resume: (id: string, prompt?: string | undefined, images?: readonly string[] | undefined) => string | undefined;
  readonly scrollback: ScrollbackStore;
  readonly setStatus: (w: Worker, status: WorkerStatus) => void;
  readonly subscribers: Map<string, Set<string>>;
  readonly syncBranch: (w: Worker) => Promise<void>;
  readonly viewers: Map<string, Set<string>>;
  readonly workers: Map<string, Worker>;
};
export function createTerminal(ctx: TerminalDependencies) {
  function open(id: string, clientId: string, watch = true): boolean {
    const w = ctx.workers.get(id);
    return !w ? false : (unsubscribeStream(id, clientId), !watch ? true : (addViewer(id, clientId), acknowledgeOpen(w), true));
  }
  function attach(id: string, clientId: string, watch = true): TerminalSnapshot | undefined {
    const w = ctx.workers.get(id);
    if (!w) return undefined;
    let subs = ctx.subscribers.get(id);
    if (!subs) void ((subs = new Set()), ctx.subscribers.set(id, subs));
    const shared = [...subs].some((cid) => cid !== clientId);
    subs.add(clientId);
    if (watch) void (addViewer(id, clientId), acknowledgeOpen(w));
    return w.snapshot ? { ...w.snapshot(), shared } : { format: 'text', data: offlineBanner(w.info), cols: w.info.cols, rows: w.info.rows, shared };
  }
  function addViewer(id: string, clientId: string) {
    let seen = ctx.viewers.get(id);
    if (!seen) void ((seen = new Set()), ctx.viewers.set(id, seen));
    seen.add(clientId);
  }
  function acknowledgeOpen(w: Worker) {
    let changed = syncOpen(w);
    if (!w.info.acked && w.info.status !== 'needs_input') void ((w.info.acked = true), (changed = true));
    if (changed) ctx.emitUpdate(w);
  }
  function search(needle: string, perWorker: number): { hits: TerminalHit[]; more: boolean } {
    const hits: TerminalHit[] = [];
    let more = false;
    for (const w of ctx.workers.values()) {
      if (!w.term) continue;
      const found = searchTerminal(w.term, needle, perWorker, w.termSeq);
      more ||= found.more;
      for (const hit of found.hits) hits.push({ workerId: w.info.id, ...hit });
    }
    return { hits, more };
  }
  function detach(id: string, clientId: string) {
    const w = ctx.workers.get(id);
    if (!w) return;
    if (unsubscribe(id, clientId) && syncOpen(w)) ctx.emitUpdate(w);
  }
  function detachAll(clientId: string) {
    for (const w of ctx.workers.values()) if (unsubscribe(w.info.id, clientId) && syncOpen(w)) ctx.emitUpdate(w);
  }
  function unsubscribeStream(id: string, clientId: string): boolean {
    const subs = ctx.subscribers.get(id);
    if (!subs?.delete(clientId)) return false;
    if (!subs.size) ctx.subscribers.delete(id);
    return true;
  }
  function unsubscribe(id: string, clientId: string): boolean {
    const hadStream = unsubscribeStream(id, clientId);
    const seen = ctx.viewers.get(id);
    const hadViewer = !!seen?.delete(clientId);
    if (seen && !seen.size) ctx.viewers.delete(id);
    return hadStream || hadViewer;
  }
  function resize(id: string, cols: number, rows: number) {
    const w = ctx.workers.get(id);
    if (!w?.term || (!w.pty && !w.sshPreparing && !w.provisioning)) return;
    void ((cols = clamp(Math.floor(cols), 20, 400)), (rows = clamp(Math.floor(rows), 5, 200)));
    const cur = w.requestedSize ?? w.info;
    if (cols === cur.cols && rows === cur.rows) return;
    if (!w.pty) {
      commitSize(w, w.term, cols, rows);
      return;
    }
    w.requestedSize = { cols, rows };
    try {
      w.pty.resize(cols, rows);
      if (!w.pty.onResize) void ((w.requestedSize = undefined), commitSize(w, w.term, cols, rows));
    } catch {
      // pty may have exited between checks
    }
  }
  function commitSize(w: Worker, term: ServerTerminal, cols: number, rows: number) {
    const { info } = w;
    void ((info.cols = cols), (info.rows = rows), term.resize(cols, rows), (w.screenDirty = true), (w.lastLines = []));
    const subs = ctx.subscribers.get(info.id);
    if (subs?.size) ctx.events.resize?.(info.id, cols, rows, [...subs]);
    ctx.emitUpdate(w);
  }
  function adopt(w: Worker, adopted: Adopted, saved: NonNullable<Worker['saved']>) {
    const { info } = w;
    void ((w.interrupted = false), (w.launchPrompt = saved.launchPrompt), (w.outbox = saved.outbox ?? []), (info.cols = adopted.cols), (info.rows = adopted.rows));
    const term = newTerm(w);
    void (term.restore(adopted.snapshot), setTitle(w, adopted.title));
    if (info.status === 'offline') {
      void ((info.status = saved.status), (info.acked = saved.acked), (info.waitingSince = saved.waitingSince));
      if (saved.status === 'needs_input' && saved.ask) info.ask = saved.ask;
      if (saved.limitPause) {
        info.limitPause = saved.limitPause;
        if (saved.limitPauseHitAt !== undefined) w.limitPauseHitAt = saved.limitPauseHitAt;
        if (saved.limitPauseRestoreEffort !== undefined) w.limitPauseRestoreEffort = saved.limitPauseRestoreEffort;
      }
    }
    void (follow(w, adopted.pty, term), ctx.emitUpdate(w));
  }
  function newTerm(w: Worker): ServerTerminal {
    const term = new ServerTerminal({
      cols: w.info.cols,
      rows: w.info.rows,
      scrollback: SCROLLBACK,
      onTitleChange: (title) => void (w.termSeq++, setTitle(w, title)),
      onWriteParsed: () => void (w.termSeq++, (w.screenDirty = true)),
      onResize: () => void w.termSeq++,
    });
    return (
      w.term?.dispose(),
      (w.term = term),
      (w.snapshot = () => term.checkpoint()),
      w.termSeq++,
      (w.screenText = undefined),
      (w.screenParse = undefined),
      (w.lastLines = []),
      (w.screenDirty = true),
      (w.needsKeyframe = false),
      (w.requestedSize = undefined),
      term
    );
  }
  function setTitle(w: Worker, title: string) {
    const clean = title.replace(/^[^\p{L}\p{N}]+/u, '').trim();
    if (clean && clean !== w.info.title && !/^droid$/i.test(clean)) void ((w.info.title = clean), ctx.emitUpdate(w));
  }
  function follow(w: Worker, proc: Pty, term: ServerTerminal) {
    const { info } = w;
    w.pty = proc;
    const current = () => !ctx.closing() && w.pty === proc && w.term === term && ctx.workers.get(info.id) === w;
    const checks = ctx.memoryChecks();
    let steeredAt: number | undefined;
    const epoch = () => w.inputEpoch ?? 0;
    const steer = () => {
      if (w.rewind || w.bootBlocked || w.inFlight.size || w.queued || w.asking || info.status === 'needs_input' || steeredAt === epoch()) return;
      const rows = screenRows(w);
      const status = readDroidScreen(rows);
      if (!emptyComposer(rows) || readSideChat(rows) || !status || status === 'asking' || readDroidQueue(rows)?.some((item) => item.text.startsWith('Droid Office notice:'))) return;
      // A reminder can elicit another blocked reply even while a tool is running.
      if (!ctx.steer(info.id, MEMORY_REMINDER)) steeredAt = epoch();
    };
    const replies = info.kind === 'agent' && !info.ssh && checks ? watchReplies(term, checks, current, () => info.status !== 'starting' && !w.settingUp, steer, epoch) : undefined;
    if (!proc.id)
      setTerminalResponder(term, (reply) => {
        if (w.pty === proc) proc.write(reply);
      });
    proc.onResize?.((cols, rows) => {
      if (w.pty !== proc || w.term !== term) return;
      if (w.requestedSize && w.requestedSize.cols === cols && w.requestedSize.rows === rows) w.requestedSize = undefined;
      commitSize(w, term, cols, rows);
      replies?.resize();
    });
    proc.onData((data) => {
      void (term.write(data), (w.outputAt = Date.now()), (w.screenDirty = true), (w.unsaved = true));
      replies?.write(data);
      const targets = subscriberIds(info.id);
      if (targets.length) ctx.events.data(info.id, data, targets);
    });
    proc.onExit(({ exitCode, error, lost }) => {
      replies?.dispose();
      if (w.pty !== proc || ctx.workers.get(info.id) !== w) return;
      w.pty = undefined;
      if (error) {
        startFailed(w, error);
        return;
      }
      if (lost && !ctx.closing()) {
        if (midTurn(w)) w.interrupted = true;
        ctx.resume(info.id);
        return;
      }
      void ((info.exitCode = exitCode), (info.status = 'exited'));
      const hint = info.kind === 'shell' ? ' — press R to restart' : info.sessionId ? ' — press R to resume' : '';
      const msg = `\r\n\x1b[2m[${info.name} exited with code ${exitCode}${hint}]\x1b[0m\r\n`;
      term.write(msg);
      const targets = subscriberIds(info.id);
      if (targets.length) ctx.events.data(info.id, msg, targets);
      void ((w.screenDirty = true), (w.unsaved = true), ctx.emitUpdate(w), ctx.persist(), void ctx.syncBranch(w));
    });
    const check = () => {
      if (info.status !== 'starting' || w.pty !== proc) return;
      const left = w.settingUp ? BOOT_BLOCKED_MS : (w.setupDoneAt ?? 0) + BOOT_BLOCKED_MS - Date.now();
      if (left > 0) return void setTimeout(check, Math.min(left, 3000)).unref();
      if (info.kind === 'agent') void ((w.bootBlocked = true), (info.activity = BOOT_BLOCKED), ctx.setStatus(w, 'needs_input'), bootAsk(w));
      else ctx.setStatus(w, 'idle');
    };
    setTimeout(check, BOOT_BLOCKED_MS).unref();
  }
  function bootAsk(w: Worker) {
    if (!w.bootBlocked || w.info.status !== 'needs_input') return;
    const menu = screenMenu(w.info.id);
    const question = menu?.question?.trim();
    const ask: WorkerAsk | undefined =
      menu?.choices.length && !menu.multiSelect ? { kind: 'question', questions: [{ question: question || 'Droid asks before it starts', options: menu.choices.map((c) => c.label), multiSelect: false }] } : undefined;
    if (isDeepStrictEqual(ask, w.info.ask)) return;
    if (ask) void ((w.info.ask = ask), (w.info.activity = question ? `Droid asks: ${truncate(question, 60)}` : 'Droid asks something before it starts'));
    else void (delete w.info.ask, (w.info.activity = BOOT_BLOCKED));
    ctx.emitUpdate(w);
  }
  function startFailed(w: Worker, message: string) {
    const what = ctx.command(w.info);
    const msg = `\r\n\x1b[31mFailed to start ${what}: ${message}\x1b[0m\r\n`;
    void ((w.info.status = 'exited'), (w.info.exitCode = -1), w.term?.write(msg));
    const targets = subscriberIds(w.info.id);
    if (targets.length) ctx.events.data(w.info.id, msg, targets);
    void ((w.screenDirty = true), (w.unsaved = true), ctx.events.toast(`Could not start ${what}: ${message}`, 'error'), ctx.emitUpdate(w));
  }
  function subscriberIds(id: string): string[] {
    return [...(ctx.subscribers.get(id) ?? [])];
  }
  function syncOpen(w: Worker): boolean {
    const open = (ctx.viewers.get(w.info.id)?.size ?? 0) > 0;
    return w.info.open === open ? false : ((w.info.open = open), true);
  }
  function runtime(id: string): WorkerRuntimeSnapshot | undefined {
    const w = ctx.workers.get(id);
    if (!w) return undefined;
    const rows = w.term ? screenRows(w) : undefined;
    const droidQueue = rows ? readDroidQueue(rows) : undefined;
    const queuedMessages = droidQueue?.length ? droidQueue.map((item) => `${item.text}${item.cut ? '…' : ''}${item.more > 0 ? ` (+${item.more} line${item.more === 1 ? '' : 's'})` : ''}`) : undefined;
    return {
      ...(w.todoSteps?.length ? { todoSteps: w.todoSteps.map((s) => ({ ...s })) } : {}),
      ...(w.currentTool ? { currentTool: { ...w.currentTool } } : {}),
      ...(w.completedTool ? { lastTool: { ...w.completedTool } } : {}),
      ...(w.hookAt > 0 ? { lastHookAt: w.hookAt } : {}),
      ...(w.outputAt > 0 ? { lastOutputAt: w.outputAt } : {}),
      ...(queuedMessages ? { queuedMessages } : {}),
      ...(w.outbox.length > 0 ? { queuedNotices: w.outbox.length } : {}),
      ...(rows ? { screenRows: rows.slice(-20) } : {}),
    };
  }
  type AnswerScreen = { seq: number; rows: ReturnType<typeof visibleRuns>; lines?: string[]; menu?: ReturnType<typeof readScreenMenu> };
  const answerScreens = new WeakMap<ServerTerminal, AnswerScreen>();
  function answerScreen(id: string): AnswerScreen | undefined {
    const w = ctx.workers.get(id);
    if (!w?.term) return undefined;
    const cached = answerScreens.get(w.term);
    if (cached?.seq === w.termSeq) return cached;
    const screen = { seq: w.termSeq, rows: visibleRuns(w.term) };
    answerScreens.set(w.term, screen);
    return screen;
  }
  function screenLines(id: string): string[] | undefined {
    const screen = answerScreen(id);
    if (!screen) return undefined;
    screen.lines ??= screen.rows.map((runs) => runs.map((r) => r[0]).join(''));
    return screen.lines.slice();
  }
  function screenMenu(id: string) {
    const screen = answerScreen(id);
    if (!screen) return undefined;
    if (!('menu' in screen)) screen.menu = readScreenMenu(screen.rows);
    return screen.menu;
  }
  function fullScreen(id: string): ScreenFrame | undefined {
    const term = ctx.workers.get(id)?.term;
    return (term && snapshotScreen(term, [])) || undefined;
  }
  function fullScreens() {
    const out: { workerId: string; frame: ScreenFrame }[] = [];
    for (const w of ctx.workers.values()) {
      if (!w.term) continue;
      // A new viewer may see an intermediate row that reverts before the next broadcast.
      if (w.screenDirty) w.lastLines = [];
      const frame = snapshotScreen(w.term, []);
      if (frame) out.push({ workerId: w.info.id, frame });
    }
    return out;
  }
  function flushScreens() {
    const now = Date.now();
    for (const w of ctx.workers.values()) {
      if (!w.term) continue;
      if (w.needsKeyframe && now - w.keyframeAt > KEYFRAME_MS) void ((w.keyframeAt = now), (w.needsKeyframe = false), (w.lastLines = []), (w.screenDirty = true));
      if (!w.screenDirty) continue;
      w.screenDirty = false;
      if (ctx.events.previewNeeded?.(w.info) === false) {
        // A returning viewer gets a full screen on arrival. Its next delta must start there too.
        if (w.lastLines.length) w.lastLines = [];
        if (w.bootBlocked) bootAsk(w);
        continue;
      }
      const frame = snapshotScreen(w.term, w.lastLines);
      if (frame) {
        if (frame.full) w.keyframeAt = now;
        if (ctx.events.screen(w.info.id, frame) === true) w.needsKeyframe = true;
      }
      if (w.bootBlocked) bootAsk(w);
    }
  }
  function saveScrollback(w: Worker) {
    if (!w.term) return;
    void ((w.unsaved = false), ctx.scrollback.save(w.info.id, terminalTail(w.term, SCROLLBACK)));
  }
  let saving = false;
  async function savePending() {
    if (saving) return;
    saving = true;
    try {
      for (const w of ctx.workers.values()) {
        if (ctx.closing()) break;
        const term = w.term;
        if (!term || !w.unsaved) continue;
        // Remain dirty for shutdown. Output arriving during this save sets the flag back to true.
        w.unsaved = 'saving';
        try {
          const data = await periodicTail(term, SCROLLBACK);
          if (!ctx.closing() && ctx.workers.get(w.info.id) === w && w.term === term) {
            ctx.scrollback.save(w.info.id, data);
            if (w.unsaved === 'saving') w.unsaved = false;
          }
        } catch {
          if (!ctx.closing() && ctx.workers.get(w.info.id) === w && w.term === term) saveScrollback(w);
        }
        await setImmediate();
      }
    } finally {
      saving = false;
    }
  }
  return { open, attach, search, detach, detachAll, resize, adopt, newTerm, follow, startFailed, runtime, screenLines, screenMenu, fullScreen, fullScreens, flushScreens, saveScrollback, savePending };
}
