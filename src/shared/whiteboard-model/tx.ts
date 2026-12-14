import * as M from '../whiteboard.js';
export type Op =
  | { op: 'card.create'; card: string; kind: M.CardKind; title: string; content?: M.CardContent }
  | { op: 'card.title'; card: string; title: string }
  | { op: 'card.content'; card: string; content: M.CardContent; viaLink?: boolean }
  | { op: 'card.rm'; card: string }
  | { op: 'card.link'; card: string; link: M.CardLink | null }
  | { op: 'card.view'; card: string; view: M.CardView | null }
  | { op: 'state.set'; card: string; path: string[]; value: M.Json }
  | { op: 'state.merge'; card: string; path: string[]; value: M.StateObject }
  | { op: 'state.del'; card: string; path: string[] }
  | { op: 'state.action'; card: string; name: string; data?: M.Json; ping?: M.ActionPing }
  | { op: 'comment.add'; card: string; thread: string; message: string; anchor: M.Anchor; text: string }
  | { op: 'comment.reply'; card: string; thread: string; message: string; text: string }
  | { op: 'comment.edit'; card: string; thread: string; message: string; text: string }
  | { op: 'comment.resolve'; card: string; thread: string }
  | { op: 'comment.reopen'; card: string; thread: string }
  | { op: 'comment.reattach'; card: string; thread: string; anchor: M.Anchor }
  | { op: 'comment.rm'; card: string; thread: string; message?: string }
  | { op: 'sticky.add'; card: string; id: string; anchor: M.Anchor; box?: Partial<M.Box>; text?: string; color?: M.StickyColor }
  | { op: 'sticky.edit'; card: string; id: string; text?: string; color?: M.StickyColor }
  | { op: 'sticky.move'; card: string; id: string; box: Partial<M.Box> }
  | { op: 'sticky.reattach'; card: string; id: string; anchor: M.Anchor }
  | { op: 'sticky.rm'; card: string; id: string }
  | { op: 'picture.add'; card: string; id: string; file: M.FileRef; anchor: M.Anchor; box: Partial<M.Box> & { w: number; h: number } }
  | { op: 'picture.file'; card: string; id: string; file: M.FileRef }
  | { op: 'picture.move'; card: string; id: string; box: Partial<M.Box> }
  | { op: 'picture.reattach'; card: string; id: string; anchor: M.Anchor }
  | { op: 'picture.rm'; card: string; id: string }
  | { op: 'show'; selection: M.Selection }
  | { op: 'marks.resolve'; card: string; marks: { id: string; detached: boolean }[] }
  | { op: 'read'; cards: string[]; rev: number }
  | { op: 'prune'; readers?: M.ReaderId[] }
  | { op: 'reader.forget'; reader: M.ReaderId };
export type OpName = Op['op'];
const OP_NAMES: readonly OpName[] = [
  'card.create',
  'card.title',
  'card.content',
  'card.rm',
  'card.link',
  'card.view',
  'state.set',
  'state.merge',
  'state.del',
  'state.action',
  'comment.add',
  'comment.reply',
  'comment.edit',
  'comment.resolve',
  'comment.reopen',
  'comment.reattach',
  'comment.rm',
  'sticky.add',
  'sticky.edit',
  'sticky.move',
  'sticky.reattach',
  'sticky.rm',
  'picture.add',
  'picture.file',
  'picture.move',
  'picture.reattach',
  'picture.rm',
  'show',
  'marks.resolve',
  'read',
  'prune',
  'reader.forget',
];
export const isServerOnly = (op: Op): boolean => op.op === 'card.link' || op.op === 'prune' || op.op === 'reader.forget' || (op.op === 'card.content' && !!op.viaLink);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:\s*;.*)?$/i;
const isPieceId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
export const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isAuthor = (v: unknown): v is M.Author =>
  isObject(v) && (v.kind === 'owner' || (v.kind === 'worker' && isPieceId(v.id) && v.id !== M.OWNER && typeof v.name === 'string' && v.name.length > 0 && v.name.length <= 100 && typeof v.color === 'string' && v.color.length <= 32));
