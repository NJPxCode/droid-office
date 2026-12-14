import type { KittyControlParams, KittyImageFormat } from './graphics-types.js';
const NUMERIC_KEYS = new Set(['f', 'i', 'I', 'p', 'q', 'm', 's', 'v', 'c', 'r', 'x', 'y', 'w', 'h', 'X', 'Y', 'C', 'z', 'U']);
export function parseKittyControl(body: string): { params: KittyControlParams; payload: string } {
  const semi = body.indexOf(';');
  const head = semi >= 0 ? body.slice(0, semi) : body;
  const payload = semi >= 0 ? body.slice(semi + 1) : '';
  const params: Record<string, unknown> = {};
  const keys = new Set<string>();
  if (head)
    for (const part of head.split(',')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const k = part.slice(0, eq);
      const v = part.slice(eq + 1);
      keys.add(k);
      if (NUMERIC_KEYS.has(k)) {
        const n = Number(v);
        if (Number.isFinite(n)) params[k] = Math.trunc(n);
      } else params[k] = v;
    }
  return (params.rawKeys = keys), { params: params as KittyControlParams, payload };
}
const CHUNK_SIZE = 4096;
export function formatKittyReply(params: KittyControlParams, message: string, ok: boolean): string | undefined {
  const q = params.q ?? 0;
  if (q === 2) return undefined;
  if (q === 1 && ok) return undefined;
  const id = params.i ?? 0;
  const num = params.I ?? 0;
  if (!id && !num && params.a !== 'q') return undefined;
  const parts: string[] = [];
  if (id) parts.push(`i=${id}`);
  if (num) parts.push(`I=${num}`);
  if (params.p) parts.push(`p=${params.p}`);
  if (ok && params.a === 'q' && params.U === 1) parts.push('U=1');
  return `\x1b_G${parts.join(',')};${message}\x1b\\`;
}
export const validFormat = (f: number | undefined): f is KittyImageFormat => f === undefined || f === 24 || f === 32 || f === 100;
export function b64ChunkedApc(header: string, data: string, contPrefix = 'q=2'): string {
  if (!data.length) return `\x1b_G${header},m=0;\x1b\\`;
  let out = '';
  for (let off = 0; off < data.length; off += CHUNK_SIZE) {
    const slice = data.slice(off, off + CHUNK_SIZE);
    const more = off + CHUNK_SIZE < data.length ? 1 : 0;
    if (off === 0) out += `\x1b_G${header},m=${more};${slice}\x1b\\`;
    else out += `\x1b_G${contPrefix},m=${more};${slice}\x1b\\`;
  }
  return out;
}
