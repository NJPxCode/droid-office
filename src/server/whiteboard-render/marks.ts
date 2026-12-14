import type { Page } from 'playwright-core';
import { BRIDGE_CHANNEL, parseFrameMsg } from '../../shared/whiteboard-bridge.js';
import { boundsOf, placeMarks } from '../../shared/whiteboard-marks.js';
import { CANONICAL_WIDTH, STICKY_COLORS, type Anchor, type Card, type Point } from '../../shared/whiteboard.js';
import type { DrawnMark } from '../whiteboard.js';
import { CANVAS_MARGIN, FRAME_HEIGHT, MAX_CANVAS_WIDTH, PIN_SIZE, TIMEOUT, within, type CanvasPlan, type Draw, type HarnessWindow } from './types.js';
export type Located = { id: string; point: Point | null; detached: boolean; element: boolean };
export function drawn(m: Draw, plan?: { x: number; y: number }): DrawnMark {
  const x = m.x + (plan?.x ?? 0);
  const y = m.y + (plan?.y ?? 0);
  return m.kind === 'thread' ? { id: m.id, kind: m.kind, x: x + m.w / 2, y: y + m.h / 2, detached: m.detached } : { id: m.id, kind: m.kind, x, y, w: m.w, h: m.h, detached: m.detached };
}
export async function locate(page: Page, card: Card, nonce: string): Promise<Map<string, Located> | undefined> {
  const anchors = [...card.threads, ...card.stickies, ...card.pictures].map((m) => ({ id: m.id, anchor: m.anchor }));
  if (!anchors.length) return new Map();
  const raw = await within(
    page.evaluate((a) => (globalThis as unknown as HarnessWindow).__wb.locate(a), anchors),
    4000,
  );
  if (raw === TIMEOUT || raw === null) return undefined;
  const msg = parseFrameMsg({ type: 'positions', req: 1, positions: raw, channel: BRIDGE_CHANNEL, nonce }, nonce);
  if (msg?.type !== 'positions') return undefined;
  const byId = new Map<string, Anchor>(anchors.map((a) => [a.id, a.anchor]));
  const out = new Map<string, Located>();
  for (const p of msg.positions) {
    const anchor = byId.get(p.id);
    if (!anchor || out.has(p.id)) continue;
    out.set(p.id, { id: p.id, point: p.point && Math.abs(p.point.x) < 1e7 && Math.abs(p.point.y) < 1e7 ? p.point : null, detached: p.detached || !p.point, element: anchor.kind === 'element' });
  }
  return out;
}
export function drawsFor(card: Card, located: Map<string, Located> | undefined): Draw[] {
  const at = (id: string, anchor: Anchor): { p: Point; detached: boolean } => {
    const l = located?.get(id);
    if (l?.point && !l.detached) return { p: l.point, detached: false };
    return { p: anchor.point, detached: l ? true : anchor.kind === 'element' && !!(card.threads.find((t) => t.id === id) ?? card.stickies.find((s) => s.id === id) ?? card.pictures.find((x) => x.id === id))?.detached };
  };
  return marksAt(card, at);
}
function marksAt(card: Card, at: (id: string, anchor: Anchor) => { p: Point; detached: boolean }): (Draw & { id: string })[] {
  const placed = placeMarks(
    card,
    (id, anchor) => {
      const spot = at(id, anchor);
      return { point: spot.p, detached: spot.detached };
    },
    PIN_SIZE,
  );
  const pictures = new Map(card.pictures.map((p) => [p.id, p]));
  const stickies = new Map(card.stickies.map((s) => [s.id, s]));
  const threads = new Map(card.threads.map((t, i) => [t.id, { t, n: i + 1 }]));
  return placed.map((m) => {
    if (m.kind === 'picture') {
      const p = pictures.get(m.id);
      return p ? { ...m, src: `/pic/${p.file.hash}` } : m;
    }
    if (m.kind === 'sticky') {
      const s = stickies.get(m.id);
      return s ? { ...m, color: STICKY_COLORS[s.color] ?? STICKY_COLORS.yellow, text: s.text } : m;
    }
    const t = threads.get(m.id);
    return t ? { ...m, n: t.n, resolved: t.t.resolved } : m;
  });
}
export function canvasPlan(card: Card): CanvasPlan {
  const marks = marksAt(card, (_id, anchor) => ({ p: anchor.point, detached: false }));
  if (!marks.length) return { x: 0, y: 0, w: CANONICAL_WIDTH, h: FRAME_HEIGHT, scale: 1, marks };
  const bounds = boundsOf(marks, CANVAS_MARGIN, { x: 0, y: 0, w: CANONICAL_WIDTH, h: FRAME_HEIGHT });
  const x = Math.floor(bounds.x);
  const y = Math.floor(bounds.y);
  const w = Math.ceil(bounds.x + bounds.w - x);
  const h = Math.ceil(bounds.y + bounds.h - y);
  return { x, y, w, h, scale: Math.min(1, MAX_CANVAS_WIDTH / w), marks: marks.map((m) => ({ ...m, x: m.x - x, y: m.y - y })) };
}
