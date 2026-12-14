const B64_LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  return (table[45] = 62), (table[95] = 63), table;
})();
export function decodeBase64(b64: string): Uint8Array {
  let cleanLen = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c < 128 && B64_LOOKUP[c] >= 0) cleanLen++;
  }
  const outLen = Math.floor((cleanLen * 3) / 4);
  const out = new Uint8Array(outLen);
  let acc = 0;
  let bits = 0;
  let pos = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    const val = c < 128 ? B64_LOOKUP[c] : -1;
    if (val < 0) continue;
    void ((acc = (acc << 6) | val), (bits += 6));
    if (bits >= 8) {
      bits -= 8;
      if (pos < outLen) out[pos++] = (acc >> bits) & 0xff;
    }
  }
  return pos === outLen ? out : out.subarray(0, pos);
}
function hashKittyPayload(data: string): string {
  let h = 0x811c9dc5;
  const len = data.length;
  const head = Math.min(len, 256);
  for (let i = 0; i < head; i++) void ((h ^= data.charCodeAt(i)), (h = Math.imul(h, 0x01000193)));
  if (len > 512) {
    const step = Math.max(1, (len - 512) >> 10);
    for (let i = 256; i < len - 256; i += step) void ((h ^= data.charCodeAt(i)), (h = Math.imul(h, 0x01000193)));
  }
  const tailStart = Math.max(head, len - 256);
  for (let i = tailStart; i < len; i++) void ((h ^= data.charCodeAt(i)), (h = Math.imul(h, 0x01000193)));
  return (h >>> 0).toString(36);
}
export function kittyImageSignature(img: {
  format: number;
  compression?: string;
  width: number;
  height: number;
  data: string;
  frames?: readonly { format: number; delayMs: number; data: string }[];
  animState?: number;
  rootDelayMs?: number;
}): string {
  let sig = `${img.format}:${img.compression ?? ''}:${img.width}x${img.height}:${img.data.length}:${hashKittyPayload(img.data)}`;
  if (img.frames?.length) {
    sig += `:f${img.frames.length}:${img.animState ?? 0}:${img.rootDelayMs ?? 0}`;
    for (const f of img.frames) sig += `,${f.format}@${f.delayMs}:${f.data.length}:${hashKittyPayload(f.data)}`;
  }
  return sig;
}
