#!/usr/bin/env node
// Make one real office-hosted Gemini Live call against an office-clone.
//
//   node .agents/skills/voice-call-testing/scripts/call.mjs --clone /tmp/office-clone-XXXX --say "Ask the Orchestrator which model it is running on. Tell it to answer in one short sentence and hire nobody."
//   node .agents/skills/voice-call-testing/scripts/call.mjs --clone /tmp/office-clone-XXXX --wav /tmp/question.wav
//   node .agents/skills/voice-call-testing/scripts/call.mjs --clone /tmp/office-clone-XXXX --type "Which model are you running on? Answer in one short sentence and hire nobody."
//
// The clone must be running. --say uses macOS `say`; --wav accepts mono 16 kHz PCM16. The script
// streams in real time, requires an Orchestrator reply and returned audio, checks the ledger, and
// writes proof.json, events.jsonl and reply.wav under --out (default <clone>/voice-proof).
// It uses same-origin owner access, so the ledger records `web`, not `android`.

import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';

const runFile = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const args = process.argv.slice(2);
const opts = { model: 'claude-haiku-5-5', effort: 'low', timeout: 150, afterReply: 12 };
for (let i = 0; i < args.length; i++) {
  const key = args[i];
  if (key === '--help') opts.help = true;
  else if (['--clone', '--say', '--wav', '--type', '--out', '--model', '--effort', '--timeout', '--after-reply'].includes(key)) opts[key.slice(2)] = args[++i];
  else throw new Error(`Unknown argument: ${key}`);
}
if (opts.help || !opts.clone || [opts.say, opts.wav, opts.type].filter((x) => x !== undefined).length !== 1) {
  console.log(
    readFileSync(new URL(import.meta.url), 'utf8')
      .split('\n')
      .slice(1, 16)
      .map((l) => l.replace(/^\/\/ ?/, ''))
      .join('\n'),
  );
  process.exit(opts.help ? 0 : 1);
}
opts.timeout = Number(opts.timeout);
opts.afterReply = Number(opts.afterReply);
if (!(opts.timeout > 0) || !(opts.afterReply >= 0)) throw new Error('--timeout and --after-reply must be positive numbers');
const clone = path.resolve(opts.clone);
const start = path.join(clone, 'start.sh');
const port = Number(/--port (\d+)/.exec(readFileSync(start, 'utf8'))?.[1]);
if (!port || port === 4600) throw new Error(`Refusing port ${port || '?'}: pass a running office-clone, never the owner's office`);
const out = path.resolve(opts.out ?? path.join(clone, 'voice-proof'));
mkdirSync(out, { recursive: true });
const origin = `http://127.0.0.1:${port}`;
const base = `ws://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const api = async () => {
  const res = await fetch(`${origin}/api/voice/calls`, { headers: { Origin: origin } });
  if (!res.ok) throw new Error(`GET /api/voice/calls returned ${res.status}`);
  return res.json();
};
const wavFile = async () => {
  if (!opts.say) return path.resolve(opts.wav);
  if (process.platform !== 'darwin') throw new Error('--say needs macOS; supply a mono 16 kHz PCM16 file with --wav');
  const file = path.join(out, 'question.wav');
  await runFile('say', ['-o', file, '--data-format=LEI16@16000', opts.say]);
  return file;
};
const pcmFromWav = (file) => {
  const wav = readFileSync(file);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${file} is not a WAV file`);
  let offset = 12;
  let format;
  let pcm;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (offset + 8 + size > wav.length) throw new Error(`${file} has a truncated ${id} chunk`);
    if (id === 'fmt ') format = { tag: wav.readUInt16LE(offset + 8), channels: wav.readUInt16LE(offset + 10), rate: wav.readUInt32LE(offset + 12), bits: wav.readUInt16LE(offset + 22) };
    if (id === 'data') pcm = wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  if (format?.tag !== 1 || format.channels !== 1 || format.rate !== 16000 || format.bits !== 16 || !pcm?.length) throw new Error(`${file} must contain mono 16 kHz PCM16 audio`);
  return pcm;
};
const wavHeader = (bytes) => {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + bytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24);
  h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(bytes, 40);
  return h;
};
const waitMission = (ws, predicate) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Mission Control')), 15000);
    ws.on('message', (data) => {
      const m = JSON.parse(data.toString());
      const state = m.t === 'welcome' ? m.missionControl : m.t === 'missionControl' ? m.state : undefined;
      if (state && predicate(state.orchestrator)) {
        clearTimeout(timer);
        resolve(state.orchestrator);
      }
    });
    ws.on('error', reject);
  });
const setOrchestrator = async (settings) => {
  const ws = new WebSocket(`${base}/ws?name=VoiceCallProof`, { headers: { Origin: origin } });
  await new Promise((resolve, reject) => void (ws.once('open', resolve), ws.once('error', reject)));
  const original = (await waitMission(ws, () => true)).settings;
  ws.send(JSON.stringify({ t: 'orchestrator.set', settings }));
  if (settings.model) await waitMission(ws, (o) => o.settings.model === settings.model && o.settings.effort === settings.effort);
  ws.close();
  return original;
};

