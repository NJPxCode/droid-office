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
import type { WorkerInfo } from '../src/shared/protocol.js';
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
function createHarness(opts: { settings?: LimitAutoContinueSettings; factory?: FactoryState; switchError?: string } = {}) {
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
      if (opts.switchError) return { error: opts.switchError };
      const w = workers.get(id);
      if (w) void ((w.info.model = model.id), (w.info.activeModel = model.id), (w.info.effort = effort), (w.info.activeEffort = effort));
      return { applied: 'now' };
    },
    write: (id, data) => {
      actions.push(`write:${id}:${JSON.stringify(data)}`);
      return true;
    },
    answerMenu: async (id, _menu, choice) => {
      actions.push(`answer:${id}:${choice}`);
      return undefined;
    },
    setLimitPause: (id, pause: WorkerLimitPause | undefined, activity?: string) => {
      const w = workers.get(id);
      if (!w) return;
      w.info.limitPause = pause;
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
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: makeFactory({ fetchedAt: hitAt - 1000 }), hitAt, snapshot: snap, now: hitAt + 1000 }).ready, false);
  // Still exhausted before resetAt.
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: exhausted, hitAt, snapshot: snap, now: hitAt + 5000 }).ready, false);
  // Even after resetAt passes on local clock, wait until fetchedAt >= resetAt confirms reset.
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: exhausted, hitAt, snapshot: snap, now: resetAt + 5000 }).ready, false);
  // Once a post-reset poll returns usedPercent < 100, resume!
  const restored = makeFactory({ fetchedAt: resetAt + 2000 });
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: restored, hitAt, snapshot: snap, now: resetAt + 2000 }).ready, true);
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
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: makeFactory({ ...lagged.limits, fetchedAt: hitAt + 20_000 }), hitAt, parsedResetAt: resetAt, snapshot: laggedSnap, now: hitAt + 20_000 }).ready, false);
  assert.equal(canResumeTier({ tier: 'core', modelId: 'glm-5.3-flash', factory: makeFactory({ fetchedAt: hitAt + 20_000 }), hitAt, parsedResetAt: resetAt, snapshot: laggedSnap, now: hitAt + 20_000 }).ready, true);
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
  h.addWorker({ info: coreWorker, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
  h.addWorker({ info: proxyWorker, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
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
  h.addWorker({ info: w, running: true, hasActiveTool: false, screenRows: ['⛬ Working...'] });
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
  h.addWorker({ info: w, running: true, hasActiveTool: false, screenRows: ['⛬ Working...'] });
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
  hStd.addWorker({ info: w1, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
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
  hEither.addWorker({ info: w2, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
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
  h.addWorker({ info: w, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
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
  h.addWorker({ info: w, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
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
  hBlock.addWorker({ info: w1, running: true, hasActiveTool: false, screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'], menu });
  hBlock.coordinator.onTurnStart('f1', w1, 'work');
  w1.status = 'needs_input';
  hBlock.observe();
  assert.deepEqual(hBlock.actions, ['write:b1:"\\u001b"']);
  assert.equal(w1.limitPause?.reason, 'core_blocked');
  hBlock.coordinator.stop();

  const hAllow = createHarness({ settings: { on: true, droidCoreFallback: 'allow', resumeOn: 'either' } });
  const w2 = makeWorker('a1', { status: 'needs_input', model: 'claude-opus-5-5', activeModel: 'claude-opus-5-5' });
  hAllow.addWorker({ info: w2, running: true, hasActiveTool: false, screenRows: ['Your standard credit limits are exhausted. Choose how to continue:', '❯ 1. Switch to Droid Core'], menu });
  hAllow.coordinator.onTurnStart('f1', w2, 'work');
  w2.status = 'needs_input';
  hAllow.observe();
  assert.deepEqual(hAllow.actions, ['answer:a1:1']);
  hAllow.coordinator.stop();
});
test('switchModel failure aborts auto-continue instead of sending continue on blocked Droid Core', async () => {
  const h = createHarness({ settings: { on: true, droidCoreFallback: 'block', resumeOn: 'standard' }, switchError: 'picker failed' });
  const w = makeWorker('mote', { status: 'working', model: 'claude-opus-5-5', activeModel: 'glm-5.3-flash' });
  h.addWorker({ info: w, running: true, hasActiveTool: false, screenRows: ['⛬ Thinking...'] });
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
  h.addWorker({ info: w, running: true, hasActiveTool: false, screenRows: LIMIT_SCREEN_CORE });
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
