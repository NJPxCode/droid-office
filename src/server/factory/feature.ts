import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FactoryFeatureId, FactoryState } from '../../shared/factory.js';
import { FactoryError, type FactoryApi } from './api.js';
export type FeatureHost = { changed(): void; pollSoon(): void; api(): FactoryApi | undefined; toast(text: string, level?: 'info' | 'warn' | 'error'): void };
export type FactoryRoute = { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string; bodyMax?: number; handle(req: FactoryRequest): unknown };
export type FactoryRequest = { method: string; path: string; params: Record<string, string>; query: URLSearchParams; json<T = unknown>(): Promise<T>; api: FactoryApi; by: string };
export type FactoryFeature<K extends FactoryFeatureId = FactoryFeatureId> = {
  readonly key: K;
  readonly interval: number;
  readonly fastInterval: number;
  state(): FactoryState[K];
  poll(api: FactoryApi): Promise<void>;
  busy?(): boolean;
  failed(err: Error): void;
  reset(): void;
  readonly routes?: readonly FactoryRoute[];
};
type Slice<K extends FactoryFeatureId> = FactoryState[K];
export const enc = encodeURIComponent;
export const list = <T>(raw: unknown, map: (x: unknown) => T | undefined): T[] => (Array.isArray(raw) ? raw : []).map(map).filter((x): x is T => !!x);
export const rt = (method: FactoryRoute['method'], path: string, handle: FactoryRoute['handle'], bodyMax?: number): FactoryRoute => (bodyMax ? { method, path, bodyMax, handle } : { method, path, handle });
export const tryOr = <T>(fn: () => T, fallback: T): T => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
export const writeAtomic = (file: string, text: string, mode = 0o600) => {
  const tmp = `${file}.${process.pid}.tmp`;
  void (writeFileSync(tmp, text, { mode }), chmodSync(tmp, mode), renameSync(tmp, file));
};
export const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export abstract class SliceFeature<K extends FactoryFeatureId> implements FactoryFeature<K> {
  abstract readonly interval: number;
  abstract readonly fastInterval: number;
  readonly key: K;
  protected host: FeatureHost;
  private empty: () => Slice<K>;
  protected slice: Slice<K>;
  constructor(key: K, host: FeatureHost, empty: () => Slice<K>) {
    void ((this.key = key), (this.host = host), (this.empty = empty), (this.slice = empty()));
  }
  abstract poll(api: FactoryApi): Promise<void>;
  state = (): Slice<K> => this.slice;
  protected set = (patch: Partial<Slice<K>>) => ((this.slice = { ...this.slice, ...patch }), this.host.changed());
  failed = (err: Error) => {
    if ((this.slice as { error?: string }).error !== err.message) this.set({ error: err.message } as Partial<Slice<K>>);
  };
  reset() {
    void ((this.slice = this.empty()), this.host.changed());
  }
}
export class FactoryDownload {
  constructor(
    readonly filename: string,
    readonly type: string,
    readonly body: AsyncIterable<Uint8Array> | Uint8Array,
    readonly size?: number,
  ) {}
}
export async function sendDownload(res: ServerResponse, d: FactoryDownload): Promise<void> {
  const name = d.filename.replace(/[^\w.-]+/g, '-').slice(0, 120) || 'download';
  const hdrs = { 'content-type': d.type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(d.size !== undefined ? { 'content-length': String(d.size) } : {}) };
  res.writeHead(200, hdrs);
  if (d.body instanceof Uint8Array) return void res.end(d.body);
  await pipeline(Readable.from(d.body), res).catch(() => res.destroy());
}
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export const badRequest = (message: string) => new HttpError(400, message);
export const notFound = (message = 'Not found') => new HttpError(404, message);
export const notConnected = () => new HttpError(409, 'The office isn’t connected to Factory. Connect it in ⚙️ Settings → Connections.');
export const keyRejected = (why: string) => new HttpError(409, `Factory rejected the office’s API key (${why}). Check it again or replace it in ⚙️ Settings → Connections.`);
export function httpErrorOf(err: unknown): { status: number; error: string } {
  if (err instanceof HttpError) return { status: err.status, error: err.message };
  if (err instanceof FactoryError) return { status: err.status === 0 ? (err.timedOut ? 504 : 502) : [400, 402, 403, 404, 409, 422, 429].includes(err.status) ? err.status : 502, error: err.message };
  return { status: 500, error: 'Something went wrong talking to Factory.' };
}
export function matchPath(pattern: string, path: string): Record<string, string> | undefined {
  const want = pattern.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  if (want.length !== got.length) return undefined;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++)
    if (want[i].startsWith(':')) {
      const v = tryOr(() => decodeURIComponent(got[i]), null);
      if (v === null) return undefined;
      params[want[i].slice(1)] = v;
    } else if (want[i] !== got[i]) return undefined;
  return params;
}
