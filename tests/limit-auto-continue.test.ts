import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LimitAutoContinueCoordinator, LimitAutoContinuePreferences, type LimitManagedWorker, type LimitWorkerManager } from '../src/server/limit-auto-continue.js';
import { emptyFactoryState, type FactoryState } from '../src/shared/factory.js';
import {
  DEFAULT_LIMIT_AUTO_CONTINUE,
  canResumeTier,
  captureLimitSnapshot,
  normalizeLimitAutoContinueSettings,
  parseResetDelayMs,
  parseUsageLimitScreen,
  type LimitAutoContinueSettings,
  type WorkerLimitPause,
} from '../src/shared/limit-auto-continue.js';
import type { AgentEffort, WorkerInfo } from '../src/shared/protocol.js';
const BASE_NOW = Date.parse('2026-12-17T19:30:00Z');
function makeFactory(overrides: Partial<FactoryState['limits']> = {}, connected = true): FactoryState {
  const f = emptyFactoryState();
  f.connection.connected = connected;
  f.limits = {
    usesTokenRateLimitsBilling: true,
    hasActiveSubscription: true,
    limits: {
      standard: {
        fiveHour: { usedPercent: 25, windowEnd: '2026-12-17T22:00:00Z', secondsRemaining: 9000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: {
        fiveHour: { usedPercent: 20, windowEnd: '2026-12-17T20:20:00Z', secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
    overagePreference: 'droidCore',
    canManageOverage: true,
    extraUsageBalanceCents: 0,
    extraUsageAllowed: true,
    fetchedAt: BASE_NOW,
    error: null,
    ...overrides,
  };
  return f;
}
function makeWorker(id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    id,
    kind: 'agent',
    deskId: 'desk-1',
    name: id,
    color: '#ee6018',
    status: 'done',
    acked: true,
    createdBy: 'owner',
    createdAt: BASE_NOW - 60_000,
    cols: 120,
    rows: 36,
    open: false,
    model: 'claude-opus-5-5',
    ...extra,
  };
}
const LIMIT_SCREEN_CORE = [
  '⛬ Let me run the build.',
  "●  You've reached your 5-hour Droid Core usage limit (resets in 0h 50min).",
  '   Reload Extra Usage credits or wait for your limits to reset.',
  '   This is re-checked on every message, so if your limit was raised or has reset, send another message to continue. Run /limits to review usage.',
  '╭────────────────────────────────────────────────────────────────────╮',
  '│ >                                                                  │',
  '╰────────────────────────────────────────────────────────────────────╯',
  '[⏱ 5s, context: 12%] ? for help',
];
function createHarness(
  opts: {
    settings?: LimitAutoContinueSettings;
    factory?: FactoryState;
    switchError?: string | (() => string | undefined);
    onSwitchModel?: (id: string, model: { id: string; name: string }, effort?: AgentEffort) => Promise<{ applied: 'now' | 'next_launch' } | { error: string }>;
    canResume?: (id: string) => boolean;
    onAnswerMenu?: (id: string, choice: number) => void;
  } = {},
) {
  let now = BASE_NOW;
  let settings = opts.settings ?? { on: true, droidCoreFallback: 'allow', resumeOn: 'either' };
  let factory = opts.factory ?? makeFactory();
  const actions: string[] = [];
  const toasts: { floorId: string | null; text: string; level?: string }[] = [];
  const workers = new Map<string, LimitManagedWorker>();
  let rechecks = 0;
  let coordinator: LimitAutoContinueCoordinator;
  const manager: LimitWorkerManager = {
    listSnapshots: () => [...workers.values()],
    ...(opts.canResume ? { canResume: opts.canResume } : {}),
    cancelTurn: (id) => {
      actions.push(`cancel:${id}`);
      const w = workers.get(id);
      if (w) w.info.status = 'done';
      return true;
    },
    prompt: (id, text) => {
      actions.push(`prompt:${id}:${text}`);
      const w = workers.get(id);
      if (w) {
        w.info.status = 'working';
        coordinator.onTurnStart('f1', w.info, text);
      }
      return undefined;
    },
    resume: (id, text) => {
      actions.push(`resume:${id}:${text ?? ''}`);
      return undefined;
    },
    switchModel: async (id, model, effort) => {
      actions.push(`switch:${id}:${model.id}:${effort ?? ''}`);
      if (opts.onSwitchModel) return opts.onSwitchModel(id, model, effort);
      const err = typeof opts.switchError === 'function' ? opts.switchError() : opts.switchError;
      if (err) return { error: err };
      const w = workers.get(id);
      if (w) void ((w.info.activeModel = model.id), (w.info.activeEffort = effort));
      return { applied: 'now' };
    },
    write: (id, data) => {
      actions.push(`write:${id}:${JSON.stringify(data)}`);
      return true;
    },
    answerMenu: async (id, _menu, choice) => {
      actions.push(`answer:${id}:${choice}`);
      opts.onAnswerMenu?.(id, choice);
      return undefined;
    },
    setLimitPause: (id, pause: WorkerLimitPause | undefined, activity?: string, meta?: { hitAt?: number; restoreEffort?: AgentEffort }) => {
      const w = workers.get(id);
      if (!w) return;
      w.info.limitPause = pause;
      if (pause) {
        if (meta?.hitAt !== undefined) w.limitPauseHitAt = meta.hitAt;
        if (meta?.restoreEffort !== undefined) w.limitPauseRestoreEffort = meta.restoreEffort;
      } else {
        delete w.limitPauseHitAt;
        delete w.limitPauseRestoreEffort;
      }
      if (activity !== undefined) w.info.activity = activity;
    },
  };
  coordinator = new LimitAutoContinueCoordinator({
    settings: () => settings,
    factory: () => factory,
    recheckLimits: async () => {
      rechecks++;
    },
    defaultModel: () => 'claude-opus-5-5',
    modelName: async (id) => (id === 'claude-opus-5-5' ? 'Claude Opus 5.5' : id === 'glm-5.3-flash' ? 'GLM-5.3-Flash' : id),
    modelIdByName: (name) => (name === 'GLM-5.3-Flash' ? 'glm-5.3-flash' : name === 'Claude Opus 5.5' ? 'claude-opus-5-5' : undefined),
    isCustomModel: (id) => id.startsWith('custom:'),
    toast: (floorId, text, level) => toasts.push({ floorId, text, level }),
    now: () => now,
  });
  coordinator.attachManager('f1', 'f1', manager);
  return {
    coordinator,
    workers,
    actions,
    toasts,
    get rechecks() {
      return rechecks;
    },
    setNow: (t: number) => void (now = t),
    setSettings: (s: LimitAutoContinueSettings) => void ((settings = s), coordinator.onSettingsChanged()),
    setFactory: (f: FactoryState) => void ((factory = f), coordinator.onLimitsUpdated()),
    observe: () => coordinator.observeManager('f1'),
    addWorker: (w: LimitManagedWorker) => workers.set(w.info.id, w),
  };
}
test('parseResetDelayMs and parseUsageLimitScreen handle Droid Core, Standard, wrapped lines and ignore tool output', () => {
  assert.equal(parseResetDelayMs('0h 50min'), 50 * 60_000);
  assert.equal(parseResetDelayMs('1d 2h 15m'), (26 * 60 + 15) * 60_000);
  assert.equal(parseResetDelayMs('no numbers'), undefined);
  const coreHit = parseUsageLimitScreen(LIMIT_SCREEN_CORE);
  assert.equal(coreHit?.kind, 'limit_hit');
  assert.equal(coreHit?.tier, 'core');
  assert.equal(coreHit?.resetDelayMs, 50 * 60_000);
  const wrapped = parseUsageLimitScreen(["●  You've reached your 5-hour", '   Droid Core usage limit (resets in', '   0h 50min).', '╭────╮', '│ >  │', '╰────╯', '[context: 5%] ? for help']);
  assert.equal(wrapped?.kind, 'limit_hit');
  assert.equal(wrapped?.tier, 'core');
  assert.equal(wrapped?.resetDelayMs, 50 * 60_000);
  const menuHit = parseUsageLimitScreen(['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core', '  2. Enable Extra Usage']);
  assert.equal(menuHit?.kind, 'standard_menu');
  assert.equal(menuHit?.tier, 'standard');
  const switched = parseUsageLimitScreen(['Switched to Droid Core (GLM-5.3-Flash). You can retry your message.', '╭────╮', '│ >  │', '╰────╯', '? for help']);
  assert.equal(switched?.kind, 'switched_core');
  assert.equal(switched?.coreModelName, 'GLM-5.3-Flash');
  // Must ignore tool output or stale text above a newer assistant reply.
  assert.equal(parseUsageLimitScreen(['   Execute cat test.log', "    ↳ You've reached your 5-hour Droid Core usage limit (resets in 0h 50min).", '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);
  assert.equal(parseUsageLimitScreen(["●  You've reached your 5-hour Droid Core usage limit (resets in 0h 50min).", '> continue', '⛬ Back online and working now.', '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);
});
test('canResumeTier guards against stale samples, unconfirmed wall-clock resets, and rounding lag', () => {
  const hitAt = BASE_NOW;
  const resetAt = BASE_NOW + 50 * 60_000;
  const exhausted = makeFactory({
    fetchedAt: hitAt + 1000,
    limits: {
      standard: makeFactory().limits.limits.standard,
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(resetAt).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  const snap = captureLimitSnapshot(exhausted, hitAt);
  // Stale sample before hitAt never resumes.
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: makeFactory({ fetchedAt: hitAt - 1000 }), hitAt, snapshot: snap, now: hitAt + 1000 }), false);
  // Still exhausted before resetAt.
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: exhausted, hitAt, snapshot: snap, now: hitAt + 5000 }), false);
  // Even after resetAt passes on local clock, wait until fetchedAt >= resetAt confirms reset.
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: exhausted, hitAt, snapshot: snap, now: resetAt + 5000 }), false);
  // Once a post-reset poll returns usedPercent < 100, resume!
  const restored = makeFactory({ fetchedAt: resetAt + 2000 });
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: restored, hitAt, snapshot: snap, now: resetAt + 2000 }), true);
  // Rounding lag case: API showed 99% at hitAt, Droid printed (resets in 50min). Do not loop before resetAt or drop.
  const lagged = makeFactory({
    fetchedAt: hitAt + 1000,
    limits: {
      standard: makeFactory().limits.limits.standard,
      core: {
        fiveHour: { usedPercent: 99, windowEnd: new Date(resetAt).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  const laggedSnap = captureLimitSnapshot(lagged, hitAt);
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: makeFactory({ ...lagged.limits, fetchedAt: hitAt + 20_000 }), hitAt, parsedResetAt: resetAt, snapshot: laggedSnap, now: hitAt + 20_000 }), false);
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: makeFactory({ fetchedAt: hitAt + 20_000 }), hitAt, parsedResetAt: resetAt, snapshot: laggedSnap, now: hitAt + 20_000 }), true);
});
test('LimitAutoContinuePreferences persists validated settings with 0600 permissions', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'droid-office-limit-prefs-'));
  try {
    const events: LimitAutoContinueSettings[] = [];
    const prefs = new LimitAutoContinuePreferences(dir, (s) => events.push({ on: s.on, droidCoreFallback: s.droidCoreFallback, resumeOn: s.resumeOn }));
    assert.deepEqual(prefs.settings, DEFAULT_LIMIT_AUTO_CONTINUE);
    assert.equal(normalizeLimitAutoContinueSettings({ on: 'yes', droidCoreFallback: 'allow', resumeOn: 'either' }), undefined);
    prefs.set({ on: true, droidCoreFallback: 'block', resumeOn: 'standard' }, 'Nik');
    assert.deepEqual(events, [{ on: true, droidCoreFallback: 'block', resumeOn: 'standard' }]);
    const file = path.join(dir, 'limit-auto-continue.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const reloaded = new LimitAutoContinuePreferences(dir, () => {});
    assert.deepEqual(reloaded.settings, { on: true, droidCoreFallback: 'block', resumeOn: 'standard' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('coordinator auto-continues native Droid Core worker when limit resets, and ignores custom/DroidProxy models', async () => {
  const h = createHarness();
  const coreWorker = makeWorker('pixel', { model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  const proxyWorker = makeWorker('proxy', { model: 'custom:droidproxy:gpt-6.1-sol', activeModel: 'custom:droidproxy:gpt-6.1-sol' });
  h.addWorker({ info: coreWorker, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.addWorker({ info: proxyWorker, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  // Both models exhausted right after hit
  const exhausted = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: makeFactory().limits.limits.standard,
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 50 * 60_000).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  h.setFactory(exhausted);
  h.coordinator.onTurnStart('f1', coreWorker, 'fix tests');
  h.coordinator.onTurnStart('f1', proxyWorker, 'fix tests');
  h.observe();
  assert.equal(coreWorker.limitPause?.tier, 'core');
  assert.equal(coreWorker.limitPause?.autoContinue, true);
  assert.equal(proxyWorker.limitPause, undefined);
  assert.equal(h.coordinator.hasPausedWorkers(), true);
  assert.deepEqual(h.actions, []);
  // Advance past 50min reset and deliver fresh limits
  const resetTime = BASE_NOW + 50 * 60_000 + 2000;
  h.setNow(resetTime);
  h.setFactory(makeFactory({ fetchedAt: resetTime }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['prompt:pixel:continue']);
  assert.equal(coreWorker.limitPause, undefined);
  h.coordinator.stop();
});
test('blocking Droid Core fallback interrupts downgraded run, holds for Standard reset, and restores Standard model before continue', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('bolt', { status: 'working', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['⛬ Working...'] });
  h.coordinator.onTurnStart('f1', w, 'implement feature');
  // Mid-run, Standard runs out and Droid drops activeModel down to glm-5.3-flash
  const stdExhausted = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 30 * 60_000).toISOString(), secondsRemaining: 1800 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: makeFactory().limits.limits.core,
    },
  });
  h.setFactory(stdExhausted);
  w.activeModel = 'glm-5.3-flash';
  h.observe();
  assert.deepEqual(h.actions, ['cancel:bolt']);
  assert.equal(w.limitPause?.reason, 'core_blocked');
  assert.equal(w.limitPause?.restoreModel, 'claude-opus-5-5');
  assert.ok(h.toasts.some((t) => /Blocked bolt from dropping down to Droid Core/i.test(t.text)));
  // Even though Core has plenty of quota, blocking policy refuses to resume on Core!
  h.setNow(BASE_NOW + 60_000);
  h.setFactory(makeFactory({ ...stdExhausted.limits, fetchedAt: BASE_NOW + 60_000 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:bolt']);
  // Once Standard resets, switches back to Claude Opus 5.5 and sends 'continue'
  const stdResetAt = BASE_NOW + 30 * 60_000 + 2000;
  h.setNow(stdResetAt);
  h.setFactory(makeFactory({ fetchedAt: stdResetAt }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:bolt', 'switch:bolt:claude-opus-5-5:', 'prompt:bolt:continue']);
  assert.equal(w.model, 'claude-opus-5-5');
  h.coordinator.stop();
});
test('intentional Droid Core worker is never blocked by droidCoreFallback: block', () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('core-worker', { status: 'working', model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['⛬ Working...'] });
  h.coordinator.onTurnStart('f1', w, 'run lint');
  h.observe();
  assert.deepEqual(h.actions, []);
  assert.equal(w.limitPause, undefined);
  h.coordinator.stop();
});
test('allow Droid Core fallback respects resumeOn: either vs standard vs core after Core limit hits', async () => {
  // 1. resumeOn: 'standard' waits for Standard even when Core resets first
  const hStd = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'standard' } });
  const w1 = makeWorker('sparky', { model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hStd.addWorker({ info: w1, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  hStd.coordinator.onTurnStart('f1', w1, 'build app');
  const bothOut = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 60 * 60_000).toISOString(), secondsRemaining: 3600 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 20 * 60_000).toISOString(), secondsRemaining: 1200 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  hStd.setFactory(bothOut);
  w1.activeModel = 'glm-5.3-flash';
  hStd.observe();
  assert.equal(w1.limitPause?.restoreModel, 'claude-opus-5-5');
  // Core comes back first at +20m: 'standard' mode waits!
  const coreFirst = BASE_NOW + 20 * 60_000 + 2000;
  hStd.setNow(coreFirst);
  hStd.setFactory(makeFactory({ ...bothOut.limits, fetchedAt: coreFirst, limits: { standard: bothOut.limits.limits.standard, core: makeFactory().limits.limits.core } }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(hStd.actions, []);
  // Standard comes back at +60m: switches back to Claude Opus 5.5 and sends continue!
  const stdBack = BASE_NOW + 60 * 60_000 + 2000;
  hStd.setNow(stdBack);
  hStd.setFactory(makeFactory({ fetchedAt: stdBack }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(hStd.actions, ['switch:sparky:claude-opus-5-5:', 'prompt:sparky:continue']);
  hStd.coordinator.stop();

  // 2. resumeOn: 'either' resumes immediately on Core if Core comes back first!
  const hEither = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w2 = makeWorker('echo', { model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hEither.addWorker({ info: w2, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  hEither.coordinator.onTurnStart('f1', w2, 'build app');
  hEither.setFactory(bothOut);
  w2.activeModel = 'glm-5.3-flash';
  hEither.observe();
  hEither.setNow(coreFirst);
  hEither.setFactory(makeFactory({ ...bothOut.limits, fetchedAt: coreFirst, limits: { standard: bothOut.limits.limits.standard, core: makeFactory().limits.limits.core } }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(hEither.actions, ['prompt:echo:continue']);
  hEither.coordinator.stop();
});
test('enabling auto-continue picks up a worker already resting at a limit screen', async () => {
  const h = createHarness({ settings: { on: false, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w = makeWorker('gizmo', { model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.observe();
  assert.equal(w.limitPause?.autoContinue, false);
  assert.deepEqual(h.actions, []);
  h.setSettings({ on: true, droidCoreFallback: 'allow', resumeOn: 'either' });
  h.setNow(BASE_NOW + 50 * 60_000 + 2000);
  h.setFactory(makeFactory({ fetchedAt: BASE_NOW + 50 * 60_000 + 2000 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['prompt:gizmo:continue']);
  h.coordinator.stop();
});
test('manual input clears limit pause and caps consecutive no-progress retries unless progress happened', async () => {
  const h = createHarness();
  const w = makeWorker('rivet', { model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.coordinator.onTurnStart('f1', w, 'start');
  h.observe();
  assert.ok(w.limitPause);
  // Manual input clears pause
  h.coordinator.onManualInput('f1', w);
  assert.equal(w.limitPause, undefined);
  // User starts a new turn which hits the limit, then simulate 3 zero-progress retries across 3 reset windows
  h.coordinator.onTurnStart('f1', w, 'manual retry');
  w.status = 'done';
  for (let i = 0; i < 3; i++) {
    const t = BASE_NOW + (i + 1) * 2 * 60 * 60_000;
    const reset = t + 50 * 60_000 + 2000;
    h.setNow(t);
    h.observe();
    h.setNow(reset);
    h.setFactory(makeFactory({ fetchedAt: reset }));
    await new Promise((r) => setTimeout(r, 10));
    w.status = 'done';
  }
  assert.equal(h.actions.filter((a) => a === 'prompt:rivet:continue').length, 3);
  // 4th attempt without progress stops auto-retrying
  const t4 = BASE_NOW + 8 * 60 * 60_000;
  const reset4 = t4 + 50 * 60_000 + 2000;
  h.setNow(t4);
  h.observe();
  h.setNow(reset4);
  h.setFactory(makeFactory({ fetchedAt: reset4 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.actions.filter((a) => a === 'prompt:rivet:continue').length, 3);
  // Real tool progress resets the retry budget
  h.coordinator.onTurnProgress('f1', w);
  const reset5 = reset4 + 50 * 60_000 + 2000;
  h.setNow(reset5);
  h.setFactory(makeFactory({ fetchedAt: reset5 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.actions.filter((a) => a === 'prompt:rivet:continue').length, 4);
  h.coordinator.stop();
});
test('standard_menu cancels under block policy and selects Switch to Droid Core under allow policy', async () => {
  const menu = {
    question: 'Your standard credit limits are exhausted. Choose how to continue:',
    choices: [
      { number: 1, label: 'Switch to Droid Core' },
      { number: 2, label: 'Enable Extra Usage' },
    ],
    pointer: 0,
    freeText: false,
  };
  const hBlock = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w1 = makeWorker('b1', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hBlock.addWorker({ info: w1, hasActiveTool: false, screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'], menu });
  hBlock.coordinator.onTurnStart('f1', w1, 'work');
  w1.status = 'needs_input';
  hBlock.observe();
  assert.deepEqual(hBlock.actions, ['write:b1:"\\u001b"']);
  assert.equal(w1.limitPause?.reason, 'core_blocked');
  hBlock.coordinator.stop();

  const hAllow = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w2 = makeWorker('a1', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hAllow.addWorker({ info: w2, hasActiveTool: false, screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'], menu });
  hAllow.coordinator.onTurnStart('f1', w2, 'work');
  w2.status = 'needs_input';
  hAllow.observe();
  assert.deepEqual(hAllow.actions, ['answer:a1:1']);
  hAllow.coordinator.stop();
});
test('switchModel failure aborts auto-continue instead of sending continue on blocked Droid Core', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'standard' }, switchError: 'picker failed' });
  const w = makeWorker('mote', { status: 'working', model: 'claude-opus-5-5', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['⛬ Thinking...'] });
  h.coordinator.onTurnStart('f1', w, 'task');
  h.observe();
  const reset = BASE_NOW + 60_000;
  h.setNow(reset);
  h.setFactory(makeFactory({ fetchedAt: reset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:mote', 'switch:mote:claude-opus-5-5:']);
  assert.ok(h.toasts.some((t) => /Could not switch mote back/i.test(t.text)));
  h.coordinator.stop();
});
test('resumeOn: core waits for Droid Core even if Standard resets first, and inspectTerminalRetry surfaces native usage limit', async () => {
  const { inspectTerminalRetry } = await import('../src/server/worker-status/terminal-retry.js');
  const retry = inspectTerminalRetry(LIMIT_SCREEN_CORE, 'done', false);
  assert.equal(retry?.retrying, false);
  assert.match(retry?.detail ?? '', /5-hour Droid Core usage limit/i);

  const h = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'core' } });
  const w = makeWorker('nova', { model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.coordinator.onTurnStart('f1', w, 'task');
  const bothOut = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 15 * 60_000).toISOString(), secondsRemaining: 900 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 50 * 60_000).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  h.setFactory(bothOut);
  w.activeModel = 'glm-5.3-flash';
  h.observe();
  // Standard resets at +15m: 'core' mode waits for Core!
  const stdFirst = BASE_NOW + 15 * 60_000 + 2000;
  h.setNow(stdFirst);
  h.setFactory(makeFactory({ ...bothOut.limits, fetchedAt: stdFirst, limits: { standard: makeFactory().limits.limits.standard, core: bothOut.limits.limits.core } }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, []);
  // Core resets at +50m: continues on Core without switching back to Standard
  const coreBack = BASE_NOW + 50 * 60_000 + 2000;
  h.setNow(coreBack);
  h.setFactory(makeFactory({ fetchedAt: coreBack }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['prompt:nova:continue']);
  h.coordinator.stop();
});
test('parseResetDelayMs handles hrs, mins, secs plurals and parseUsageLimitScreen guards menus and assistant prose', () => {
  assert.equal(parseResetDelayMs('2 hrs 15 mins 30 secs'), (2 * 3600 + 15 * 60 + 30) * 1000);
  assert.equal(parseResetDelayMs('1 hr 1 min 1 sec'), (3600 + 60 + 1) * 1000);

  // Live standard_menu dialogs with blank lines and footer are accepted.
  const menuBlankLine = parseUsageLimitScreen(['Your standard credit limits are exhausted. Choose how to continue:', '', '❯ 1. Switch to Droid Core', '  2. Enable Extra Usage']);
  assert.equal(menuBlankLine?.kind, 'standard_menu');
  assert.equal(menuBlankLine?.tier, 'standard');

  const menuWithFooter = parseUsageLimitScreen(['Your standard credit limits are exhausted. Choose how to continue:', '', '❯ 1. Switch to Droid Core', '  2. Enable Extra Usage', '', '↑↓ to navigate · Enter to confirm · Esc to cancel']);
  assert.equal(menuWithFooter?.kind, 'standard_menu');
  assert.equal(menuWithFooter?.tier, 'standard');

  // standard_menu text inside completed tool output or older transcript above newer reply/input box is rejected.
  assert.equal(
    parseUsageLimitScreen([
      '   Execute cat menu.txt',
      '    ↳ Your standard credit limits are exhausted. Choose how to continue:',
      '      ❯ 1. Switch to Droid Core',
      '      2. Enable Extra Usage',
      '╭────╮',
      '│ >  │',
      '╰────╯',
      '? for help',
    ]),
    undefined,
  );
  assert.equal(parseUsageLimitScreen(['   Execute cat menu.txt', '    ↳ Output:', '      Your standard credit limits are exhausted. Choose how to continue:', '      ❯ 1. Switch to Droid Core']), undefined);
  assert.equal(
    parseUsageLimitScreen([
      'Your standard credit limits are exhausted. Choose how to continue:',
      '❯ 1. Switch to Droid Core',
      '  2. Enable Extra Usage',
      '> continue',
      '⛬ Back online and working now.',
      '╭────╮',
      '│ >  │',
      '╰────╯',
      '? for help',
    ]),
    undefined,
  );
  assert.equal(parseUsageLimitScreen(['⛬ The prompt said:', '', 'Your standard credit limits are exhausted. Choose how to continue:', '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);

  // Assistant prose mentioning 402 + usage/quota/subscription or usage_limit_reached (even across blank/wrapped lines) is rejected.
  assert.equal(parseUsageLimitScreen(['⛬ I checked the logs and saw this response:', '', '402 usage quota exceeded for the account.', '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);
  assert.equal(parseUsageLimitScreen(['⛬ The server previously returned usage_limit_reached and 402', 'subscription quota exhausted before we retried.', '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);

  // Droid error-prefixed lines and standalone Droid limit lines still match.
  assert.equal(parseUsageLimitScreen(['● 402 Usage quota exceeded', '╭────╮', '│ >  │', '╰────╯', '? for help'])?.kind, 'limit_hit');
  assert.equal(parseUsageLimitScreen(['Error: usage_limit_reached', '╭────╮', '│ >  │', '╰────╯', '? for help'])?.kind, 'limit_hit');
  assert.equal(parseUsageLimitScreen(['402 Subscription quota reached', '╭────╮', '│ >  │', '╰────╯', '? for help'])?.kind, 'limit_hit');
  assert.equal(parseUsageLimitScreen(['Usage is exhausted for the model request.', '╭────╮', '│ >  │', '╰────╯', '? for help'])?.kind, 'limit_hit');
});
test('canResume() === false and onWorkerHalted clear limitPause and do not auto-resume exited workers', async () => {
  let resumable = true;
  const h = createHarness({ canResume: () => resumable });
  const w1 = makeWorker('halted-can-resume', { model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  const w2 = makeWorker('halted-explicit', { model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w1, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.addWorker({ info: w2, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  const exhausted = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: makeFactory().limits.limits.standard,
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 50 * 60_000).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  h.setFactory(exhausted);
  h.coordinator.onTurnStart('f1', w1);
  h.coordinator.onTurnStart('f1', w2);
  h.observe();
  assert.ok(w1.limitPause);
  assert.ok(w2.limitPause);

  // Worker 2 is explicitly halted; worker 1 loses resume eligibility (e.g. Orchestrator turned off) and both exit.
  w1.status = 'exited';
  w2.status = 'exited';
  h.coordinator.onWorkerHalted('f1', w2.id);
  assert.equal(w2.limitPause, undefined);

  resumable = false;
  h.observe();
  assert.equal(w1.limitPause, undefined);

  // When quota returns, neither exited worker is auto-resumed.
  const reset = BASE_NOW + 50 * 60_000 + 2000;
  h.setNow(reset);
  h.setFactory(makeFactory({ fetchedAt: reset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, []);
  h.coordinator.stop();
});
test('switchModel failure backs off for 30s across observe ticks and increments retry count', async () => {
  let failSwitch = true;
  const h = createHarness({
    settings: { on: true, droidCoreFallback: 'block', resumeOn: 'standard' },
    switchError: () => (failSwitch ? 'picker failed' : undefined),
  });
  const w = makeWorker('backoff', { status: 'working', model: 'claude-opus-5-5', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['⛬ Thinking...'] });
  h.coordinator.onTurnStart('f1', w);
  h.observe();

  const reset = BASE_NOW + 60_000;
  h.setNow(reset);
  h.setFactory(makeFactory({ fetchedAt: reset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:backoff', 'switch:backoff:claude-opus-5-5:']);

  // Repeated observe() ticks within 30s backoff must not re-drive switchModel.
  for (const offset of [1000, 10_000, 29_000]) {
    h.setNow(reset + offset);
    h.observe();
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepEqual(h.actions, ['cancel:backoff', 'switch:backoff:claude-opus-5-5:']);

  // After 30s backoff elapses, next observe() retries switchModel; 2nd failure sets another 30s backoff.
  h.setNow(reset + 30_000);
  h.observe();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:backoff', 'switch:backoff:claude-opus-5-5:', 'switch:backoff:claude-opus-5-5:']);

  h.setNow(reset + 59_000);
  h.observe();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:backoff', 'switch:backoff:claude-opus-5-5:', 'switch:backoff:claude-opus-5-5:']);

  // Once switchModel recovers after the second 30s backoff, it switches and sends continue.
  failSwitch = false;
  h.setNow(reset + 60_000);
  h.observe();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:backoff', 'switch:backoff:claude-opus-5-5:', 'switch:backoff:claude-opus-5-5:', 'switch:backoff:claude-opus-5-5:', 'prompt:backoff:continue']);
  h.coordinator.stop();
});
test('disabling settings.on while switchModel is awaiting aborts without sending continue and resets resuming', async () => {
  let resolveSwitch!: (res: { applied: 'now' }) => void;
  let switchCalls = 0;
  const h = createHarness({
    settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' },
    onSwitchModel: async (id, model) => {
      switchCalls++;
      if (switchCalls === 1) {
        return new Promise<{ applied: 'now' }>((resolve) => {
          resolveSwitch = resolve;
        });
      }
      const w = h.workers.get(id);
      if (w) void ((w.info.model = model.id), (w.info.activeModel = model.id));
      return { applied: 'now' };
    },
  });
  const w = makeWorker('gate', { status: 'working', model: 'claude-opus-5-5', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['⛬ Working...'] });
  h.coordinator.onTurnStart('f1', w);
  h.observe();

  const reset = BASE_NOW + 60_000;
  h.setNow(reset);
  h.setFactory(makeFactory({ fetchedAt: reset }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(switchCalls, 1);

  // Disable auto-continue while switchModel is still awaiting.
  h.setSettings({ on: false, droidCoreFallback: 'block', resumeOn: 'either' });
  resolveSwitch({ applied: 'now' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:gate', 'switch:gate:claude-opus-5-5:']);
  assert.equal(w.limitPause?.autoContinue, false);

  // Re-enabling auto-continue works immediately because paused.resuming was reset to false.
  h.setSettings({ on: true, droidCoreFallback: 'block', resumeOn: 'either' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:gate', 'switch:gate:claude-opus-5-5:', 'switch:gate:claude-opus-5-5:', 'prompt:gate:continue']);
  assert.equal(w.limitPause, undefined);
  h.coordinator.stop();
});
test('live screenModelId overrides stale info.activeModel for mid-run Core block and restore switch', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('screen-ovr', { status: 'working', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  const snap: LimitManagedWorker = {
    info: w,
    hasActiveTool: false,
    screenRows: ['⛬ Working...', 'ready  GLM-5.3-Flash', '╭────╮', '│ >  │', '╰────╯', '[context: 10%] ? for help'],
  };
  h.addWorker(snap);
  h.coordinator.onTurnStart('f1', w);
  const stdExhausted = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 30 * 60_000).toISOString(), secondsRemaining: 1800 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: makeFactory().limits.limits.core,
    },
  });
  h.setFactory(stdExhausted);

  // Even though w.activeModel is stale 'claude-opus-5-5', live screen shows GLM-5.3-Flash -> blocked!
  h.observe();
  assert.deepEqual(h.actions, ['cancel:screen-ovr']);
  assert.equal(w.limitPause?.reason, 'core_blocked');
  assert.equal(w.limitPause?.restoreModel, 'claude-opus-5-5');

  // Even with stale w.activeModel === 'claude-opus-5-5', live screenModelId still forces switch back before continue.
  const stdReset = BASE_NOW + 30 * 60_000 + 2000;
  h.setNow(stdReset);
  h.setFactory(makeFactory({ fetchedAt: stdReset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:screen-ovr', 'switch:screen-ovr:claude-opus-5-5:', 'prompt:screen-ovr:continue']);
  h.coordinator.stop();
});
test('standard_menu Switch to Droid Core without Factory API key completes answerMenu and resumes on Core', async () => {
  const menu = {
    question: 'Your standard credit limits are exhausted. Choose how to continue:',
    choices: [
      { number: 1, label: 'Switch to Droid Core' },
      { number: 2, label: 'Enable Extra Usage' },
    ],
    pointer: 0,
    freeText: false,
  };
  let workerRef!: WorkerInfo;
  const h = createHarness({
    factory: makeFactory({}, false),
    onAnswerMenu: () => {
      workerRef.status = 'done';
      workerRef.activeModel = 'glm-5.3-flash';
    },
  });
  workerRef = makeWorker('nokey', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  h.addWorker({
    info: workerRef,
    hasActiveTool: false,
    screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'],
    menu,
  });
  h.coordinator.onTurnStart('f1', workerRef);
  workerRef.status = 'needs_input';
  h.observe();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['answer:nokey:1', 'prompt:nokey:continue']);
  assert.equal(workerRef.limitPause, undefined);
  h.coordinator.stop();
});
test('standard_menu when both tiers are exhausted dismisses with Escape and switches to Core if Core resets first', async () => {
  const menu = {
    question: 'Your standard credit limits are exhausted. Choose how to continue:',
    choices: [
      { number: 1, label: 'Switch to Droid Core' },
      { number: 2, label: 'Enable Extra Usage' },
    ],
    pointer: 0,
    freeText: false,
  };
  const bothOut = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 60 * 60_000).toISOString(), secondsRemaining: 3600 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 20 * 60_000).toISOString(), secondsRemaining: 1200 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' }, factory: bothOut });
  const w = makeWorker('both-menu', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  h.addWorker({
    info: w,
    hasActiveTool: false,
    screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'],
    menu,
  });
  h.coordinator.onTurnStart('f1', w);
  w.status = 'needs_input';
  h.observe();
  assert.deepEqual(h.actions, ['write:both-menu:"\\u001b"']);
  assert.equal(w.limitPause?.reason, 'limit_hit');

  // After Escape dismisses the menu, worker settles at done; when Core resets first, switch to Core before continue.
  w.status = 'done';
  const coreFirst = BASE_NOW + 20 * 60_000 + 2000;
  h.setNow(coreFirst);
  h.setFactory(makeFactory({ ...bothOut.limits, fetchedAt: coreFirst, limits: { standard: bothOut.limits.limits.standard, core: makeFactory().limits.limits.core } }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['write:both-menu:"\\u001b"', 'switch:both-menu:glm-5.3-flash:', 'prompt:both-menu:continue']);
  assert.equal(w.activeModel, 'glm-5.3-flash');
  assert.equal(w.model, 'claude-opus-5-5');
  h.coordinator.stop();
});
test('resumeOn: core with droidCoreFallback: block still recovers core_blocked worker on Standard when Standard resets', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'core' } });
  const w = makeWorker('block-core-pref', { status: 'working', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['⛬ Working...'] });
  h.coordinator.onTurnStart('f1', w);
  const stdExhausted = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 30 * 60_000).toISOString(), secondsRemaining: 1800 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: makeFactory().limits.limits.core,
    },
  });
  h.setFactory(stdExhausted);
  w.activeModel = 'glm-5.3-flash';
  h.observe();
  assert.deepEqual(h.actions, ['cancel:block-core-pref']);
  assert.equal(w.limitPause?.reason, 'core_blocked');

  // Core has quota, but blocked worker waits for Standard.
  h.setNow(BASE_NOW + 60_000);
  h.setFactory(makeFactory({ ...stdExhausted.limits, fetchedAt: BASE_NOW + 60_000 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:block-core-pref']);

  // Standard resets: switches back to Claude Opus 5.5 and sends continue despite resumeOn: 'core'.
  const stdReset = BASE_NOW + 30 * 60_000 + 2000;
  h.setNow(stdReset);
  h.setFactory(makeFactory({ fetchedAt: stdReset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:block-core-pref', 'switch:block-core-pref:claude-opus-5-5:', 'prompt:block-core-pref:continue']);
  h.coordinator.stop();
});
test('unhandled standard_menu (missing menu or no Core option) pauses, toasts, and rechecks only once per turn', () => {
  // Missing menu object
  const hMissing = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w1 = makeWorker('missing-menu', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hMissing.addWorker({
    info: w1,
    hasActiveTool: false,
    screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'],
  });
  hMissing.coordinator.onTurnStart('f1', w1);
  w1.status = 'needs_input';
  hMissing.observe();
  hMissing.observe();
  hMissing.observe();
  assert.equal(hMissing.rechecks, 1);
  assert.equal(hMissing.toasts.length, 1);
  assert.deepEqual(hMissing.actions, []);
  assert.equal(w1.limitPause?.reason, 'limit_hit');
  hMissing.coordinator.stop();

  // Menu present without a Switch to Droid Core option
  const hNoCore = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w2 = makeWorker('nocore-menu', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hNoCore.addWorker({
    info: w2,
    hasActiveTool: false,
    screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Enable Extra Usage'],
    menu: {
      question: 'Your standard credit limits are exhausted. Choose how to continue:',
      choices: [{ number: 1, label: 'Enable Extra Usage' }],
      pointer: 0,
      freeText: false,
    },
  });
  hNoCore.coordinator.onTurnStart('f1', w2);
  w2.status = 'needs_input';
  hNoCore.observe();
  hNoCore.observe();
  hNoCore.observe();
  assert.equal(hNoCore.rechecks, 1);
  assert.equal(hNoCore.toasts.length, 1);
  assert.deepEqual(hNoCore.actions, ['write:nocore-menu:"\\u001b"']);
  assert.equal(w2.limitPause?.reason, 'limit_hit');
  hNoCore.coordinator.stop();
});
test('manual model switch (onManualModelSwitch) is preserved across observe ticks even before info.model updates', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('manual-sw', { status: 'working', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  const snap: LimitManagedWorker = {
    info: w,
    hasActiveTool: false,
    screenRows: ['⛬ Working...', 'ready  Claude Opus 5.5', '╭────╮', '│ >  │', '╰────╯', '[context: 10%] ? for help'],
  };
  h.addWorker(snap);
  h.coordinator.onTurnStart('f1', w);
  h.observe();

  // User manually switches to Droid Core; info.model still holds the old 'claude-opus-5-5' for several ticks.
  h.coordinator.onManualModelSwitch('f1', w, 'glm-5.3-flash', 'high');
  w.activeModel = 'glm-5.3-flash';
  snap.screenRows = ['⛬ Working...', 'ready  GLM-5.3-Flash', '╭────╮', '│ >  │', '╰────╯', '[context: 10%] ? for help'];
  h.observe();
  h.observe();
  assert.deepEqual(h.actions, []);
  assert.equal(w.limitPause, undefined);

  // If the manual Core run hits a Core limit (under allow policy), it resumes on Core without restoring the old Standard model.
  h.setSettings({ on: true, droidCoreFallback: 'allow', resumeOn: 'either' });
  const coreOut = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: makeFactory().limits.limits.standard,
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 50 * 60_000).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  h.setFactory(coreOut);
  w.status = 'done';
  snap.screenRows = LIMIT_SCREEN_CORE;
  h.observe();
  assert.equal(w.limitPause?.tier, 'core');
  assert.equal(w.limitPause?.restoreModel, undefined);

  const coreReset = BASE_NOW + 50 * 60_000 + 2000;
  h.setNow(coreReset);
  h.setFactory(makeFactory({ fetchedAt: coreReset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['prompt:manual-sw:continue']);
  h.coordinator.stop();
});
test('canResumeTier recognizes switching overagePreference to extraUsage with an existing positive balance', () => {
  const hitAt = BASE_NOW;
  const resetAt = BASE_NOW + 60 * 60_000;
  const laggedBefore = makeFactory({
    fetchedAt: hitAt + 1000,
    overagePreference: 'droidCore',
    extraUsageAllowed: true,
    extraUsageBalanceCents: 500,
    limits: {
      standard: {
        fiveHour: { usedPercent: 99, windowEnd: new Date(resetAt).toISOString(), secondsRemaining: 3600 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: makeFactory().limits.limits.core,
    },
  });
  const snap = captureLimitSnapshot(laggedBefore, hitAt);
  const switchedToExtra = makeFactory({
    ...laggedBefore.limits,
    fetchedAt: hitAt + 5000,
    overagePreference: 'extraUsage',
  });
  assert.equal(canResumeTier({ tier: 'standard', modelId: 'claude-opus-5-5', factory: switchedToExtra, hitAt, parsedResetAt: resetAt, snapshot: snap, now: hitAt + 5000 }), true);
});
test('intentional Droid Core worker still auto-continues after Core limit reset under droidCoreFallback: block', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('core-own', { model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.coordinator.onTurnStart('f1', w);
  const coreOut = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: makeFactory().limits.limits.standard,
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 50 * 60_000).toISOString(), secondsRemaining: 3000 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  h.setFactory(coreOut);
  h.observe();
  assert.equal(w.limitPause?.tier, 'core');
  assert.equal(w.limitPause?.restoreModel, undefined);

  const coreReset = BASE_NOW + 50 * 60_000 + 2000;
  h.setNow(coreReset);
  h.setFactory(makeFactory({ fetchedAt: coreReset }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['prompt:core-own:continue']);
  assert.equal(w.limitPause, undefined);
  h.coordinator.stop();
});
test('automatic Core fallback preserves original Standard model for subsequent resumeOn: standard recovery', async () => {
  const bothOut = makeFactory({
    fetchedAt: BASE_NOW + 1000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 60 * 60_000).toISOString(), secondsRemaining: 3600 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 20 * 60_000).toISOString(), secondsRemaining: 1200 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' }, factory: bothOut });
  const w = makeWorker('fallback-std', { model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5', effort: 'high' });
  const snap: LimitManagedWorker = {
    info: w,
    hasActiveTool: false,
    screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'],
    menu: {
      question: 'Your standard credit limits are exhausted. Choose how to continue:',
      choices: [{ number: 1, label: 'Switch to Droid Core' }],
      pointer: 0,
      freeText: false,
    },
  };
  h.addWorker(snap);
  h.coordinator.onTurnStart('f1', w);
  w.status = 'needs_input';
  h.observe();

  // Core resets first -> switches to glm-5.3-flash without overwriting w.model.
  w.status = 'done';
  const coreFirst = BASE_NOW + 20 * 60_000 + 2000;
  h.setNow(coreFirst);
  h.setFactory(makeFactory({ ...bothOut.limits, fetchedAt: coreFirst, limits: { standard: bothOut.limits.limits.standard, core: makeFactory().limits.limits.core } }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.model, 'claude-opus-5-5');
  assert.equal(w.activeModel, 'glm-5.3-flash');

  // Later Core hits a limit while resumeOn is switched to 'standard'.
  h.setSettings({ on: true, droidCoreFallback: 'allow', resumeOn: 'standard' });
  const bothOutAgain = makeFactory({
    fetchedAt: coreFirst + 10_000,
    limits: {
      standard: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(BASE_NOW + 60 * 60_000).toISOString(), secondsRemaining: 2400 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 10, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
      core: {
        fiveHour: { usedPercent: 100, windowEnd: new Date(coreFirst + 40 * 60_000).toISOString(), secondsRemaining: 2400 },
        weekly: { usedPercent: 10, windowEnd: '2026-12-22T00:00:00Z', secondsRemaining: 360000 },
        monthly: { usedPercent: 5, windowEnd: '2027-01-01T00:00:00Z', secondsRemaining: 1200000 },
      },
    },
  });
  h.setNow(coreFirst + 10_000);
  h.setFactory(bothOutAgain);
  w.status = 'done';
  snap.screenRows = LIMIT_SCREEN_CORE;
  delete snap.menu;
  h.observe();
  assert.equal(w.limitPause?.restoreModel, 'claude-opus-5-5');

  // Standard resets -> restores Claude Opus 5.5 with original effort 'high' and sends continue!
  const stdBack = BASE_NOW + 60 * 60_000 + 2000;
  h.setNow(stdBack);
  h.setFactory(makeFactory({ fetchedAt: stdBack }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions.slice(-2), ['switch:fallback-std:claude-opus-5-5:high', 'prompt:fallback-std:continue']);
  h.coordinator.stop();
});
test('failed resume backs off 30s and caps retries after repeated errors', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' }, factory: makeFactory({}, false) });
  const w = makeWorker('exited-err', { status: 'exited', model: 'glm-5.3-flash', activeModel: 'glm-5.3-flash' });
  let resumeCalls = 0;
  let coordinator!: LimitAutoContinueCoordinator;
  const manager: LimitWorkerManager = {
    listSnapshots: () => [{ info: w, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE }],
    cancelTurn: () => true,
    prompt: () => undefined,
    resume: () => {
      resumeCalls++;
      return 'missing worktree';
    },
    switchModel: async () => ({ applied: 'now' }),
    write: () => true,
    answerMenu: async () => undefined,
    setLimitPause: (id, pause, activity) => {
      if (id !== w.id) return;
      w.limitPause = pause;
      if (activity !== undefined) w.activity = activity;
    },
  };
  let now = BASE_NOW;
  const toasts: string[] = [];
  coordinator = new LimitAutoContinueCoordinator({
    settings: () => ({ on: true, droidCoreFallback: 'allow', resumeOn: 'either' }),
    factory: () => makeFactory({}, false),
    recheckLimits: async () => {},
    defaultModel: () => 'claude-opus-5-5',
    modelName: async (id) => id,
    modelIdByName: () => undefined,
    isCustomModel: () => false,
    toast: (_f, text) => toasts.push(text),
    now: () => now,
  });
  // Observe while 'done' so pause enters, then worker exits before reset.
  w.status = 'done';
  coordinator.attachManager('f1', 'f1', manager);
  w.status = 'exited';

  const reset = BASE_NOW + 50 * 60_000 + 2000;
  now = reset;
  coordinator.observeManager('f1');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(resumeCalls, 1);

  // Within 30s backoff, repeated observe ticks do not retry.
  now = reset + 5_000;
  coordinator.observeManager('f1');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(resumeCalls, 1);

  // After 30s backoff, retries 2nd and 3rd times, then caps at MAX_NO_PROGRESS_RETRIES (3).
  for (let i = 1; i <= 4; i++) {
    now = reset + i * 35_000;
    coordinator.observeManager('f1');
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(resumeCalls, 3);
  assert.equal(toasts.filter((t) => /Could not auto-continue/.test(t)).length, 3);
  coordinator.stop();
  h.coordinator.stop();
});
test('deliberate Raw TTY /model switch to Core at rest is not treated as a mid-turn fallback', () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('tty-sw', { status: 'idle', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  const snap: LimitManagedWorker = {
    info: w,
    hasActiveTool: false,
    screenRows: ['ready  Claude Opus 5.5', '╭────╮', '│ >  │', '╰────╯', '? for help'],
  };
  h.addWorker(snap);
  h.observe();

  // User types /model in Raw TTY while idle and switches activeModel/screen to GLM-5.3-Flash.
  h.coordinator.onManualInput('f1', w);
  w.activeModel = 'glm-5.3-flash';
  snap.screenRows = ['ready  GLM-5.3-Flash', '╭────╮', '│ >  │', '╰────╯', '? for help'];
  h.observe();
  assert.deepEqual(h.actions, []);
  assert.equal(w.limitPause, undefined);
  h.coordinator.stop();
});
test('Core downgrade observed during a tool approval prompt enforces block once the prompt resolves', () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' } });
  const w = makeWorker('tool-ask', { status: 'working', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  h.addWorker({ info: w, hasActiveTool: false, screenRows: ['Allow Execute?'] });
  h.coordinator.onTurnStart('f1', w);

  // Downgrade occurs while worker is waiting on tool approval (needs_input, not standard_menu).
  w.status = 'needs_input';
  w.activeModel = 'glm-5.3-flash';
  h.observe();
  assert.deepEqual(h.actions, []);
  assert.equal(w.limitPause, undefined);

  // Owner approves tool; worker resumes running on Core -> block now cancels and pauses.
  h.coordinator.onManualInput('f1', w);
  w.status = 'working';
  h.observe();
  assert.deepEqual(h.actions, ['cancel:tool-ask']);
  assert.equal(w.limitPause?.reason, 'core_blocked');
  h.coordinator.stop();
});
test('blocked-fallback pause retains reported Standard reset countdown and recovers without Factory key', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'either' }, factory: makeFactory({}, false) });
  const w = makeWorker('blk-cnt', { status: 'working', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  const snap: LimitManagedWorker = {
    info: w,
    hasActiveTool: false,
    screenRows: ['Switched to Droid Core (GLM-5.3-Flash). You can retry your message.', "●  You've reached your 5-hour Standard usage limit (resets in 1h 0min)."],
  };
  h.addWorker(snap);
  h.coordinator.onTurnStart('f1', w);
  w.activeModel = 'glm-5.3-flash';
  h.observe();
  assert.equal(w.limitPause?.reason, 'core_blocked');
  assert.equal(w.limitPause?.resetsAt, BASE_NOW + 60 * 60_000);

  // After countdown elapses without a Factory key, worker restores Standard and continues.
  h.setNow(BASE_NOW + 60 * 60_000 + 2000);
  h.observe();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['cancel:blk-cnt', 'switch:blk-cnt:claude-opus-5-5:', 'prompt:blk-cnt:continue']);
  h.coordinator.stop();
});
test('rehydrated paused terminal preserves original reset deadline across server restart', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' }, factory: makeFactory({}, false) });
  const originalHitAt = BASE_NOW - 40 * 60_000;
  const originalResetAt = BASE_NOW + 10 * 60_000;
  const w = makeWorker('rehydrated', {
    status: 'done',
    model: 'glm-5.3-flash',
    activeModel: 'glm-5.3-flash',
    limitPause: { tier: 'core', reason: 'limit_hit', resetsAt: originalResetAt, autoContinue: true },
  });
  h.addWorker({
    info: w,
    hasActiveTool: false,
    screenRows: LIMIT_SCREEN_CORE,
    limitPauseHitAt: originalHitAt,
  });
  h.observe();

  // Must keep originalResetAt (10m left) rather than re-parsing 50m from BASE_NOW.
  assert.equal(w.limitPause?.resetsAt, originalResetAt);
  h.setNow(originalResetAt + 2000);
  h.observe();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(h.actions, ['prompt:rehydrated:continue']);
  h.coordinator.stop();
});
test('parseUsageLimitScreen excludes assistant prose quoting limit messages in separate paragraphs', () => {
  assert.equal(parseUsageLimitScreen(['⛬ Here is the error message Droid shows:', '', "You've reached your 5-hour Standard usage limit (resets in 2h).", '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);
  assert.equal(parseUsageLimitScreen(['⛬ Working on the build.', '', 'Switched to Droid Core (GLM-5.3-Flash). You can retry your message.', '╭────╮', '│ >  │', '╰────╯', '? for help']), undefined);
});
test('Standard worker manually switched to custom model in Raw TTY ignores custom quota errors', () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w = makeWorker('custom-sw', { status: 'idle', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  const snap: LimitManagedWorker = {
    info: w,
    hasActiveTool: false,
    screenRows: ['ready  Claude Opus 5.5', '╭────╮', '│ >  │', '╰────╯', '? for help'],
  };
  h.addWorker(snap);
  h.observe();

  // User switches to a custom model via Raw TTY /model, then hits a generic custom-provider quota error.
  h.coordinator.onManualInput('f1', w);
  w.activeModel = 'custom:droidproxy:gpt-6.1-sol';
  w.status = 'done';
  snap.screenRows = ['Error: Usage is exhausted for the model request.', '╭────╮', '│ >  │', '╰────╯', '? for help'];
  h.observe();
  assert.deepEqual(h.actions, []);
  assert.equal(w.limitPause, undefined);
  h.coordinator.stop();
});
