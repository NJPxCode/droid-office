import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import { geminiLiveSetup } from '../src/server/gemini-live.js';
import { VOICE_TOOLS } from '../src/shared/voice-relay.js';
import { fetchWorkerThreadPage, promptTeamWorker, stopTeamWorker, teamWorkerId } from '../src/client/voice/call.ts';
import type { MissionControlState } from '../src/shared/mission-control.js';
import type { ClientMsg } from '../src/shared/protocol.js';

const mission = {
  orchestrator: {
    settings: { on: true },
    choice: {},
    team: [
      { id: 'kai-id', name: 'Kai', floor: 'f1', floorName: 'Office', status: 'working' },
      { id: 'pixel-id', name: 'Pixel', floor: 'f1', floorName: 'Office', status: 'idle' },
    ],
    agent: { worker: { id: 'orchestrator', name: 'Orchestrator', status: 'idle', createdAt: 1, sessionId: 's1' }, team: [] },
  },
  bots: [],
} as unknown as MissionControlState;

test('the web call resolves team workers by name, case-insensitively, against the Orchestrator team', () => {
  assert.equal(teamWorkerId(mission, 'Kai'), 'kai-id');
  assert.equal(teamWorkerId(mission, 'kai'), 'kai-id');
  assert.equal(teamWorkerId(mission, ' PIXEL '), 'pixel-id');
  assert.equal(teamWorkerId(mission, 'Nobody'), undefined);
  assert.equal(teamWorkerId(undefined, 'Kai'), undefined);
});

test('the web call messages and stops a team worker through the guarded voice protocol, refusing names off the team', async () => {
  const sent: ClientMsg[] = [];
  const request = async (m: ClientMsg) => {
    sent.push(m);
    return { ok: true };
  };
  assert.equal(await promptTeamWorker(request, mission, 'kai', 'Pause and report', 'kai-id'), undefined);
  assert.deepEqual(sent, [{ t: 'voice.prompt', workerId: 'kai-id', prompt: 'Pause and report' }]);
  assert.equal(await stopTeamWorker(request, mission, 'Kai', 'kai-id'), undefined);
  assert.deepEqual(sent.at(-1), { t: 'voice.stop', workerId: 'kai-id' });
  assert.match(String(await promptTeamWorker(request, mission, 'Nobody', 'Hi')), /Nobody/);
  assert.match(String(await stopTeamWorker(request, mission, 'Nobody')), /Nobody/);
  assert.equal(sent.length, 2, 'an unknown name sends nothing');
  const refused = async (_m: ClientMsg) => ({ ok: false, error: 'Kai is not running. Nothing was stopped.' });
  assert.match(String(await stopTeamWorker(refused, mission, 'Kai', 'kai-id')), /Nothing was stopped/);
  const queued = async (_m: ClientMsg) => ({ ok: true, note: "Queued for Kai, who is running a command (22s) and won't see it until that finishes unless you stop them first." });
  assert.deepEqual(await promptTeamWorker(queued, mission, 'Kai', 'Check logs', 'kai-id'), {
    note: "Queued for Kai, who is running a command (22s) and won't see it until that finishes unless you stop them first.",
  });
});

test('the web call reads a team worker’s thread page and surfaces the office’s refusal', async () => {
  const readers = new Set<(m: never) => void>();
  const sent: ClientMsg[] = [];
  const net = {
    onMessage(fn: (m: never) => void) {
      readers.add(fn);
      return () => readers.delete(fn);
    },
    send(m: ClientMsg) {
      sent.push(m);
      const reply =
        (m as { workerId?: string; request?: string }).workerId === 'kai-id'
          ? { t: 'thread.snapshot', workerId: 'kai-id', request: (m as { request?: string }).request, sessionId: 'kai-1', hasMore: false, entries: [{ id: '1', seq: 1, role: 'user', kind: 'text', text: 'Build it' }] }
          : {
              t: 'thread.snapshot',
              workerId: (m as { workerId?: string }).workerId,
              request: (m as { request?: string }).request,
              entries: [],
              hasMore: false,
              error: 'Thread is available only for office-owned Droid workers with a session on this floor.',
            };
      queueMicrotask(() => readers.forEach((fn) => fn(reply as never)));
      return true;
    },
  };
  const page = await fetchWorkerThreadPage(net, 'kai-id');
  assert.equal(page.sessionId, 'kai-1');
  assert.equal(page.entries[0].text, 'Build it');
  assert.deepEqual(
    sent.map((m) => m.t),
    ['thread.read'],
  );
  await assert.rejects(fetchWorkerThreadPage(net, 'missing-id'), /available only for/);
});

