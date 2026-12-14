import { FactoryError } from './api.js';
export const NEW_SESSION_MS = 30_000;
export const NEW_SESSION_BACKOFF_MS: readonly number[] = [1000, 2000, 3000, 4000];
export type NewSessionOptions = { now?: () => number; sleep?: (ms: number) => Promise<void>; backoff?: readonly number[] };
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const isMissing = (err: unknown) => err instanceof FactoryError && err.status === 404;
export const isNew = (madeAt: number | undefined, now: number) => madeAt !== undefined && madeAt > 0 && now - madeAt < NEW_SESSION_MS;
export const alreadyGone = (err: unknown, madeAt: number | undefined, askedAt: number) => isMissing(err) && !isNew(madeAt, askedAt);
export async function whileNew<T>(madeAt: number | undefined, call: () => Promise<T>, opts: NewSessionOptions = {}): Promise<T> {
  const { now = Date.now, sleep = pause, backoff = NEW_SESSION_BACKOFF_MS } = opts;
  let young: boolean | undefined;
  for (let i = 0; ; i++)
    try {
      return await call();
    } catch (err) {
      young ??= isNew(madeAt, now());
      if (!isMissing(err) || !young || i >= backoff.length) throw err;
      await sleep(backoff[i]);
    }
}
