import { CARD_SANDBOX } from '../../shared/whiteboard-bridge.js';
import { cardFormat, type CardContent, type FileRef } from '../../shared/whiteboard.js';
import { SDK_SCRIPT, SDK_VERSION } from '../whiteboard-sdk.js';
import { MARKDOWN_READER } from '../whiteboard-sdk/markdown-reader.js';

const MARKDOWN_SDK = SDK_SCRIPT + MARKDOWN_READER;

export { CARD_SANDBOX };

/** The card routes' prefix: `/whiteboard/c/<cap>/<path>`. */
export const CARD_ROUTE = '/whiteboard/c/';

/**
 * Every card route answer's headers, apart from its content type: so a card opened directly in a tab
 * still runs sandboxed on an opaque origin, its capability never leaks in a Referer, nothing grants it
 * device permissions, and an opaque-origin page can load its own module scripts, fonts and fetches.
 */
export const CARD_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': `sandbox ${CARD_SANDBOX}`,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), display-capture=(), geolocation=(), clipboard-read=(), usb=(), serial=(), hid=(), bluetooth=(), payment=()',
  'access-control-allow-origin': '*',
  'cache-control': 'no-cache',
};

/** A card route's answer: what the server writes, and what the renderer serves byte for byte. */
export interface CardResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * The office's SDK script, inline at the top of an artifact's page so it runs before any of the
 * artifact's own scripts (after the doctype, so the page keeps its rendering mode).
 */
export function injectSdk(html: string, script = SDK_SCRIPT): string {
  const tag = `<script data-droid-office-whiteboard>${script.replace(/<\/script/gi, '<\\/script')}</script>`;
  const doctype = /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(html);
  const head = /<head\b[^>]*>/i.exec(html);
  const firstScript = html.search(/<script\b/i);
  if (head && (firstScript < 0 || firstScript > head.index)) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const at = doctype ? doctype.index + doctype[0].length : 0;
  return html.slice(0, at) + tag + html.slice(at);
}

/** What a card route request asks for, from its method and headers. */
export interface CardRequest {
  method?: string;
  ifNoneMatch?: string;
  /** The Range header: media elements only seek through ranged answers. */
  range?: string;
  ifRange?: string;
}

/**
 * The single byte range a Range header asks for in a body of `size` bytes: `[start, end]` inclusive,
 * 'unsatisfiable' for one past the end, or undefined to answer with the whole body (no header, a
 * malformed one, or several ranges, which a server may ignore).
 */
export function byteRange(header: string | undefined, size: number): [number, number] | 'unsatisfiable' | undefined {
  const m = header && /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m || (m[1] === '' && m[2] === '')) return undefined;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    return suffix === 0 || size === 0 ? 'unsatisfiable' : [Math.max(0, size - suffix), size - 1];
  }
  const start = Number(m[1]);
  const last = m[2] === '' ? size - 1 : Number(m[2]);
  if (start >= size) return 'unsatisfiable';
  return last < start ? undefined : [start, Math.min(last, size - 1)];
}