const browser = browserStatus();
test('the call starts audio on the click, watches separately from the terminal and reads back to the start of a long turn', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route('http://localhost/', (route) => route.fulfill({ contentType: 'text/html', body: '<button id="call">Call</button><div id="toasts"></div>' }));
  await ctx.route('http://localhost/api/live/session', (route) => route.fulfill({ json: { token: 'test', model: 'gemini-live-1', setup: {} } }));
  await ctx.routeWebSocket('**/*', (ws) => {
    let heard = false;
    ws.onMessage((data) => {
      const frame = JSON.parse(String(data));
      if (frame.setup) ws.send(JSON.stringify({ setupComplete: {} }));
      if (!heard && frame.realtimeInput?.audio?.data) {
        heard = true;
        ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Audio received' } } }));
      }
    });
  });
  await page.goto('http://localhost/');
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { createVoiceCall } from './src/client/voice/call';
        const contexts = [], messages = [], readers = new Set();
        const worker = { createdAt: 1, sessionId: 's', status: 'idle' };
        let micRequests = 0;
        window.offline = false;
        window.usage = [];
        window.AudioContext = class extends AudioContext {
          resume() { contexts.push(this); return super.resume(); }
        };
        navigator.mediaDevices.getUserMedia = async () => {
          if (++micRequests === 1) throw new DOMException('', 'NotAllowedError');
          const source = contexts.at(-1).createMediaStreamDestination();
          window.track = source.stream.getAudioTracks()[0];
          return source.stream;
        };
        const net = {
          onStatus(fn) { window.reconnect = () => { fn(false); fn(true); }; },
          onMessage(fn) { readers.add(fn); return () => readers.delete(fn); },
          request(m) { messages.push(m.t); return m.t === 'worker.attach' ? new Promise(() => {}) : Promise.resolve({ ok: true }); },
          send(m) {
            if (window.offline) return false;
            if (m.t === 'voice.usage') usage.push(m);
            if (m.t !== 'thread.read') return messages.push(m.t === 'orchestrator.voice' ? m.on : m.t);
            messages.push(m.before ?? 'latest');
            const entries = worker.status !== 'done' ? [[40, 'assistant', 'Previous reply.']]
              : m.before === 43 ? [[41, 'user', 'Count the files'], [42, 'assistant', 'Checking.', 'thinking']]
              : [[43, 'assistant', '41 files.']];
            queueMicrotask(() => readers.forEach(fn => fn({ ...m, t: 'thread.snapshot', sessionId: 's', hasMore: true,
              entries: entries.map(([seq, role, text, kind = 'text']) => ({ id: String(seq), seq, role, text, kind })) })));
            return true;
          }
        };
        const call = createVoiceCall({ net, live: () => true,
          mission: () => ({ orchestrator: { agent: { worker }, settings: { on: true }, team: [] } }) });
        document.querySelector('#call').onclick = () => {
          void call.start();
          window.onClick = [contexts.length, micRequests];
        };
        window.finish = () => {
          for (const status of ['working', 'done']) { worker.status = status; call.missionChanged(); }
        };
        window.inspect = () => ({ messages, micRequests, states: contexts.map(c => c.state) });`,
    },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.locator('#call').click();
  await page.getByText('Mic off · type to talk').waitFor({ timeout: 3000 });
  await page.locator('.voice-input').fill('Count the files');
  await page.locator('.voice-send').click();
  await page.evaluate('finish()');
  await page.locator('.voice-hero-text', { hasText: '41 files.' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.voice-hero-label').textContent(), 'Reply', 'an owner message on an older page still claims the answer');
  await page.locator('.voice-end').click();
  assert.deepEqual(await page.evaluate('inspect()'), { messages: ['latest', true, 'orchestrator.prompt', 'latest', 43, 'voice.usage', false], micRequests: 1, states: ['closed', 'closed'] });
  assert.deepEqual(await page.evaluate('window.onClick'), [2, 0], 'both audio contexts resumed before waiting for Gemini, but no permission prompt');

  await page.locator('#call').click();
  await page.getByText('Audio received').waitFor({ timeout: 3000 });
  await page.evaluate('reconnect()');
  await page.locator('.voice-end').click();
  assert.equal(await page.evaluate('window.track.readyState'), 'ended');
  assert.deepEqual(await page.evaluate('inspect().messages.slice(-6)'), ['latest', true, true, 'voice.usage', 'voice.usage', false], 'the reconnect resends the live totals');

  // Hanging up while the office is unreachable keeps the final report until the office is back.
  await page.locator('#call').click();
  await page.getByText('Audio received').waitFor({ timeout: 3000 });
  const sent = await page.evaluate('usage.length');
  await page.evaluate('offline = true');
  await page.locator('.voice-end').click();
  await page.evaluate('offline = false; reconnect()');
  const replayed = (await page.evaluate('usage.slice(' + sent + ')')) as { call: string; elapsed: number; duration?: number }[];
  assert.equal(replayed.length, 1, 'one final report after the reconnect');
  const final = replayed[0];
  assert.ok(final.duration !== undefined && final.duration >= 0 && final.elapsed >= final.duration, JSON.stringify(final));
  await page.evaluate('reconnect()');
  assert.equal(await page.evaluate('usage.length'), sent + 1, 'a delivered final report is not sent again');
});

test('Quick Send uses the roof call, keeps a blocked draft through folding and releases the viewer on hang-up', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  await page.setViewportSize({ width: 380, height: 344 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const origin = 'http://127.0.0.1:4677';
  const url = `${origin}/quick-call.html`;
  const bundle = buildSync({ entryPoints: ['src/client/voice/quick-call.ts'], bundle: true, write: false }).outputFiles[0].text;
  const events = () => page.evaluate('events.map(e => e.kind)');
  const frames: { t: string; on?: boolean; typed?: boolean; voice?: boolean; prompt?: string; requestFloor?: string }[] = [];
  let noKey = false;
  let sessions = 0;
  let office = '';
  let status = 'needs_input';
  let update = () => {};
  const released = Promise.withResolvers<void>();
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<body class="quick-call"></body>' }));
  await ctx.route(`${origin}/api/live/session`, (route) => {
    sessions++;
    return noKey ? route.fulfill({ status: 409, json: { noKey: true } }) : route.fulfill({ json: { token: 'test', model: 'gemini-live-1', setup: {} } });
  });
  await ctx.routeWebSocket('**/*', (ws) => {
    const send = (value: unknown) => ws.send(JSON.stringify(value));
    if (!ws.url().startsWith('ws://127.0.0.1:')) {
      ws.onMessage((data) => {
        if (JSON.parse(String(data)).setup) send({ setupComplete: {} });
      });
      return;
    }
    office = ws.url();
    const mission = () => ({
      orchestrator: {
        settings: { on: true },
        team: [{ id: 'worker', name: 'Pixel', floorName: 'Office', status: 'working', activity: 'Read' }],
        agent: { worker: { createdAt: 1, sessionId: 's', status, ask: { kind: 'permission', tool: 'Shell' } } },
      },
    });
    update = () => send({ t: 'missionControl', state: mission() });
    ws.onMessage((data) => {
      const frame = JSON.parse(String(data));
      frames.push(frame);
      if (frame.t === 'orchestrator.voice' && !frame.on) released.resolve();
      if (frame.t === 'thread.read') send({ ...frame, t: 'thread.snapshot', entries: [], sessionId: 's' });
      if (frame.requestId) send({ t: 'action.result', requestId: frame.requestId, ok: true });
    });
    send({ t: 'welcome', missionControl: mission() });
  });
  await page.goto(url);
  await page.addScriptTag({ content: bundle });
  assert.equal(office, '', 'ordinary browser navigation does not start a call');
  const open = async () => {
    await page.goto(url);
    for (const sheet of ['tokens', 'voice-call', 'quick-call']) await page.addStyleTag({ content: readFileSync(`src/client/styles/${sheet}.css`, 'utf8') });
    await page.evaluate(`window.events = [];
      window.webkit = { messageHandlers: { quickCall: { postMessage: m => events.push(m) } } };
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError'); }`);
    await page.addScriptTag({ content: bundle });
  };
  await open();
  await page.locator('.voice-dock.no-mic').waitFor();
  assert.equal(new URL(office).searchParams.get('floor'), '@roof');
  await page.getByText('Pixel', { exact: true }).waitFor();
  const input = page.locator('.voice-input');
  await input.fill('Check the build');
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'Check the build');
  await input.press('Escape');
  await page.setViewportSize({ width: 214, height: 36 });
  assert.equal(await page.locator('.voice-cost').isVisible(), false, 'the folded notch leaves the cost to the expanded call');
  assert.equal(await page.locator('.voice-phase').evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'the folded phase reads in full');
  await page.getByRole('button', { name: 'Expand the call' }).click();
  await page.setViewportSize({ width: 380, height: 344 });
  await page.getByRole('button', { name: 'Answer it' }).click();
  assert.deepEqual(await events(), ['ready', 'fold', 'expand', 'fold', 'answer']);
  assert.equal(
    frames.some((f) => f.t === 'orchestrator.prompt'),
    false,
  );
  await page.getByRole('button', { name: 'Expand the call' }).click();
  status = 'idle';
  update();
  await page.getByText('Mic off · type to talk').waitFor();
  await input.press('Enter');
  await page.getByText('Working on your request').waitFor();
  await page.getByRole('button', { name: 'End call' }).click();
  await page.waitForFunction('events.at(-1)?.kind === "ended"');
  await released.promise;
  assert.equal(sessions, 1);
  assert.deepEqual(
    frames.filter((f) => f.t === 'orchestrator.voice').map((f) => f.on),
    [true, false],
  );
  assert.deepEqual(
    frames.filter((f) => f.t === 'orchestrator.prompt').map(({ prompt, typed, voice, requestFloor }) => ({ prompt, typed, voice, requestFloor })),
    [{ prompt: 'Check the build', typed: true, voice: true, requestFloor: '@roof' }],
  );
  noKey = true;
  await open();
  await page.waitForFunction('events.at(-1)?.kind === "ended"');
  assert.deepEqual(await events(), ['ready', 'settings', 'ended']);
});
test('at HIGH the dock keeps Gemini’s filler and earlier answers in the transcript rather than hiding them as the reply’s reading', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route('http://localhost/', (route) => route.fulfill({ contentType: 'text/html', body: '<button id="call">Call</button><div id="toasts"></div>' }));
  const highSetup = geminiLiveSetup(undefined, { thinkingLevel: 'HIGH' });
  await ctx.route('http://localhost/api/live/session', (route) => route.fulfill({ json: { token: 'test', model: 'gemini-live-1', tools: [VOICE_TOOLS.think], setup: highSetup, expiresAt: Date.now() + 60_000 } }));
  let geminiSend: ((m: unknown) => void) | undefined;
  await ctx.routeWebSocket('**/*', (ws) => {
    geminiSend = (m) => ws.send(JSON.stringify(m));
    ws.onMessage((data) => {
      const frame = JSON.parse(String(data));
      if (frame.setup) ws.send(JSON.stringify({ setupComplete: {} }));
    });
  });
  await page.goto('http://localhost/');
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { createVoiceCall } from './src/client/voice/call';
          const readers = new Set();
          const worker = { createdAt: 1, sessionId: 's', status: 'idle', workedMs: 0 };
          let entries = [];
          navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError'); };
          const net = {
            onStatus() {},
            onMessage(fn) { readers.add(fn); return () => readers.delete(fn); },
            request() { return Promise.resolve({ ok: true }); },
            send(m) {
              if (m.t !== 'thread.read') return true;
              queueMicrotask(() => readers.forEach((fn) => fn({ ...m, t: 'thread.snapshot', sessionId: 's', hasMore: false, entries })));
              return true;
            },
          };
          const call = createVoiceCall({
            net,
            live: () => true,
            mission: () => ({ orchestrator: { agent: { worker }, settings: { on: true }, team: [] } }),
            geminiSettings: () => {},
            openOrchestrator: () => {},
            answerOrchestrator: () => {},
          });
          document.querySelector('#call').onclick = () => void call.start();
          window.finishTurn = (reply) => {
            worker.status = 'working';
            call.missionChanged();
            entries = [
              { id: '1', seq: 1, role: 'user', text: 'Is Pixel done?', kind: 'text' },
              { id: '2', seq: 2, role: 'assistant', text: reply, kind: 'text' },
            ];
            worker.status = 'idle';
            worker.workedMs = 1000;
            call.missionChanged();
          };`,
    },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.locator('#call').click();
  await page.getByText('Mic off · type to talk').waitFor({ timeout: 3000 });
  geminiSend!({ toolCall: { functionCalls: [{ id: 'c1', name: VOICE_TOOLS.think, args: { request: 'Is Pixel done?' } }] } });
  await page.waitForTimeout(50);
  await page.evaluate("window.finishTurn('Yes, Pixel is done.')");
  await page.locator('.voice-hero-text', { hasText: 'Yes, Pixel is done.' }).waitFor({ timeout: 3000 });
  // Mirror tests/voice-session.test.ts:169-178 — at HIGH, Gemini speaks an earlier turn / filler before the reply.
  geminiSend!({ serverContent: { turnComplete: true } });
  geminiSend!({ serverContent: { outputTranscription: { text: 'The latest commit is' } } });
  await page.waitForTimeout(50);
  geminiSend!({ serverContent: { turnComplete: true } });
  geminiSend!({ serverContent: { outputTranscription: { text: 'Yes, Pixel is done.' } } });
  geminiSend!({ serverContent: { turnComplete: true } });
  await page.waitForTimeout(50);
  const geminiLines = await page.locator('.voice-line.gemini .voice-text').allTextContents();
  assert.deepEqual(geminiLines, ['The latest commit is', 'Yes, Pixel is done.'], 'HIGH must not drop the filler/earlier turn as "Reading the reply"');
});
