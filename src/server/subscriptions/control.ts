import { readFile } from 'node:fs/promises';
import path from 'node:path';
const DROIDPROXY_PORT = 8317;
const STATUS_TIMEOUT_MS = 5000;
const ACTION_TIMEOUT_MS = 15_000;
export type ControlFile = { api: number; port: number; token: string; version?: string; pid?: number };
export type RawConnecting = { started_at?: string | null; user_code?: string | null; verification_uri?: string | null; error?: string | null };
export type RawAccount = { id: string; label?: string; expired?: boolean; disabled?: boolean };
export type RawProvider = { key: string; name?: string; enabled?: boolean; connect?: string; accounts?: RawAccount[]; connecting?: RawConnecting | null };
export type RawStatus = { api?: number; version?: string; backend?: { running?: boolean }; providers?: RawProvider[]; factory?: { installed?: number; available?: number; stale?: boolean } };
export type RawAvailability = { state: 'ok' } | { state: 'exhausted'; until?: string | null; window?: string; account?: string | null } | { state: 'signed-out' } | { state: 'disabled' } | { state: 'unknown' };
export type RawModel = { id: string; name?: string; provider?: string; availability?: RawAvailability };
export type RawModels = { generated_at?: string; models?: RawModel[] };
export type RawUsage = {
  generated_at?: string;
  accounts?: {
    id?: string;
    account?: string | null;
    provider?: string;
    as_of?: string;
    error?: string | null;
    windows?: { name?: string; used_percent?: number; remaining_percent?: number; resets_at?: string | null; resets_in_seconds?: number | null }[];
  }[];
};
export type ControlErrorKind = 'no-file' | 'refused' | 'timeout' | 'unauthorized' | 'no-api' | 'http' | 'bad';
export class ControlError extends Error {
  constructor(
    readonly kind: ControlErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ControlError';
  }
}
export type ControlOptions = { home: string; fetchImpl?: typeof fetch };
export type ControlClient = {
  file(): Promise<ControlFile | undefined>;
  status(): Promise<RawStatus>;
  models(): Promise<RawModels>;
  usage(): Promise<RawUsage>;
  connect(provider: string): Promise<{ connecting?: RawConnecting }>;
  cancelConnect(provider: string): Promise<void>;
  removeAccount(provider: string, account: string): Promise<RawStatus>;
  setProvider(provider: string, enabled: boolean): Promise<RawStatus>;
  factoryModels(): Promise<{ installed?: number; backup?: string | null }>;
  open(): Promise<void>;
};
const scrub = (text: string, secret: string | undefined): string => (secret ? text.split(secret).join('…') : text);
function isControlFile(v: unknown): v is ControlFile {
  const o = v as Record<string, unknown> | null;
  return !!o && typeof o === 'object' && typeof o.token === 'string' && o.token.length > 0 && typeof o.port === 'number' && Number.isInteger(o.port) && o.port > 0 && o.port < 65536;
}
function networkError(err: unknown, timeoutMs: number, token: string | undefined): ControlError {
  const e = err as { name?: string; code?: string; cause?: { code?: string }; message?: string };
  const code = e?.cause?.code ?? e?.code;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return new ControlError('timeout', `DroidProxy didn't answer in ${timeoutMs / 1000} s`);
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH') return new ControlError('refused', "DroidProxy isn't running");
  return new ControlError('refused', `Couldn't reach DroidProxy (${scrub(String(code ?? e?.message ?? err), token)})`);
}
export function controlClient(opts: ControlOptions): ControlClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const file = path.join(opts.home, '.droidproxy', 'control.json');
  const readFileJson = async (): Promise<ControlFile | undefined> => {
    try {
      const v = JSON.parse(await readFile(file, 'utf8')) as unknown;
      return isControlFile(v) ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const once = async (cf: ControlFile, method: 'GET' | 'POST', route: string, body: unknown, timeoutMs: number) => {
    let res: Response;
    try {
      res = await fetchImpl(`http://127.0.0.1:${cf.port}/droidproxy/control${route}`, {
        method,
        headers: { authorization: `Bearer ${cf.token}`, accept: 'application/json', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw networkError(err, timeoutMs, cf.token);
    }
    let text = '';
    try {
      text = await res.text();
    } catch (err) {
      throw networkError(err, timeoutMs, cf.token);
    }
    return { status: res.status, text };
  };
  const call = async <T>(method: 'GET' | 'POST', route: string, body?: unknown, timeoutMs = method === 'GET' ? STATUS_TIMEOUT_MS : ACTION_TIMEOUT_MS): Promise<T> => {
    let cf = await readFileJson();
    if (!cf) throw new ControlError('no-file', "DroidProxy hasn't written its control file: it isn't running, or it's too old for the office to drive");
    let res = await once(cf, method, route, body, timeoutMs);
    if (res.status === 401) {
      const again = await readFileJson();
      if (again && again.token !== cf.token) void ((cf = again), (res = await once(cf, method, route, body, timeoutMs)));
    }
    if (res.status === 401) throw new ControlError('unauthorized', "DroidProxy didn't accept the office's token: restart DroidProxy", 401);
    if (res.status === 404) throw new ControlError('no-api', 'This DroidProxy has no control API: update it', 404);
    let json: unknown;
    try {
      json = res.text ? JSON.parse(res.text) : {};
    } catch {
      throw new ControlError(res.status >= 200 && res.status < 300 ? 'bad' : 'http', `DroidProxy answered ${res.status} with something that isn't JSON`, res.status);
    }
    if (res.status < 200 || res.status >= 300) {
      const said = json && typeof json === 'object' && typeof (json as { error?: unknown }).error === 'string' ? (json as { error: string }).error : '';
      throw new ControlError('http', said ? scrub(said, cf.token).slice(0, 300) : `DroidProxy answered ${res.status}`, res.status);
    }
    if (!json || typeof json !== 'object') throw new ControlError('bad', "DroidProxy's answer wasn't what the office expected", res.status);
    return json as T;
  };
  return {
    file: readFileJson,
    status: () => call<RawStatus>('GET', '/status'),
    models: () => call<RawModels>('GET', '/models'),
    async usage() {
      const port = (await readFileJson())?.port ?? DROIDPROXY_PORT;
      let res: Response;
      try {
        res = await fetchImpl(`http://127.0.0.1:${port}/droidproxy/usage`, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
      } catch (err) {
        throw networkError(err, STATUS_TIMEOUT_MS, undefined);
      }
      if (res.status === 404) throw new ControlError('no-api', 'This DroidProxy has no usage endpoint', 404);
      if (!res.ok) throw new ControlError('http', `DroidProxy answered ${res.status}`, res.status);
      try {
        const json = (await res.json()) as unknown;
        if (!json || typeof json !== 'object') throw new Error('not an object');
        return json as RawUsage;
      } catch {
        throw new ControlError('bad', "DroidProxy's usage wasn't JSON", res.status);
      }
    },
    connect: (provider) => call('POST', '/connect', { provider }),
    async cancelConnect(provider) {
      await call('POST', '/connect/cancel', { provider });
    },
    removeAccount: (provider, account) => call<RawStatus>('POST', '/accounts/remove', { provider, account }),
    setProvider: (provider, enabled) => call<RawStatus>('POST', '/providers', { provider, enabled }),
    factoryModels: () => call('POST', '/factory-models', {}),
    async open() {
      await call('POST', '/open', {});
    },
  };
}