function fail(status: number, text: string): CardResponse {
  return { status, headers: { ...CARD_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, body: Buffer.from(text) };
}

function assetHeaders(ref: FileRef, page: boolean, markdown: boolean): Record<string, string> {
  const etag = `"${ref.hash.slice(0, 32)}${page ? `-${SDK_VERSION}` : ''}${markdown ? '-md' : ''}"`;
  return { ...CARD_HEADERS, 'content-type': ref.mime, etag, 'accept-ranges': 'bytes' };
}

/** The file `rel` names, and the headers every answer for it shares. */
function described(content: CardContent, rel: string): { ref: FileRef; page: boolean; markdown: boolean; headers: Record<string, string> } | undefined {
  const name = rel === '' ? content.entry : rel;
  const ref = Object.hasOwn(content.files, name) ? content.files[name] : undefined;
  if (!ref) return undefined;
  const page = name === content.entry;
  const markdown = page && cardFormat({ kind: 'html', content }) === 'markdown';
  return { ref, page, markdown, headers: assetHeaders(ref, page, markdown) };
}

/** An entry page whose bytes are not the blob: the SDK (and, for Markdown, its reader) is inserted. */
function composed(file: { ref: FileRef; page: boolean }): boolean {
  return file.page && /^text\/html\b/i.test(file.ref.mime);
}

/**
 * The answer for `rel` (a path inside the card's folder, '' for its page) from a card's files, served
 * the same way by the card route and the renderer.
 */
export function cardResponse(content: CardContent | undefined, rel: string, blob: (hash: string) => Buffer | undefined, opts: CardRequest = {}): CardResponse {
  if (opts.method && opts.method !== 'GET' && opts.method !== 'HEAD') return { ...fail(405, 'GET or HEAD'), headers: { ...fail(405, '').headers, allow: 'GET, HEAD' } };
  if (!content) return fail(404, 'This card has no files');
  const file = described(content, rel);
  if (!file) return fail(404, 'Not found');
  const { headers } = file;
  if (opts.ifNoneMatch === headers.etag) return { status: 304, headers, body: Buffer.alloc(0) };
  const bytes = blob(file.ref.hash);
  if (!bytes) return fail(404, 'Not found');
  const body = composed(file) ? Buffer.from(injectSdk(bytes.toString('utf8'), file.markdown ? MARKDOWN_SDK : SDK_SCRIPT)) : bytes;
  const head = opts.method === 'HEAD';
  const range = opts.ifRange === undefined || opts.ifRange === headers.etag ? byteRange(opts.range, body.length) : undefined;
  if (range === 'unsatisfiable') return { status: 416, headers: { ...headers, 'content-range': `bytes */${body.length}`, 'content-length': '0' }, body: Buffer.alloc(0) };
  if (range) {
    const [start, end] = range;
    const part = body.subarray(start, end + 1);
    return { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': String(part.length) }, body: head ? Buffer.alloc(0) : part };
  }
  return { status: 200, headers: { ...headers, 'content-length': String(body.length) }, body: head ? Buffer.alloc(0) : body };
}

/**
 * The card route's answer. A byte range of a file that is sent unchanged is read from that offset
 * (`readRange`); the entry page is still composed from the whole blob, and a request with no range is
 * still the whole file. Without `readRange` this is `cardResponse`.
 */
export async function respondCard(
  content: CardContent | undefined,
  rel: string,
  blob: (hash: string) => Buffer | undefined,
  opts: CardRequest = {},
  readRange?: (hash: string, start: number, length: number) => Promise<Buffer | undefined>,
  fileSize?: (hash: string) => Promise<number | undefined>,
): Promise<CardResponse> {
  if (!readRange || !fileSize || !content) return cardResponse(content, rel, blob, opts);
  if (opts.method && opts.method !== 'GET' && opts.method !== 'HEAD') return cardResponse(content, rel, blob, opts);
  const file = described(content, rel);
  if (!file || composed(file)) return cardResponse(content, rel, blob, opts);
  const { headers } = file;
  if (opts.ifNoneMatch === headers.etag) return { status: 304, headers, body: Buffer.alloc(0) };
  const header = opts.ifRange === undefined || opts.ifRange === headers.etag ? opts.range : undefined;
  if (!header) return cardResponse(content, rel, blob, opts);
  const size = await fileSize(file.ref.hash);
  if (size === undefined) return fail(404, 'Not found');
  const range = byteRange(header, size);
  if (range === undefined) return cardResponse(content, rel, blob, opts);
  if (range === 'unsatisfiable') return { status: 416, headers: { ...headers, 'content-range': `bytes */${size}`, 'content-length': '0' }, body: Buffer.alloc(0) };
  const [start, end] = range;
  const length = end - start + 1;
  if (opts.method === 'HEAD') return { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(length) }, body: Buffer.alloc(0) };
  const part = await readRange(file.ref.hash, start, length);
  if (!part || part.length !== length) return fail(404, 'Not found');
  return { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(part.length) }, body: part };
}

export function encodePath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}
