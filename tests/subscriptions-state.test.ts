import test from 'node:test';
import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RawModels, RawStatus, RawUsage } from '../src/server/subscriptions/control.js';
import { mountSubscriptions, type Subscriptions, type SubscriptionsMsg } from '../src/server/subscriptions/index.js';
import type { Runner } from '../src/server/subscriptions/proxy-install.js';
import type { SubscriptionsState } from '../src/shared/subscriptions.js';
import { CODESIGN_DV, CONTROL_FILE, MODELS, NOW, SPCTL, TOKEN, USAGE, fakeApp, json, ok, refused, status, tempDir } from './subscriptions-fixtures.js';
const SOL = 'custom:droidproxy:gpt-6.1-sol';
const GROK = 'custom:droidproxy:grok-4.7';
const OPUS = 'custom:droidproxy:opus-5-5';
const ZIP = Buffer.from('DroidProxy 1.8.179');
const RELEASE = {
  tag_name: 'v1.8.179',
  assets: [
    { name: 'DroidProxy-arm64.zip', browser_download_url: 'https://github.com/nikships/droidproxy/releases/download/v1.8.179/DroidProxy-arm64.zip' },
    { name: 'DroidProxy-arm64.zip.sha256', browser_download_url: 'https://github.com/nikships/droidproxy/releases/download/v1.8.179/DroidProxy-arm64.zip.sha256' },
  ],
};
type World = { running: boolean; api: boolean; startsUp: boolean; slow: boolean; status: RawStatus; models: RawModels; usage: RawUsage; posts: [string, unknown][]; gets: string[] };
type Rig = {
  subs: Subscriptions;
  world: World;
  home: string;
  dirs: { system: string; user: string };
  runs: string[][];
  toasts: [string, string | undefined][];
  broadcasts: SubscriptionsState[];
  modelsChanged: number;
  clock: { now: number };
  pending(): number[];
  advance(ms: number): Promise<void>;
  send(msg: SubscriptionsMsg): Promise<void>;
};
type RigOptions = { platform?: NodeJS.Platform; app?: string | null; control?: boolean; settings?: { id: string; displayName: string }[]; world?: Partial<World>; delay?: boolean; busy?: string[] };
const real = new Map<number, { type: string; resource: object }>();
const own = new WeakSet<object>();
createHook({
  init(id, type, _trigger, resource) {
    if (type.includes('REQ') || type === 'Immediate') real.set(id, { type, resource });
  },
  destroy(id) {
    real.delete(id);
  },
}).enable();
async function settle(busy: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    await new Promise<void>((r) => own.add(setImmediate(r)));
    const left = [...real.values()].filter((w) => !own.has(w.resource));
    if (!busy() && left.length === 0) return;
    if (Date.now() > deadline) throw new Error(`never settled: ${left.map((w) => w.type).join(', ') || 'a fake call or the subscriptions'} still under way`);
  }
}
async function rig(t: { after(fn: () => void): void }, o: RigOptions = {}): Promise<Rig> {
  const home = tempDir(t, 'subscriptions');
  const dirs = { system: path.join(home, 'Applications'), user: path.join(home, 'UserApplications') };
  mkdirSync(dirs.system);
  if (o.app !== null) fakeApp(dirs.system, o.app ?? '1.8.180');
  if (o.control !== false) void (mkdirSync(path.join(home, '.droidproxy'), { recursive: true }), writeFileSync(path.join(home, '.droidproxy', 'control.json'), JSON.stringify(CONTROL_FILE)));
  if (o.settings) void (mkdirSync(path.join(home, '.factory')), writeFileSync(path.join(home, '.factory', 'settings.json'), JSON.stringify({ customModels: [...o.settings, { id: 'custom:my-key', displayName: 'Mine' }] })));
  const world: World = { running: true, api: true, startsUp: true, slow: false, status: status(), models: MODELS, usage: USAGE, posts: [], gets: [], ...o.world };
  const runs: string[][] = [];
  let busy = 0;
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      busy++;
      try {
        if (o.delay) await new Promise((resolve) => setTimeout(resolve, Math.random() * 4));
        return await fn(...args);
      } finally {
        busy--;
      }
    };
  const run: Runner = counted(async (cmd, args) => {
    runs.push([cmd, ...args]);
    if (cmd === 'plutil') return ok(readFileSync(args.at(-1) as string, 'utf8'));
    if (cmd === 'open' && args[0] === '-g' && world.startsUp) world.running = true;
    if (cmd === 'ditto' && args[0] === '-x') void (mkdirSync(args[3], { recursive: true }), fakeApp(args[3], '1.8.179'));
    else if (cmd === 'ditto') cpSync(args[0], args[1], { recursive: true });
    if (cmd === 'codesign' && args[0] === '-dv') return ok('', CODESIGN_DV);
    if (cmd === 'spctl') return ok('', SPCTL);
    if (cmd === 'osascript') world.running = false;
    return ok();
  });
  const fetchImpl = counted(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('.zip.sha256')) return new Response(`${createHash('sha256').update(ZIP).digest('hex')}  DroidProxy-arm64.zip\n`);
    if (url.endsWith('.zip')) return new Response(ZIP, { headers: { 'content-length': String(ZIP.length) } });
    const u = new URL(url);
    if (init?.method !== 'POST') world.gets.push(u.pathname);
    assert.equal(u.host, '127.0.0.1:8317');
    if (world.slow) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    if (!world.running) throw refused();
    if (u.pathname === '/droidproxy/usage') return json(world.usage);
    if (!world.api) return new Response('404 page not found', { status: 404 });
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${TOKEN}`);
    const route = u.pathname.replace('/droidproxy/control', '');
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      world.posts.push([route, body]);
      if (route === '/connect') {
        const connecting = { started_at: new Date(NOW).toISOString(), user_code: null, verification_uri: null, error: null };
        return (world.status = { ...world.status, providers: world.status.providers?.map((p) => (p.key === body.provider ? { ...p, connecting } : p)) }), json({ connecting }, 202);
      }
      if (route === '/factory-models') return (world.status = { ...world.status, factory: { installed: 16, available: 16, stale: false } }), json({ installed: 16, backup: null });
      return json(route === '/providers' || route === '/accounts/remove' ? world.status : {});
    }
    return route === '/status' ? json(world.status) : route === '/models' ? json(world.models) : new Response('{"error":"no such call"}', { status: 404 });
  }) as typeof fetch;
  const idle = () => settle(() => busy > 0 || r.subs.busy());
  const clock = { now: NOW };
  let seq = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const toasts: [string, string | undefined][] = [];
  const broadcasts: SubscriptionsState[] = [];
  const r: Rig = {
    subs: undefined as unknown as Subscriptions,
    world,
    home,
    dirs,
    runs,
    toasts,
    broadcasts,
    modelsChanged: 0,
    clock,
    pending: () => [...queue.values()].map((q) => q.at - clock.now).sort((a, b) => a - b),
    async advance(ms) {
      const end = clock.now + ms;
      for (;;) {
        await idle();
        const due = [...queue.entries()].filter(([, q]) => q.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        void (queue.delete(due[0]), (clock.now = Math.max(clock.now, due[1].at)), due[1].fn());
      }
      void ((clock.now = end), await idle());
    },
    async send(msg) {
      void (r.subs.message('owner', msg), await idle());
    },
  };
  r.subs = mountSubscriptions({
    dataDir: home,
    broadcast: (s) => broadcasts.push(structuredClone(s)),
    toast: (text, level) => toasts.push([text, level]),
    modelsChanged: () => r.modelsChanged++,
    busyModels: () => o.busy ?? [],
    fetchImpl,
    gh: counted(async (args: string[]) => (assert.deepEqual(args.slice(0, 2), ['api', 'repos/nikships/droidproxy/releases/latest']), JSON.stringify(RELEASE))),
    home,
    platform: o.platform ?? 'darwin',
    arch: 'arm64',
    run,
    appDirs: dirs,
    tmp: home,
    now: () => clock.now,
    timers: {
      setTimeout: (fn, ms) => {
        const id = ++seq;
        return queue.set(id, { at: clock.now + ms, fn }), id;
      },
      clearTimeout: (id) => queue.delete(id as number),
    },
  });
  return t.after(() => r.subs.stop()), r;
}
const opens = (r: Rig) => r.runs.filter((c) => c[0] === 'open');
test('off a Mac with Apple silicon nothing runs and nothing is refused', async (t) => {
  const r = await rig(t, { platform: 'linux', settings: [{ id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol' }] });
  void (await r.advance(60_000), assert.equal(r.subs.state().proxy.phase, 'unsupported'), assert.deepEqual(r.pending(), []), assert.deepEqual(r.runs, []), assert.equal(r.subs.gate(SOL), undefined));
});
test("with no DroidProxy, its models in Droid's settings can't run, and it looks again every 30 s", async (t) => {
  const r = await rig(t, {
    app: null,
    settings: [
      { id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol' },
      { id: GROK, displayName: 'DroidProxy: Grok 4.7' },
    ],
  });
  await r.advance(0);
  const s = r.subs.state();
  void (assert.equal(s.proxy.phase, 'missing'), assert.equal(s.proxy.latest, '1.8.179'));
  assert.deepEqual(s.availability, { [SOL]: { state: 'proxy-down', installed: false }, [GROK]: { state: 'proxy-down', installed: false } });
  void (assert.equal(r.subs.gate(SOL), "Can't hire on GPT 6.1 Sol: DroidProxy isn't installed. Pick another model."), assert.equal(r.subs.gate('claude-opus-5-5'), undefined));
  void (assert.equal(r.subs.availability('custom:my-key'), undefined), assert.ok(r.pending().includes(30_000)), assert.ok(r.pending().includes(6 * 60 * 60_000), 'the newest release is read again in 6 h'));
  assert.deepEqual(opens(r), []);
});
test("the owner's DroidProxy 1.8.177 has no control API: outdated, its accounts from usage, nothing refused", async (t) => {
  const r = await rig(t, { app: '1.8.177', control: false, world: { api: false }, settings: [{ id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol' }] });
  await r.advance(0);
  const s = r.subs.state();
  void (assert.equal(s.proxy.phase, 'outdated'), assert.equal(s.proxy.version, '1.8.177'), assert.equal(s.proxy.path, path.join(r.dirs.system, 'DroidProxy.app')));
  void (assert.deepEqual(
    s.providers.map((p) => p.key),
    ['codex', 'grok', 'meta'],
  ),
  assert.equal(s.providers[0].accounts[0].windows[0].usedPercent, 100),
  assert.deepEqual(s.availability, {}));
  void (assert.equal(s.models, null), assert.equal(s.checkedAt, NOW), assert.equal(r.subs.gate(SOL), undefined), assert.ok(r.pending().includes(60_000)));
  void (assert.deepEqual(opens(r), [], 'a running DroidProxy is never started again'), await r.send({ t: 'subscriptions.provider', provider: 'grok', enabled: false }));
  void (assert.deepEqual(r.toasts.at(-1), ["Couldn't switch Grok off: DroidProxy 1.8.177 is too old for the office to drive: update it in Subscriptions", 'warn']), assert.deepEqual(r.world.posts, []));
});
test('a running DroidProxy: providers with their windows, models in Droid, and which models can run', async (t) => {
  const r = await rig(t);
  await r.advance(0);
  const s = r.subs.state();
  void (assert.equal(s.proxy.phase, 'running'), assert.equal(s.proxy.error, null), assert.deepEqual(s.models, { installed: 16, available: 16, stale: false }));
  void (assert.deepEqual(
    s.providers.find((p) => p.key === 'codex')?.accounts[0].windows.map((w) => w.name),
    ['5-hour', 'Weekly'],
  ),
  assert.equal(r.subs.availability(SOL)?.state, 'exhausted'));
  const usage = r.subs.usage(SOL, 1_000);
  void (assert.equal(usage?.provider, 'codex'),
  assert.deepEqual(
    usage?.windows.map((w) => w.name),
    ['5-hour', 'Weekly'],
    "the model's plan is read from the usage DroidProxy gave",
  ));
  assert.equal(r.subs.usage('claude-opus-5-5', 1_000), undefined, 'a model that is not a subscription has none');
  assert.equal(r.subs.gate(SOL), "Can't hire on GPT 6.1 Sol: out of quota, back in 41 min (5-hour). Pick another model.");
  void (assert.equal(r.subs.gate(OPUS), "Can't hire on Opus 5.5: Claude is switched off in Subscriptions. Pick another model."), assert.equal(r.subs.gate(GROK), undefined));
  void (assert.equal(r.subs.gate('custom:droidproxy:junie-gpt-6.1-sol'), undefined, 'unknown is never refused'), assert.equal(r.subs.gate(undefined), undefined), assert.deepEqual(r.pending()[0], 60_000));
  assert.deepEqual(r.world.posts, [], 'models in Droid that are up to date are left alone');
  void ((r.world.models = { ...MODELS, models: MODELS.models?.map((m) => (m.id === OPUS ? { ...m, availability: { state: 'signed-out' as const } } : m)) }), await r.send({ t: 'subscriptions.refresh' }));
  assert.equal(r.subs.gate(OPUS), "Can't hire on Opus 5.5: no Claude account is connected. Pick another model.");
});
test("a busy worker's half hour on Grok turns its weekly percent left into worker-hours", async (t) => {
  const r = await rig(t, { busy: [GROK], delay: true });
  const grokAt = (step: number): RawUsage => ({
    ...USAGE,
    accounts: USAGE.accounts?.map((a) => (a.provider === 'grok' ? { ...a, as_of: new Date(NOW + step * 5 * 60_000).toISOString(), windows: a.windows?.map((w) => ({ ...w, used_percent: 66 + step, remaining_percent: 34 - step })) } : a)),
  });
  void (await r.advance(0), assert.deepEqual(r.subs.usage(GROK, r.clock.now)?.pace, { state: 'learning', workerHours: 0, needHours: 0.5 }));
  for (let step = 1; step <= 6; step++) void ((r.world.usage = grokAt(step)), await r.advance(5 * 60_000));
  const usage = r.subs.usage(GROK, r.clock.now);
  assert.equal(usage?.pace?.state, 'measured');
  assert.deepEqual(usage?.pace, { state: 'measured', basis: 'model', workerHours: 0.5, accounts: 1, windows: [{ name: 'Weekly', perHour: 12, leftPercent: 28, hoursLeft: 28 / 12 }] });
  assert.deepEqual(usage?.providerPace, { ...usage?.pace, basis: 'provider' });
  const saved = JSON.parse(readFileSync(path.join(r.home, 'usage-pace.json'), 'utf8')) as { intervals: { provider: string; busy: Record<string, number> }[] };
  assert.deepEqual(
    saved.intervals.map((i) => [i.provider, i.busy[GROK]]),
    Array.from({ length: 6 }, () => ['grok', 5 * 60_000]),
  );
});
test('fast status checks and concurrent manual refreshes share a five-minute usage cadence', async (t) => {
  const r = await rig(t, { delay: true });
  const usageCalls = () => r.world.gets.filter((route) => route === '/droidproxy/usage').length;
  void (await r.advance(0), assert.equal(usageCalls(), 1));
  const sampleAt = r.subs.state().providers[1].accounts[0].usageUpdatedAt;
  r.world.status = status({ providers: status().providers?.map((p) => (p.key === 'claude' ? { ...p, connecting: { started_at: new Date(NOW).toISOString() } } : p)) });
  void (await Promise.all(Array.from({ length: 8 }, () => r.send({ t: 'subscriptions.refresh' }))), await r.advance(4 * 60_000 + 58_000), assert.equal(usageCalls(), 1));
  void (assert.ok(r.world.gets.filter((route) => route.endsWith('/status')).length > 100), assert.equal(r.subs.state().providers[1].accounts[0].usageUpdatedAt, sampleAt, 'status checks cannot revive a cached sample'));
  void (await r.advance(2000), assert.equal(usageCalls(), 2));
});
test('a failed usage request is not retried by each status or manual refresh', async (t) => {
  const r = await rig(t, { delay: true, world: { slow: true } });
  void (await r.advance(0), assert.equal(r.world.gets.filter((route) => route === '/droidproxy/usage').length, 1), (r.world.slow = false), await r.send({ t: 'subscriptions.refresh' }), await r.advance(4 * 60_000));
  void (assert.equal(r.world.gets.filter((route) => route === '/droidproxy/usage').length, 1), await r.advance(60_000), assert.equal(r.world.gets.filter((route) => route === '/droidproxy/usage').length, 2));
  assert.ok(r.subs.state().providers[1].accounts[0].windows.length);
});
test('when DroidProxy stops answering, the last state stays, and after 5 minutes it refuses nobody', async (t) => {
  const r = await rig(t);
  void (await r.advance(0), (r.world.slow = true), await r.advance(60_000));
  let s = r.subs.state();
  void (assert.equal(s.proxy.phase, 'running'), assert.equal(s.proxy.error, "DroidProxy didn't answer in 5 s"), assert.equal(s.checkedAt, NOW), assert.ok(r.subs.gate(SOL)), await r.advance(4 * 60_000 + 1000));
  void ((s = r.subs.state()), assert.deepEqual(s.availability, {}), assert.equal(r.subs.gate(SOL), undefined), assert.equal(s.providers.length, 5, 'what it last said about accounts stays'), (r.world.slow = false));
  void (await r.advance(60_000), assert.equal(r.subs.state().proxy.error, null), assert.ok(r.subs.gate(SOL)));
});
test('at office start a stopped DroidProxy is started when Droid has its models, and a hire burst starts it only once', async (t) => {
  const r = await rig(t, { world: { running: false, startsUp: false }, settings: [{ id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol' }] });
  void (await r.advance(0), assert.deepEqual(opens(r), [['open', '-g', '-a', path.join(r.dirs.system, 'DroidProxy.app'), '--args', '--launched-by', 'droid-office']]));
  void (assert.equal(r.subs.state().proxy.phase, 'starting'), assert.equal(r.pending()[0], 2000, 'it looks every 2 s while it starts'), await r.advance(32_000));
  const s = r.subs.state();
  void (assert.equal(s.proxy.phase, 'stopped'), assert.equal(s.proxy.error, "DroidProxy didn't start: open it from Applications to see why"));
  void (assert.deepEqual(s.availability, { [SOL]: { state: 'proxy-down', installed: true } }), assert.ok(r.pending()[0] > 2000, 'a stopped DroidProxy is looked at every 30 s'), (r.world.startsUp = true));
  void (assert.equal(r.subs.gate(SOL), undefined), assert.equal(r.subs.gate(SOL), undefined), assert.equal(r.subs.gate(SOL), undefined), await r.advance(2000), assert.equal(opens(r).length, 2));
  assert.equal(r.subs.state().proxy.phase, 'running');
});
test('connect starts DroidProxy first, polls fast while signing in, and puts the models in Droid after the first account', async (t) => {
  const r = await rig(t, { world: { running: false } });
  void (await r.advance(0), assert.equal(r.subs.state().proxy.phase, 'stopped'), assert.deepEqual(opens(r), [], 'no DroidProxy models in Droid: nothing starts it'));
  void (await r.send({ t: 'subscriptions.connect', provider: 'claude' }), assert.equal(opens(r).length, 1), assert.deepEqual(r.world.posts, [['/connect', { provider: 'claude' }]]));
  void (assert.ok(r.subs.state().providers.find((p) => p.key === 'claude')?.connecting), assert.equal(r.pending()[0], 2000));
  r.world.status = { ...r.world.status, providers: r.world.status.providers?.map((p) => (p.key === 'claude' ? { ...p, connecting: null, accounts: [{ id: 'claude-owner@example.com.json', label: 'owner@example.com' }] } : p)) };
  void (await r.advance(2000), assert.equal(r.modelsChanged, 1), assert.deepEqual(r.world.posts.at(-1), ['/factory-models', {}]), assert.equal(r.pending()[0], 60_000));
});
test('stale DroidProxy models in Droid wait for Update models, and missing ones are put back, but not over and over', async (t) => {
  const r = await rig(t, { world: { status: status({ factory: { installed: 14, available: 16, stale: true } }) } });
  void (await r.advance(0), await r.advance(60_000), assert.equal(r.modelsChanged, 0, 'the owner may have taken some out on purpose'));
  void (assert.deepEqual(r.subs.state().models, { installed: 14, available: 16, stale: true }), (r.world.status = status({ factory: { installed: 0, available: 16, stale: true } })), await r.advance(60_000));
  void (assert.equal(r.modelsChanged, 1), (r.world.status = status({ factory: { installed: 0, available: 16, stale: true } })), await r.advance(60_000), assert.equal(r.modelsChanged, 1));
});
test('install downloads, checks and installs DroidProxy, then starts it', async (t) => {
  const r = await rig(t, { app: null, world: { running: false } });
  void (await r.advance(0), assert.equal(r.subs.state().proxy.phase, 'missing'), await r.send({ t: 'subscriptions.proxy', action: 'install' }), assert.equal(r.subs.state().proxy.phase, 'running'));
  const s = r.subs.state();
  void (assert.equal(s.proxy.version, '1.8.179'), assert.equal(s.proxy.path, path.join(r.dirs.system, 'DroidProxy.app')), assert.equal(s.proxy.progress, undefined));
  assert.ok(r.broadcasts.some((b) => b.proxy.phase === 'installing' && b.proxy.progress === 1));
  assert.deepEqual(
    r.runs.filter((c) => c[0] !== 'plutil').map((c) => c[0]),
    ['ditto', 'codesign', 'codesign', 'spctl', 'ditto', 'osascript', 'open'],
  );
  assert.deepEqual(r.toasts[0], ['DroidProxy 1.8.179 is installed', 'info']);
});
