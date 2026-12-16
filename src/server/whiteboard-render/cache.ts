import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DrawnMark, RenderImage, RenderKey } from '../whiteboard/render-contract.js';
import { MAX_TILES } from './types.js';

const CACHE_VERSION = 1;
const SAFE_FILE = /^[a-z0-9._-]+$/i;

type CacheMeta = {
  v: 1;
  key: RenderKey;
  rev: number;
  at: number;
  width: number;
  height: number;
  tileHeight: number;
  tileFiles: string[];
  thumbFile?: string;
  capped?: { capPx: number };
  origin?: { x: number; y: number };
  scale?: number;
  marks?: DrawnMark[];
};

export const renderCacheKey = (cardId: string): string => createHash('sha256').update(cardId).digest('hex').slice(0, 32);

const cardDir = (cacheDir: string, cardId: string): string => path.join(cacheDir, renderCacheKey(cardId));

function validKey(k: unknown, cardId: string): k is RenderKey {
  if (!k || typeof k !== 'object') return false;
  const r = k as Record<string, unknown>;
  return r.card === cardId && Number.isSafeInteger(r.content) && Number.isSafeInteger(r.state) && Number.isSafeInteger(r.marks) && Number.isSafeInteger(r.width) && (r.width as number) > 0;
}

function validMeta(raw: unknown, cardId: string): raw is CacheMeta {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Record<string, unknown>;
  if (m.v !== CACHE_VERSION || !validKey(m.key, cardId)) return false;
  if (!Number.isSafeInteger(m.rev) || !Number.isFinite(m.at)) return false;
  if (!Number.isSafeInteger(m.width) || (m.width as number) <= 0 || !Number.isSafeInteger(m.height) || (m.height as number) <= 0) return false;
  if (!Number.isSafeInteger(m.tileHeight) || (m.tileHeight as number) <= 0) return false;
  if (!Array.isArray(m.tileFiles) || m.tileFiles.length < 1 || m.tileFiles.length > MAX_TILES) return false;
  if (!m.tileFiles.every((f) => typeof f === 'string' && SAFE_FILE.test(f))) return false;
  if (m.thumbFile !== undefined && (typeof m.thumbFile !== 'string' || !SAFE_FILE.test(m.thumbFile))) return false;
  return true;
}

export function readCachedRender(cacheDir: string, cardId: string): RenderImage | undefined {
  const dir = cardDir(cacheDir, cardId);
  try {
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8')) as unknown;
    if (!validMeta(meta, cardId)) return undefined;
    const tiles = meta.tileFiles.map((file) => readFileSync(path.join(dir, file)));
    const thumb = meta.thumbFile ? readFileSync(path.join(dir, meta.thumbFile)) : undefined;
    return {
      key: meta.key,
      rev: meta.rev,
      at: meta.at,
      width: meta.width,
      height: meta.height,
      tiles,
      tileHeight: meta.tileHeight,
      ...(meta.capped ? { capped: meta.capped } : {}),
      ...(thumb ? { thumb } : {}),
      ...(meta.origin ? { origin: meta.origin } : {}),
      ...(meta.scale !== undefined ? { scale: meta.scale } : {}),
      ...(meta.marks ? { marks: meta.marks } : {}),
    };
  } catch {
    return undefined;
  }
}

function writeAtomic(file: string, body: Buffer | string): void {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    void (writeFileSync(tmp, body), renameSync(tmp, file));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function writeCachedRender(cacheDir: string, image: RenderImage): void {
  const dir = cardDir(cacheDir, image.key.card);
  const tag = `${image.rev}-${randomBytes(4).toString('hex')}`;
  try {
    mkdirSync(dir, { recursive: true });
    const tileFiles: string[] = [];
    for (let i = 0; i < image.tiles.length; i++) {
      const name = `tile-${i}.${tag}.png`;
      writeAtomic(path.join(dir, name), image.tiles[i]);
      tileFiles.push(name);
    }
    let thumbFile: string | undefined;
    if (image.thumb) {
      thumbFile = `thumb.${tag}.png`;
      writeAtomic(path.join(dir, thumbFile), image.thumb);
    }
    const meta: CacheMeta = {
      v: CACHE_VERSION,
      key: image.key,
      rev: image.rev,
      at: image.at,
      width: image.width,
      height: image.height,
      tileHeight: image.tileHeight,
      tileFiles,
      ...(thumbFile ? { thumbFile } : {}),
      ...(image.capped ? { capped: image.capped } : {}),
      ...(image.origin ? { origin: image.origin } : {}),
      ...(image.scale !== undefined ? { scale: image.scale } : {}),
      ...(image.marks ? { marks: image.marks } : {}),
    };
    writeAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta));
    const keep = new Set<string>(['meta.json', ...tileFiles, ...(thumbFile ? [thumbFile] : [])]);
    for (const entry of readdirSync(dir)) if (!keep.has(entry)) rmSync(path.join(dir, entry), { recursive: true, force: true });
  } catch (err) {
    console.error(`droid-office: couldn't persist Whiteboard render for ${image.key.card}: ${(err as Error).message}`);
  }
}

export function deleteCachedRender(cacheDir: string, cardId: string): void {
  try {
    rmSync(cardDir(cacheDir, cardId), { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

export function pruneCachedRenders(cacheDir: string, keepCardIds: ReadonlySet<string>): void {
  if (!existsSync(cacheDir)) return;
  const keep = new Set([...keepCardIds].map(renderCacheKey));
  try {
    for (const entry of readdirSync(cacheDir)) if (!keep.has(entry)) rmSync(path.join(cacheDir, entry), { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}
