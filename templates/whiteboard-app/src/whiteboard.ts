// Typed hooks over the card SDK the office injects as `window.whiteboard`. Outside the office (for
// example `npx vite`) there is no SDK: state stays local to the page and actions do nothing.
import { useCallback, useSyncExternalStore } from 'react';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Author = { kind: 'owner' } | { kind: 'worker'; id: string; name: string; color: string };
export interface CardInfo {
  id: string;
  title: string;
  author: Author | null;
}

interface Sdk {
  ready: Promise<Sdk>;
  card: CardInfo;
  rendering: boolean;
  state: {
    get(path?: string): Json | undefined;
    set(path: string, value: Json): void;
    set(value: Record<string, Json>): void;
    merge(path: string, value: Record<string, Json>): void;
    merge(value: Record<string, Json>): void;
    del(path: string): void;
  };
  on(event: 'state' | 'ready', fn: () => void): () => void;
  action(name: string, data?: Json): void;
}

const sdk = (): Sdk | undefined => (window as unknown as { whiteboard?: Sdk }).whiteboard;

let snapshot: Record<string, Json> = {};
let info: CardInfo | null = null;
let hooked = false;
const listeners = new Set<() => void>();

function refresh(): void {
  const s = sdk();
  const now = s?.state.get();
  snapshot = now && typeof now === 'object' && !Array.isArray(now) ? now : {};
  info = s?.card.id ? s.card : null;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  const s = sdk();
  if (s && !hooked) {
    hooked = true;
    s.on('state', refresh);
    s.on('ready', refresh);
    refresh();
  }
  return () => listeners.delete(fn);
}

function at(path: string | undefined): Json | undefined {
  if (!path) return snapshot;
  let cur: Json | undefined = snapshot;
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !Object.hasOwn(cur, key)) return undefined;
    cur = cur[key];
  }
  return cur;
}

function setLocal(path: string, value: Json): void {
  const keys = path.split('.');
  const next: Record<string, Json> = structuredClone(snapshot);
  let cur = next;
  for (const key of keys.slice(0, -1)) {
    const child = cur[key];
    cur = cur[key] = child && typeof child === 'object' && !Array.isArray(child) ? child : {};
  }
  cur[keys[keys.length - 1]] = value;
  snapshot = next;
  for (const fn of listeners) fn();
}

/** Writes one value into the card's saved state, at a dotted path such as `"todo.items"`. */
export function setState(path: string, value: Json): void {
  const s = sdk();
  if (s) s.state.set(path, value);
  else setLocal(path, value);
}

/** Merges an object into the card's saved state, at the root or at a dotted path. */
export function mergeState(pathOrValue: string | Record<string, Json>, value?: Record<string, Json>): void {
  const s = sdk();
  if (typeof pathOrValue === 'string') {
    if (s) s.state.merge(pathOrValue, value ?? {});
    else setLocal(pathOrValue, { ...((at(pathOrValue) as Record<string, Json> | undefined) ?? {}), ...(value ?? {}) });
  } else if (s) s.state.merge(pathOrValue);
  else {
    snapshot = { ...snapshot, ...pathOrValue };
    for (const fn of listeners) fn();
  }
}

/** Records a press of a named action on the card, which the worker reads with `whiteboard_read`. */
export function action(name: string, data?: Json): void {
  sdk()?.action(name, data);
}

/** The card this app runs on, or null outside the office. */
export function card(): CardInfo | null {
  return sdk()?.card.id ? (sdk()?.card ?? null) : null;
}

/** True while the office renders the card for the wall or a thumbnail; writes are ignored then. */
export function rendering(): boolean {
  return sdk()?.rendering === true;
}

/** Saved card state at a dotted path (or the whole state), and a setter. Every viewer of the card shares it. */
export function useCardState<T extends Json = Json>(path?: string): [T | undefined, (value: T) => void] {
  const value = useSyncExternalStore(subscribe, () => at(path)) as T | undefined;
  const set = useCallback(
    (next: T) => {
      if (path) setState(path, next);
      else if (next && typeof next === 'object' && !Array.isArray(next)) sdk()?.state.set(next as Record<string, Json>);
    },
    [path],
  );
  return [value, set];
}

/** The card this app runs on, kept current when the office says so. */
export function useCard(): CardInfo | null {
  return useSyncExternalStore(subscribe, () => info);
}
