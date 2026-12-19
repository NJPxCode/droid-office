import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { VoiceTranscript, type NarrationMessage } from '../src/server/voice-transcript.js';
import { WorkerThreadReader, type ThreadSession } from '../src/server/worker-thread.js';

const record = (id: string, role: 'user' | 'assistant', content: unknown, visibility?: string) => `${JSON.stringify({ type: 'message', id, timestamp: '2026-12-18T12:00:00.000Z', message: { role, content, visibility } })}\n`;

test('a call narrates complete, grouped, visible root records after arming, once across appends and rewind', async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), 'office-transcript-voice-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = path.join(base, 'checkout');
  const root = path.join(base, 'sessions');
  const folder = path.join(root, cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(cwd);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, 'root.jsonl');
  const before = record('before', 'assistant', 'Do not read existing history.');
  const request = record('q', 'user', 'Summarize the release.');
  const one = record('visible', 'assistant', [
    { type: 'text', text: 'Three tests passed.' },
    { type: 'thinking', thinking: 'Not visible.' },
    { type: 'text', text: 'I did not merge.' },
  ]);
  await writeFile(file, before + request);
  const received: NarrationMessage[] = [];
  const rewinds: ReadonlySet<string>[] = [];
  const waiting = new Map<string, (message: NarrationMessage) => void>();
  const next = (id: string) => new Promise<NarrationMessage>((resolve) => waiting.set(id, resolve));
  const transcript = new VoiceTranscript(
    {
      reader: new WorkerThreadReader(root),
      source: () => ({ sessionId: 'root', cwd, transcript: file }),
      message: (m) => void (received.push(m), waiting.get(m.id)?.(m)),
      rewound: (known) => void rewinds.push(known),
    },
    Date.parse('2026-12-18T12:00:10.000Z'),
  );
  t.after(() => transcript.close());
  await transcript.start();
  const visible = next('root:visible');
  const hidden = record('hidden', 'assistant', 'Do not speak.', 'model_only');
  await appendFile(file, hidden + one.slice(0, -1));
  const read = new WorkerThreadReader(root).narrationCursor({ sessionId: 'root', cwd, transcript: file });
  assert.equal(
    (await read()).records.some((r) => r.id === 'visible'),
    false,
    'no record before its newline',
  );
  await appendFile(file, '\n');
  transcript.wake();
  assert.deepEqual(await visible, { id: 'root:visible', text: 'Three tests passed.\nI did not merge.', request: 'Summarize the release.' });
  const final = next('root:final');
  const tmp = path.join(folder, 'replacement');
  await writeFile(tmp, before + request + record('final', 'assistant', 'No new failures.'));
  await rename(tmp, file);
  transcript.wake();
  assert.equal((await final).text, 'No new failures.');
  assert.equal(rewinds.length, 1);
  assert.equal(rewinds[0].has('root:visible'), false);
  assert.deepEqual(
    received.map((m) => m.id),
    ['root:visible', 'root:final'],
  );
});

test('id-less records survive relocated offsets and do not shadow new records at the same offset', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-voice-id-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'root.jsonl');
  const row = (text: string) => record('', 'assistant', text);
  const padding = record('padding', 'user', 'A prompt that changes the record offsets.');
  await writeFile(file, padding);
  const read = new WorkerThreadReader(dir).narrationCursor({ sessionId: 'root', cwd: dir, transcript: file });
  assert.equal((await read()).records.length, 1);
  await appendFile(file, row('The blue compass is ready.') + row('The blue compass is ready.'));
  const initial = (await read()).records;
  assert.notEqual(initial[0].id, initial[1].id);
  const replacement = path.join(dir, 'replacement');
  await writeFile(replacement, row('The blue compass is ready.') + row('The blue compass is ready.') + row('The amber label is ready.'));
  await rename(replacement, file);
  const rebuild = await read();
  assert.equal(rebuild.rebuilt, true);
  assert.deepEqual(rebuild.records.slice(0, 2), initial);
  assert.ok(!initial.some(({ id }) => id === rebuild.records[2].id));
});

test('a call with no session at start arms at the first available transcript', { timeout: 2000 }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-voice-arm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'root.jsonl');
  let source: ThreadSession | undefined;
  const reader = new WorkerThreadReader(dir);
  const firstRead = Promise.withResolvers<void>();
  const heard = Promise.withResolvers<void>();
  const messages: string[] = [];
  const transcript = new VoiceTranscript(
    {
      source: () => source,
      reader: {
        narrationCursor(session) {
          const read = reader.narrationCursor(session);
          return async () => {
            const result = await read();
            if (result.file) firstRead.resolve();
            return result;
          };
        },
      },
      message(message) {
        messages.push(message.id);
        if (message.id === 'root:live') heard.resolve();
      },
      rewound() {},
    },
    Date.parse('2026-12-18T11:59:50.000Z'),
  );
  t.after(() => transcript.close());
  await transcript.start();
  await writeFile(file, record('existing', 'assistant', 'Already committed when the source appeared.'));
  source = { sessionId: 'root', cwd: dir, transcript: file };
  transcript.wake();
  await firstRead.promise;
  await appendFile(file, record('live', 'assistant', 'This message is new.'));
  transcript.wake();
  await heard.promise;
  assert.deepEqual(messages, ['root:live']);
});
