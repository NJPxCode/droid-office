import path from 'node:path';
import type { WorkerInfo, WorkerStatus } from '../../shared/protocol.js';
import { inputQuestions, permissionLine } from '../../shared/ask-question.js';
import { toolRefresh, type ToolRefresh } from '../hook-refresh.js';
import { FAILS_TO_DESPAIR, outputFailed, toolAction } from '../../shared/actions.js';
import { officeSays, withoutReminders } from '../../shared/prompts.js';
import { readDroidQueue } from '../../shared/droid-queue.js';
import { todoItems, todoProgress } from '../../shared/todos.js';
import { readDroidScreen, SCREEN_SETTLE_MS } from '../droid-screen.js';
import { type PendingExecute, pendingExecutes } from './background.js';
import { screenRows, type Worker } from './state.js';
import { HOOK_EVENTS, HOOK_VERSION } from './hook-transport.js';
import { describeTool, permissionAsk, truncate } from './activity.js';
import type { WorkerDelivery } from './delivery.js';
type HookContext = {
  get(id: string): Worker | undefined;
  closing(): boolean;
  persist(): void;
  update(worker: Worker): void;
  setStatus(worker: Worker, status: WorkerStatus): void;
  setup(worker: Worker, report: Record<string, unknown>): boolean;
  refreshModel(worker: Worker): void;
  syncBranch(worker: Worker): Promise<void>;
  tool(workerId: string, refresh: ToolRefresh): void;
  notePrompt(worker: Worker, text: string): void;
  /** Context for the submission Droid is about to run; `prompt` is its text as submitted. */
  beforePrompt?(info: WorkerInfo, prompt: string | undefined): string | undefined;
  onTurnStart?(info: WorkerInfo): void;
  onStop?(info: WorkerInfo): void;
  onTurnProgress?(info: WorkerInfo): void;
  sessionStart?(info: WorkerInfo): string | undefined;
  beforeStop(info: WorkerInfo): string | undefined;
  /** Why the office refuses this tool call right now, if it does. */
  beforeTool?(info: WorkerInfo, tool: string): string | undefined;
  nextTurn(info: WorkerInfo): void;
  delivery: Pick<WorkerDelivery, 'sendLaunchPrompt' | 'takeOutbox'>;
  /** Office decisions with no status change of their own, for local telemetry. */
  trace?(worker: Worker, d: Record<string, unknown>): void;
  /** The worker ended its turn and now waits only for a background Execute's result. */
  backgroundHeld?(worker: Worker): void;
};
type BackgroundCheck = 'stop' | 'idle_prompt' | 'screen';
export const STOP_GRACE_MS = 1200;
const CANCEL_MS = 3000;
const COMPACTING = 'Compacting its conversation';
export const ASK_TOOLS = new Set<unknown>(['AskUser', 'AskUserQuestion', 'request_user_input']);
export class WorkerHooks {
  constructor(
    private context: HookContext,
    private pending: (session: string, now: number) => readonly PendingExecute[] = pendingExecutes,
  ) {}
  accept(w: Worker, event: string, payload: unknown, from: { version: number } | { at: number }): string | undefined {
    if (!payload || typeof payload !== 'object') return undefined;
    const report = payload as Record<string, unknown>;
    if (report.hook_event_name !== event) return undefined;
    if (event === 'WorktreeSetup') return this.context.setup(w, report) ? '' : undefined;
    if (w.info.kind !== 'agent' || typeof report.session_id !== 'string' || !report.session_id) return undefined;
    if (!HOOK_EVENTS.includes(event)) return undefined;
    const session = report.session_id;
    const caller = typeof report.calling_session_id === 'string' && report.calling_session_id ? report.calling_session_id : undefined;
    if (w.hiredSession && w.pendingFork) {
      if (event !== 'SessionStart' || caller || report.source === 'compact' || session === w.pendingFork.sessionId) return undefined;
    } else if (w.hiredSession && (w.info.status === 'starting' || w.bootBlocked) && session !== w.info.sessionId) return undefined;
    if (event === 'SessionStart' && caller) {
      w.info.sessionId ??= caller;
      if (caller !== w.info.sessionId && !w.subSessions.has(caller)) return undefined;
      w.subSessions.add(session);
    }
    const sub = w.subSessions.has(session);
    if (!sub && event !== 'SessionStart' && w.info.sessionId && session !== w.info.sessionId) return undefined;
    const live = 'version' in from;
    if (live) w.hookVersion = from.version;
    void ((w.hookAt = live ? Date.now() : from.at), (w.stopAt = undefined));
    const reply = sub ? this.subagentHook(w, event, report, live) : this.sessionHook(w, event, report, live && w.hookVersion >= HOOK_VERSION);
    return this.context.update(w), this.context.persist(), reply ?? '';
  }
  private sessionHook(w: Worker, event: string, report: Record<string, unknown>, replies: boolean): string | undefined {
    const session = report.session_id as string;
    if (event !== 'Notification' && event !== 'Stop') this.endBackground(w, 'hook', { hook: event });
    const transcript = report.transcript_path;
    if (typeof transcript === 'string' && path.isAbsolute(transcript) && path.basename(transcript) === `${session}.jsonl`) w.transcript = transcript;
    let reply: string | undefined;
    if (event === 'SessionStart') delete w.info.contextPercent;
    if (event === 'SessionStart' && report.source === 'compact') {
      w.info.sessionId = session;
      if (w.info.activity === COMPACTING) w.info.activity = undefined;
    } else if (event === 'SessionStart') {
      const fork = w.rewindFork;
      const rewind = w.rewind || (fork && fork.from === w.info.sessionId && Date.now() < fork.until);
      if (report.source === 'clear' || (!rewind && w.info.sessionId && w.info.sessionId !== session)) this.clearTask(w, report.source === 'clear');
      void ((w.rewindFork = undefined), (w.info.sessionId = session), (w.pendingFork = undefined), w.subSessions.clear(), w.lastTool.clear(), (w.currentTool = undefined), (w.completedTool = undefined), w.activeTool.clear());
      void ((w.bootBlocked = false), (w.settingUp = false), (w.queued = 0), (w.sentQueue = []), (w.info.activity = undefined), this.context.setStatus(w, 'idle'), this.context.delivery.sendLaunchPrompt(w));
    } else if (event === 'UserPromptSubmit') {
      w.turnEpoch++;
      void ((w.bootBlocked = false), (w.currentTool = undefined), (w.info.action = undefined), delete w.info.limitPause, delete w.limitPauseHitAt, delete w.limitPauseRestoreEffort);
      if (typeof report.prompt === 'string') {
        // A team hire's first submission wraps the assignment in Office instructions.
        const prompt = w.info.lead && !w.info.activity && w.info.prompt && report.prompt.includes(w.info.prompt) ? w.info.prompt : report.prompt;
        const said = withoutReminders(prompt) || prompt;
        void ((w.info.activity = truncate(said, 80)), this.context.notePrompt(w, said));
      }
      this.context.onTurnStart?.(w.info);
      if (replies) {
        const notes: string[] = [];
        const reminder = this.context.beforePrompt?.(w.info, typeof report.prompt === 'string' ? report.prompt : undefined);
        if (reminder) notes.push(reminder);
        void (notes.push(...this.context.delivery.takeOutbox(w)), (reply = this.hookContext('UserPromptSubmit', notes)));
      }
      this.context.setStatus(w, 'working');
    } else if (event === 'PreToolUse') {
      const refused = replies && typeof report.tool_name === 'string' ? this.context.beforeTool?.(w.info, report.tool_name) : undefined;
      // A refused call never runs: it opens no dialog and changes nothing the office tracks.
      if (refused) reply = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: officeSays(refused) } });
      else void (this.toolStarted(w, session, report), this.context.onTurnProgress?.(w.info), this.context.refreshModel(w));
    } else if (event === 'PostToolUse') {
      if (w.currentTool && (!report.tool_name || w.currentTool.name === report.tool_name)) void ((w.completedTool = { ...w.currentTool, at: w.hookAt || Date.now() }), (w.currentTool = undefined));
      w.activeTool.delete(session);
      if (report.tool_name === 'TodoWrite') this.noteTodos(w, report.tool_input);
      void (this.noteOutcome(w, report, false), this.refreshAfter(w, report), this.context.onTurnProgress?.(w.info), this.context.refreshModel(w));
      if (w.hookVersion < HOOK_VERSION && w.asking && w.asking.session !== session && report.tool_name === 'Task') this.context.setStatus(w, 'working');
      else this.toolFinished(w, session, report);
      if (replies && w.outbox.length) reply = this.hookContext('PostToolUse', this.context.delivery.takeOutbox(w));
    } else if (event === 'Notification')
      if (report.notification_type === 'idle_prompt' && (w.info.status === 'working' || (w.info.status === 'needs_input' && !w.bootBlocked))) {
        if (!this.awaitingBackground(w, Date.now(), 'idle_prompt')) this.context.setStatus(w, 'done');
      } else this.notified(w, session, report);
    else if (event === 'Stop') void (this.context.onStop?.(w.info), w.activeTool.delete(session), (reply = this.stopped(w, report, replies)));
    else if (event === 'SubagentStop') {
      w.activeTool.delete(session);
      if (w.info.status === 'needs_input' && w.asking && w.asking.session !== session) this.context.setStatus(w, 'working');
      const name = typeof report.task_name === 'string' && report.task_name ? report.task_name : 'A subagent';
      if (w.info.status === 'working') w.info.activity = truncate(`${name} finished${typeof report.task_error === 'string' && report.task_error ? ' with an error' : ''}`, 80);
    } else if (event === 'PreCompact') w.info.activity = COMPACTING;
    if (event === 'SessionStart' && replies) {
      const notes: string[] = [];
      if (w.hiredSession) notes.push(`You are now ${w.info.name}, a standalone worker. Use your current working directory and Office identity, not any previous worker, team or checkout from this conversation.`);
      const note = this.context.sessionStart?.(w.info);
      if (note) notes.push(note);
      reply = this.hookContext('SessionStart', notes);
    }
    if (event === 'SessionStart' || event === 'UserPromptSubmit' || event === 'Stop') this.context.refreshModel(w);
    return reply;
  }
  private hookContext(event: 'SessionStart' | 'UserPromptSubmit' | 'PostToolUse', notes: readonly string[]): string | undefined {
    return !notes.length ? undefined : JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: officeSays(notes.join('\n\n')) } });
  }
  private stopped(w: Worker, report: Record<string, unknown>, replies: boolean): string | undefined {
    if (w.queued > 0 && w.term && readDroidQueue(screenRows(w))?.length === 0) void ((w.queued = 0), (w.sentQueue = w.sentQueue.filter((s) => s.group !== 'queued')));
    if (w.queued > 0) {
      w.queued--;
      const qi = w.sentQueue.findIndex((s) => s.group === 'queued');
      if (qi >= 0) w.sentQueue.splice(qi, 1);
      return this.context.nextTurn(w.info), undefined;
    }
    const cancelled = w.cancelAt !== undefined && Date.now() - w.cancelAt < CANCEL_MS;
    if (replies && !cancelled && report.stop_hook_active !== true && (w.info.status === 'working' || w.info.status === 'needs_input')) {
      const reminder = this.context.beforeStop(w.info);
      const notes = [...this.context.delivery.takeOutbox(w), ...(reminder ? [reminder] : [])];
      if (notes.length) return this.context.trace?.(w, { event: 'stop', outcome: 'blocked', notes: notes.length, ...(reminder ? { reminder: true } : {}) }), JSON.stringify({ decision: 'block', reason: officeSays(notes.join('\n\n')) });
    }
    if (w.info.status !== 'working' && (w.info.status !== 'needs_input' || w.bootBlocked)) return undefined;
    const at = Date.now();
    return (w.stopAt = at), setTimeout(() => this.settleStop(w, at), STOP_GRACE_MS).unref(), undefined;
  }
  settleStop(w: Worker, at: number, now = Date.now()) {
    if (w.stopAt !== at || this.context.closing() || this.context.get(w.info.id) !== w || !w.term) return;
    if (w.info.status !== 'working' && w.info.status !== 'needs_input') return;
    const screen = readDroidScreen(screenRows(w));
    if (screen === 'asking' || (screen === 'busy' && now - w.outputAt < STOP_GRACE_MS) || this.awaitingBackground(w, now, 'stop')) return;
    this.context.setStatus(w, 'done');
  }
  awaitingBackground(w: Worker, now: number, via: BackgroundCheck = 'screen'): boolean {
    const { sessionId, ssh, remote } = w.info;
    if (!sessionId || ssh || remote || w.info.status !== 'working') return false;
    if (w.backgroundAt === now) return true;
    const jobs = this.pending(sessionId, now);
    if (jobs.length) {
      const first = w.backgroundAt === undefined;
      w.backgroundAt = now;
      if (first) void (this.context.update(w), this.context.trace?.(w, { event: 'background', phase: 'held', via, jobs }), this.context.backgroundHeld?.(w));
      return true;
    }
    // The command disappears before its result opens the wake turn.
    if (w.backgroundAt !== undefined && now - w.backgroundAt < SCREEN_SETTLE_MS) return true;
    this.endBackground(w, via);
    return false;
  }
  endBackground(w: Worker, via: BackgroundCheck | 'hook', extra: Record<string, unknown> = {}): void {
    if (w.backgroundAt === undefined) return;
    void (this.context.trace?.(w, { event: 'background', phase: 'cleared', via, ...extra }), (w.backgroundAt = undefined));
  }
  private refreshAfter(w: Worker, report: Record<string, unknown>) {
    const refresh = toolRefresh(report.tool_name, report.tool_input);
    if (!refresh) return;
    if (refresh.branch) void this.context.syncBranch(w);
    this.context.tool(w.info.id, refresh);
  }
  private subagentHook(w: Worker, event: string, report: Record<string, unknown>, live: boolean): undefined {
    const session = report.session_id as string;
    if (event === 'PreToolUse') this.toolStarted(w, session, report, true);
    else if (event === 'PostToolUse') {
      void (w.activeTool.delete(session), this.noteOutcome(w, report, false));
      if (live) this.refreshAfter(w, report);
      this.toolFinished(w, session, report);
    } else if (event === 'Stop') w.activeTool.delete(session);
    else if (event === 'Notification') this.notified(w, session, report, true);
    else if ((event === 'SessionStart' || event === 'UserPromptSubmit') && (w.info.status === 'done' || w.info.status === 'idle')) this.context.setStatus(w, 'working');
    return undefined;
  }
  private toolStarted(w: Worker, session: string, report: Record<string, unknown>, sub = false) {
    const tool = report.tool_name;
    if (typeof tool === 'string') w.lastTool.set(session, { tool, input: report.tool_input });
    if (ASK_TOOLS.has(tool)) {
      void (w.activeTool.delete(session), this.context.setStatus(w, 'needs_input'), (w.asking = { session, tool: tool as string }));
      const input = report.tool_input && typeof report.tool_input === 'object' ? (report.tool_input as Record<string, unknown>) : {};
      const questions = inputQuestions(input);
      if (questions.length) {
        w.info.ask = { kind: 'question', questions, ...(sub ? { sub: true as const } : {}) };
        w.info.activity = truncate(questions.length > 1 ? `${questions[0].question} (+${questions.length - 1} more)` : questions[0].question, 80);
        if (w.pty?.id) this.context.persist();
      }
      return;
    }
    const summary = describeTool(report);
    w.info.activity = summary;
    if (!sub) w.currentTool = { name: String(tool ?? 'tool'), summary, at: w.hookAt || Date.now() };
    if (typeof tool === 'string') w.activeTool.set(session, { tool, input: report.tool_input, startedAt: w.hookAt || Date.now() });
    w.info.action = toolAction(tool, report.tool_input);
    if (w.info.status !== 'needs_input' || !w.asking || w.asking.session === session) this.context.setStatus(w, 'working');
  }
  private toolFinished(w: Worker, session: string, report: Record<string, unknown>) {
    const { asking } = w;
    if (w.info.status !== 'needs_input' || !asking || asking.session !== session) return;
    if (asking.tool === undefined || asking.tool === report.tool_name) this.context.setStatus(w, 'working');
  }
  private notified(w: Worker, session: string, report: Record<string, unknown>, sub = false) {
    if (report.notification_type !== 'permission_prompt' && report.notification_type !== 'elicitation_dialog') return;
    const call = w.lastTool.get(session);
    const permission = report.notification_type === 'permission_prompt' && call && !ASK_TOOLS.has(call.tool) ? permissionAsk(call.tool, call.input, sub) : undefined;
    const question = w.info.status === 'needs_input' && w.info.ask?.kind === 'question' ? w.info.activity : undefined;
    w.info.activity = permission ? truncate(permissionLine(permission), 80) : (question ?? (typeof report.message === 'string' ? truncate(report.message, 80) : 'Waiting for input'));
    void (this.context.setStatus(w, 'needs_input'), (w.asking = { session, tool: call?.tool }));
    if (permission) {
      w.info.ask = permission;
      if (w.pty?.id) this.context.persist();
    }
  }
  private noteOutcome(w: Worker, payload: any, failed: boolean) {
    if (payload?.is_interrupt || toolAction(payload?.tool_name, payload?.tool_input) !== 'test') return;
    const res = payload?.tool_response;
    const output = [payload?.error, res?.stdout, res?.stderr].filter((s) => typeof s === 'string').join('\n');
    if (!failed && !outputFailed(output)) {
      w.failStreak = 0;
      return;
    }
    if (++w.failStreak < FAILS_TO_DESPAIR || w.info.action === 'failing') return;
    void ((w.info.action = 'failing'), this.context.update(w));
  }
  private noteTodos(w: Worker, input: unknown) {
    const todos = todoProgress(input);
    if (todos) void ((w.info.todos = todos), (w.todoSteps = todoItems(input)));
    else void (delete w.info.todos, delete w.todoSteps);
  }
  private clearTask(w: Worker, cleared: boolean) {
    void (w.taskEpoch++, (w.info.taskSince = cleared ? Date.now() : undefined), (w.info.task = undefined), delete w.info.todos, delete w.todoSteps, this.context.update(w), this.context.persist());
  }
}
