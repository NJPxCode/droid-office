export const CANONICAL_WIDTH = 1280;
export const CARD_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
export const CARD_ALLOW = 'clipboard-write *; fullscreen *';
export const BRIDGE_CHANNEL = 'droid-office-whiteboard';
export const STICKY_COLORS = { yellow: '#ffd866', pink: '#ff9fc6', blue: '#8fd3ff', green: '#a6e3a1', orange: '#ffb070', purple: '#cdb4ff' };
export const STICKY_SIZE = { w: 200, h: 160 };
export const CANVAS_MARGIN = 80;
const DRAG_MIN = 40;
const CANVAS_EMPTY = { x: 0, y: 0, w: CANONICAL_WIDTH, h: 720 };
const OWNER = { kind: 'owner' };
export const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const isPoint = (v) => isObj(v) && isNum(v.x) && isNum(v.y);
const isPath = (v) => Array.isArray(v) && v.every((k) => typeof k === 'string');
export const isAnchor = (v) => isObj(v) && isPoint(v.point) && (v.kind === 'point' || (v.kind === 'element' && isPoint(v.offset) && (typeof v.wbId === 'string' || typeof v.selector === 'string')));
export const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
export const anchorKey = (a) => JSON.stringify(a);
export const contentRev = (c) => c?.stamps?.content?.rev ?? 0;
export const authorName = (a) => (!a || a.kind === 'owner' ? 'You' : a.name || 'A worker');
export const authorColor = (a) => (!a || a.kind === 'owner' ? '#eeeeee' : a.color || '#eeeeee');
export function indexViewport(frameLeft, frameWidth, viewportLeft, viewportWidth) {
  const x = Math.max(0, Math.min(frameWidth, viewportLeft - frameLeft));
  return { x, width: Math.max(x, Math.min(frameWidth, viewportLeft + viewportWidth - frameLeft)) - x };
}
export function isMarkdown(card) {
  if (card?.kind === 'canvas' || !card?.content) return false;
  const { format, files } = card.content;
  return ['markdown', 'video', 'image', 'html'].includes(format) ? format === 'markdown' : Object.hasOwn(files ?? {}, 'document.md');
}
export const normalizeColorScheme = (v) => (v === 'dark' || v === 'light' ? v : 'normal');
export function frameAppearance(v) {
  const scheme = normalizeColorScheme(v);
  return scheme === 'dark' ? { scheme: 'dark', frameColorScheme: 'dark', transparent: true } : { scheme, frameColorScheme: 'light', transparent: false };
}
export function jsonEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]));
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k], b[k]));
}
export function parseStatePathKey(key) {
  try {
    const p = JSON.parse(key);
    return isPath(p) ? p : [key];
  } catch {
    return [key];
  }
}
const walk = (state, path) => path.reduce((cur, k) => (isObj(cur[k]) ? cur[k] : (cur[k] = {})), state);
function mergeInto(target, src) {
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (isObj(v)) mergeInto(isObj(target[k]) ? target[k] : (target[k] = {}), v);
    else target[k] = copy(v);
  }
}
export const pinged = (state, name) => isObj(state?.pinged) && Object.hasOwn(state.pinged, name);
export function stateWith(state, op, now = Date.now()) {
  const s = copy(state) ?? {};
  const path = op.path ?? [];
  if (op.op === 'state.set') {
    if (!path.length) return isObj(op.value) ? copy(op.value) : s;
    walk(s, path.slice(0, -1))[path.at(-1)] = copy(op.value);
  } else if (op.op === 'state.merge') mergeInto(path.length ? walk(s, path) : s, op.value);
  else if (op.op === 'state.del') {
    let parent = s;
    for (const k of path.slice(0, -1)) parent = isObj(parent) ? parent[k] : undefined;
    if (isObj(parent)) delete parent[path.at(-1)];
  } else if (op.op === 'state.action') {
    walk(s, ['actions'])[op.name] = { name: op.name, data: op.data === undefined ? null : copy(op.data), at: now };
    if (isObj(op.ping) && !pinged(s, op.name)) {
      const label = typeof op.ping.label === 'string' ? op.ping.label.trim() : '';
      walk(s, ['pinged'])[op.name] = label ? { text: op.ping.text, label, at: now } : { text: op.ping.text, at: now };
    }
  }
  return s;
}
export function pingOf(v) {
  if (v === undefined) return undefined;
  return !isObj(v) || typeof v.text !== 'string' || (v.label !== undefined && typeof v.label !== 'string') ? null : v.label === undefined ? { text: v.text } : { text: v.text, label: v.label };
}
export function writeOp(card, w) {
  if (!isObj(w) || !isPath(w.path)) return null;
  if (w.op === 'set' && w.value !== undefined) return { op: 'state.set', card, path: w.path, value: w.value };
  return w.op === 'merge' && isObj(w.value) ? { op: 'state.merge', card, path: w.path, value: w.value } : w.op === 'del' && w.path.length > 0 ? { op: 'state.del', card, path: w.path } : null;
}
export const actionOp = (card, name, data, ping) => ({ op: 'state.action', card, name, ...(data === undefined ? {} : { data }), ...(ping === undefined ? {} : { ping }) });
export function stateChanges(before, next) {
  const [was, now] = [before?.stamps?.state ?? {}, next?.stamps?.state ?? {}];
  return Object.keys(now).flatMap((k) => (!was[k] || was[k].rev !== now[k].rev ? [{ path: parseStatePathKey(k), author: now[k].author }] : []));
}
export function normalize(c) {
  void ((c.threads = Array.isArray(c.threads) ? c.threads : []), (c.stickies = Array.isArray(c.stickies) ? c.stickies : []), (c.pictures = Array.isArray(c.pictures) ? c.pictures : []), (c.state = isObj(c.state) ? c.state : {}));
  return (c.stamps = isObj(c.stamps) ? c.stamps : {}), (c.stamps.state = isObj(c.stamps.state) ? c.stamps.state : {}), c;
}
export const findMark = (card, kind, id) => (kind === 'thread' ? card.threads : kind === 'sticky' ? card.stickies : card.pictures).find((m) => m.id === id) ?? null;
export const kindOf = (card, id) => ['thread', 'sticky', 'picture'].find((k) => findMark(card, k, id)) ?? null;
export function applyLocal(card, op) {
  if (op.op.startsWith('state.')) return void (card.state = stateWith(card.state, op));
  if (op.op === 'sticky.add') return void card.stickies.push({ id: op.id, text: op.text ?? '', color: op.color ?? 'yellow', anchor: op.anchor, box: { x: 0, y: 0, ...STICKY_SIZE, ...op.box }, stamps: { text: { rev: 0, author: OWNER } } });
  if (op.op === 'picture.add') return void card.pictures.push({ id: op.id, file: op.file, anchor: op.anchor, box: { x: 0, y: 0, ...op.box }, stamps: { file: { rev: 0, author: OWNER } } });
  if (op.op === 'sticky.move' || op.op === 'picture.move') {
    const m = findMark(card, op.op.split('.')[0], op.id);
    if (m) m.box = { ...m.box, ...op.box };
  } else if (op.op.endsWith('.reattach')) {
    const m = op.op === 'comment.reattach' ? findMark(card, 'thread', op.thread) : findMark(card, op.op.split('.')[0], op.id);
    if (m) void ((m.anchor = op.anchor), delete m.detached);
  } else if (op.op === 'sticky.rm') card.stickies = card.stickies.filter((x) => x.id !== op.id);
  else if (op.op === 'picture.rm') card.pictures = card.pictures.filter((x) => x.id !== op.id);
  else if (op.op === 'marks.resolve')
    for (const r of op.marks) {
      const m = findMark(card, 'thread', r.id) ?? findMark(card, 'sticky', r.id) ?? findMark(card, 'picture', r.id);
      if (m && r.detached) m.detached = true;
      else if (m) delete m.detached;
    }
}
export function canvasBounds(card, margin = CANVAS_MARGIN, at = (m) => m.anchor.point) {
  const boxes = [
    ...card.pictures.map((p) => ({ ...p.box, x: at(p).x + p.box.x, y: at(p).y + p.box.y })),
    ...card.stickies.map((s) => ({ ...s.box, x: at(s).x + s.box.x, y: at(s).y + s.box.y })),
    ...card.threads.map((t) => ({ x: at(t).x, y: at(t).y, w: 1, h: 1 })),
  ];
  if (!boxes.length) return CANVAS_EMPTY;
  const x0 = Math.min(...boxes.map((b) => b.x)) - margin;
  const y0 = Math.min(...boxes.map((b) => b.y)) - margin;
  return { x: x0, y: y0, w: Math.max(...boxes.map((b) => b.x + b.w)) + margin - x0, h: Math.max(...boxes.map((b) => b.y + b.h)) + margin - y0 };
}
export function pictureSize(natural, max = 480) {
  const [w, h] = [Math.max(1, natural.w), Math.max(1, natural.h)];
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(16, Math.round(w * s)), h: Math.max(16, Math.round(h * s)) };
}
export const dragPreview = (o, box, dx, dy, what) =>
  what === 'move' ? { x: o.x + box.x + dx, y: o.y + box.y + dy, w: box.w, h: box.h } : { x: o.x + box.x, y: o.y + box.y, w: Math.max(DRAG_MIN, box.w + dx), h: Math.max(DRAG_MIN, box.h + dy) };
