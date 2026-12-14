import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ClientMsg } from '../../shared/protocol.js';
import {
  cannotRun,
  emptySubscriptionsState,
  isSubscriptionModel,
  isSubscriptionProvider,
  modelAvailability,
  modelUsage,
  providerName,
  type ModelAvailability,
  type ModelUsage,
  type ProxyState,
  type SubscriptionProvider,
  type SubscriptionProviderKey,
  type SubscriptionsState,
  type UsagePace,
} from '../../shared/subscriptions.js';
import { ControlError, controlClient, type RawProvider, type RawStatus, type RawUsage } from './control.js';
import { fallbackName, hireRefusal, mapAvailability, mapProviders, modelNames, modelProviders, providersFromUsage, stripPrefix } from './map.js';
import { UsagePaceTracker } from './pace.js';
import type { GhRunner } from '../github-releases.js';
import { APP_NAME, DROIDPROXY_BUNDLE_ID, InstallError, installProxy, latestRelease, readBundle, runCommand, type AppDirs, type Runner } from './proxy-install.js';
export type SubscriptionsMsg = Extract<
  ClientMsg,
  { t: 'subscriptions.proxy' | 'subscriptions.connect' | 'subscriptions.connectCancel' | 'subscriptions.disconnect' | 'subscriptions.provider' | 'subscriptions.models' | 'subscriptions.refresh' }