const copyAuthor = (a: M.Author): M.Author => (a.kind === 'owner' ? { kind: 'owner' } : { kind: 'worker', id: a.id, name: a.name, color: a.color });
export class OpFail extends Error {}
function fail(reason: string): never {
  throw new OpFail(reason);
}
function text(v: unknown, what: string, max: number, opts: { empty?: boolean } = {}): string {
  if (typeof v !== 'string') fail(`${what} must be a string`);
  if (!opts.empty && v.trim() === '') fail(`${what} can't be empty`);
  if (v.length > max) fail(`${what} is ${v.length} characters; the limit is ${max}`);
  return v;
}
const pieceId = (v: unknown, what: string) => (isPieceId(v) ? v : fail(`${what} must be an id of 1-64 letters, digits, "_" or "-"`));
const bytes = (n: number) => (n >= M.MB ? `${Math.round((n / M.MB) * 10) / 10} MB` : n >= M.KB ? `${Math.round((n / M.KB) * 10) / 10} KB` : `${n} bytes`);
const stickyColor = (v: unknown): M.StickyColor => (typeof v === 'string' && Object.hasOwn(M.STICKY_COLORS, v) ? (v as M.StickyColor) : fail(`color must be one of ${Object.keys(M.STICKY_COLORS).join(', ')}`));
const coord = (v: unknown, what: string) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= M.MAX_COORD ? v : fail(`${what} must be a number within ±${M.MAX_COORD}`));
const size = (v: unknown, what: string) => (typeof v === 'number' && Number.isFinite(v) && v >= M.MIN_MARK_SIZE && v <= M.MAX_MARK_SIZE ? v : fail(`${what} must be between ${M.MIN_MARK_SIZE} and ${M.MAX_MARK_SIZE}`));
const point = (v: unknown, what: string): M.Point => (isObject(v) ? { x: coord(v.x, `${what}.x`), y: coord(v.y, `${what}.y`) } : fail(`${what} must be a point { x, y }`));
function anchorOf(v: unknown, kind: M.CardKind): M.Anchor {
  if (!isObject(v)) fail('anchor must be an object');
  if (v.kind === 'point') return { kind: 'point', point: point(v.point, 'anchor.point') };
  if (v.kind !== 'element') fail('anchor.kind must be "point" or "element"');
  if (kind === 'canvas') fail('A canvas card anchors marks to points only');
  const a: M.ElementAnchor = { kind: 'element', offset: v.offset === undefined ? { x: 0, y: 0 } : point(v.offset, 'anchor.offset'), point: point(v.point, 'anchor.point') };
  if (v.wbId !== undefined) a.wbId = text(v.wbId, 'anchor.wbId', 200);
  if (v.selector !== undefined) a.selector = text(v.selector, 'anchor.selector', 2000);
  if (v.quote !== undefined) a.quote = text(v.quote, 'anchor.quote', 500);
  if (!a.wbId && !a.selector) fail('An element anchor needs a wbId or a selector');
  return a;
}
function boxOf(v: unknown, base: M.Box): M.Box {
  if (!isObject(v)) fail('box must be an object { x, y, w, h }');
  if (v.x === undefined && v.y === undefined && v.w === undefined && v.h === undefined) fail('box must set at least one of x, y, w and h');
  return { x: v.x === undefined ? base.x : coord(v.x, 'box.x'), y: v.y === undefined ? base.y : coord(v.y, 'box.y'), w: v.w === undefined ? base.w : size(v.w, 'box.w'), h: v.h === undefined ? base.h : size(v.h, 'box.h') };
}
function viewOf(v: unknown): M.CardView {
  if (!isObject(v)) fail('view must be a region { x, y, w, h } or null');
  const side = (n: unknown, what: string) => (typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= M.MAX_COORD ? n : fail(`${what} must be a positive number`));
  return { x: coord(v.x, 'view.x'), y: coord(v.y, 'view.y'), w: side(v.w, 'view.w'), h: side(v.h, 'view.h') };
}
function selectionOf(sel: unknown, cards: readonly M.Card[]): M.Selection {
  if (isObject(sel) && sel.kind === 'grid') return { kind: 'grid' };
  if (isObject(sel) && sel.kind === 'card') return cards.some((c) => c.id === sel.id) ? { kind: 'card', id: sel.id } : fail(`There is no card "${String(sel.id)}" to show`);
  fail('selection must be { kind: "grid" } or { kind: "card", id }');
}
export function isContentPath(p: string): boolean {
  if (!p.length || p.length > 512 || p === '__proto__' || p.startsWith('/') || p.includes('\\') || /[\u0000-\u001f]/.test(p) || /^[A-Za-z]:/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}
function fileOf(v: unknown, what: string): M.FileRef {
  if (!isObject(v)) fail(`${what} must be a file { hash, size, mime }`);
  if (typeof v.hash !== 'string' || !HASH.test(v.hash)) fail(`${what}.hash must be a lowercase sha256 hex digest`);
  if (!Number.isSafeInteger(v.size) || v.size < 0) fail(`${what}.size must be a whole number of bytes`);
  if (typeof v.mime !== 'string' || v.mime.length > 200 || !MIME.test(v.mime)) fail(`${what}.mime must be a media type like text/html`);
  return { hash: v.hash, size: v.size, mime: v.mime };
}
function pictureFile(v: unknown): M.FileRef {
  const f = fileOf(v, 'file');
  if (!(M.PICTURE_MIMES as readonly string[]).includes(f.mime)) fail(`A picture must be ${M.PICTURE_MIMES.join(', ')} (got ${f.mime})`);
  if (f.size > M.MAX_ASSET_BYTES) fail(`The picture is ${bytes(f.size)}; the limit per file is ${bytes(M.MAX_ASSET_BYTES)}`);
  return f;
}
function contentOf(v: unknown): M.CardContent {
  if (!isObject(v)) fail('content must be an object { entry, files }');
  if (!isObject(v.files)) fail('content.files must map relative paths to files');
  const paths = Object.keys(v.files);
  if (!paths.length) fail('content.files is empty');
  if (paths.length > M.MAX_FILES_PER_CARD) fail(`The content has ${paths.length} files; the limit per card is ${M.MAX_FILES_PER_CARD}`);
  const files: Record<string, M.FileRef> = {};
  for (const p of paths) {
    if (!isContentPath(p)) fail(`The content path "${p}" must be relative and inside the card's folder`);
    files[p] = fileOf(v.files[p], `content.files["${p}"]`);
  }
  if (typeof v.entry !== 'string' || !Object.hasOwn(files, v.entry)) fail('content.entry must be one of content.files');
  const entry = files[v.entry];
  if (!/^text\/html\b/i.test(entry.mime)) fail(`The entry page ${v.entry} must be text/html (got ${entry.mime})`);
  if (entry.size > M.MAX_HTML_BYTES) fail(`The HTML is ${bytes(entry.size)}; the limit per card is ${bytes(M.MAX_HTML_BYTES)}`);
  for (const p of paths) if (p !== v.entry && files[p].size > M.MAX_ASSET_BYTES) fail(`The asset ${p} is ${bytes(files[p].size)}; the limit per file is ${bytes(M.MAX_ASSET_BYTES)}`);
  const content: M.CardContent = { entry: v.entry, files };
  if (v.format !== undefined) {
    if (typeof v.format !== 'string' || !(M.ARTIFACT_FORMATS as readonly string[]).includes(v.format)) fail(`content.format must be ${M.ARTIFACT_FORMATS.join(', ')}`);
    content.format = v.format as M.ArtifactFormat;
  }
  if (v.missing !== undefined) {
    if (!Array.isArray(v.missing) || v.missing.length > 500) fail('content.missing must be a list of at most 500 references');
    content.missing = v.missing.map((m: unknown, i: number) =>
      isObject(m) ? { ref: text(m.ref, `content.missing[${i}].ref`, 2000), reason: text(m.reason, `content.missing[${i}].reason`, 500) } : fail(`content.missing[${i}] must be { ref, reason }`),
    );
  }
  return content;
}
function linkOf(v: unknown): M.CardLink {
  if (!isObject(v)) fail('link must be an object { path, status, author }');
  if (v.status !== 'ok' && v.status !== 'broken') fail('link.status must be "ok" or "broken"');
  if (!isAuthor(v.author)) fail('link.author must be who linked it');
  const link: M.CardLink = { path: text(v.path, 'link.path', 4096), status: v.status, author: copyAuthor(v.author) };
  if (v.dir) link.dir = true;
  if (v.reason !== undefined) link.reason = text(v.reason, 'link.reason', 500);
  if (v.render !== undefined) {
    if (!isObject(v.render)) fail('link.render must be an object { caption?, poster?, theme? }');
    const r: M.LinkRender = {};
    if (v.render.caption !== undefined) r.caption = text(v.render.caption, 'link.render.caption', 2000);
    if (v.render.poster !== undefined) r.poster = text(v.render.poster, 'link.render.poster', 4096);
    if (v.render.theme !== undefined) {
      if (v.render.theme !== 'dark' && v.render.theme !== 'light') fail('link.render.theme must be "dark" or "light"');
      r.theme = v.render.theme;
    }
    if (Object.keys(r).length) link.render = r;
  }
  if (v.app !== undefined) {
    if (!isObject(v.app)) fail('link.app must be an object { builtSig?, build? }');
    const app: M.AppLink = {};
    if (v.app.builtSig !== undefined) app.builtSig = text(v.app.builtSig, 'link.app.builtSig', 200);
    if (v.app.build !== undefined) {
      const b = v.app.build;
      if (!isObject(b)) fail('link.app.build must be { state, at, log? }');
      if (typeof b.state !== 'string' || !(M.BUILD_STATES as readonly string[]).includes(b.state)) fail(`link.app.build.state must be ${M.BUILD_STATES.join(', ')}`);
      if (typeof b.at !== 'number' || !Number.isFinite(b.at)) fail('link.app.build.at must be a time in ms');
      app.build = { state: b.state as M.BuildState, at: b.at, ...(b.log !== undefined ? { log: text(b.log, 'link.app.build.log', M.MAX_BUILD_LOG) } : {}) };
    }
    link.app = app;
  }
  return link;
}
const cardFiles = (card: M.Card): M.FileRef[] => [...Object.values(card.content?.files ?? {}), ...card.pictures.map((p) => p.file)];
function distinctBytes(files: Iterable<M.FileRef>, seen = new Map<string, number>()): number {
  for (const f of files) if (!seen.has(f.hash)) seen.set(f.hash, f.size);
  let total = 0;
  for (const n of seen.values()) total += n;
  return total;
}
function checkCardBytes(card: M.Card, cards: readonly M.Card[]): void {
  const total = distinctBytes(cardFiles(card));
  if (total > M.MAX_CARD_BYTES) fail(`Card "${card.id}" would hold ${bytes(total)}; the limit per card is ${bytes(M.MAX_CARD_BYTES)}`);
  const seen = new Map<string, number>();
  for (const c of cards) distinctBytes(cardFiles(c), seen);
  const floor = distinctBytes([], seen);
  if (floor > M.MAX_FLOOR_BYTES) fail(`The board would hold ${bytes(floor)}; the limit per floor is ${bytes(M.MAX_FLOOR_BYTES)}`);
}
export function readPoint(board: M.Board, reader: M.ReaderId, card: string): number {
  const mine = Object.hasOwn(board.reads, reader) ? board.reads[reader] : undefined;
  return mine && Object.hasOwn(mine, card) ? mine[card] : 0;
}
export function advanced(board: M.Board, reads: M.Board['reads'], reader: M.ReaderId, cardIds: readonly string[], rev: number): M.Board['reads'] {
  const known = (id: string) => board.cards.some((c) => c.id === id) || board.tombstones.some((t) => t.kind === 'card' && t.id === id);
  const mine = { ...(Object.hasOwn(reads, reader) ? reads[reader] : {}) };
  let moved = false;
  for (const id of cardIds) {
    if (!known(id) || (Object.hasOwn(mine, id) && mine[id] >= rev)) continue;
    void ((mine[id] = rev), (moved = true));
  }
  return moved ? { ...reads, [reader]: mine } : reads;
}
export function pruneTombstones(board: M.Board, now: number, readers?: readonly M.ReaderId[]): M.Board {
  const who = readers ?? [M.OWNER, ...Object.keys(board.reads).filter((r) => r !== M.OWNER)];
  const tombstones = board.tombstones.filter((t) => now - t.at < M.TOMBSTONE_TTL_MS && who.some((r) => r !== M.readerOf(t.author) && readPoint(board, r, t.card) < t.rev));
  const live = new Set([...board.cards.map((c) => c.id), ...tombstones.filter((t) => t.kind === 'card').map((t) => t.id)]);
  const reads = Object.fromEntries(Object.entries(board.reads).map(([reader, points]) => [reader, Object.fromEntries(Object.entries(points).filter(([id]) => live.has(id)))]));
  return { ...board, tombstones, reads };
}
export const statePathKey = (path: readonly string[]): string => JSON.stringify(path);
export const parseStatePathKey = (key: string): string[] => JSON.parse(key);
export const parseStatePath = (s: string): string[] => (s === '' ? [] : s.split('.'));
export function stateAt(state: M.StateObject, path: readonly string[]): M.Json | undefined {
  let cur: M.Json | undefined = state;
  for (const k of path) {
    if (!isObject(cur) || !Object.hasOwn(cur, k)) return undefined;
    cur = (cur as M.StateObject)[k];
  }
  return cur;
}
export const pinged = (state: M.StateObject, name: string): boolean => stateAt(state, [M.PINGED_KEY, name]) !== undefined;
function stateLeaves(state: M.StateObject): Map<string, M.Json> {
  const out = new Map<string, M.Json>();
  const walkObj = (obj: M.StateObject, prefix: string[]) => {
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      const p = [...prefix, k];
      if (isObject(v) && Object.keys(v).length > 0) walkObj(v as M.StateObject, p);
      else out.set(statePathKey(p), v);
    }
  };
  return walkObj(state, []), out;
}
function stateKey(k: unknown, what: string): void {
  if (typeof k !== 'string' || k === '') fail(`${what} must be a non-empty string`);
  if (k.length > M.MAX_STATE_KEY_LENGTH) fail(`The state key "${k.slice(0, 40)}…" is ${k.length} characters; the limit is ${M.MAX_STATE_KEY_LENGTH}`);
  if (k === '__proto__') fail('"__proto__" can\'t be a state key');
}
function statePath(v: unknown, root: boolean): string[] {
  if (!Array.isArray(v)) fail('path must be a list of keys ([] for the whole state)');
  if (!root && v.length === 0) fail('path must name at least one key');
  if (v.length > M.MAX_STATE_DEPTH) fail(`path is ${v.length} keys deep; the limit is ${M.MAX_STATE_DEPTH}`);
  for (const k of v) stateKey(k, 'Each key of path');
  return v.slice();
}
function jsonOf(v: unknown, what: string, depth = 0): M.Json {
  if (depth > M.MAX_STATE_DEPTH) fail(`${what} nests deeper than ${M.MAX_STATE_DEPTH} levels`);
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : fail(`${what} holds a number JSON can't store`);
  if (Array.isArray(v)) return v.map((x) => jsonOf(x, what, depth + 1));
  if (isObject(v)) {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) fail(`${what} must be plain JSON`);
    const out: M.StateObject = {};
    for (const k of Object.keys(v)) void (stateKey(k, `A key in ${what}`), (out[k] = jsonOf(v[k], what, depth + 1)));
    return out;
  }
  fail(`${what} must be JSON`);
}
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k], b[k]));
  }
  return false;
}
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) void ((n += 4), i++);
    else n += 3;
  }
  return n;
}
function walk(state: M.StateObject, path: readonly string[]): M.StateObject {
  let cur = state;
  for (const k of path) {
    if (!isObject(cur[k])) cur[k] = {};
    cur = cur[k] as M.StateObject;
  }
  return cur;
}
export function pickState(state: M.StateObject, paths: string[][]): M.StateObject {
  const out: M.StateObject = {};
  for (const p of paths) {
    const value = stateAt(state, p);
    if (value !== undefined && p.length) walk(out, p.slice(0, -1))[p[p.length - 1]] = value;
  }
  return out;
}
function mergeInto(target: M.StateObject, src: M.StateObject) {
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (isObject(v)) {
      if (!isObject(target[k])) target[k] = {};
      mergeInto(target[k] as M.StateObject, v as M.StateObject);
    } else target[k] = v;
  }
}
function stateWrite(op: Extract<OpName, `state.${string}`>, o: Record<string, unknown>, now: number): (state: M.StateObject) => M.StateObject {
  if (op === 'state.set') {
    const path = statePath(o.path, true);
    const value = jsonOf(o.value, 'value');
    if (!path.length && !isObject(value)) fail('The whole state must be an object');
    return (st) => (!path.length ? (value as M.StateObject) : ((walk(st, path.slice(0, -1))[path[path.length - 1]] = value), st));
  }
  if (op === 'state.merge') {
    const path = statePath(o.path, true);
    const value = jsonOf(o.value, 'value');
    if (!isObject(value)) fail('merge takes an object');
    return (st) => {
      let target = st;
      if (path.length) {
        const parent = walk(st, path.slice(0, -1));
        const k = path[path.length - 1];
        if (!isObject(parent[k])) parent[k] = {};
        target = parent[k] as M.StateObject;
      }
      return mergeInto(target, value as M.StateObject), st;
    };
  }
  if (op === 'state.del') {
    const path = statePath(o.path, false);
    return (st) => {
      const parent = stateAt(st, path.slice(0, -1));
      if (isObject(parent)) delete (parent as M.StateObject)[path[path.length - 1]];
      return st;
    };
  }
  const name = text(o.name, 'name', M.MAX_ACTION_NAME_LENGTH);
  stateKey(name, 'name');
  const data = o.data === undefined ? null : jsonOf(o.data, 'data');
  let ping: M.ActionPing | undefined;
  if (o.ping !== undefined) {
    if (!isObject(o.ping)) fail('ping must be an object with its text');
    const label = o.ping.label === undefined ? '' : text(o.ping.label, 'ping.label', M.MAX_PING_LABEL_LENGTH, { empty: true }).trim();
    ping = { text: text(o.ping.text, 'ping.text', M.MAX_PING_TEXT_LENGTH, { empty: true }), ...(label ? { label } : {}) };
  }
  return (st) => {
    walk(st, [M.ACTIONS_KEY])[name] = { name, data, at: now };
    if (ping && !pinged(st, name)) walk(st, [M.PINGED_KEY])[name] = { ...ping, at: now } as M.StateObject;
    return st;
  };
}
export class Tx {
  private readonly cards: M.Card[];
  private readonly copied = new Set<string>();
  private tombstones: M.Tombstone[];
  private reads: M.Board['reads'];
  private selection: M.Selection;
  private readonly actor: M.Author;
  constructor(
    private readonly base: M.Board,
    actor: M.Author,
    private readonly rev: number,
    private readonly now: number,
  ) {
    void ((this.actor = copyAuthor(actor)), (this.cards = base.cards.slice()), (this.tombstones = base.tombstones.slice()), (this.reads = base.reads), (this.selection = base.selection));
  }
  finish = (): M.Board => ({ v: 1, rev: this.rev, cards: this.cards, selection: this.selection, reads: this.reads, tombstones: this.tombstones });
  private stamp = (): M.Stamp => ({ rev: this.rev, author: this.actor });
  private touch = (card: M.Card, part: keyof M.Card['revs']) => void ((card.updatedAt = this.now), (card.revs[part] = this.rev));
  private unbury = (card: string, kind: M.PieceKind, id: string) => void (this.tombstones = this.tombstones.filter((t) => !(t.card === card && t.kind === kind && t.id === id)));
  private bury(card: string, kind: M.PieceKind, id: string, parent?: string) {
    void (this.unbury(card, kind, id), this.tombstones.push({ kind, id, card, rev: this.rev, author: this.actor, at: this.now, ...(parent ? { parent } : {}) }));
  }
  private card(id: unknown): M.Card {
    const i = this.cards.findIndex((c) => c.id === id);
    if (i < 0) fail(typeof id === 'string' ? `There is no card "${id}" on the board` : 'card must be a card id');
    if (!this.copied.has(this.cards[i].id)) void ((this.cards[i] = JSON.parse(JSON.stringify(this.cards[i]))), this.copied.add(this.cards[i].id));
    return this.cards[i];
  }
  private freshMarkId(card: M.Card, v: unknown, what: string): string {
    const id = pieceId(v, what);
    const taken =
      card.threads.some((t) => t.id === id || t.messages.some((m) => m.id === id)) ||
      card.stickies.some((s) => s.id === id) ||
      card.pictures.some((p) => p.id === id) ||
      this.tombstones.some((t) => t.card === card.id && t.kind !== 'card' && t.kind !== 'state' && t.id === id);
    if (taken) fail(`The id "${id}" is already used on card "${card.id}"`);
    return id;
  }
  private findMark<T extends { id: string }>(card: M.Card, list: T[], id: unknown, label: string): T {
    const found = list.find((x) => x.id === id);
    if (!found) fail(`There is no ${label} "${String(id)}" on card "${card.id}"`);
    return found;
  }
  private setPiece<T extends object, K extends keyof T & string>(target: T, stamps: Partial<Record<K, M.Stamp>>, field: K, value: T[K]): boolean {
    return jsonEqual(target[field], value) ? false : ((target[field] = value), (stamps[field] = this.stamp()), true);
  }
  apply(raw: Op) {
    if (!isObject(raw)) fail('An operation must be an object');
    const o = raw as Record<string, any>;
    const op = o.op as OpName;
    switch (op) {
      case 'card.create': {
        const id = pieceId(o.card, 'card');
        if (this.cards.some((c) => c.id === id) || this.tombstones.some((t) => t.kind === 'card' && t.id === id)) fail(`The card id "${id}" is already used`);
        if (this.cards.length >= M.MAX_CARDS) fail(`The board already has ${M.MAX_CARDS} cards, its limit; remove one first`);
        if (o.kind !== 'html' && o.kind !== 'canvas') fail('kind must be "html" or "canvas"');
        const card: M.Card = {
          id,
          kind: o.kind,
          title: text(o.title, 'title', M.MAX_TITLE_LENGTH).trim(),
          author: this.actor,
          createdAt: this.now,
          updatedAt: this.now,
          state: {},
          threads: [],
          stickies: [],
          pictures: [],
          stamps: { title: this.stamp(), state: {} },
          revs: { content: this.rev, state: this.rev, marks: this.rev },
        };
        if (o.kind === 'html') {
          if (o.content === undefined) fail('An html card needs its content');
          void ((card.content = contentOf(o.content)), (card.stamps.content = this.stamp()));
        } else if (o.content !== undefined) fail("A canvas card has no content; it's a blank surface for marks");
        void (this.cards.push(card), this.copied.add(id), checkCardBytes(card, this.cards));
        return;
      }
      case 'card.title': {
        const card = this.card(o.card);
        if (this.setPiece(card, card.stamps, 'title', text(o.title, 'title', M.MAX_TITLE_LENGTH).trim())) card.updatedAt = this.now;
        return;
      }
      case 'card.content': {
        const card = this.card(o.card);
        if (card.kind !== 'html') fail(`Card "${card.id}" is a canvas; it has no content`);
        if (card.link && !o.viaLink) fail(`Card "${card.id}" is linked to ${card.link.path}; edit that file, or unlink the card first`);
        if (this.setPiece(card, card.stamps, 'content', contentOf(o.content))) this.touch(card, 'content');
        checkCardBytes(card, this.cards);
        return;
      }
      case 'card.rm': {
        const card = this.card(o.card);
        void (this.cards.splice(this.cards.indexOf(card), 1), (this.tombstones = this.tombstones.filter((t) => t.card !== card.id)), this.bury(card.id, 'card', card.id));
        if (this.selection.kind === 'card' && this.selection.id === card.id) this.selection = { kind: 'grid' };
        return;
      }
      case 'card.link': {
        const card = this.card(o.card);
        if (card.kind !== 'html') fail(`Card "${card.id}" is a canvas; only an html card can be linked`);
        if (o.link === null) delete card.link;
        else card.link = linkOf(o.link);
        return;
      }
      case 'card.view': {
        const card = this.card(o.card);
        if (o.view === null) delete card.view;
        else card.view = viewOf(o.view);
        return;
      }
      case 'state.set':
      case 'state.merge':
      case 'state.del':
      case 'state.action':
        this.writeState(this.card(o.card), stateWrite(op, o, this.now));
        return;
      case 'comment.add': {
        const card = this.card(o.card);
        if (card.threads.length >= M.MAX_THREADS_PER_CARD) fail(`Card "${card.id}" already has ${M.MAX_THREADS_PER_CARD} comment threads, its limit`);
        card.threads.push({
          id: this.freshMarkId(card, o.thread, 'thread'),
          anchor: anchorOf(o.anchor, card.kind),
          resolved: false,
          messages: [this.message(card, o.message, o.text)],
          stamps: { resolved: this.stamp(), anchor: this.stamp() },
        });
        this.touch(card, 'marks');
        return;
      }
      case 'comment.reply': {
        const card = this.card(o.card);
        const t = this.findMark(card, card.threads, o.thread, 'comment thread');
        if (t.messages.length >= M.MAX_MESSAGES_PER_THREAD) fail(`Thread "${t.id}" already has ${M.MAX_MESSAGES_PER_THREAD} messages, its limit`);
        void (t.messages.push(this.message(card, o.message, o.text)), this.touch(card, 'marks'));
        return;
      }
      case 'comment.edit': {
        const card = this.card(o.card);
        const t = this.findMark(card, card.threads, o.thread, 'comment thread');
        const m = t.messages.find((x) => x.id === o.message);
        if (!m) fail(`There is no message "${String(o.message)}" in thread "${t.id}"`);
        const body = text(o.text, 'text', M.MAX_COMMENT_LENGTH);
        if (m.text !== body) void ((m.text = body), (m.stamp = this.stamp()), this.touch(card, 'marks'));
        return;
      }
      case 'comment.resolve':
      case 'comment.reopen': {
        const card = this.card(o.card);
        const t = this.findMark(card, card.threads, o.thread, 'comment thread');
        if (this.setPiece(t, t.stamps, 'resolved', op === 'comment.resolve')) this.touch(card, 'marks');
        return;
      }
      case 'comment.reattach': {
        const card = this.card(o.card);
        this.reattach(card, this.findMark(card, card.threads, o.thread, 'comment thread'), o.anchor);
        return;
      }
      case 'comment.rm': {
        const card = this.card(o.card);
        const t = this.findMark(card, card.threads, o.thread, 'comment thread');
        if (o.message !== undefined) {
          const i = t.messages.findIndex((m) => m.id === o.message);
          if (i < 0) fail(`There is no message "${String(o.message)}" in thread "${t.id}"`);
          void (t.messages.splice(i, 1), this.touch(card, 'marks'));
          if (t.messages.length > 0) {
            this.bury(card.id, 'message', String(o.message), t.id);
            return;
          }
        }
        void (card.threads.splice(card.threads.indexOf(t), 1), (this.tombstones = this.tombstones.filter((x) => !(x.card === card.id && x.kind === 'message' && x.parent === t.id))), this.bury(card.id, 'thread', t.id));
        this.touch(card, 'marks');
        return;
      }
      case 'sticky.add': {
        const card = this.card(o.card);
        if (card.stickies.length >= M.MAX_STICKIES_PER_CARD) fail(`Card "${card.id}" already has ${M.MAX_STICKIES_PER_CARD} stickies, its limit`);
        const base = { x: 0, y: 0, ...M.STICKY_SIZE };
        const s = this.stamp();
        card.stickies.push({
          id: this.freshMarkId(card, o.id, 'id'),
          text: o.text === undefined ? '' : text(o.text, 'text', M.MAX_STICKY_TEXT_LENGTH, { empty: true }),
          color: o.color === undefined ? 'yellow' : stickyColor(o.color),
          anchor: anchorOf(o.anchor, card.kind),
          box: o.box === undefined ? base : boxOf(o.box, base),
          stamps: { text: s, color: s, box: s, anchor: s },
        });
        this.touch(card, 'marks');
        return;
      }
      case 'sticky.edit': {
        const card = this.card(o.card);
        const s = this.findMark(card, card.stickies, o.id, 'sticky');
        if (o.text === undefined && o.color === undefined) fail('sticky.edit needs text or color');
        let changed = false;
        if (o.text !== undefined) changed = this.setPiece(s, s.stamps, 'text', text(o.text, 'text', M.MAX_STICKY_TEXT_LENGTH, { empty: true })) || changed;
        if (o.color !== undefined) changed = this.setPiece(s, s.stamps, 'color', stickyColor(o.color)) || changed;
        if (changed) this.touch(card, 'marks');
        return;
      }
      case 'sticky.move':
      case 'picture.move': {
        const card = this.card(o.card);
        const mark = op === 'sticky.move' ? this.findMark(card, card.stickies, o.id, 'sticky') : this.findMark(card, card.pictures, o.id, 'picture');
        if (this.setPiece(mark as M.Sticky, mark.stamps, 'box', boxOf(o.box, mark.box))) this.touch(card, 'marks');
        return;
      }
      case 'sticky.reattach':
      case 'picture.reattach': {
        const card = this.card(o.card);
        const mark = op === 'sticky.reattach' ? this.findMark(card, card.stickies, o.id, 'sticky') : this.findMark(card, card.pictures, o.id, 'picture');
        this.reattach(card, mark, o.anchor);
        return;
      }
      case 'sticky.rm':
      case 'picture.rm': {
        const card = this.card(o.card);
        const kind = op === 'sticky.rm' ? 'sticky' : 'picture';
        const list: { id: string }[] = kind === 'sticky' ? card.stickies : card.pictures;
        const mark = this.findMark(card, list, o.id, kind);
        void (list.splice(list.indexOf(mark), 1), this.bury(card.id, kind, mark.id), this.touch(card, 'marks'));
        return;
      }
      case 'picture.add': {
        const card = this.card(o.card);
        if (card.pictures.length >= M.MAX_PICTURES_PER_CARD) fail(`Card "${card.id}" already has ${M.MAX_PICTURES_PER_CARD} pictures, its limit`);
        const id = this.freshMarkId(card, o.id, 'id');
        const file = pictureFile(o.file);
        const anchor = anchorOf(o.anchor, card.kind);
        if (!isObject(o.box) || o.box.w === undefined || o.box.h === undefined) fail('A picture needs its size: box { w, h }');
        const s = this.stamp();
        void (card.pictures.push({ id, file, anchor, box: boxOf(o.box, { x: 0, y: 0, w: 0, h: 0 }), stamps: { file: s, box: s, anchor: s } }), this.touch(card, 'marks'), checkCardBytes(card, this.cards));
        return;
      }
      case 'picture.file': {
        const card = this.card(o.card);
        const p = this.findMark(card, card.pictures, o.id, 'picture');
        if (this.setPiece(p, p.stamps, 'file', pictureFile(o.file))) this.touch(card, 'marks');
        checkCardBytes(card, this.cards);
        return;
      }
      case 'show':
        this.selection = selectionOf(o.selection, this.cards);
        return;
      case 'marks.resolve': {
        const card = this.card(o.card);
        if (!Array.isArray(o.marks)) fail('marks must be a list of { id, detached }');
        let changed = false;
        for (const m of o.marks) {
          if (!isObject(m) || typeof m.detached !== 'boolean') fail('Each of marks must be { id, detached }');
          const mark = card.threads.find((t) => t.id === m.id) ?? card.stickies.find((s) => s.id === m.id) ?? card.pictures.find((p) => p.id === m.id);
          if (!mark || !!mark.detached === m.detached) continue;
          if (m.detached) mark.detached = true;
          else delete mark.detached;
          changed = true;
        }
        if (changed) card.revs.marks = this.rev;
        return;
      }
      case 'read':
        if (!Array.isArray(o.cards) || !o.cards.every((c: unknown) => typeof c === 'string')) fail('cards must be a list of card ids');
        if (!Number.isSafeInteger(o.rev) || o.rev < 0 || o.rev > this.base.rev) fail(`rev must be a snapshot revision no later than ${this.base.rev}`);
        this.reads = advanced({ ...this.base, cards: this.cards, tombstones: this.tombstones }, this.reads, M.readerOf(this.actor), o.cards, o.rev);
        return;
      case 'prune': {
        if (o.readers !== undefined && !(Array.isArray(o.readers) && o.readers.every((r: unknown) => typeof r === 'string'))) fail('readers must be a list of reader ids');
        const pruned = pruneTombstones({ ...this.finish() }, this.now, o.readers);
        void ((this.tombstones = pruned.tombstones), (this.reads = pruned.reads));
        return;
      }
      case 'reader.forget':
        if (typeof o.reader !== 'string') fail('reader must be a reader id');
        if (Object.hasOwn(this.reads, o.reader)) void ((this.reads = { ...this.reads }), delete this.reads[o.reader]);
        return;
      default:
        fail(`Unknown operation "${String(o.op)}"; it must be one of ${OP_NAMES.join(', ')}`);
    }
  }
  private message = (card: M.Card, id: unknown, body: unknown): M.Message => ({ id: this.freshMarkId(card, id, 'message'), author: this.actor, text: text(body, 'text', M.MAX_COMMENT_LENGTH), at: this.now, stamp: this.stamp() });
  private reattach(card: M.Card, mark: M.Thread | M.Sticky | M.Picture, anchor: unknown) {
    const changed = this.setPiece(mark as M.Sticky, mark.stamps, 'anchor', anchorOf(anchor, card.kind));
    if (mark.detached) void (delete mark.detached, (card.revs.marks = this.rev));
    if (changed) this.touch(card, 'marks');
  }
  private writeState(card: M.Card, write: (state: M.StateObject) => M.StateObject) {
    const before = stateLeaves(card.state);
    card.state = write(card.state);
    const sz = utf8Length(JSON.stringify(card.state));
    if (sz > M.MAX_STATE_BYTES) fail(`Card "${card.id}"'s state would be ${bytes(sz)}; the limit is ${bytes(M.MAX_STATE_BYTES)}`);
    const after = stateLeaves(card.state);
    const old = card.stamps.state;
    const stamps: Record<string, M.Stamp> = {};
    let changed = false;
    for (const [key, value] of after)
      if (before.has(key) && Object.hasOwn(old, key) && jsonEqual(before.get(key), value)) stamps[key] = old[key];
      else void ((stamps[key] = this.stamp()), this.unbury(card.id, 'state', key), (changed = true));
    for (const key of before.keys()) {
      if (after.has(key)) continue;
      void (this.bury(card.id, 'state', key), (changed = true));
    }
    card.stamps.state = stamps;
    if (changed) this.touch(card, 'state');
  }
}