const before = await api();
const known = new Set(before.calls.map((c) => c.id));
let previous;
const events = [];
const replies = [];
const heard = [];
const audio = [];
let ready = false;
let ended;
let failure;
const started = Date.now();
const record = (kind, value) => {
  const e = { ms: Date.now() - started, kind, ...value };
  events.push(e);
  if (kind !== 'audio' && kind !== 'state') console.log(`${(e.ms / 1000).toFixed(1).padStart(6)}s ${kind} ${JSON.stringify(value)}`);
};
try {
  previous = await setOrchestrator({ on: true, model: opts.model, effort: opts.effort });
  const pcm = opts.type ? undefined : pcmFromWav(await wavFile());
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/ws/voice`, { headers: { Origin: origin } });
    let silence;
    let hangup;
    let lastState = '';
    const finish = (err) => {
      clearInterval(silence);
      clearTimeout(hangup);
      if (err) reject(err);
      else resolve();
    };
    const stop = () => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'hangup' }));
    };
    const stream = async () => {
      for (let i = 0; i < pcm.length; i += 3200) {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(pcm.subarray(i, i + 3200));
        await sleep(100);
      }
      record('microphone', { bytes: pcm.length, complete: true });
      silence = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(Buffer.alloc(3200)), 100);
    };
    hangup = setTimeout(() => void ((failure ??= new Error(`No completed Orchestrator reply within ${opts.timeout}s`)), stop()), opts.timeout * 1000);
    ws.on('message', (data, binary) => {
      if (binary) {
        audio.push(Buffer.from(data));
        record('audio', { bytes: data.length, total: audio.reduce((n, b) => n + b.length, 0) });
        return;
      }
      const m = JSON.parse(data.toString());
      if (m.t === 'state') {
        const state = `${m.phase}${m.reading ? `/${m.reading}` : ''}${m.cost ? ` ${m.cost}` : ''}${m.work ? ` [${m.work.label}]` : ''}`;
        if (state !== lastState) record('state', { text: (lastState = state) });
        return;
      }
      record(m.t, m);
      if (m.t === 'ready') {
        ready = true;
        if (pcm) void stream();
        else ws.send(JSON.stringify({ t: 'type', text: opts.type }));
      }
      if (m.t === 'heard') heard.push(m.text);
      if (m.t === 'note' && m.text.startsWith('Not sent:')) {
        failure ??= new Error(m.text);
        stop();
      }
      if (m.t === 'reply') {
        replies.push({ text: m.text, update: m.update });
        setTimeout(stop, opts.afterReply * 1000);
      }
      if (m.t === 'ended') {
        ended = m;
        if (m.failed) failure ??= new Error(m.text);
      }
    });
    ws.on('error', (err) => finish(err));
    ws.on('close', (code, reason) => {
      record('closed', { code, reason: reason.toString() });
      finish(failure);
    });
  });
} catch (err) {
  failure ??= err;
} finally {
  if (previous) await setOrchestrator(previous).catch((err) => record('restore-error', { message: err.message }));
}
const ledger = (await api()).calls.find((c) => !known.has(c.id));
if (!ledger) failure ??= new Error('The ledger has no new call');
const checks = {
  ready,
  heard: opts.type ? true : heard.some((x) => x.trim()),
  orchestratorReply: replies.some((r) => r.text !== 'The Orchestrator finished without writing a reply.'),
  returnedAudio: audio.length > 0,
  cleanEnd: ended?.failed === false,
  ledgerEnded: typeof ledger?.endedAt === 'number',
  ledgerAudio: (ledger?.tokens?.outAudio ?? 0) > 0,
};
let cost;
if (ledger && ended) {
  const { formatCost } = await import(pathToFileURL(path.join(repo, 'dist/server/shared/voice-cost.js')).href);
  cost = { ended: ended.text, ledger: ledger.cost, formatted: formatCost(ledger.cost) };
  checks.costMatches = ended.text.includes(cost.formatted);
}
for (const [name, ok] of Object.entries(checks)) if (!ok) failure ??= new Error(`Failed check: ${name}`);
const pcm = Buffer.concat(audio);
writeFileSync(path.join(out, 'reply.wav'), Buffer.concat([wavHeader(pcm.length), pcm]));
writeFileSync(path.join(out, 'events.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
const proof = {
  ok: !failure,
  port,
  via: ledger?.via,
  input: opts.type ? 'typed' : 'spoken',
  model: opts.model,
  effort: opts.effort,
  heard,
  replies,
  audioBytes: pcm.length,
  audioSeconds: pcm.length / 2 / 24000,
  ended,
  ledger,
  cost,
  checks,
};
writeFileSync(path.join(out, 'proof.json'), `${JSON.stringify(proof, null, 2)}\n`);
console.log(JSON.stringify(proof, null, 2));
if (failure) throw failure;
console.log(`PASS: live hosted call proof is in ${out}`);