>;
export type SubscriptionsTimers = { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void; setInterval?(fn: () => void, ms: number): unknown; clearInterval?(handle: unknown): void };
export type SubscriptionsOptions = {
  dataDir: string;
  broadcast(state: SubscriptionsState): void;
  toast(text: string, level?: 'info' | 'warn' | 'error'): void;
  modelsChanged(): void;
  busyModels?(): string[];
  fetchImpl?: typeof fetch;
  gh?: GhRunner;
  home?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  run?: Runner;
  appDirs?: AppDirs;
  tmp?: string;
  now?: () => number;
  timers?: SubscriptionsTimers;
};
export type Subscriptions = {
  state(): SubscriptionsState;
  message(who: string, msg: SubscriptionsMsg): void;
  availability(model: string | undefined): ModelAvailability | undefined;
  usage(model: string | undefined, at: number): ModelUsage | undefined;
  gate(model: string | undefined): string | undefined;
  recheck(minAgeMs?: number): Promise<void>;
  busy(): boolean;
  stop(): void;
};
const POLL_RUNNING_MS = 60_000;
const RECHECK_MIN_MS = 15_000;
const POLL_USAGE_MS = 5 * 60_000;
const POLL_FAST_MS = 2000;
const POLL_DOWN_MS = 30_000;
const RELEASE_EVERY_MS = 6 * 60 * 60_000;
const STALE_MS = 5 * 60_000;
const START_WAIT_MS = 30_000;
const AUTO_MODELS_EVERY_MS = 10 * 60_000;
const OBSERVE_MS = 10_000;
const message = (err: unknown) => (err instanceof ControlError || err instanceof InstallError ? err.message : String((err as Error)?.message ?? err));
async function settingsModels(home: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const raw = JSON.parse(await readFile(path.join(home, '.factory', 'settings.json'), 'utf8')) as { customModels?: unknown };
    for (const m of Array.isArray(raw.customModels) ? raw.customModels : []) {
      const id = (m as { id?: unknown })?.id;
      const name = (m as { displayName?: unknown })?.displayName;
      if (typeof id === 'string' && isSubscriptionModel(id)) out.set(id, typeof name === 'string' && name ? stripPrefix(name) : fallbackName(id));
    }
  } catch {
    // no settings, or not JSON: no DroidProxy models
  }
  return out;
}
export function mountSubscriptions(opts: SubscriptionsOptions): Subscriptions {
  const now = opts.now ?? Date.now;
  const timers: SubscriptionsTimers = opts.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
  const home = opts.home ?? homedir();
  const run = opts.run ?? runCommand;
  const dirs: AppDirs = opts.appDirs ?? { system: '/Applications', user: path.join(home, 'Applications') };
  const control = controlClient({ home, fetchImpl: opts.fetchImpl });
  const supported = (opts.platform ?? process.platform) === 'darwin' && (opts.arch ?? process.arch) === 'arm64';
  const state: SubscriptionsState = emptySubscriptionsState();
  const pace = new UsagePaceTracker(path.join(opts.dataDir, 'usage-pace.json'));
  const providerPaceCache = new Map<SubscriptionProviderKey, { provider: SubscriptionProvider; at: number; rev: number; pace: UsagePace | undefined }>();
  const canSamplePace = () => (state.proxy.phase === 'running' || state.proxy.phase === 'outdated') && (state.checkedAt === null || now() - state.checkedAt <= STALE_MS);
  const readBusyModels = (): string[] => {
    try {
      return canSamplePace() ? (opts.busyModels?.() ?? []) : [];
    } catch {
      return [];
    }
  };
  const observeBusy = () => {
    const busy = readBusyModels().flatMap((model) => {
      const provider = state.modelProviders?.[model];
      return provider ? [{ provider, model }] : [];
    });
    pace.observe(busy, now());
  };
  const startInterval =
    timers.setInterval ??
    ((fn, ms) => {
      const t = setInterval(fn, ms);
      return t.unref(), t;
    });
  const stopInterval = timers.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout));
  const observeTimer = supported && opts.busyModels ? startInterval(observeBusy, OBSERVE_MS) : undefined;
  if (supported) state.proxy = { phase: 'missing', version: null, latest: null, path: null, error: null };
  let judgedAt = 0;
  let names: Record<string, string> = {};
  let served: string[] = [];
  let lastStatus: RawStatus | undefined;
  let lastUsage: RawUsage | undefined;
  let nextUsageAt = Number.NEGATIVE_INFINITY;
  let errorFromLook = false;
  let droidHasModels = false;
  let startingSince: number | null = null;
  let lastStartAt = Number.NEGATIVE_INFINITY;
  let installing: Promise<string | undefined> | null = null;
  let applying: Promise<void> | null = null;
  let autoAppliedAt = Number.NEGATIVE_INFINITY;
  const connects = new Set<SubscriptionProviderKey>();
  let inflight: Promise<void> | null = null;
  let calling = 0;
  let pollTimer: unknown;
  let releaseTimer: unknown;
  let stopped = false;
  const sleep = (ms: number) => new Promise<void>((r) => timers.setTimeout(r, ms));
  const call = async <T>(fn: () => Promise<T>): Promise<T> => {
    calling++;
    try {
      return await fn();
    } finally {
      calling--;
    }
  };
  const fresh = () => now() - judgedAt <= STALE_MS;
  const view = (): SubscriptionsState => (fresh() ? state : { ...state, availability: {} });
  const publish = () => {
    if (!stopped) opts.broadcast(view());
  };
  const setProxy = (patch: Partial<ProxyState>) => {
    const next: ProxyState = { ...state.proxy, ...patch };
    if (patch.progress === undefined && 'progress' in patch) delete next.progress;
    state.proxy = next;
  };
  const setAvailability = (a: Record<string, ModelAvailability>) => void ((state.availability = a), (judgedAt = now()));
  const fail = (text: string, level: 'warn' | 'error' = 'error') => void (setProxy({ error: text }), (errorFromLook = false), publish(), opts.toast(text, level));
  const findApp = async (): Promise<{ path: string; version: string | null } | undefined> => {
    for (const dir of [dirs.system, dirs.user]) {
      const p = path.join(dir, APP_NAME);
      const b = await readBundle(run, p);
      if (b?.id === DROIDPROXY_BUNDLE_ID) return { path: p, version: b.version };
    }
    return undefined;
  };
  const down = (ids: Iterable<string>, installed: boolean) => Object.fromEntries([...new Set(ids)].map((id) => [id, { state: 'proxy-down', installed } as ModelAvailability]));
  const lookOnce = async () => {
    observeBusy();
    const inSettings = await settingsModels(home);
    void ((droidHasModels = inSettings.size > 0), (names = { ...Object.fromEntries(inSettings), ...names }));
    const app = await findApp();
    if (!app) {
      void (setProxy({ phase: installing ? 'installing' : 'missing', version: null, path: null }), (state.providers = []), (state.models = null), pace.sample([], now()), setAvailability(down(inSettings.keys(), false)));
      return;
    }
    setProxy({ path: app.path, version: app.version });
    const usageDue = now() >= nextUsageAt;
    if (usageDue) nextUsageAt = now() + POLL_USAGE_MS;
    const [status, models, usage] = await Promise.allSettled([control.status(), control.models(), usageDue ? control.usage() : Promise.resolve(undefined)]);
    if (usage.status === 'fulfilled' && usage.value) lastUsage = usage.value;
    const keep = (phase: ProxyState['phase']) => (installing ? 'installing' : phase);
    if (status.status === 'fulfilled') {
      const prev = lastStatus;
      void ((lastStatus = status.value), (startingSince = null), setProxy({ phase: keep('running'), ...(errorFromLook ? { error: null } : {}) }), (errorFromLook = false));
      state.providers = mapProviders(status.value, lastUsage, now());
      const f = status.value.factory;
      state.models = f ? { installed: Number(f.installed) || 0, available: Number(f.available) || 0, stale: f.stale === true } : null;
      if (models.status === 'fulfilled') {
        void (setAvailability(mapAvailability(models.value)), (state.modelProviders = modelProviders(models.value)), (names = { ...names, ...modelNames(models.value) }));
        served = (models.value.models ?? []).map((m) => m?.id).filter((id): id is string => typeof id === 'string');
      }
      void ((state.checkedAt = now()), observeBusy(), pace.sample(state.providers, now()), maybeApplyModels(prev, status.value));
      return;
    }
    const err = status.reason as ControlError;
    const portAnswered =
      err?.kind === 'no-api' || (usage.status === 'fulfilled' && usage.value !== undefined) || (usage.status === 'rejected' && usage.reason instanceof ControlError && usage.reason.kind !== 'refused' && usage.reason.kind !== 'timeout');
    const previouslyOutdated = state.proxy.phase === 'outdated' && !usageDue;
    const notRunning = err?.kind === 'refused' || ((err?.kind === 'no-file' || err?.kind === 'no-api') && !portAnswered && !previouslyOutdated);
    if (notRunning) {
      const waiting = startingSince !== null && now() - startingSince < START_WAIT_MS;
      if (startingSince !== null && !waiting) void ((startingSince = null), setProxy({ error: "DroidProxy didn't start: open it from Applications to see why" }), (errorFromLook = true));
      setProxy({ phase: keep(waiting ? 'starting' : 'stopped') });
      if (!waiting) pace.sample([], now());
      setAvailability(down([...served, ...inSettings.keys()], true));
      return;
    }
    if (err?.kind === 'no-file' || err?.kind === 'no-api') {
      if (startingSince !== null && now() - startingSince < START_WAIT_MS && err.kind === 'no-file') {
        setProxy({ phase: keep('starting') });
        return;
      }
      void ((startingSince = null), (lastStatus = undefined), setProxy({ phase: keep('outdated'), ...(errorFromLook ? { error: null } : {}) }), (errorFromLook = false), (state.providers = providersFromUsage(lastUsage)));
      void ((state.checkedAt = now()), observeBusy(), pace.sample(state.providers, now()), (state.models = null), setAvailability({}));
      return;
    }
    if (state.proxy.phase !== 'running' && state.proxy.phase !== 'outdated') setProxy({ phase: keep('running') });
    void (setProxy({ error: message(err) }), (errorFromLook = true));
  };
  const connectInFlight = () => connects.size > 0 || state.providers.some((p) => p.connecting && !p.connecting.error);
  const schedule = () => {
    void (timers.clearTimeout(pollTimer), (pollTimer = undefined));
    if (stopped || !supported || installing) return;
    const phase = state.proxy.phase;
    const ms = connectInFlight() || phase === 'starting' ? POLL_FAST_MS : phase === 'running' || phase === 'outdated' ? POLL_RUNNING_MS : POLL_DOWN_MS;
    pollTimer = timers.setTimeout(() => void look(), ms);
  };
  const look = async (): Promise<void> => {
    if (!supported || stopped) return;
    while (inflight) await inflight;
    inflight = (async () => {
      try {
        await lookOnce();
      } catch (err) {
        void (setProxy({ error: message(err) }), (errorFromLook = true));
      }
    })();
    try {
      await inflight;
    } finally {
      inflight = null;
    }
    void (publish(), schedule());
  };
  const checkRelease = async () => {
    timers.clearTimeout(releaseTimer);
    if (stopped) return;
    releaseTimer = timers.setTimeout(() => void checkRelease(), RELEASE_EVERY_MS);
    try {
      const r = await latestRelease(opts.gh);
      if (r.version !== state.proxy.latest) void (setProxy({ latest: r.version }), publish());
    } catch {
      // GitHub can't be reached: the newest release stays what it was
    }
  };
  const usableRaw = (p: RawProvider | undefined) => !!p?.accounts?.some((a) => !a.expired && !a.disabled);
  function maybeApplyModels(prev: RawStatus | undefined, status: RawStatus) {
    if (applying) return;
    const first = !!prev && (status.providers ?? []).some((p) => usableRaw(p) && !usableRaw(prev.providers?.find((q) => q.key === p.key)));
    const f = status.factory;
    const missing = !!f && (Number(f.installed) || 0) === 0 && (Number(f.available) || 0) > 0;
    if (first || (missing && now() - autoAppliedAt > AUTO_MODELS_EVERY_MS)) void applyModels(false);
  }
  const applyModels = (asked: boolean): Promise<void> => {
    if (applying) return applying;
    applying = (async () => {
      autoAppliedAt = now();
      try {
        const r = await control.factoryModels();
        opts.modelsChanged();
        if (asked) opts.toast(`DroidProxy put ${typeof r.installed === 'number' ? r.installed : 'its'} models in Droid`, 'info');
      } catch (err) {
        if (asked) fail(`Couldn't put DroidProxy's models in Droid: ${message(err)}`);
      } finally {
        applying = null;
      }
      await look();
    })();
    return applying;
  };
  const start = async (): Promise<string | undefined> => {
    const app = state.proxy.path;
    if (!app) return "DroidProxy isn't installed";
    void ((lastStartAt = now()), (startingSince = now()), setProxy({ phase: 'starting', error: null }), publish());
    const r = await run('open', ['-g', '-a', app, '--args', '--launched-by', 'droid-office'], { timeoutMs: 20_000 });
    if (r.code !== 0) {
      startingSince = null;
      const why = `Couldn't start DroidProxy (${r.stderr.trim().slice(0, 200) || `open exited ${r.code}`})`;
      return setProxy({ phase: 'stopped' }), fail(why), why;
    }
    return schedule(), undefined;
  };
  const startForHire = () => {
    if (installing || startingSince !== null || now() - lastStartAt < START_WAIT_MS) return;
    void start();
  };
  const install = (): Promise<string | undefined> => {
    if (installing) return installing;
    if (!supported) return Promise.resolve('Subscriptions need DroidProxy, which runs only on a Mac with Apple silicon');
    const task = (async (): Promise<string | undefined> => {
      void (setProxy({ phase: 'installing', progress: 0, error: null }), publish());
      try {
        const r = await installProxy({ fetchImpl: opts.fetchImpl, gh: opts.gh, run, dirs, current: state.proxy.path, tmp: opts.tmp, progress: (p) => void (setProxy({ progress: p }), publish()) });
        return setProxy({ path: r.path, version: r.version, latest: state.proxy.latest ?? r.version, progress: undefined }), opts.toast(`DroidProxy ${r.version} is installed`, 'info'), (installing = null), await start();
      } catch (err) {
        void ((installing = null), setProxy({ progress: undefined }));
        const why = `Couldn't install DroidProxy: ${message(err)}`;
        return fail(why), why;
      } finally {
        void ((installing = null), await look());
      }
    })();
    return (installing = task), task;
  };
  const untilRunning = async (ms: number): Promise<boolean> => {
    const deadline = now() + ms;
    for (;;) {
      await look();
      if (state.proxy.phase === 'running') return true;
      if (stopped || state.proxy.phase === 'outdated' || state.proxy.phase === 'missing' || now() >= deadline) return false;
      await sleep(1000);
    }
  };
  const ensureRunning = async (): Promise<string | undefined> => {
    await look();
    if (state.proxy.phase === 'running') return undefined;
    if (!state.proxy.path || state.proxy.phase === 'missing' || state.proxy.phase === 'outdated' || state.proxy.phase === 'installing') {
      const err = await install();
      if (err) return err;
    } else if (state.proxy.phase === 'stopped') {
      const err = await start();
      if (err) return err;
    }
    return (await untilRunning(START_WAIT_MS)) ? undefined : state.proxy.phase === 'outdated' ? tooOld() : "DroidProxy didn't start: open it from Applications to see why";
  };
  const tooOld = () => `DroidProxy${state.proxy.version ? ` ${state.proxy.version}` : ''} is too old for the office to drive: update it in Subscriptions`;
  const notDriveable = (): string | undefined => {
    switch (state.proxy.phase) {
      case 'running':
        return undefined;
      case 'outdated':
        return tooOld();
      case 'missing':
        return "DroidProxy isn't installed";
      case 'unsupported':
        return 'Subscriptions need DroidProxy, which runs only on a Mac with Apple silicon';
      case 'installing':
        return 'DroidProxy is being installed: try again in a moment';
      default:
        return "DroidProxy isn't running: start it first";
    }
  };
  const setConnecting = (key: SubscriptionProviderKey, c: SubscriptionsState['providers'][number]['connecting']) => void (state.providers = state.providers.map((p) => (p.key === key ? { ...p, ...(c ? { connecting: c } : {}) } : p)));
  const connect = async (key: SubscriptionProviderKey) => {
    if (connects.has(key)) return;
    void (connects.add(key), schedule());
    try {
      const err = await ensureRunning();
      if (err) {
        fail(`Couldn't connect ${providerName(key)}: ${err}`);
        return;
      }
      const r = await call(() => control.connect(key));
      const c = r.connecting;
      if (c) setConnecting(key, { since: c.started_at ? Date.parse(c.started_at) || now() : now(), ...(c.user_code ? { code: c.user_code } : {}), ...(c.verification_uri ? { url: c.verification_uri } : {}) });
      publish();
    } catch (err) {
      fail(`Couldn't connect ${providerName(key)}: ${message(err)}`);
    } finally {
      void (connects.delete(key), await look());
    }
  };
  const act = async (what: string, fn: () => Promise<unknown>) => {
    const why = notDriveable();
    if (why) {
      fail(`Couldn't ${what}: ${why}`, 'warn');
      return;
    }
    try {
      await call(fn);
    } catch (err) {
      fail(`Couldn't ${what}: ${message(err)}`);
    }
    await look();
  };
  const handle = async (msg: SubscriptionsMsg) => {
    if (!supported) return;
    switch (msg.t) {
      case 'subscriptions.proxy':
        if (msg.action === 'install') await install();
        else if (msg.action === 'start') {
          if (state.proxy.phase === 'running' || state.proxy.phase === 'outdated') return;
          const err = await start();
          if (!err) await untilRunning(START_WAIT_MS);
        } else if (state.proxy.phase === 'running') await act('open DroidProxy', () => control.open());
        else if (state.proxy.path) {
          const r = await run('open', ['-a', state.proxy.path], { timeoutMs: 20_000 });
          if (r.code !== 0) fail(`Couldn't open DroidProxy (${r.stderr.trim().slice(0, 200) || `open exited ${r.code}`})`);
          await look();
        } else fail("Couldn't open DroidProxy: it isn't installed", 'warn');
        return;
      case 'subscriptions.connect':
        if (isSubscriptionProvider(msg.provider)) await connect(msg.provider);
        return;
      case 'subscriptions.connectCancel':
        if (isSubscriptionProvider(msg.provider)) await act(`stop connecting ${providerName(msg.provider)}`, () => control.cancelConnect(msg.provider));
        return;
      case 'subscriptions.disconnect':
        if (isSubscriptionProvider(msg.provider) && typeof msg.account === 'string' && msg.account) await act(`remove the ${providerName(msg.provider)} account`, () => control.removeAccount(msg.provider, msg.account));
        return;
      case 'subscriptions.provider':
        if (isSubscriptionProvider(msg.provider) && typeof msg.enabled === 'boolean') await act(`switch ${providerName(msg.provider)} ${msg.enabled ? 'on' : 'off'}`, () => control.setProvider(msg.provider, msg.enabled));
        return;
      case 'subscriptions.models': {
        const why = notDriveable();
        if (why) fail(`Couldn't put DroidProxy's models in Droid: ${why}`, 'warn');
        else await applyModels(true);
        return;
      }
      case 'subscriptions.refresh':
        if (state.proxy.latest === null) void checkRelease();
        await look();
        return;
    }
  };
  const availability = (model: string | undefined): ModelAvailability | undefined => modelAvailability(view(), model);
  if (supported)
    timers.setTimeout(
      () =>
        void (void checkRelease(),
        void (async () => {
          await look();
          if (state.proxy.phase === 'stopped' && droidHasModels) await start();
        })()),
      0,
    );
  return {
    state: view,
    message: (_who, msg) => void void handle(msg).catch((err) => fail(message(err))),
    availability,
    usage: (model, at) => {
      const u = modelUsage(state, model, at);
      if (!u?.windows.length) return u;
      const provider = state.providers.find((p) => p.key === u.provider);
      if (!provider) return u;
      const own = pace.estimate(provider, model, at);
      const cached = providerPaceCache.get(provider.key);
      let all: UsagePace | undefined;
      if (cached && cached.provider === provider && cached.at === at && cached.rev === pace.revision) all = cached.pace;
      else void ((all = pace.estimate(provider, undefined, at)), providerPaceCache.set(provider.key, { provider, at, rev: pace.revision, pace: all }));
      return { ...u, ...(own ? { pace: own } : {}), ...(all ? { providerPace: all } : {}) };
    },
    async recheck(minAgeMs = RECHECK_MIN_MS) {
      if (!supported || stopped || installing) return;
      if (state.proxy.phase !== 'running' && state.proxy.phase !== 'outdated') return;
      if (state.checkedAt !== null && now() - state.checkedAt < minAgeMs) return;
      await look();
    },
    gate(model) {
      const a = availability(model);
      if (!a || !model) return undefined;
      if (cannotRun(a)) return `${hireRefusal(names[model] ?? fallbackName(model), a, now())} Pick another model.`;
      if (a.state === 'proxy-down' && a.installed) startForHire();
      return undefined;
    },
    busy: () => inflight !== null || applying !== null || installing !== null || calling > 0,
    stop() {
      void ((stopped = true), timers.clearTimeout(pollTimer), timers.clearTimeout(releaseTimer));
      if (observeTimer !== undefined) stopInterval(observeTimer);
    },
  };
}
