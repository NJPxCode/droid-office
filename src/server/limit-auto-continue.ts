import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Menu } from '../shared/asks.js';
import { factoryModelTier, type FactoryModelTier } from '../shared/factory-limits.js';
import type { FactoryState } from '../shared/factory.js';
import {
  DEFAULT_LIMIT_AUTO_CONTINUE,
  canResumeTier,
  captureLimitSnapshot,
  earliestExhaustedReset,
  hasActiveFactoryLimits,
  isNativeFactoryModel,
  normalizeLimitAutoContinueSettings,
  parseUsageLimitScreen,
  type LimitAutoContinueSettings,
  type LimitAutoContinueState,
  type LimitSnapshot,
  type WorkerLimitPause,
} from '../shared/limit-auto-continue.js';
import type { AgentEffort, WorkerInfo } from '../shared/protocol.js';
import { durationWords } from '../shared/subscriptions.js';
import { modelOnScreen, readLiveScreen } from '../shared/thread-live.js';
const FILE_NAME = 'limit-auto-continue.json';
const MAX_NO_PROGRESS_RETRIES = 3;
const AUTO_PROMPT_GRACE_MS = 8000;
const RESET_GRACE_MS = 2500;
const SWITCH_FAILURE_BACKOFF_MS = 30_000;
const MAX_TIMER_MS = 12 * 3_600_000;
const SWITCH_CORE_CHOICE_RE = /switch to droid core/i;
export class LimitAutoContinuePreferences {
  private saved?: Required<LimitAutoContinueState>;
  private file: string;
  constructor(
    dataDir: string,
    private onState: (state: LimitAutoContinueState) => void,
  ) {
    void ((this.file = path.join(dataDir, FILE_NAME)), this.restore());
  }
  get settings(): LimitAutoContinueSettings {
    return this.saved ? { on: this.saved.on, droidCoreFallback: this.saved.droidCoreFallback, resumeOn: this.saved.resumeOn } : { ...DEFAULT_LIMIT_AUTO_CONTINUE };
  }
  state(): LimitAutoContinueState {
    return this.saved ? { ...this.saved } : { ...DEFAULT_LIMIT_AUTO_CONTINUE };
  }
  set(next: LimitAutoContinueSettings, by: string) {
    void ((this.saved = { ...next, by, at: Date.now() }), this.persist(), this.onState(this.state()));
  }
  private restore() {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      const settings = normalizeLimitAutoContinueSettings(raw);
      if (settings) this.saved = { ...settings, by: typeof raw.by === 'string' ? raw.by : 'someone', at: typeof raw.at === 'number' ? raw.at : 0 };
    } catch {
      // first run uses defaults
    }
  }
  private persist() {
    try {
      writeFileSync(this.file, JSON.stringify(this.saved ?? {}, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
export type LimitManagedWorker = {
  info: WorkerInfo;
  hasActiveTool: boolean;
  screenRows?: readonly string[];
  menu?: Menu;
  limitPauseHitAt?: number;
  limitPauseRestoreEffort?: AgentEffort;
};
export type LimitWorkerManager = {
  listSnapshots(): LimitManagedWorker[];
  canResume?(id: string): boolean;
  cancelTurn(id: string): boolean;
  prompt(id: string, text: string, images?: readonly string[], queue?: boolean): string | undefined;
  resume(id: string, prompt?: string): string | undefined;
  switchModel(id: string, model: { id: string; name: string }, effort?: AgentEffort): Promise<{ applied: 'now' | 'next_launch' } | { error: string }>;
  write(id: string, data: string): boolean;
  answerMenu(id: string, menu: Menu, choice: number): Promise<string | undefined>;
  setLimitPause(id: string, pause: WorkerLimitPause | undefined, activity?: string, meta?: { hitAt?: number; restoreEffort?: AgentEffort }): void;
};
type PausedEntry = {
  turnSeq: number;
  reason: WorkerLimitPause['reason'];
  hitTier: FactoryModelTier;
  pausedModel: string;
  restoreModel?: string;
  restoreEffort?: AgentEffort;
  droppedToCore: boolean;
  hitAt: number;
  parsedResetAt?: number;
  snapshot?: LimitSnapshot;
  resuming?: boolean;
  toasted?: boolean;
  menuHandled?: boolean;
  menuPending?: boolean;
  retryAfter?: number;
};
type WorkerTracker = {
  workerId: string;
  managerKey: string;
  intendedModel?: string;
  intendedEffort?: AgentEffort;
  lastInfoModel?: string;
  lastObservedModel?: string;
  autoSwitchedModel?: string;
  turnSeq: number;
  turnMayHaveFallenBack: boolean;
  consecutiveAutoContinues: number;
  autoContinuePendingUntil?: number;
  blockingTurnSeq?: number;
  screenClearedTurnSeq?: number;
  paused?: PausedEntry;
};
export type LimitCoordinatorOptions = {
  settings(): LimitAutoContinueSettings;
  factory(): FactoryState;
  recheckLimits(force?: boolean): Promise<void>;
  defaultModel(): string | undefined;
  modelName(id: string): Promise<string | undefined>;
  modelIdByName(name: string): string | undefined;
  isCustomModel(id: string): boolean;
  toast(floorId: string | null, text: string, level?: 'info' | 'warn' | 'error', workerId?: string): void;
  now?: () => number;
};
export class LimitAutoContinueCoordinator {
  private managers = new Map<string, { floorId: string | null; manager: LimitWorkerManager }>();
  private trackers = new Map<string, WorkerTracker>();
  private resetTimer?: ReturnType<typeof setTimeout>;
  private resetTimerTarget?: number;
  private stopped = false;
  private now: () => number;
  constructor(private opts: LimitCoordinatorOptions) {
    this.now = opts.now ?? Date.now;
  }
  attachManager(key: string, floorId: string | null, manager: LimitWorkerManager) {
    this.managers.set(key, { floorId, manager });
    this.observeManager(key);
  }
  detachManager(key: string) {
    this.managers.delete(key);
    for (const [wid, t] of this.trackers) if (t.managerKey === key) this.trackers.delete(wid);
    this.scheduleResetTimer();
  }
  stop() {
    this.stopped = true;
    void (clearTimeout(this.resetTimer), (this.resetTimer = undefined), (this.resetTimerTarget = undefined));
  }
  hasPausedWorkers(): boolean {
    if (!this.opts.settings().on) return false;
    for (const t of this.trackers.values()) if (t.paused && t.consecutiveAutoContinues < MAX_NO_PROGRESS_RETRIES) return true;
    return false;
  }
  onTurnStart(key: string, info: WorkerInfo) {
    if (this.stopped || info.kind !== 'agent' || info.cloud || info.remote) return;
    const t = this.ensureTracker(key, info);
    const now = this.now();
    t.turnSeq++;
    t.turnMayHaveFallenBack = true;
    t.blockingTurnSeq = undefined;
    const isAuto = t.autoContinuePendingUntil !== undefined && now <= t.autoContinuePendingUntil;
    t.autoContinuePendingUntil = undefined;
    if (!isAuto) t.consecutiveAutoContinues = 0;
    if (t.paused) {
      t.paused = undefined;
      this.managers.get(key)?.manager.setLimitPause(info.id, undefined);
    }
    this.refreshIntendedModel(t, info);
    this.scheduleResetTimer();
  }
  onTurnProgress(key: string, info: WorkerInfo) {
    if (this.stopped || info.kind !== 'agent' || info.cloud || info.remote) return;
    const t = this.ensureTracker(key, info);
    t.turnMayHaveFallenBack = true;
    t.consecutiveAutoContinues = 0;
    this.refreshIntendedModel(t, info);
  }
  onManualInput(key: string, info: WorkerInfo) {
    const t = this.trackers.get(info.id);
    if (!t || t.managerKey !== key) return;
    t.consecutiveAutoContinues = 0;
    if (info.status === 'idle' || info.status === 'done') t.turnMayHaveFallenBack = false;
    if (t.paused) {
      t.screenClearedTurnSeq = t.turnSeq;
      t.paused = undefined;
      this.managers.get(key)?.manager.setLimitPause(info.id, undefined);
      this.scheduleResetTimer();
    }
  }
  onManualModelSwitch(key: string, info: WorkerInfo, modelId: string, effort?: AgentEffort) {
    const t = this.ensureTracker(key, info);
    void ((t.intendedModel = modelId), (t.intendedEffort = effort), (t.turnMayHaveFallenBack = false), (t.lastObservedModel = modelId), (t.autoSwitchedModel = undefined));
    if (t.paused) {
      t.paused = undefined;
      this.managers.get(key)?.manager.setLimitPause(info.id, undefined);
      this.scheduleResetTimer();
    }
  }
  onWorkerRemoved(id: string) {
    this.trackers.delete(id);
    this.scheduleResetTimer();
  }
  onWorkerHalted(key: string, id: string) {
    const t = this.trackers.get(id);
    if (!t || t.managerKey !== key || !t.paused) return;
    t.paused = undefined;
    t.blockingTurnSeq = undefined;
    this.managers.get(key)?.manager.setLimitPause(id, undefined);
    this.scheduleResetTimer();
  }
  onSettingsChanged() {
    if (this.stopped) return;
    const settings = this.opts.settings();
    for (const key of this.managers.keys()) {
      const entry = this.managers.get(key);
      if (!entry) continue;
      for (const snap of entry.manager.listSnapshots()) {
        const t = this.trackers.get(snap.info.id);
        if (!t?.paused) continue;
        const nextPause = this.workerPauseInfo(t.paused, settings);
        entry.manager.setLimitPause(snap.info.id, nextPause, this.pauseActivity(t.paused, settings), {
          hitAt: t.paused.hitAt,
          restoreEffort: t.paused.restoreEffort,
        });
      }
      this.observeManager(key);
    }
    if (this.hasPausedWorkers()) void this.opts.recheckLimits(true);
    this.evaluateAll();
  }
  onLimitsUpdated() {
    if (this.stopped) return;
    this.evaluateAll();
  }
  observeManager(key: string) {
    if (this.stopped) return;
    const entry = this.managers.get(key);
    if (!entry) return;
    const seenIds = new Set<string>();
    for (const snap of entry.manager.listSnapshots()) {
      if (snap.info.kind !== 'agent' || snap.info.cloud || snap.info.remote) continue;
      seenIds.add(snap.info.id);
      this.inspectWorker(key, entry.floorId, entry.manager, snap);
    }
    for (const [wid, t] of this.trackers) if (t.managerKey === key && !seenIds.has(wid)) this.trackers.delete(wid);
    this.evaluateAll();
  }
  private ensureTracker(key: string, info: WorkerInfo): WorkerTracker {
    let t = this.trackers.get(info.id);
    if (!t || t.managerKey !== key) {
      t = { workerId: info.id, managerKey: key, turnSeq: 0, turnMayHaveFallenBack: false, consecutiveAutoContinues: 0 };
      this.trackers.set(info.id, t);
    }
    this.refreshIntendedModel(t, info);
    return t;
  }
  private refreshIntendedModel(t: WorkerTracker, info: WorkerInfo, screenModelId?: string) {
    if (info.model !== t.lastInfoModel) {
      t.lastInfoModel = info.model;
      if (info.model && info.model !== t.autoSwitchedModel && !this.opts.isCustomModel(info.model) && isNativeFactoryModel(info.model)) {
        void ((t.intendedModel = info.model), (t.intendedEffort = info.effort));
        return;
      }
    }
    if (!t.intendedModel) {
      const candidate = info.activeModel ?? screenModelId ?? this.opts.defaultModel();
      if (candidate && !this.opts.isCustomModel(candidate) && isNativeFactoryModel(candidate)) void ((t.intendedModel = candidate), (t.intendedEffort = info.activeEffort ?? info.effort));
    }
  }
  private screenModelId(rows: readonly string[] | undefined): string | undefined {
    if (!rows?.length) return undefined;
    const shown = readLiveScreen(rows).model;
    if (!shown) return undefined;
    return this.opts.modelIdByName(modelOnScreen(shown).name);
  }
  private effectiveModel(info: WorkerInfo, t: WorkerTracker, screenModelId?: string): string | undefined {
    return screenModelId ?? info.activeModel ?? info.model ?? t.intendedModel ?? this.opts.defaultModel();
  }
  private clearDisabledPause(manager: LimitWorkerManager, t: WorkerTracker, id: string): boolean {
    if (!manager.canResume || manager.canResume(id)) return false;
    if (t.paused) {
      t.paused.resuming = false;
      t.paused = undefined;
      t.blockingTurnSeq = undefined;
      manager.setLimitPause(id, undefined);
    }
    return true;
  }
  private inspectWorker(key: string, floorId: string | null, manager: LimitWorkerManager, snap: LimitManagedWorker) {
    const { info } = snap;
    const t = this.ensureTracker(key, info);
    if (this.clearDisabledPause(manager, t, info.id)) return;
    const settings = this.opts.settings();
    const now = this.now();
    if (t.autoContinuePendingUntil !== undefined && now <= t.autoContinuePendingUntil) return;
    if (info.status === 'working') t.turnMayHaveFallenBack = true;

    const screenModel = this.screenModelId(snap.screenRows);
    this.refreshIntendedModel(t, info, screenModel);
    const currentModel = this.effectiveModel(info, t, screenModel);
    const currentCustom = currentModel ? this.opts.isCustomModel(currentModel) : false;
    const hit = !snap.hasActiveTool ? parseUsageLimitScreen(snap.screenRows) : undefined;

    if (!t.paused && info.limitPause) {
      if (info.status === 'working') {
        manager.setLimitPause(info.id, undefined);
      } else {
        const lp = info.limitPause;
        if (lp.restoreModel && !this.opts.isCustomModel(lp.restoreModel) && isNativeFactoryModel(lp.restoreModel)) {
          t.intendedModel = lp.restoreModel;
          if (snap.limitPauseRestoreEffort !== undefined) t.intendedEffort = snap.limitPauseRestoreEffort;
        }
        const restoreEffort = snap.limitPauseRestoreEffort ?? t.intendedEffort;
        t.paused = {
          turnSeq: t.turnSeq,
          reason: lp.reason,
          hitTier: lp.tier,
          pausedModel: currentModel ?? t.intendedModel ?? lp.restoreModel ?? (lp.tier === 'core' ? 'glm-5.3-flash' : 'auto'),
          ...(lp.restoreModel ? { restoreModel: lp.restoreModel } : {}),
          ...(restoreEffort !== undefined ? { restoreEffort } : {}),
          droppedToCore: lp.reason === 'core_blocked' || lp.reason === 'switched_core' || (lp.tier === 'core' && Boolean(lp.restoreModel)),
          hitAt: snap.limitPauseHitAt ?? now,
          ...(lp.resetsAt !== undefined ? { parsedResetAt: lp.resetsAt } : {}),
          snapshot: captureLimitSnapshot(this.opts.factory(), now),
          toasted: true,
          ...(lp.reason === 'switched_core' || hit?.kind === 'standard_menu' ? { menuHandled: true } : {}),
        };
        if (lp.reason === 'core_blocked') t.blockingTurnSeq = t.turnSeq;
      }
    }

    // Distinguish a deliberate Raw TTY `/model` switch at rest from a mid-turn fallback.
    if (
      !t.turnMayHaveFallenBack &&
      (info.status === 'idle' || info.status === 'done') &&
      !hit &&
      !t.paused &&
      currentModel &&
      (currentCustom || isNativeFactoryModel(currentModel)) &&
      currentModel !== t.autoSwitchedModel &&
      currentModel !== t.intendedModel &&
      (t.lastObservedModel === undefined || currentModel !== t.lastObservedModel)
    ) {
      t.intendedModel = currentModel;
      t.intendedEffort = info.activeEffort ?? info.effort;
      t.autoSwitchedModel = undefined;
    }

    const intendedModel = t.intendedModel;
    const intendedCustom = intendedModel ? this.opts.isCustomModel(intendedModel) : false;
    const intendedTier = intendedModel && !intendedCustom ? factoryModelTier({ id: intendedModel }) : undefined;
    const currentTier = currentModel && !currentCustom ? factoryModelTier({ id: currentModel }) : undefined;
    const droppedToCore = intendedTier === 'standard' && ((currentTier === 'core' && info.model !== currentModel) || hit?.kind === 'switched_core' || hit?.kind === 'standard_menu');

    if (currentModel) t.lastObservedModel = currentModel;
    if ((info.status === 'idle' || info.status === 'done') && !droppedToCore && !hit) t.turnMayHaveFallenBack = false;

    // 1. Mid-run Droid Core fallback blocking
    if (settings.droidCoreFallback === 'block' && droppedToCore && t.blockingTurnSeq !== t.turnSeq) {
      if (info.status === 'starting' || (info.status === 'needs_input' && hit?.kind !== 'standard_menu')) return;
      t.blockingTurnSeq = t.turnSeq;
      if (info.status === 'working') {
        if (!manager.cancelTurn(info.id)) manager.write(info.id, '\x1b');
      } else if (info.status === 'needs_input' && hit?.kind === 'standard_menu') manager.write(info.id, '\x1b');
      const pausedModel = currentTier === 'core' && currentModel ? currentModel : (intendedModel ?? 'auto');
      const parsedResetAt = hit?.resetDelayMs !== undefined && (hit.tier === undefined || hit.tier === 'standard') ? now + hit.resetDelayMs : undefined;
      this.enterPaused(floorId, manager, t, info, {
        turnSeq: t.turnSeq,
        reason: 'core_blocked',
        hitTier: 'standard',
        pausedModel,
        restoreModel: intendedModel,
        restoreEffort: t.intendedEffort,
        droppedToCore: true,
        hitAt: now,
        ...(parsedResetAt !== undefined ? { parsedResetAt } : {}),
        snapshot: captureLimitSnapshot(this.opts.factory(), now),
      });
      return;
    }

    // 2. Standard credit limits menu when Droid Core fallback is allowed
    if (hit?.kind === 'standard_menu' && info.status === 'needs_input' && settings.droidCoreFallback === 'allow' && settings.on && !t.paused?.menuHandled) {
      const menu = snap.menu;
      const coreChoice = menu?.choices.find((c) => SWITCH_CORE_CHOICE_RE.test(c.label));
      const factory = this.opts.factory();
      const coreReset = earliestExhaustedReset(factory, 'core', now);
      if (coreChoice && !coreReset && menu) {
        const paused: PausedEntry = {
          turnSeq: t.turnSeq,
          reason: 'switched_core',
          hitTier: 'core',
          pausedModel: currentModel ?? intendedModel ?? 'auto',
          ...(intendedTier === 'standard' ? { restoreModel: intendedModel, restoreEffort: t.intendedEffort, droppedToCore: true } : { droppedToCore: false }),
          hitAt: now,
          snapshot: captureLimitSnapshot(factory, now),
          menuHandled: true,
          menuPending: true,
        };
        t.paused = paused;
        void manager.answerMenu(info.id, menu, coreChoice.number).then((err) => {
          if (this.stopped || t.paused !== paused) return;
          paused.menuPending = false;
          if (err) {
            t.paused = undefined;
            return;
          }
          const latestSettings = this.opts.settings();
          manager.setLimitPause(info.id, this.workerPauseInfo(paused, latestSettings), this.pauseActivity(paused, latestSettings), {
            hitAt: paused.hitAt,
            restoreEffort: paused.restoreEffort,
          });
          if (this.opts.factory().connection.connected) void this.opts.recheckLimits(true);
          this.evaluateAll();
        });
        return;
      }
      if (menu) manager.write(info.id, '\x1b');
      this.enterPaused(floorId, manager, t, info, {
        turnSeq: t.turnSeq,
        reason: 'limit_hit',
        hitTier: 'standard',
        pausedModel: currentModel ?? intendedModel ?? 'auto',
        ...(intendedTier === 'standard' ? { restoreModel: intendedModel, restoreEffort: t.intendedEffort } : {}),
        droppedToCore: true,
        hitAt: now,
        parsedResetAt: earliestExhaustedReset(factory, 'standard', now),
        snapshot: captureLimitSnapshot(factory, now),
        menuHandled: true,
      });
      return;
    }

    // 3. Usage limit hit / switched-to-Core pause detection at rest (or when settings turned on while resting at limit screen)
    if (t.paused && t.paused.turnSeq === t.turnSeq) {
      if (t.paused.parsedResetAt === undefined && hit?.resetDelayMs !== undefined && (hit.tier === undefined || hit.tier === t.paused.hitTier)) {
        t.paused.parsedResetAt = now + hit.resetDelayMs;
        manager.setLimitPause(info.id, this.workerPauseInfo(t.paused, settings), this.pauseActivity(t.paused, settings), {
          hitAt: t.paused.hitAt,
          restoreEffort: t.paused.restoreEffort,
        });
        this.scheduleResetTimer();
      }
      return;
    }
    if (!hit || snap.hasActiveTool) return;
    if (t.screenClearedTurnSeq === t.turnSeq) return;
    if (info.status !== 'done' && info.status !== 'idle' && !(info.status === 'needs_input' && hit.kind === 'standard_menu')) return;
    const isNative = currentTier !== undefined || intendedTier !== undefined || hit.tier !== undefined;
    if (!isNative || currentCustom) return;
    if (hit.kind === 'switched_core' && settings.droidCoreFallback === 'block') return;

    const hitTier: FactoryModelTier = hit.tier ?? currentTier ?? intendedTier ?? 'standard';
    const factory = this.opts.factory();
    const parsedResetAt = hit.resetDelayMs !== undefined ? now + hit.resetDelayMs : undefined;
    const reason: WorkerLimitPause['reason'] = hit.kind === 'switched_core' ? 'switched_core' : 'limit_hit';
    const hasDropped = droppedToCore || (intendedTier === 'standard' && hitTier === 'core');
    this.enterPaused(floorId, manager, t, info, {
      turnSeq: t.turnSeq,
      reason,
      hitTier,
      pausedModel: currentModel ?? intendedModel ?? (hitTier === 'core' ? 'glm-5.3-flash' : 'auto'),
      ...(intendedTier === 'standard' ? { restoreModel: intendedModel, restoreEffort: t.intendedEffort } : {}),
      droppedToCore: hasDropped,
      hitAt: now,
      ...(parsedResetAt !== undefined ? { parsedResetAt } : {}),
      snapshot: captureLimitSnapshot(factory, now),
    });
  }
  private enterPaused(floorId: string | null, manager: LimitWorkerManager, t: WorkerTracker, info: WorkerInfo, paused: PausedEntry) {
    const settings = this.opts.settings();
    t.paused = paused;
    const pauseInfo = this.workerPauseInfo(paused, settings);
    const activity = this.pauseActivity(paused, settings);
    manager.setLimitPause(info.id, pauseInfo, activity, { hitAt: paused.hitAt, restoreEffort: paused.restoreEffort });
    if (!paused.toasted) {
      paused.toasted = true;
      const tierLabel = paused.hitTier === 'core' ? 'Droid Core' : 'Standard';
      if (paused.reason === 'core_blocked') {
        const msg = settings.on ? `⏸️ Blocked ${info.name} from dropping down to Droid Core; waiting for Standard limits to restore` : `⏸️ Blocked ${info.name} from dropping down to Droid Core`;
        this.opts.toast(floorId, msg, 'warn', info.id);
      } else if (settings.on) {
        const resetHint = pauseInfo.resetsAt ? ` (resets in ${durationWords(Math.max(60_000, pauseInfo.resetsAt - this.now()))})` : '';
        this.opts.toast(floorId, `⏳ ${info.name} hit ${tierLabel} usage limit${resetHint}; waiting to auto-continue`, 'warn', info.id);
      }
    }
    void this.opts.recheckLimits(true);
    this.scheduleResetTimer();
  }
  private workerPauseInfo(paused: PausedEntry, settings: LimitAutoContinueSettings): WorkerLimitPause {
    const factory = this.opts.factory();
    const now = this.now();
    const resetsAt = earliestExhaustedReset(factory, paused.hitTier, now) ?? paused.parsedResetAt;
    return {
      tier: paused.hitTier,
      reason: paused.reason,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(paused.restoreModel ? { restoreModel: paused.restoreModel } : {}),
      autoContinue: settings.on,
    };
  }
  private pauseActivity(paused: PausedEntry, settings: LimitAutoContinueSettings): string {
    const tierLabel = paused.hitTier === 'core' ? 'Droid Core' : 'Standard';
    if (paused.reason === 'core_blocked') return settings.on ? 'Blocked Droid Core fallback · waiting for Standard' : 'Blocked Droid Core fallback';
    const resetsAt = earliestExhaustedReset(this.opts.factory(), paused.hitTier, this.now()) ?? paused.parsedResetAt;
    const resetText = resetsAt && resetsAt > this.now() ? ` (resets in ${durationWords(resetsAt - this.now())})` : '';
    return settings.on ? `Waiting for ${tierLabel} limit${resetText}` : `Hit ${tierLabel} usage limit${resetText}`;
  }
  private evaluateAll() {
    if (this.stopped) return;
    const settings = this.opts.settings();
    const factory = this.opts.factory();
    const now = this.now();
    for (const [key, entry] of this.managers) {
      let snaps: Map<string, LimitManagedWorker> | undefined;
      for (const t of this.trackers.values()) {
        if (t.managerKey !== key || !t.paused) continue;
        snaps ??= new Map(entry.manager.listSnapshots().map((s) => [s.info.id, s]));
        const snap = snaps.get(t.workerId);
        if (!snap) continue;
        if (this.clearDisabledPause(entry.manager, t, snap.info.id)) continue;
        if (!settings.on) {
          entry.manager.setLimitPause(t.workerId, this.workerPauseInfo(t.paused, settings), this.pauseActivity(t.paused, settings), {
            hitAt: t.paused.hitAt,
            restoreEffort: t.paused.restoreEffort,
          });
          continue;
        }
        if (t.paused.resuming || t.paused.menuPending || t.consecutiveAutoContinues >= MAX_NO_PROGRESS_RETRIES) continue;
        if (t.paused.retryAfter !== undefined && now < t.paused.retryAfter) continue;
        if (snap.info.status !== 'done' && snap.info.status !== 'idle' && snap.info.status !== 'exited') continue;
        if (snap.info.ask) continue;
        const targetTier = this.pickReadyTier(t.paused, settings, factory, now);
        if (!targetTier) {
          entry.manager.setLimitPause(t.workerId, this.workerPauseInfo(t.paused, settings), this.pauseActivity(t.paused, settings), {
            hitAt: t.paused.hitAt,
            restoreEffort: t.paused.restoreEffort,
          });
          continue;
        }
        void this.resumeWorker(entry.floorId, entry.manager, t, snap, targetTier);
      }
    }
    this.scheduleResetTimer();
  }
  private coreModelFor(paused: PausedEntry): string {
    return !this.opts.isCustomModel(paused.pausedModel) && factoryModelTier({ id: paused.pausedModel }) === 'core' ? paused.pausedModel : 'glm-5.3-flash';
  }
  private tierEligibility(paused: PausedEntry, settings: LimitAutoContinueSettings) {
    const forceStandard = paused.reason === 'core_blocked' || settings.droidCoreFallback === 'block';
    const allowStandard = Boolean(paused.restoreModel || paused.hitTier === 'standard') && (forceStandard || settings.resumeOn === 'either' || settings.resumeOn === 'standard' || !paused.droppedToCore);
    const startedOnCore = paused.hitTier === 'core' && !paused.droppedToCore && !paused.restoreModel;
    const allowCore =
      paused.reason !== 'core_blocked' &&
      (startedOnCore || settings.droidCoreFallback === 'allow') &&
      (paused.droppedToCore || paused.hitTier === 'core') &&
      (settings.resumeOn === 'either' || settings.resumeOn === 'core' || !paused.restoreModel);
    return { allowStandard, allowCore };
  }
  private pickReadyTier(paused: PausedEntry, settings: LimitAutoContinueSettings, factory: FactoryState, now: number): FactoryModelTier | undefined {
    if (paused.menuPending) return undefined;
    const stdModel = paused.restoreModel ?? paused.pausedModel;
    const coreModel = this.coreModelFor(paused);
    const { allowStandard, allowCore } = this.tierEligibility(paused, settings);

    if (
      allowStandard &&
      canResumeTier({
        tier: 'standard',
        modelId: stdModel,
        factory,
        hitAt: paused.hitAt,
        parsedResetAt: paused.hitTier === 'standard' ? paused.parsedResetAt : undefined,
        snapshot: paused.snapshot,
        now,
      })
    ) {
      return 'standard';
    }
    if (allowCore) {
      if (paused.reason === 'switched_core' && paused.hitTier === 'core' && paused.parsedResetAt === undefined && settings.resumeOn !== 'standard' && !hasActiveFactoryLimits(factory)) {
        return 'core';
      }
      if (
        canResumeTier({
          tier: 'core',
          modelId: coreModel,
          factory,
          hitAt: paused.hitAt,
          parsedResetAt: paused.hitTier === 'core' ? paused.parsedResetAt : undefined,
          snapshot: paused.snapshot,
          now,
        })
      ) {
        return 'core';
      }
    }
    return undefined;
  }
  private async resumeWorker(floorId: string | null, manager: LimitWorkerManager, t: WorkerTracker, snap: LimitManagedWorker, tier: FactoryModelTier) {
    const paused = t.paused;
    const { info } = snap;
    if (!paused || paused.resuming || paused.menuPending) return;
    if (this.clearDisabledPause(manager, t, info.id)) return;
    const screenModel = this.screenModelId(snap.screenRows);
    paused.resuming = true;
    try {
      const restoreId = paused.restoreModel;
      const currentId = screenModel ?? info.activeModel ?? info.model;
      const currentTier = currentId && !this.opts.isCustomModel(currentId) ? factoryModelTier({ id: currentId }) : undefined;
      const switchTarget =
        tier === 'standard' && restoreId && currentId !== restoreId ? { id: restoreId, effort: paused.restoreEffort } : tier === 'core' && currentTier !== 'core' ? { id: this.coreModelFor(paused), effort: undefined } : undefined;
      let switchedToName: string | undefined;
      if (switchTarget) {
        const name = (await this.opts.modelName(switchTarget.id)) ?? switchTarget.id;
        if (this.stopped || t.paused !== paused || !this.opts.settings().on) {
          if (t.paused === paused) paused.resuming = false;
          return;
        }
        const switched = await manager.switchModel(info.id, { id: switchTarget.id, name }, switchTarget.effort);
        if ('error' in switched) {
          if (t.paused === paused) {
            t.consecutiveAutoContinues++;
            paused.retryAfter = this.now() + SWITCH_FAILURE_BACKOFF_MS;
            paused.resuming = false;
            if (!this.stopped) {
              this.opts.toast(floorId, `⚠️ Could not switch ${info.name}${tier === 'standard' ? ' back' : ''} to ${name} before continuing: ${switched.error}`, 'warn', info.id);
            }
          }
          return;
        }
        switchedToName = name;
        if (tier === 'core') t.autoSwitchedModel = switchTarget.id;
        else t.autoSwitchedModel = undefined;
      }
      const latestSettings = this.opts.settings();
      if (this.stopped || t.paused !== paused || !latestSettings.on) {
        if (t.paused === paused) paused.resuming = false;
        return;
      }
      if (this.clearDisabledPause(manager, t, info.id)) return;
      if (this.pickReadyTier(paused, latestSettings, this.opts.factory(), this.now()) !== tier) {
        paused.resuming = false;
        return;
      }
      const prevClearedSeq = t.screenClearedTurnSeq;
      t.consecutiveAutoContinues++;
      t.autoContinuePendingUntil = this.now() + AUTO_PROMPT_GRACE_MS;
      t.screenClearedTurnSeq = t.turnSeq;
      t.paused = undefined;
      manager.setLimitPause(info.id, undefined);
      const err = info.status === 'exited' ? manager.resume(info.id, 'continue') : manager.prompt(info.id, 'continue');
      if (err) {
        t.autoContinuePendingUntil = undefined;
        t.screenClearedTurnSeq = prevClearedSeq;
        t.paused = { ...paused, resuming: false, retryAfter: this.now() + SWITCH_FAILURE_BACKOFF_MS };
        manager.setLimitPause(info.id, this.workerPauseInfo(t.paused, latestSettings), this.pauseActivity(t.paused, latestSettings), {
          hitAt: t.paused.hitAt,
          restoreEffort: t.paused.restoreEffort,
        });
        this.opts.toast(floorId, `⚠️ Could not auto-continue ${info.name}: ${err}`, 'warn', info.id);
        return;
      }
      const tierLabel = tier === 'core' ? 'Droid Core' : 'Standard';
      const notice = switchedToName
        ? `▶️ ${tierLabel} limits restored — switched ${info.name}${tier === 'standard' ? ' back' : ''} to ${switchedToName} and sent “continue”`
        : `▶️ ${tierLabel} limits restored — sent “continue” to ${info.name}`;
      this.opts.toast(floorId, notice, 'info', info.id);
    } catch {
      if (t.paused === paused) {
        t.consecutiveAutoContinues++;
        paused.retryAfter = this.now() + SWITCH_FAILURE_BACKOFF_MS;
        paused.resuming = false;
      }
    } finally {
      this.scheduleResetTimer();
    }
  }
  private scheduleResetTimer() {
    if (this.stopped) return;
    const settings = this.opts.settings();
    if (!settings.on) {
      void (clearTimeout(this.resetTimer), (this.resetTimer = undefined), (this.resetTimerTarget = undefined));
      return;
    }
    const factory = this.opts.factory();
    const now = this.now();
    let earliest: number | undefined;
    for (const t of this.trackers.values()) {
      const p = t.paused;
      if (!p || p.resuming || p.menuPending || t.consecutiveAutoContinues >= MAX_NO_PROGRESS_RETRIES) continue;
      const { allowStandard, allowCore } = this.tierEligibility(p, settings);
      const candidates: number[] = [];
      const minWait = p.retryAfter !== undefined && p.retryAfter > now ? p.retryAfter : 0;
      const stdReset = earliestExhaustedReset(factory, 'standard', now) ?? (p.hitTier === 'standard' ? p.parsedResetAt : undefined);
      const coreReset = earliestExhaustedReset(factory, 'core', now) ?? (p.hitTier === 'core' ? p.parsedResetAt : undefined);
      if (stdReset !== undefined && allowStandard) candidates.push(Math.max(stdReset, minWait));
      if (coreReset !== undefined && allowCore) candidates.push(Math.max(coreReset, minWait));
      if (minWait > 0 && !candidates.length) candidates.push(minWait);
      for (const c of candidates) if (earliest === undefined || c < earliest) earliest = c;
    }
    if (earliest === undefined) {
      void (clearTimeout(this.resetTimer), (this.resetTimer = undefined), (this.resetTimerTarget = undefined));
      return;
    }
    const fireAt = Math.max(now + RESET_GRACE_MS, earliest + RESET_GRACE_MS);
    if (this.resetTimerTarget !== undefined && Math.abs(this.resetTimerTarget - fireAt) < 1000) return;
    clearTimeout(this.resetTimer);
    this.resetTimerTarget = fireAt;
    const delay = Math.min(MAX_TIMER_MS, Math.max(1000, fireAt - now));
    this.resetTimer = setTimeout(() => {
      this.resetTimer = undefined;
      this.resetTimerTarget = undefined;
      if (this.stopped) return;
      void this.opts.recheckLimits(true).finally(() => this.evaluateAll());
    }, delay);
    this.resetTimer.unref?.();
  }
}