const moveOp = (kind, card, id, box) => ({ op: `${kind}.move`, card, id, box });
const reattachOne = (kind, card, id, anchor) => ({ op: `${kind}.reattach`, card, id, anchor });
export function dragMarkOps(o) {
  if (o.what === 'resize') return [moveOp(o.kind, o.card, o.id, { w: Math.round(Math.max(DRAG_MIN, o.box.w + o.dx)), h: Math.round(Math.max(DRAG_MIN, o.box.h + o.dy)) })];
  if (!o.anchor) return [moveOp(o.kind, o.card, o.id, { x: Math.round(o.box.x + o.dx), y: Math.round(o.box.y + o.dy) })];
  return [reattachOne(o.kind, o.card, o.id, o.anchor), ...(o.box.x !== 0 || o.box.y !== 0 ? [moveOp(o.kind, o.card, o.id, { x: 0, y: 0 })] : [])];
}
export function reattachMarkOps(o) {
  if (o.kind === 'thread') return [{ op: 'comment.reattach', card: o.card, thread: o.id, anchor: o.anchor }];
  return [reattachOne(o.kind, o.card, o.id, o.anchor), ...(o.box && (o.box.x !== 0 || o.box.y !== 0) ? [moveOp(o.kind, o.card, o.id, { x: 0, y: 0 })] : [])];
}
