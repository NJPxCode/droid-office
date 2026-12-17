import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';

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
  assert.deepEqual(await page.evaluate('inspect()'), { messages: ['latest', true, 'orchestrator.prompt', 'latest', 43, false], micRequests: 1, states: ['closed', 'closed'] });
  assert.deepEqual(await page.evaluate('window.onClick'), [2, 0], 'both audio contexts resumed before waiting for Gemini, but no permission prompt');

  await page.locator('#call').click();
  await page.getByText('Audio received').waitFor({ timeout: 3000 });
  await page.evaluate('reconnect()');
  await page.locator('.voice-end').click();
  assert.equal(await page.evaluate('window.track.readyState'), 'ended');
  assert.deepEqual(await page.evaluate('inspect().messages.slice(-4)'), ['latest', true, true, false]);
});
