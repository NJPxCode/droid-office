import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CardContent } from '../src/shared/whiteboard.js';
import { WhiteboardStore, cardResponse, respondCard } from '../src/server/whiteboard.js';
import { readBlobRange, statBlob } from '../src/server/whiteboard/storage.js';
const PIXEL = { kind: 'worker' as const, id: 'w1', name: 'Pixel', color: '#ff8800' };
function video(bytes: Buffer): { content: CardContent; hash: string } {
  const hash = createHash('sha256').update(bytes).digest('hex');
  const page = Buffer.from('<!doctype html><video src="clip.mp4"></video>');
  const content: CardContent = {
    entry: 'index.html',
    files: { 'index.html': { hash: createHash('sha256').update(page).digest('hex'), size: page.length, mime: 'text/html; charset=utf-8' }, 'clip.mp4': { hash, size: bytes.length, mime: 'video/mp4' } },
  };
  return { content, hash };
}
test('a range of an unchanged file reads that span and not the blob', async () => {
  const bytes = Buffer.from('abcdefghijklmnopqrstuvwxyz0123456789');
  const { content, hash } = video(bytes);
  const calls: string[] = [];
  const read = (h: string) => (calls.push(`full:${h === hash ? 'video' : 'page'}`), h === hash ? bytes : Buffer.from('<p>page</p>'));
  const readRange = async (_h: string, start: number, length: number) => (calls.push(`range:${start}+${length}`), bytes.subarray(start, start + length));
  const fileSize = async () => (calls.push('stat'), bytes.length);
  const answer = (opts: Parameters<typeof respondCard>[3]) => respondCard(content, 'clip.mp4', read, opts, readRange, fileSize);
  calls.length = 0;
  const start = await answer({ range: 'bytes=0-3' });
  void (assert.equal(start.status, 206), assert.equal(start.headers['content-range'], `bytes 0-3/${bytes.length}`), assert.equal(start.headers['content-length'], '4'), assert.equal(start.body.toString(), 'abcd'));
  void (assert.deepEqual(calls, ['stat', 'range:0+4']), (calls.length = 0));
  const middle = await answer({ range: 'bytes=10-19' });
  void (assert.equal(middle.status, 206), assert.equal(middle.headers['content-range'], `bytes 10-19/${bytes.length}`), assert.equal(middle.body.toString(), bytes.subarray(10, 20).toString()));
  void (assert.deepEqual(calls, ['stat', 'range:10+10']), (calls.length = 0));
  const suffix = await answer({ range: 'bytes=-4' });
  void (assert.equal(suffix.status, 206), assert.equal(suffix.headers['content-range'], `bytes ${bytes.length - 4}-${bytes.length - 1}/${bytes.length}`));
  void (assert.equal(suffix.body.toString(), bytes.subarray(bytes.length - 4).toString()), assert.deepEqual(calls, ['stat', `range:${bytes.length - 4}+4`]), (calls.length = 0));
  const open = await answer({ range: 'bytes=30-' });
  void (assert.equal(open.headers['content-range'], `bytes 30-${bytes.length - 1}/${bytes.length}`), assert.equal(open.body.length, bytes.length - 30), assert.deepEqual(calls, ['stat', `range:30+${bytes.length - 30}`]));
  calls.length = 0;
  const past = await answer({ range: `bytes=${bytes.length}-` });
  void (assert.equal(past.status, 416), assert.equal(past.headers['content-range'], `bytes */${bytes.length}`), assert.equal(past.headers['content-length'], '0'), assert.equal(past.body.length, 0));
  void (assert.deepEqual(calls, ['stat'], 'an unsatisfiable range does not read the file'), (calls.length = 0));
  const head = await answer({ range: 'bytes=2-5', method: 'HEAD' });
  void (assert.equal(head.status, 206), assert.equal(head.headers['content-length'], '4'), assert.equal(head.body.length, 0), assert.deepEqual(calls, ['stat'], 'HEAD names the span and does not read it'));
  calls.length = 0;
  const whole = await answer({});
  void (assert.equal(whole.status, 200), assert.equal(whole.headers['content-length'], String(bytes.length)), assert.ok(!whole.headers['content-range']), assert.deepEqual(whole.body, bytes));
  void (assert.deepEqual(calls, ['full:video'], 'a request with no range is the whole file'), (calls.length = 0));
  const page = await respondCard(content, '', read, { range: 'bytes=0-3' }, readRange, fileSize);
  void (assert.equal(page.status, 206), assert.ok(calls.includes('full:page') && !calls.some((c) => c.startsWith('range') || c === 'stat'), 'the entry page is still composed from the whole blob'));
  assert.deepEqual(page.body, cardResponse(content, '', read, { range: 'bytes=0-3' }).body);
});
test('ranged card answers match the whole-file answers byte for byte', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-wb-range-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, 'checkout');
  const work = path.join(root, 'work');
  void (mkdirSync(checkout, { recursive: true }), mkdirSync(work, { recursive: true }));
  const bytes = Buffer.alloc(4096);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  void (writeFileSync(path.join(work, 'page.html'), '<!doctype html><video src="clip.mp4"></video>'), writeFileSync(path.join(work, 'clip.mp4'), bytes));
  const store = new WhiteboardStore(checkout, { linkPollMs: 60_000, linkDebounceMs: 60_000 });
  t.after(() => store.stop());
  const epoch = store.issueEpoch();
  const applied = store.apply({ epoch, seq: 1, ops: [{ op: 'card.create', card: 'c1', kind: 'html', title: 'Clip', content: { load: { file: path.join(work, 'page.html') } } } as never] }, PIXEL, 'agent');
  assert.equal(applied.kind, 'ack');
  const cap = store.cardCap('c1');
  const size = bytes.length;
  const cases = [
    {},
    { method: 'HEAD' as const },
    { range: 'bytes=0-3' },
    { range: 'bytes=100-149' },
    { range: 'bytes=-7' },
    { range: 'bytes=4000-' },
    { range: 'bytes=10-999999' },
    { range: `bytes=${size}-` },
    { range: 'bytes=2-5', method: 'HEAD' as const },
    { range: 'bytes=0-1,4-5' },
    { range: 'bytes=5-2' },
    { range: 'items=0-1' },
    { range: 'bytes=-' },
  ];
  for (const opts of cases) {
    const live = await store.readCard(cap, 'clip.mp4', opts);
    const full = store.serve(cap, 'clip.mp4', opts);
    void (assert.equal(live?.status, full?.status, JSON.stringify(opts)), assert.deepEqual(live?.headers, full?.headers, JSON.stringify(opts)), assert.deepEqual(live?.body, full?.body, JSON.stringify(opts)));
  }
  const page = await store.readCard(cap, '');
  const served = store.serve(cap, '')!;
  void (assert.equal(page?.status, 200), assert.deepEqual(page?.body, served.body), assert.ok(page!.body.toString().includes('data-droid-office-whiteboard')));
  const etag = store.serve(cap, 'clip.mp4')!.headers.etag!;
  const fresh = await store.readCard(cap, 'clip.mp4', { range: 'bytes=0-1', ifRange: etag });
  const stale = await store.readCard(cap, 'clip.mp4', { range: 'bytes=0-1', ifRange: '"stale"' });
  void (assert.equal(fresh?.status, 206), assert.deepEqual(fresh?.body, bytes.subarray(0, 2)), assert.equal(stale?.status, 200), assert.deepEqual(stale?.body, bytes));
  const again = await store.readCard(cap, 'clip.mp4', { ifNoneMatch: store.serve(cap, 'clip.mp4')!.headers.etag });
  void (assert.equal(again?.status, 304), assert.equal(again?.body.length, 0));
  const pending = store.readCard(cap, 'clip.mp4', { range: 'bytes=10-19' });
  void (assert.equal(store.apply({ epoch, seq: 2, ops: [{ op: 'card.rm', card: 'c1' }] }, PIXEL, 'agent').kind, 'ack'), assert.equal(await store.readCard(cap, 'clip.mp4'), undefined));
  assert.deepEqual((await pending)?.body, bytes.subarray(10, 20), 'removing a card must not invalidate a read already in progress');
});
test('readBlobRange returns the span and does not read the file on the event loop', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'droid-office-wb-span-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.alloc(32 * 1024 * 1024);
  void ((bytes[0] = 1), (bytes[1000] = 2), (bytes[bytes.length / 2] = 3), (bytes[bytes.length - 1] = 4));
  const hash = createHash('sha256').update(bytes).digest('hex');
  void (writeFileSync(path.join(dir, hash), bytes), assert.equal(await statBlob(dir, hash), bytes.length), assert.deepEqual(await readBlobRange(dir, hash, 0, 4), bytes.subarray(0, 4)));
  void (assert.deepEqual(await readBlobRange(dir, hash, 1000, 1024), bytes.subarray(1000, 2024)), assert.deepEqual(await readBlobRange(dir, hash, bytes.length - 4, 4), bytes.subarray(bytes.length - 4)));
  void (assert.equal(await readBlobRange(dir, hash, bytes.length - 2, 8), undefined, 'a short read is not a partial body'), assert.equal(await readBlobRange(dir, 'nope', 0, 1), undefined));
  const fullStarted = performance.now();
  const whole = readFileSync(path.join(dir, hash));
  const fullMs = performance.now() - fullStarted;
  assert.equal(whole.length, bytes.length);
  let minBlockedMs = Infinity;
  for (let i = 0; i < 5; i++) {
    const blockedStarted = performance.now();
    const pending = readBlobRange(dir, hash, 1000, 1024);
    const blockedMs = performance.now() - blockedStarted;
    if (blockedMs < minBlockedMs) minBlockedMs = blockedMs;
    const part = await pending;
    void (assert.equal(part?.[0], 2), assert.equal(part?.length, 1024));
  }
  assert.ok(minBlockedMs * 5 < fullMs || minBlockedMs < 1, `a 1 KB range blocked the loop for at least ${minBlockedMs.toFixed(2)} ms; reading the 32 MB file took ${fullMs.toFixed(2)} ms`);
});
