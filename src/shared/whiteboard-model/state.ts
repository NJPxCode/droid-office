import { ACTIONS_KEY, type ActionPing, type Json, MAX_ACTION_NAME_LENGTH, MAX_PING_LABEL_LENGTH, MAX_PING_TEXT_LENGTH, MAX_STATE_DEPTH, MAX_STATE_KEY_LENGTH, PINGED_KEY, type StateObject } from './model.js';
import type { OpName } from './operations.js';
import { fail, isObject, text } from './validation.js';

function isPlainJsonObject(v: unknown): v is StateObject {
  return isObject(v);
}

/** The key a state leaf's stamp and tombstone are kept under. */
export function statePathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

export function parseStatePathKey(key: string): string[] {
  return JSON.parse(key);
}

/** A dotted path as an agent types it (`fields.email`); '' is the root. Use a key list for keys with dots. */
export function parseStatePath(s: string): string[] {
  return s === '' ? [] : s.split('.');
}

/** The value at a path, or undefined. */
export function stateAt(state: StateObject, path: readonly string[]): Json | undefined {
  let cur: Json | undefined = state;
  for (const k of path) {
    if (!isPlainJsonObject(cur) || !Object.hasOwn(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** Whether a `data-wb-ping` button's press is recorded (and its button disabled) until the worker re-arms it. */
export function pinged(state: StateObject, name: string): boolean {
  return stateAt(state, [PINGED_KEY, name]) !== undefined;
}

/** Every leaf of a state: each value that isn't an object with keys (arrays are leaves, replaced whole). */
export function stateLeaves(state: StateObject): Map<string, Json> {
  const out = new Map<string, Json>();
  const walk = (obj: StateObject, prefix: string[]) => {
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      const p = [...prefix, k];
      if (isPlainJsonObject(v) && Object.keys(v).length > 0) walk(v, p);
      else out.set(statePathKey(p), v);
    }
  };
  walk(state, []);
  return out;
}

function statePath(v: unknown, opts: { root: boolean }): string[] {
  if (!Array.isArray(v)) fail('path must be a list of keys ([] for the whole state)');
  if (!opts.root && v.length === 0) fail('path must name at least one key');
  if (v.length > MAX_STATE_DEPTH) fail(`path is ${v.length} keys deep; the limit is ${MAX_STATE_DEPTH}`);
  for (const k of v) stateKey(k, 'Each key of path');
  return v.slice();
}

function pingOf(v: unknown): ActionPing {
  if (!isObject(v)) fail('ping must be an object with its text');
  const ping: ActionPing = { text: text(v.text, 'ping.text', MAX_PING_TEXT_LENGTH, { empty: true }) };
  const label = v.label === undefined ? '' : text(v.label, 'ping.label', MAX_PING_LABEL_LENGTH, { empty: true }).trim();
  if (label) ping.label = label;
  return ping;
}

function stateKey(k: unknown, what: string): void {
  if (typeof k !== 'string' || k === '') fail(`${what} must be a non-empty string`);
  if (k.length > MAX_STATE_KEY_LENGTH) fail(`The state key "${k.slice(0, 40)}…" is ${k.length} characters; the limit is ${MAX_STATE_KEY_LENGTH}`);
  if (k === '__proto__') fail('"__proto__" can\'t be a state key');
}

/** A JSON value (plain objects, arrays, finite numbers, strings, booleans, null), copied. */
function jsonOf(v: unknown, what: string, depth = 0): Json {
  if (depth > MAX_STATE_DEPTH) fail(`${what} nests deeper than ${MAX_STATE_DEPTH} levels`);
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) fail(`${what} holds a number JSON can't store`);
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => jsonOf(x, what, depth + 1));
  if (isObject(v)) {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) fail(`${what} must be plain JSON`);
    const out: StateObject = {};
    for (const k of Object.keys(v)) {
      stateKey(k, `A key in ${what}`);
      out[k] = jsonOf(v[k], what, depth + 1);
    }
    return out;
  }
  fail(`${what} must be JSON`);
}

/** Equal as JSON, ignoring key order. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  if (isObject(a) && isObject(b) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k], b[k]));
  }
  return false;
}

/** UTF-8 length without TextEncoder, which isn't ES2022. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** The object at a path, making each step one: a leaf in the way (an array included) is replaced. */
function walk(state: StateObject, path: readonly string[]): StateObject {
  let cur = state;
  for (const k of path) {
    if (!isPlainJsonObject(cur[k])) cur[k] = {};
    cur = cur[k] as StateObject;
  }
  return cur;
}

/** Keep the nesting of the selected leaves, including keys that contain dots. */
export function pickState(state: StateObject, paths: string[][]): StateObject {
  const out: StateObject = {};
  for (const path of paths) {
    const value = stateAt(state, path);
    if (value !== undefined && path.length) walk(out, path.slice(0, -1))[path[path.length - 1]] = value;
  }
  return out;
}

/** Sets each leaf of `src` in `target`, recursing into objects and replacing arrays whole. */
function mergeInto(target: StateObject, src: StateObject) {
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (isPlainJsonObject(v)) {
      if (!isPlainJsonObject(target[k])) target[k] = {};
      mergeInto(target[k] as StateObject, v);
    } else target[k] = v;
  }
}

/** Validate an operation before applying its write and stamping the changed state leaves. */
export function stateWrite(op: Extract<OpName, `state.${string}`>, o: Record<string, unknown>, now: number): (state: StateObject) => StateObject {
  switch (op) {
    case 'state.set': {
      const path = statePath(o.path, { root: true });
      const value = jsonOf(o.value, 'value');
      if (path.length === 0 && !isPlainJsonObject(value)) fail('The whole state must be an object');
      return (state) => {
        if (path.length === 0) return value as StateObject;
        walk(state, path.slice(0, -1))[path[path.length - 1]] = value;
        return state;
      };
    }
    case 'state.merge': {
      const path = statePath(o.path, { root: true });
      const value = jsonOf(o.value, 'value');
      if (!isPlainJsonObject(value)) fail('merge takes an object');
      return (state) => {
        let target = state;
        if (path.length > 0) {
          const parent = walk(state, path.slice(0, -1));
          const k = path[path.length - 1];
          if (!isPlainJsonObject(parent[k])) parent[k] = {};
          target = parent[k] as StateObject;
        }
        mergeInto(target, value);
        return state;
      };
    }
    case 'state.del': {
      const path = statePath(o.path, { root: false });
      return (state) => {
        const parent = stateAt(state, path.slice(0, -1));
        if (isPlainJsonObject(parent)) delete parent[path[path.length - 1]];
        return state;
      };
    }
    case 'state.action': {
      const name = text(o.name, 'name', MAX_ACTION_NAME_LENGTH);
      stateKey(name, 'name');
      const data = o.data === undefined ? null : jsonOf(o.data, 'data');
      const ping = o.ping === undefined ? undefined : pingOf(o.ping);
      return (state) => {
        walk(state, [ACTIONS_KEY])[name] = { name, data, at: now };
        if (ping && !pinged(state, name)) walk(state, [PINGED_KEY])[name] = { ...ping, at: now } as StateObject;
        return state;
      };
    }
  }
}
