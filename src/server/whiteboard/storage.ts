import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { emptyBoard, type Board, type Op, type OpError } from '../../shared/whiteboard.js';
const DAY = 24 * 60 * 60 * 1000;
export const EPOCH_TTL_MS = 14 * DAY;
export const EPOCH_MAX = 1000;
export type EpochEntry = { seq: number; rev: number; at: number; issued: number };
export type OpRecord = { epochs: Record<string, EpochEntry>; horizon: number };
export type Saved = { v: 1; board: Board; record: OpRecord };
export type ApplyOutcome = { kind: 'ack'; rev: number; duplicate?: true } | { kind: 'rejected'; reason: 'invalid'; error: OpError } | { kind: 'rejected'; reason: 'expired' };
export type CrashPoint = 'blobs' | 'temp' | 'rename';
export type ApplySource = 'window' | 'agent' | 'office';
export type Lease = { hashes: string[]; until?: number };
export const macText = (secret: Buffer, text: string): string => createHmac('sha256', secret).update(text).digest('base64url');
export function issueSignedEpoch(secret: Buffer, now: number): string {
  const body = `${now.toString(36)}.${randomBytes(9).toString('base64url')}`;
  return `${body}.${macText(secret, `epoch:${body}`).slice(0, 16)}`;
}
export function verifyEpochIssued(secret: Buffer, epoch: string): number | undefined {
  const m = /^([0-9a-z]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{16})$/.exec(epoch);
  if (!m) return undefined;
  const want = Buffer.from(macText(secret, `epoch:${m[1]}.${m[2]}`).slice(0, 16));
  const got = Buffer.from(m[3]);
  return want.length !== got.length || !timingSafeEqual(want, got) ? undefined : Number.parseInt(m[1], 36);
}
export function nextOpRecord(record: OpRecord, now: number, opts: { epochTtlMs?: number; epochMax?: number }, applied?: { epoch: string; seq: number; issued: number; rev: number }): OpRecord {
  const epochs = { ...record.epochs };
  let horizon = record.horizon;
  if (applied) epochs[applied.epoch] = { seq: applied.seq, rev: applied.rev, at: now, issued: applied.issued };
  const ttl = opts.epochTtlMs ?? EPOCH_TTL_MS;
  const max = opts.epochMax ?? EPOCH_MAX;
  const drop = (id: string) => void ((horizon = Math.max(horizon, epochs[id].issued)), delete epochs[id]);
  for (const id of Object.keys(epochs)) if (now - epochs[id].at > ttl) drop(id);
  const ids = Object.keys(epochs).sort((a, b) => epochs[a].at - epochs[b].at);
  while (ids.length > max) drop(ids.shift()!);
  return { epochs, horizon };
}
export function checkBatchFiles(ops: Op[], blobs: Map<string, Buffer>, getBlobSize: (hash: string) => number | undefined): OpError | undefined {
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i] as Record<string, any>;
    if (!o || typeof o !== 'object') continue;
    const refs: { ref: unknown; what: string }[] = [];
    if ((o.op === 'card.create' || o.op === 'card.content') && o.content && typeof o.content === 'object' && o.content.files && typeof o.content.files === 'object')
      for (const [p, ref] of Object.entries(o.content.files)) refs.push({ ref, what: `content.files["${p}"]` });
    if ((o.op === 'picture.add' || o.op === 'picture.file') && o.file) refs.push({ ref: o.file, what: 'file' });
    for (const { ref, what } of refs) {
      if (!ref || typeof ref !== 'object') continue;
      const { hash, size } = ref as { hash?: unknown; size?: unknown };
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) continue;
      const pending = blobs.get(hash);
      const real = pending ? pending.length : getBlobSize(hash);
      if (real === undefined)
        return {
          index: i,
          op: o.op,
          reason: `${what} (${hash.slice(0, 12)}…) isn't a file the board holds; upload it first`,
          message: `Operation ${i} (${o.op}) failed: ${what} (${hash.slice(0, 12)}…) isn't a file the board holds; upload it first. Nothing was changed.`,
        };
      if (real !== size) return { index: i, op: o.op, reason: `${what} is ${real} bytes, not ${String(size)}`, message: `Operation ${i} (${o.op}) failed: ${what} is ${real} bytes, not ${String(size)}. Nothing was changed.` };
    }
  }
  return undefined;
}
export function loadOrCreateKey(dir: string): Buffer {
  const file = path.join(dir, 'key');
  if (existsSync(file)) {
    let reason: string;
    try {
      const k = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
      if (k.length === 32) return k;
      reason = 'it is not a 32-byte hex key';
    } catch (err) {
      reason = (err as Error).message;
    }
    const kept = `${file}.unreadable-${Date.now()}`;
    try {
      renameSync(file, kept);
    } catch {}
    console.error(`[whiteboard] ${file} couldn't be read (${reason}); kept it as ${kept} and made a new key. Open card windows reload; agents' Whiteboard tool calls must be made again.`);
  }
  const k = randomBytes(32);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, k.toString('hex'), { mode: 0o600 });
  const fd = openSync(tmp, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return renameSync(tmp, file), k;
}
export function loadSavedBoard(file: string): Saved {
  const fresh: Saved = { v: 1, board: emptyBoard(), record: { epochs: {}, horizon: 0 } };
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return fresh;
  }
  try {
    const s = JSON.parse(text) as Saved;
    if (s?.v !== 1 || !s.board || !Array.isArray(s.board.cards) || !s.record || typeof s.record.epochs !== 'object') throw new Error('not a Whiteboard file');
    return s;
  } catch (err) {
    const aside = `${file}.unreadable-${Date.now()}`;
    return console.error(`droid-office: the Whiteboard in ${file} can't be read (${(err as Error).message}); it was moved to ${aside} and the board starts empty`), renameSync(file, aside), fresh;
  }
}
export function cleanupTempFiles(file: string, blobDir: string): void {
  rmSync(`${file}.tmp`, { force: true });
  for (const name of readdirSync(blobDir)) if (name.endsWith('.tmp')) rmSync(path.join(blobDir, name), { force: true });
}
export const blobPath = (blobDir: string, hash: string): string => path.join(blobDir, hash);
export function blobSize(blobDir: string, hash: string): number | undefined {
  try {
    return statSync(blobPath(blobDir, hash)).size;
  } catch {
    return undefined;
  }
}
const BLOB_HASH = /^[0-9a-f]{64}$/;
export function readBlobFile(blobDir: string, hash: string): Buffer | undefined {
  if (!BLOB_HASH.test(hash)) return undefined;
  try {
    return readFileSync(blobPath(blobDir, hash));
  } catch {
    return undefined;
  }
}
export async function statBlob(blobDir: string, hash: string): Promise<number | undefined> {
  if (!BLOB_HASH.test(hash)) return undefined;
  try {
    return (await stat(blobPath(blobDir, hash))).size;
  } catch {
    return undefined;
  }
}
export async function readBlobRange(blobDir: string, hash: string, start: number, length: number): Promise<Buffer | undefined> {
  if (!BLOB_HASH.test(hash) || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0) return undefined;
  if (length === 0) return Buffer.alloc(0);
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(blobPath(blobDir, hash), 'r');
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await fh.read(buf, got, length - got, start + got);
      if (bytesRead === 0) return undefined;
      got += bytesRead;
    }
    return buf;
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => {});
  }
}
export function writeBlobs(blobDir: string, blobs: Map<string, Buffer>): void {
  let wrote = false;
  for (const [hash, body] of blobs) {
    const dest = blobPath(blobDir, hash);
    if (existsSync(dest)) continue;
    const tmp = path.join(blobDir, `.${hash}.${randomBytes(4).toString('hex')}.tmp`);
    void (writeDurable(tmp, body), renameSync(tmp, dest), (wrote = true));
  }
  if (wrote) fsyncDir(blobDir);
}
export function commitBoard(paths: { dir: string; blobDir: string; file: string }, board: Board, record: OpRecord, blobs: Map<string, Buffer>, crash?: (point: CrashPoint) => void): void {
  void (writeBlobs(paths.blobDir, blobs), crash?.('blobs'));
  const tmp = `${paths.file}.tmp`;
  void (writeDurable(tmp, Buffer.from(JSON.stringify({ v: 1, board, record } satisfies Saved))), crash?.('temp'), renameSync(tmp, paths.file), fsyncDir(paths.dir), crash?.('rename'));
}
export function collectUnusedBlobs(blobDir: string, board: Board, leases: Map<number, Lease>, now: number): void {
  const keep = new Set<string>();
  for (const c of board.cards) {
    for (const f of Object.values(c.content?.files ?? {})) keep.add(f.hash);
    for (const p of c.pictures) keep.add(p.file.hash);
  }
  for (const [id, l] of leases)
    if (l.until !== undefined && l.until <= now) leases.delete(id);
    else for (const h of l.hashes) keep.add(h);
  let names: string[];
  try {
    names = readdirSync(blobDir);
  } catch {
    return;
  }
  for (const name of names) if (/^[0-9a-f]{64}$/.test(name) && !keep.has(name)) rmSync(blobPath(blobDir, name), { force: true });
}
export function writeDurable(file: string, body: Buffer): void {
  const fd = openSync(file, 'w', 0o600);
  try {
    let off = 0;
    while (off < body.length) off += writeSync(fd, body, off, body.length - off);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function fsyncDir(dir: string): void {
  let fd: number | undefined;
  try {
    void ((fd = openSync(dir, 'r')), fsyncSync(fd));
  } catch {
    // Windows can't open a folder to fsync it; its renames are durable without it.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
