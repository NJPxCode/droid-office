import { type Anchor, type Author, type Board, type Box, CANONICAL_WIDTH, type Card, changesFor, findCard, OWNER, type Op, type PieceKind, type PieceRef, type Point, parseStatePathKey, type Stamp, statePathKey } from './whiteboard.js';
export type MarkSpot = { point: Point; detached: boolean };
export type PlacedMark = { id: string; kind: 'thread' | 'sticky' | 'picture'; x: number; y: number; w: number; h: number; detached: boolean };
const DRAG_MIN = 40;
const WINDOW_CANVAS_EMPTY: Box = { x: 0, y: 0, w: CANONICAL_WIDTH, h: 720 };
function placeMark(kind: PlacedMark['kind'], id: string, spot: MarkSpot, box?: Box, pin = 0): PlacedMark {
  if (kind === 'thread') {
    const size = pin > 0 ? pin : 1;
    const shift = pin > 0 ? pin / 2 : 0;
    return { id, kind, x: spot.point.x - shift, y: spot.point.y - shift, w: size, h: size, detached: spot.detached };
  }
  const b = box ?? { x: 0, y: 0, w: 0, h: 0 };
  return { id, kind, x: spot.point.x + b.x, y: spot.point.y + b.y, w: b.w, h: b.h, detached: spot.detached };
}
export const placeMarks = (card: Pick<Card, 'threads' | 'stickies' | 'pictures'>, at: (id: string, anchor: Anchor) => MarkSpot = (_id, anchor) => ({ point: anchor.point, detached: false }), pin = 0): PlacedMark[] => [
  ...card.pictures.map((p) => placeMark('picture', p.id, at(p.id, p.anchor), p.box, pin)),
  ...card.stickies.map((s) => placeMark('sticky', s.id, at(s.id, s.anchor), s.box, pin)),
  ...card.threads.map((t) => placeMark('thread', t.id, at(t.id, t.anchor), undefined, pin)),
];
export function boundsOf(boxes: readonly { x: number; y: number; w: number; h: number }[], margin: number, empty: Box): Box {
  if (!boxes.length) return empty;
  const x0 = Math.min(...boxes.map((b) => b.x)) - margin;
  const y0 = Math.min(...boxes.map((b) => b.y)) - margin;
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)) + margin;
  const y1 = Math.max(...boxes.map((b) => b.y + b.h)) + margin;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export const canvasBounds = (card: Pick<Card, 'threads' | 'stickies' | 'pictures'>, margin: number, empty: Box = WINDOW_CANVAS_EMPTY): Box => boundsOf(placeMarks(card), margin, empty);
export function dragBox(a: Point, b: Point, fallback: { w: number; h: number }, min = DRAG_MIN): Box {
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  return w < min && h < min ? { x: a.x, y: a.y, w: fallback.w, h: fallback.h } : { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.max(min, Math.round(w)), h: Math.max(min, Math.round(h)) };
}
export function pictureSize(natural: { w: number; h: number }, max = 480): { w: number; h: number } {
  const w = Math.max(1, natural.w);
  const h = Math.max(1, natural.h);
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(16, Math.round(w * s)), h: Math.max(16, Math.round(h * s)) };
}
export const dragPreview = (origin: Point, box: Box, dx: number, dy: number, what: 'move' | 'resize'): Box =>
  what === 'move' ? { x: origin.x + box.x + dx, y: origin.y + box.y + dy, w: box.w, h: box.h } : { x: origin.x + box.x, y: origin.y + box.y, w: Math.max(DRAG_MIN, box.w + dx), h: Math.max(DRAG_MIN, box.h + dy) };
