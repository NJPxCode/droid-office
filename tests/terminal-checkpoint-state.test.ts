import assert from 'node:assert/strict';
import test from 'node:test';
import { TerminalMirror } from '../src/client/term-mirror.js';
import { KittyGraphicsStore } from '../src/shared/kitty.js';
import { TERMINAL_CHECKPOINT_FORMAT } from '../src/shared/terminal-snapshot.js';
import { VtScanner } from '../src/shared/vt-scanner.js';
test('the stream scanner carries split CSI, OSC and Kitty input across a checkpoint', () => {
  const streams = ['\x1b[38;2;1;2;3mcolor', '\x1b]8;;https://example.org\x1b\\link', '\x1b_Ga=T,f=24,s=1,v=1;AQID\x1b\\x', '\x1b[;12\x07H'];
  for (const stream of streams)
    for (let split = 0; split <= stream.length; split++) {
      const host = new VtScanner();
      let result = '';
      const emit = (data: string) => (result += data);
      host.write(stream.slice(0, split), emit);
      const checkpoint = JSON.stringify(host.checkpoint());
      const client = new VtScanner();
      void (client.restore(checkpoint === undefined ? undefined : JSON.parse(checkpoint)), client.write(stream.slice(split), emit));
      let expected = '';
      void (new VtScanner().write(stream, (data) => (expected += data)), assert.equal(result, expected, `split at ${split} in ${JSON.stringify(stream)}`), assert.equal(client.checkpoint(), undefined));
    }
});
test('the restored prefix of an OSC 52 write cannot grant clipboard access', () => {
  const host = new VtScanner();
  host.write('\x1b]52;c;', () => assert.fail('unfinished OSC was delivered'));
  const client = new VtScanner();
  void (client.restore(host.checkpoint()), client.suppressOscInWrite(52, 0));
  const received: string[] = [];
  void (client.registerOscHandler(52, (str) => (received.push(str), true)), client.write('cHJldmlvdXM=\x07\x1b]52;c;bGl2ZQ==\x07', (str) => assert.fail(`unexpected native write ${str}`)));
  assert.deepEqual(received, ['c;bGl2ZQ==']);
});
test('Kitty resources, auto IDs and a pending image upload survive a JSON checkpoint', () => {
  const host = new KittyGraphicsStore();
  void (assert.equal(host.checkpoint(), undefined), host.processApc('a=t,f=24,s=1,v=1;AQID'), host.processApc('a=T,f=24,s=1,v=1,m=1;BA'));
  const client = new KittyGraphicsStore();
  void (client.restore(JSON.parse(JSON.stringify(host.checkpoint()))), assert.equal(JSON.stringify(client.get(0x7f000001)), JSON.stringify(host.get(0x7f000001))));
  const finished = client.processApc('m=0;UG');
  void (assert.deepEqual(finished, host.processApc('m=0;UG')), assert.equal(client.get(0x7f000002)?.data, 'BAUG'), assert.equal(JSON.stringify(client.checkpoint()), JSON.stringify(host.checkpoint())));
});
test('mirror restores only the latest checkpoint and drains only its later output', () => {
  const writes: string[] = [];
  const callbacks: (() => void)[] = [];
  const mirror = new TerminalMirror(
    {
      reset: () => assert.fail('checkpoint must not be replayed'),
      resize: (cols, rows) => writes.push(`${cols}x${rows}`),
      restoreCheckpoint: (snapshot) => writes.push(`restore ${snapshot.data}`),
      write: (data, done) => {
        if (data) writes.push(data);
        if (done) callbacks.push(done);
      },
    },
    () => writes.push('ready'),
    () => assert.fail('requesting a repeat checkpoint'),
  );
  const before = { format: TERMINAL_CHECKPOINT_FORMAT, data: 'old', cols: 80, rows: 24 } as const;
  void (mirror.snapshot(before), mirror.data('stale suffix'), mirror.geometry(80, 50), mirror.snapshot({ ...before, data: 'current' }), mirror.data('before resize'), mirror.geometry(120, 30));
  void (mirror.data('after resize'), assert.equal(mirror.ready, false));
  while (callbacks.length) callbacks.shift()!();
  void (assert.deepEqual(writes, ['restore current', 'before resize', '120x30', 'after resize', 'ready']), assert.equal(mirror.ready, true), mirror.geometry(100, 20), assert.equal(writes.at(-1), '100x20'));
});
test('a rejected checkpoint drops buffered output and releases the held paint', () => {
  const lifecycle: string[] = [];
  const mirror = new TerminalMirror(
    {
      reset: () => assert.fail('a bad checkpoint is not text'),
      resize: () => assert.fail('never resize around a bad checkpoint'),
      restoreCheckpoint: () => {
        throw new Error('invalid');
      },
      holdSnapshot: () => () => lifecycle.push('released'),
      write: (text, done) => void (assert.equal(text, ''), done?.()),
    },
    () => assert.fail('no input until restored'),
    () => assert.fail('do not retry a corrupt checkpoint in a loop'),
    () => {},
    () => lifecycle.push('failed'),
  );
  void (mirror.snapshot({ format: TERMINAL_CHECKPOINT_FORMAT, data: 'invalid', cols: 80, rows: 24 }), mirror.data('not shown'), mirror.geometry(120, 40), assert.deepEqual(lifecycle, ['released', 'failed']));
  assert.equal(mirror.ready, false);
});
