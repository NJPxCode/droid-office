import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DROP_MAX_BYTES, PROMPT_IMAGE_ID } from '../shared/drops.js';
import type { ThreadImage } from '../shared/worker-thread.js';
const STAGED = 'staged';
const PICTURE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
export const DROP_NAME = '[0-9a-f]{8}-[\\w.-]{1,120}';
const DROP_NAME_ONLY = new RegExp(`^${DROP_NAME}$`);
export type SharedDropImages = { get(id: string): { body: Buffer; name: string; mimeType: string; ext: string } | undefined };
export class DropStore {
  private dir: string;
  private shared?: SharedDropImages;
  constructor(dataDir: string, shared?: SharedDropImages) {
    void ((this.dir = path.join(dataDir, 'drops')), (this.shared = shared));
  }
  setShared(shared: SharedDropImages | undefined) {
    this.shared = shared;
  }
  hasImage(id: string): boolean {
    return Boolean(this.staged(id) || this.shared?.get(id));
  }
  save(workerId: string, name: string, type: string, body: Buffer): string | undefined {
    const dir = this.folder(workerId);
    if (!dir) return undefined;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${randomBytes(4).toString('hex')}-${dropName(name, type)}`);
      return writeFileSync(file, body, { mode: 0o600, flag: 'wx' }), file;
    } catch {
      return undefined;
    }
  }
  remove(workerId: string) {
    const dir = this.folder(workerId);
    try {
      if (dir) rmSync(dir, { recursive: true, force: true });
    } catch {
      // already gone
    }
  }
  prune(keep: Set<string>) {
    try {
      for (const id of readdirSync(this.dir)) if (id !== STAGED && !keep.has(id)) this.remove(id);
    } catch {
      // no folder yet
    }
  }
  stage(name: string, body: Buffer): string | undefined {
    const ext = pictureExt(body);
    if (!ext) return undefined;
    const id = randomBytes(8).toString('hex');
    const dir = path.join(this.dir, STAGED, id);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stem = dropName(name, '').replace(/\.[^.]*$/, '');
      return writeFileSync(path.join(dir, `${stem}${ext}`), body, { mode: 0o600, flag: 'wx' }), id;
    } catch {
      return undefined;
    }
  }
  unstage(ids: readonly string[]) {
    for (const id of ids) {
      if (!PROMPT_IMAGE_ID.test(id)) continue;
      try {
        rmSync(path.join(this.dir, STAGED, id), { recursive: true, force: true });
      } catch {
        // already gone
      }
    }
  }
  adopt(workerId: string, ids: readonly string[]): string[] {
    const paths: string[] = [];
    for (const id of ids) {
      const file = this.staged(id);
      if (file) {
        let body: Buffer;
        try {
          body = readFileSync(file);
        } catch {
          continue;
        }
        const kept = this.save(workerId, path.basename(file), '', body);
        if (kept) paths.push(kept);
        continue;
      }
      const shared = this.shared?.get(id);
      if (!shared) continue;
      const kept = this.save(workerId, shared.name, shared.mimeType, shared.body);
      if (kept) paths.push(kept);
    }
    return paths;
  }
  stagedPicture(id: string): { body: Buffer; ext: string } | undefined {
    const file = this.staged(id);
    if (file)
      try {
        const body = readFileSync(file);
        const ext = pictureExt(body);
        return ext ? { body, ext } : undefined;
      } catch {
        return undefined;
      }
    const shared = this.shared?.get(id);
    if (!shared?.body.length || shared.body.length > DROP_MAX_BYTES) return undefined;
    const ext = pictureExt(shared.body);
    return ext ? { body: shared.body, ext } : undefined;
  }
  picture(workerId: string, name: string): { body: Buffer; type: ThreadImage['type'] } | undefined {
    const dir = this.folder(workerId);
    if (!dir || !DROP_NAME_ONLY.test(name)) return undefined;
    try {
      const body = readFileSync(path.join(dir, name));
      const type = pictureType(body);
      return type ? { body, type } : undefined;
    } catch {
      return undefined;
    }
  }
  private staged(id: string): string | undefined {
    if (!PROMPT_IMAGE_ID.test(id)) return undefined;
    const dir = path.join(this.dir, STAGED, id);
    try {
      const [name] = readdirSync(dir);
      return name ? path.join(dir, name) : undefined;
    } catch {
      return undefined;
    }
  }
  folder(workerId: string): string | undefined {
    return /^[\w-]{1,64}$/.test(workerId) ? path.join(this.dir, workerId) : undefined;
  }
}
export const isDropName = (name: string): boolean => DROP_NAME_ONLY.test(name);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const startsWith = (body: Uint8Array, at: number, text: string) => [...text].every((c, i) => body[at + i] === c.charCodeAt(0));
export function pictureType(body: Uint8Array): ThreadImage['type'] | undefined {
  if (body.length > 8 && PNG_SIGNATURE.every((b, i) => body[i] === b)) return 'image/png';
  if (body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  if (body.length > 6 && (startsWith(body, 0, 'GIF87a') || startsWith(body, 0, 'GIF89a'))) return 'image/gif';
  return body.length > 12 && startsWith(body, 0, 'RIFF') && startsWith(body, 8, 'WEBP') ? 'image/webp' : undefined;
}
export function pictureExt(body: Uint8Array): string | undefined {
  const type = pictureType(body);
  return type && PICTURE_EXT[type];
}
export function dropName(name: string, type: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const ext =
    dot > 0
      ? base
          .slice(dot)
          .toLowerCase()
          .replace(/[^.a-z0-9]/g, '')
          .slice(0, 12)
      : '';
  const stem = (dot > 0 ? base.slice(0, dot) : base)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return `${stem || 'file'}${ext.length > 1 ? ext : (PICTURE_EXT[type.split(';')[0].trim().toLowerCase()] ?? '')}`;
}