const moveOp = (kind: 'sticky' | 'picture', card: string, id: string, box: Partial<Box>): Op => (kind === 'sticky' ? { op: 'sticky.move', card, id, box } : { op: 'picture.move', card, id, box });
const reattachOne = (kind: 'sticky' | 'picture', card: string, id: string, anchor: Anchor): Op => (kind === 'sticky' ? { op: 'sticky.reattach', card, id, anchor } : { op: 'picture.reattach', card, id, anchor });
export function dragMarkOps(o: { card: string; kind: 'sticky' | 'picture'; id: string; what: 'move' | 'resize'; box: Box; dx: number; dy: number; anchor?: Anchor }): Op[] {
  if (o.what === 'resize') return [moveOp(o.kind, o.card, o.id, { w: Math.round(Math.max(DRAG_MIN, o.box.w + o.dx)), h: Math.round(Math.max(DRAG_MIN, o.box.h + o.dy)) })];
  if (!o.anchor) return [moveOp(o.kind, o.card, o.id, { x: Math.round(o.box.x + o.dx), y: Math.round(o.box.y + o.dy) })];
  const ops: Op[] = [reattachOne(o.kind, o.card, o.id, o.anchor)];
  if (o.box.x !== 0 || o.box.y !== 0) ops.push(moveOp(o.kind, o.card, o.id, { x: 0, y: 0 }));
  return ops;
}
export function reattachMarkOps(o: { card: string; kind: 'thread' | 'sticky' | 'picture'; id: string; anchor: Anchor; box?: Box }): Op[] {
  if (o.kind === 'thread') return [{ op: 'comment.reattach', card: o.card, thread: o.id, anchor: o.anchor }];
  const ops: Op[] = [reattachOne(o.kind, o.card, o.id, o.anchor)];
  if (o.box && (o.box.x !== 0 || o.box.y !== 0)) ops.push(moveOp(o.kind, o.card, o.id, { x: 0, y: 0 }));
  return ops;
}
export type ChangeVerb = 'renamed' | 'content' | 'state' | 'commented' | 'replied' | 'resolved' | 'reopened' | 'moved-pin' | 'added' | 'edited' | 'recolored' | 'moved' | 'reattached' | 'replaced' | 'removed';
export type ChangeItem = { key: string; verb: ChangeVerb; text: string; author: Author; rev: number; mark?: { kind: 'thread' | 'sticky' | 'picture'; id: string } };
const pieceKey = (p: PieceRef) => (p.kind === 'title' || p.kind === 'content' ? p.kind : p.kind === 'state' ? `state:${statePathKey(p.path)}` : p.kind === 'message' ? `msg:${p.thread}:${p.id}` : `${p.kind}:${p.id}:${p.field}`);
const clipText = (s: string, max = 60) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
export function changesSince(board: Board, cardId: string, since: number): ChangeItem[] {
  const view: Board = { ...board, reads: { ...board.reads, [OWNER]: { ...(board.reads[OWNER] ?? {}), [cardId]: since } } };
  const ch = changesFor(view, OWNER, cardId);
  if (!ch.changed) return [];
  const fresh = new Set(ch.pieces.map(pieceKey));
  const has = (k: string) => fresh.has(k);
  const card = findCard(board, cardId);
  const out: ChangeItem[] = [];
  const add = (key: string, verb: ChangeVerb, text: string, stamp: Pick<Stamp, 'rev' | 'author'>, mark?: ChangeItem['mark']) => out.push({ key, verb, text, author: stamp.author, rev: stamp.rev, ...(mark ? { mark } : {}) });
  if (card) {
    if (since === 0 && card.author.kind !== 'owner') add('new', 'added', card.kind === 'canvas' ? 'Made this canvas' : 'Put this card up', { rev: card.stamps.title.rev, author: card.author });
    else {
      if (has('title')) add('title', 'renamed', `Renamed it to “${card.title}”`, card.stamps.title);
      if (card.stamps.content && has('content')) add('content', 'content', 'Changed the page', card.stamps.content);
    }
    const stamped = ch.pieces.flatMap((p) => (p.kind === 'state' && card.stamps.state[statePathKey(p.path)] ? [{ path: p.path, stamp: card.stamps.state[statePathKey(p.path)] }] : []));
    if (stamped.length) {
      const latest = stamped.reduce((a, b) => (b.stamp.rev > a.stamp.rev ? b : a));
      const names = stamped.map((s) => s.path.join('.'));
      add('state', 'state', stamped.length === 1 ? `Set ${names[0]}` : `Set ${stamped.length} values: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`, latest.stamp);
    }
    for (const t of card.threads) {
      const mark = { kind: 'thread' as const, id: t.id };
      const first = t.messages[0];
      const isNew = !!first && has(`msg:${t.id}:${first.id}`) && t.stamps.anchor.rev === first.stamp.rev;
      if (isNew && first) add(`t:${t.id}`, 'commented', `Commented: “${clipText(first.text)}”`, first.stamp, mark);
      for (const m of t.messages.slice(isNew ? 1 : 0)) if (has(`msg:${t.id}:${m.id}`)) add(`m:${m.id}`, 'replied', `Replied: “${clipText(m.text)}”`, m.stamp, mark);
      if (!isNew && has(`thread:${t.id}:resolved`)) add(`r:${t.id}`, t.resolved ? 'resolved' : 'reopened', t.resolved ? 'Resolved a comment' : 'Reopened a comment', t.stamps.resolved, mark);
      if (!isNew && has(`thread:${t.id}:anchor`)) add(`a:${t.id}`, 'moved-pin', 'Moved a comment pin', t.stamps.anchor, mark);
    }
    for (const s of card.stickies) {
      const mark = { kind: 'sticky' as const, id: s.id };
      const st = s.stamps;
      if (has(`sticky:${s.id}:anchor`) && st.anchor.rev === st.text.rev && st.text.rev === st.color.rev && st.color.rev === st.box.rev) {
        add(`s:${s.id}`, 'added', s.text ? `Added a sticky: “${clipText(s.text)}”` : 'Added a sticky', st.anchor, mark);
        continue;
      }
      if (has(`sticky:${s.id}:text`)) add(`st:${s.id}`, 'edited', `Edited a sticky: “${clipText(s.text)}”`, st.text, mark);
      if (has(`sticky:${s.id}:color`)) add(`sc:${s.id}`, 'recolored', 'Recolored a sticky', st.color, mark);
      if (has(`sticky:${s.id}:box`)) add(`sb:${s.id}`, 'moved', 'Moved or resized a sticky', st.box, mark);
      if (has(`sticky:${s.id}:anchor`)) add(`sa:${s.id}`, 'reattached', 'Reattached a sticky', st.anchor, mark);
    }
    for (const p of card.pictures) {
      const mark = { kind: 'picture' as const, id: p.id };
      const st = p.stamps;
      if (has(`picture:${p.id}:anchor`) && st.anchor.rev === st.file.rev && st.file.rev === st.box.rev) {
        add(`p:${p.id}`, 'added', 'Added a picture', st.anchor, mark);
        continue;
      }
      if (has(`picture:${p.id}:file`)) add(`pf:${p.id}`, 'replaced', 'Replaced a picture', st.file, mark);
      if (has(`picture:${p.id}:box`)) add(`pb:${p.id}`, 'moved', 'Moved or resized a picture', st.box, mark);
      if (has(`picture:${p.id}:anchor`)) add(`pa:${p.id}`, 'reattached', 'Reattached a picture', st.anchor, mark);
    }
  }
  const gone: Partial<Record<PieceKind, string>> = { thread: 'a comment thread', message: 'a comment', sticky: 'a sticky', picture: 'a picture', state: 'a value', card: 'the card' };
  for (const t of ch.removed) add(`x:${t.kind}:${t.id}`, 'removed', t.kind === 'state' ? `Removed ${parseStatePathKey(t.id).join('.')}` : `Removed ${gone[t.kind] ?? 'something'}`, t);
  return out.sort((a, b) => b.rev - a.rev);
}
