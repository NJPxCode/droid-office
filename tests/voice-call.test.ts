import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import type { VoiceClientMessage, VoiceSentenceKey, VoiceServerMessage } from '../src/shared/voice-wire.js';
import { fullyPlayedWords } from '../src/client/voice/audio.js';
import { DEFAULT_VOICE_REWRITE_MODEL, defaultVoiceNarrationSettings, VOICE_API, type VoiceSettingsRequest } from '../src/shared/voice-settings.js';

const origin = 'http://127.0.0.1:4677';
const browser = browserStatus();
const skip = !browser.installed && `Chromium is not installed in ${browser.path}`;
const wav = (ms: number) => {
  const rate = 8000;
  const samples = (rate * ms) / 1000;
  const file = Buffer.alloc(44 + samples * 2);
  file.write('RIFF');
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) file.writeInt16LE(Math.round(1000 * Math.sin((Math.PI * i) / 10)), 44 + i * 2);
  return file;
};
const words = [
  { text: 'Read', startMs: 0, endMs: 100 },
  { text: 'this', startMs: 110, endMs: 250 },
  { text: 'aloud', startMs: 250, endMs: 3500 },
];
const history = [
  { messageId: 'first', sentences: [{ sentenceIndex: 0, text: 'The tests passed.' }] },
  { messageId: 'next', sentences: [{ sentenceIndex: 0, text: 'Read this aloud.' }] },
];

test('playback progress counts a word only at or after its end time', () => {
  assert.deepEqual(
    [0, 99, 100, 249, 250, 3499, 3500].map((ms) => fullyPlayedWords(words, ms)),
    [0, 0, 1, 1, 2, 2, 3],
  );
});

function sentences(send: (frame: VoiceServerMessage) => void, key: VoiceSentenceKey, text: string, duration: number, timing?: typeof words) {
  send({ t: 'sentence', ...key, text, ...(timing ? { words: timing } : {}) });
  const audio = wav(duration);
  for (const [chunkIndex, bytes] of [audio.subarray(0, 43), audio.subarray(43)].entries()) {
    send({ t: 'audio', ...key, chunkIndex, final: chunkIndex === 1, format: 'wav', sampleRate: 8000, data: bytes.toString('base64') });
  }
}

