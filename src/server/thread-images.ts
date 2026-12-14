import { open } from 'node:fs/promises';
import path from 'node:path';
import { splitImages } from '../shared/drops.js';
import type { ThreadImage } from '../shared/worker-thread.js';
import { DROP_NAME, isDropName, pictureType } from './drops.js';
const TYPES = new Set<ThreadImage['type']>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_ID = /^(\d{1,15})\.(\d{1,4})\.(\d{1,4}|x)\.([0-9a-f]{8})$/;
export const IMAGES_PER_ENTRY = 16;
export const DROP_IMAGE_ID = new RegExp(`^drop\\.(${DROP_NAME})$`);
const HEADER_BYTES = 256 * 1024;
export type ImageAddress = { offset: number; part: number; sub?: number; hash: string };
export function imageAddress(id: string): ImageAddress | undefined {
  const m = IMAGE_ID.exec(id);
  return !m ? undefined : { offset: Number(m[1]), part: Number(m[2]), ...(m[3] === 'x' ? {} : { sub: Number(m[3]) }), hash: m[4] };
}
function hash(data: string): string {
  let h = 2166136261;
  for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}
const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const ascii = (b: Uint8Array, i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
export const isImage = (bytes: Uint8Array, type: ThreadImage['type']): boolean => pictureType(bytes) === type;
function quarterTurned(bytes: Uint8Array, at: number, segmentEnd: number): boolean {
  const tiff = at + 10;
  const end = Math.min(segmentEnd, bytes.length);
  if (!ascii(bytes, at + 4, 'Exif\0\0')) return false;
  const little = ascii(bytes, tiff, 'II');
  if (!little && !ascii(bytes, tiff, 'MM')) return false;
  const u16 = little ? u16le : u16be;
  const ifd = tiff + (little ? u32le : u32be)(bytes, tiff + 4);
  if (ifd + 2 > end) return false;
  for (let k = 0, n = u16(bytes, ifd); k < n; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 12 > end) return false;
    if (u16(bytes, entry) === 0x0112) return u16(bytes, entry + 8) >= 5 && u16(bytes, entry + 8) <= 8;
  }
  return false;
}
export function imageSize(bytes: Uint8Array, type: ThreadImage['type']): { width: number; height: number } | undefined {
  let size: { width: number; height: number } | undefined;
  if (type === 'image/png' && ascii(bytes, 12, 'IHDR')) size = { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  else if (type === 'image/gif') size = { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  else if (type === 'image/webp') {
    if (ascii(bytes, 12, 'VP8 ')) size = { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
    else if (ascii(bytes, 12, 'VP8L')) {
      const [b0, b1, b2, b3] = bytes.subarray(21, 25);
      size = { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    } else if (ascii(bytes, 12, 'VP8X')) size = { width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
  } else if (type === 'image/jpeg') {
    let turned = false;
    for (let i = 2; i + 9 < bytes.length; ) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        i += 2;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const [width, height] = [u16be(bytes, i + 7), u16be(bytes, i + 5)];
        size = turned ? { width: height, height: width } : { width, height };
        break;
      }
      if (marker === 0xe1 && !turned) turned = quarterTurned(bytes, i, i + 2 + u16be(bytes, i + 2));
      i += 2 + u16be(bytes, i + 2);
    }
  }
  return size && size.width > 0 && size.height > 0 && size.width <= 65_535 && size.height <= 65_535 ? size : undefined;
}
async function dropImage(file: string, drops: string): Promise<ThreadImage | undefined> {
  const name = path.basename(file);
  if (!path.isAbsolute(file) || path.dirname(path.resolve(file)) !== path.resolve(drops) || !isDropName(name)) return undefined;
  const handle = await open(file, 'r').catch(() => undefined);
  if (!handle) return undefined;
  try {
    const bytes = Buffer.alloc(HEADER_BYTES);
    const head = bytes.subarray(0, (await handle.read(bytes, 0, HEADER_BYTES, 0)).bytesRead);
    const type = pictureType(head);
    return type ? { id: `drop.${name}`, type, ...imageSize(head, type) } : undefined;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}
export async function promptPictures(text: string, drops: string | undefined): Promise<{ text: string; images: ThreadImage[] } | undefined> {
  const split = splitImages(text);
  if (!split || !drops || split.paths.length > IMAGES_PER_ENTRY) return undefined;
  const images = await Promise.all(split.paths.map((file) => dropImage(file, drops)));
  return images.every((image) => !!image) ? { text: split.text, images: images as ThreadImage[] } : undefined;
}
type Picture = { type: ThreadImage['type']; data: string };
function picture(value: unknown): Picture | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const part = value as Record<string, unknown>;
  const source = part.source && typeof part.source === 'object' ? (part.source as Record<string, unknown>) : {};
  const type = source.media_type as ThreadImage['type'];
  return part.type !== 'image' || source.type !== 'base64' || !TYPES.has(type) || typeof source.data !== 'string' || !BASE64.test(source.data) ? undefined : { type, data: source.data };
}
export function imageRef(value: unknown, at: string): ThreadImage | undefined {
  const found = picture(value);
  if (!found) return undefined;
  const bytes = Buffer.from(found.data, 'base64');
  return !isImage(bytes, found.type) ? undefined : { id: `${at}.${hash(found.data)}`, type: found.type, ...imageSize(bytes, found.type) };
}
export function imageAt(record: unknown, address: ImageAddress): { type: ThreadImage['type']; body: Buffer } | undefined {
  const row = record && typeof record === 'object' ? (record as Record<string, unknown>) : {};
  const message = row.message && typeof row.message === 'object' ? (row.message as Record<string, unknown>) : {};
  if (row.type !== 'message' || !Array.isArray(message.content)) return undefined;
  let value: unknown = message.content[address.part];
  if (address.sub !== undefined) {
    const result = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    if (result.type !== 'tool_result' || !Array.isArray(result.content)) return undefined;
    value = result.content[address.sub];
  }
  const found = picture(value);
  if (!found || hash(found.data) !== address.hash) return undefined;
  const body = Buffer.from(found.data, 'base64');
  return isImage(body, found.type) ? { type: found.type, body } : undefined;
}