test('the web dock types while silent, plays ordered captions, interrupts with progress, replays and hangs up', { skip }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route(`${origin}/`, (route) => route.fulfill({ contentType: 'text/html', body: '<button id="call">Call</button><div id="toasts"></div>' }));
  const inbox = new Map<string, ReturnType<typeof Promise.withResolvers<VoiceClientMessage>>>();
  const frameAfter = (key: string) => {
    const next = Promise.withResolvers<VoiceClientMessage>();
    inbox.set(key, next);
    return next.promise;
  };
  const sent: VoiceClientMessage[] = [];
  let connection: ((frame: VoiceServerMessage) => void) | undefined;
  let socketUrl = '';
  let stale = false;
  await ctx.routeWebSocket('**/ws/voice?**', (ws) => {
    socketUrl = ws.url();
    const send = (frame: VoiceServerMessage) => ws.send(JSON.stringify(frame));
    connection = send;
    ws.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as VoiceClientMessage;
      sent.push(frame);
      inbox.get(frame.t)?.resolve(frame);
      if (frame.t === 'start') {
        send({ t: 'started', startedAt: Date.now() - 65_000, generationId: 'first' });
        send({ t: 'state', phase: 'working', turnId: 'turn1', work: { label: 'Working on your request', paused: false, timed: true, team: [{ name: 'Pixel', floor: 'Office', doing: 'Testing' }], more: 0 } });
      }
      if (frame.t === 'playback-progress' && frame.completed) inbox.get(`complete:${frame.sentenceIndex}`)?.resolve(frame);
      if (frame.t === 'playback-progress' && !frame.completed && frame.wordsHeard === 2) inbox.get('two words')?.resolve(frame);
      if (frame.t === 'history') send({ t: 'history', messages: history });
      if (frame.t === 'interrupt' && stale) {
        sentences(send, { generationId: frame.generationId, messageId: 'new-turn', sentenceIndex: 0 }, 'A newer turn is still speaking.', 2000);
        return;
      }
      if (frame.t === 'interrupt' || frame.t === 'stop-speaking') {
        send({ t: 'playback-reset', generationId: `after-${frame.t}` });
        sentences(send, { generationId: frame.generationId, messageId: 'late', sentenceIndex: 9 }, 'This stale sentence must not play.', 1000);
      }
      if (frame.t === 'replay') {
        send({ t: 'playback-reset', generationId: 'replay' });
        const id = frame.messageId ?? 'next';
        sentences(send, { generationId: 'replay', messageId: id, sentenceIndex: 0 }, id === 'first' ? 'The tests passed.' : 'Read this aloud.', 5000);
      }
    });
  });
  await page.goto(`${origin}/`);
  for (const sheet of ['tokens', 'modals-and-ui-kit', 'voice-call']) await page.addStyleTag({ content: readFileSync(`src/client/styles/${sheet}.css`, 'utf8') });
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { createVoiceCall } from './src/client/voice/call';
        import { setBrowserAuth } from './src/client/token';
        setBrowserAuth('paired-token');
        const call = createVoiceCall({ live: () => true, mission: () => undefined, openOrchestrator() {}, answerOrchestrator() {} });
        document.querySelector('#call').onclick = () => call.start();`,
    },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  const dock = page.getByRole('region', { name: 'Call with the Orchestrator' });
  await dock.getByText('Pixel', { exact: true }).waitFor();
  assert.match(await dock.locator('.voice-time').innerText(), /^1:0[5-9]$/);
  assert.deepEqual(Object.fromEntries(new URL(socketUrl).searchParams), { client: 'dashboard', d: 'paired-token' });
  const input = dock.getByRole('textbox');
  await input.fill('Run the checks');
  const typed = frameAfter('type');
  await input.press('Enter');
  assert.deepEqual(await typed, { t: 'type', text: 'Run the checks' });
  await input.fill('A draft to keep');

  const send = connection!;
  const key = { generationId: 'first', messageId: 'first', sentenceIndex: 0 };
  send({ t: 'message', generationId: 'first', messageId: 'first', replay: false });
  send({ t: 'sentence', ...key, text: 'The tests passed.' });
  const completed = frameAfter('complete:0');
  const wordProgress = frameAfter('two words');
  sentences(send, { generationId: 'first', messageId: 'next', sentenceIndex: 1 }, 'Read this aloud.', 3600, words);
  const caption = dock.locator('.voice-caption');
  assert.equal(await input.isVisible(), true, 'a decoded second sentence does not play ahead of the first');
  sentences(send, key, 'The tests passed.', 720);
  await caption.getByText('The tests passed.').waitFor();
  assert.equal(await input.isVisible(), false);
  assert.deepEqual(await completed, { t: 'playback-progress', ...key, completed: true });
  await caption.getByText('Read this aloud.').waitFor();
  await wordProgress;
  const interrupted = frameAfter('interrupt');
  await dock.getByRole('button', { name: 'Interrupt' }).click();
  assert.deepEqual(await interrupted, { t: 'interrupt', generationId: 'first', turnId: 'turn1', progress: { generationId: 'first', messageId: 'next', sentenceIndex: 1, completed: false, wordsHeard: 2 } });
  assert.equal(await input.inputValue(), 'A draft to keep');
  await input.waitFor();
  assert.equal(await caption.isVisible(), false);

  send({ t: 'history', messages: history });
  await page.setViewportSize({ width: 375, height: 700 });
  const bounds = await dock.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 375);
  const requestedHistory = frameAfter('history');
  await dock.getByRole('button', { name: 'History', exact: true }).click();
  assert.deepEqual(await requestedHistory, { t: 'history' });
  const replayed = frameAfter('replay');
  await dock.getByRole('button', { name: 'Replay 1', exact: true }).click();
  assert.deepEqual(await replayed, { t: 'replay', messageId: 'first' });
  await caption.getByText('The tests passed.').waitFor();
  const stopped = frameAfter('stop-speaking');
  await dock.getByRole('button', { name: 'Stop speaking' }).click();
  assert.deepEqual(await stopped, { t: 'stop-speaking', generationId: 'replay' });
  assert.equal(sent.filter((f) => f.t === 'interrupt').length, 1, 'Stop speaking does not interrupt the turn');
  const last = frameAfter('replay');
  await dock.getByRole('button', { name: 'Replay last' }).click();
  assert.deepEqual(await last, { t: 'replay' });
  await caption.getByText('Read this aloud.').waitFor();
  stale = true;
  await dock.getByRole('button', { name: 'Interrupt' }).click();
  await caption.getByText('A newer turn is still speaking.').waitFor();
  const ended = frameAfter('end');
  await dock.getByRole('button', { name: 'Hang up' }).click();
  assert.deepEqual(await ended, { t: 'end' });
  assert.equal(await dock.isVisible(), false);
  assert.equal(
    sent.some((f) => f.t === 'playback-progress' && f.messageId === 'late'),
    false,
  );
});

test('Quick Send measures the compact bar, keeps its draft and uses the same typed call socket', { skip }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 420, height: 350 });
  const url = `${origin}/quick-call.html`;
  const bundle = buildSync({ entryPoints: ['src/client/voice/quick-call.ts'], bundle: true, write: false }).outputFiles[0].text;
  const typed = Promise.withResolvers<VoiceClientMessage>();
  const ended = Promise.withResolvers<VoiceClientMessage>();
  let roof = '';
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<body class="quick-call"></body>' }));
  await ctx.routeWebSocket('**/ws?**', (ws) => {
    roof = new URL(ws.url()).searchParams.get('floor') ?? '';
    ws.send(JSON.stringify({ t: 'welcome', missionControl: { orchestrator: { settings: { on: true } } } }));
  });
  await ctx.routeWebSocket('**/ws/voice?**', (ws) => {
    assert.equal(new URL(ws.url()).searchParams.get('client'), 'quick-call');
    ws.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as VoiceClientMessage;
      if (frame.t === 'start') ws.send(JSON.stringify({ t: 'started', startedAt: Date.now(), generationId: 'q' } satisfies VoiceServerMessage));
      if (frame.t === 'history') ws.send(JSON.stringify({ t: 'history', messages: history } satisfies VoiceServerMessage));
      if (frame.t === 'type') typed.resolve(frame);
      if (frame.t === 'end') ended.resolve(frame);
    });
  });
  await page.goto(url);
  await page.addScriptTag({ content: bundle });
  assert.equal(await page.locator('.voice-dock').count(), 0, 'opening the WKWebView route in a normal browser does not start a call');
  await page.goto(url);
  for (const sheet of ['tokens', 'modals-and-ui-kit', 'voice-call', 'quick-call']) await page.addStyleTag({ content: readFileSync(`src/client/styles/${sheet}.css`, 'utf8') });
  await page.evaluate(`window.events = []; window.webkit = { messageHandlers: { quickCall: { postMessage: m => events.push(m) } } };`);
  await page.addScriptTag({ content: bundle });
  const input = page.getByRole('textbox');
  await input.fill('Check the build');
  assert.equal(roof, '@roof');
  await page.waitForFunction('events.some(m => m.kind === "layout")');
  const compact = (await page.evaluate('Number(events.find(m => m.kind === "layout").height)')) as number;
  assert.ok(compact > 80 && compact < 200);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Replay 1', exact: true }).waitFor();
  await page.waitForFunction((height) => Number((window as Window & { events?: { height: string }[] }).events?.at(-1)?.height) > height, compact);
  await page.evaluate('dispatchEvent(new Event("quick-fold"))');
  assert.equal(await input.inputValue(), 'Check the build');
  await input.press('Enter');
  assert.deepEqual(await typed.promise, { t: 'type', text: 'Check the build' });
  await page.getByRole('button', { name: 'Hang up' }).click();
  assert.deepEqual(await ended.promise, { t: 'end' });
  await page.waitForFunction('events.at(-1)?.kind === "ended"');
});

test('Voice settings independently choose a voice and personality, preview audio and open provider setup', { skip }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1024, height: 700 });
  let settings = defaultVoiceNarrationSettings();
  let hasRewriteKey = false;
  const requests: { path: string; method: string; body: unknown }[] = [];
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route(`${origin}/`, (route) => route.fulfill({ contentType: 'text/html', body: '<main id="settings-pane-voice"></main>' }));
  await ctx.route(`${origin}/api/**`, async (route) => {
    const req = route.request();
    const { pathname: path } = new URL(req.url());
    const method = req.method();
    const body = req.postDataJSON();
    requests.push({ path, method, body });
    if (path === VOICE_API.settings) {
      if (method === 'POST') {
        const { rewriteKey, ...patch } = body as VoiceSettingsRequest & { rewriteKey?: string };
        settings = { ...settings, ...patch };
        if (rewriteKey !== undefined) hasRewriteKey = Boolean(rewriteKey);
      }
      return route.fulfill({ json: { settings, rewriteConfigured: settings.rewriteModel === DEFAULT_VOICE_REWRITE_MODEL || hasRewriteKey, hasRewriteKey } });
    }
    if (path === VOICE_API.providers)
      return route.fulfill({
        json: {
          providers: [
            { id: 'fish', name: 'Fish Audio', format: 'mp3', sampleRate: 44100, wordTimestamps: false, ready: true },
            { id: 'local', name: 'Local', format: 'wav', sampleRate: 8000, wordTimestamps: true, ready: true },
          ],
          localModels: ['kokoro'],
        },
      });
    if (path === VOICE_API.testPhrase) return route.fulfill({ json: { format: 'wav', sampleRate: 8000, data: wav(500).toString('base64') } });
    if (path === VOICE_API.addProvider || path === VOICE_API.downloadModel) return route.fulfill({ json: { workerId: 'setup-worker', floorId: 'office' } });
    throw new Error(`Unexpected route: ${path}`);
  });
  await page.goto(`${origin}/`);
  for (const sheet of ['tokens', 'modals-and-ui-kit', 'settings-and-pickers']) await page.addStyleTag({ content: readFileSync(`src/client/styles/${sheet}.css`, 'utf8') });
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { voiceRows } from './src/client/ui/settings/voice';
        const pane = voiceRows();
        document.querySelector('main').append(...pane.groups);
        void pane.load();`,
    },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const active = page.getByRole('combobox', { name: 'Active voice profile' });
  await page.getByText('Fish Audio', { exact: true }).waitFor();
  assert.equal(await active.inputValue(), 'shinobu');
  await active.selectOption('plain');
  await page.getByText('Saved for the next call.').waitFor();
  assert.equal(settings.profileId, 'plain');

  await page.getByRole('button', { name: 'New custom profile' }).click();
  await page.getByLabel('Profile name', { exact: true }).fill('Local Logic');
  await page.getByLabel('Provider', { exact: true }).selectOption('local');
  await page.getByLabel('Voice', { exact: true }).fill('voice-1');
  await page.getByLabel('Personality preset').selectOption('logic');
  const personality = page.getByLabel('Personality', { exact: true });
  assert.match(await personality.inputValue(), /high energy/);
  await personality.fill('Clear and conversational.');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await active.locator('option', { hasText: 'Local Logic' }).waitFor({ state: 'attached' });
  assert.deepEqual(
    settings.customProfiles.map(({ provider, voice, personality }) => ({ provider, voice, personality })),
    [{ provider: 'local', voice: 'voice-1', personality: 'Clear and conversational.' }],
  );
  assert.equal(await active.inputValue(), settings.customProfiles[0].id);

  await page.getByRole('button', { name: 'Play test phrase' }).click();
  await page.waitForFunction(() => document.querySelector('audio')?.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA);
  assert.deepEqual(requests.find(({ path }) => path === VOICE_API.testPhrase)?.body, { text: 'The checks are complete. Everything passed.', profileId: settings.profileId });
  const model = page.getByRole('button', { name: 'Rewrite model' });
  assert.match(await model.innerText(), /Muse Ember 1.1/);
  await page.getByText('Rewrite is configured.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Clear key', exact: true }).isVisible(), false);
  await model.click();
  await page.getByLabel('Search rewrite model').fill('z-ai/glm-5.3-flash');
  await page.getByRole('option', { name: /Use z-ai\/glm-5.3-flash/ }).click();
  await page.getByText('Saved for the next call.').waitFor();
  assert.equal(settings.rewriteModel, 'z-ai/glm-5.3-flash');
  await page.getByText('Rewrite is not configured. Calls use plain speech.').waitFor();
  const key = page.getByLabel('Rewrite model key', { exact: true });
  await key.fill('stub-openrouter-key');
  await page.getByRole('button', { name: 'Set key', exact: true }).click();
  await page.getByText('Rewrite is configured.', { exact: true }).waitFor();
  assert.equal(await key.inputValue(), '');
  await key.fill('stub-replacement-key');
  await page.getByRole('button', { name: 'Replace key', exact: true }).click();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[type=password]')?.value === '');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Clear key', exact: true }).click();
  await page.getByText('Rewrite is not configured. Calls use plain speech.').waitFor();
  assert.deepEqual(
    requests.filter(({ path, body }) => path === VOICE_API.settings && body && typeof body === 'object' && 'rewriteKey' in body).map(({ body }) => body),
    [{ rewriteKey: 'stub-openrouter-key' }, { rewriteKey: 'stub-replacement-key' }, { rewriteKey: '' }],
  );

  await page.getByText('Set up a provider', { exact: true }).click();
  await page.getByLabel('What should the setup agent configure?').fill('Set up cloud TTS for PCM WAV.');
  await page.getByRole('button', { name: 'Add provider' }).click();
  const link = page.getByRole('link', { name: 'Open setup agent' });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/dashboard#worker=setup-worker&floor=office&view=thread');
  assert.deepEqual(requests.find(({ path }) => path === VOICE_API.addProvider)?.body, { description: 'Set up cloud TTS for PCM WAV.' });
  await page.getByRole('button', { name: 'Download Kokoro' }).click();
  await page.getByText(/Setup agent hired/).waitFor();
  assert.deepEqual(requests.find(({ path }) => path === VOICE_API.downloadModel)?.body, { model: 'kokoro' });
});
