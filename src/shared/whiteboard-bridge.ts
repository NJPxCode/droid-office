import type { ActionPing, Anchor, Author, Json, Op, Point, StateObject } from './whiteboard.js';
export const BRIDGE_CHANNEL = 'droid-office-whiteboard';
export const CARD_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
export const CARD_ALLOW = 'clipboard-write *; fullscreen *';
export const CARD_FRAME = { sandbox: CARD_SANDBOX, allow: CARD_ALLOW, referrerpolicy: 'no-referrer' } as const;
export const MAX_FOCUS_VALUE = 100_000;
export type BridgeMode = 'use' | 'markup';
export type BridgeCard = { id: string; title: string; author: Author };
export type StateWrite = { op: 'set'; path: string[]; value: Json } | { op: 'merge'; path: string[]; value: StateObject } | { op: 'del'; path: string[] };
export type FocusedField = { key?: string; index?: number; selector?: string; start?: number; end?: number; direction?: 'forward' | 'backward' | 'none'; value?: string; composing?: boolean };
export type FrameColorScheme = 'dark' | 'light' | 'normal';
export type HostMsg =
  | { type: 'init'; card: BridgeCard; state: StateObject; rendering: boolean; mode: BridgeMode; width: number }
  | { type: 'state'; state: StateObject; changes?: { path: string[]; author: Author }[] }
  | { type: 'anchorAt'; req: number; point: Point }
  | { type: 'locate'; req: number; anchors: { id: string; anchor: Anchor }[] }
  | { type: 'mode'; mode: BridgeMode }
  | { type: 'indexViewport'; x: number; y: number; width: number; height: number; zoom: number }
  | { type: 'scrollTo'; x: number; y: number; seq?: number }
  | { type: 'focus'; field: FocusedField }
  | { type: 'buttons'; to: string | null; reason?: string }
  | { type: 'seekMedia'; seconds: number };
export type FrameMsg =
  | { type: 'ready'; version: number }
  | { type: 'colorScheme'; scheme: FrameColorScheme }
  | { type: 'markdownTheme'; theme: 'dark' | 'light' }
  | { type: 'write'; write: StateWrite }
  | { type: 'action'; name: string; data?: Json; ping?: ActionPing }
  | { type: 'anchor'; req: number; anchor: Anchor | null; mediaTime?: number }
  | { type: 'positions'; req: number; positions: { id: string; point: Point | null; detached: boolean }[] }
  | { type: 'layout'; width: number; height: number; scrollX: number; scrollY: number; seq?: number }
  | { type: 'wheel'; point: Point; dx: number; dy: number; deltaMode: number; zoom: boolean; shift: boolean }
  | { type: 'space'; pressed: boolean }
  | { type: 'shortcut'; key: 'm' | 'h' | 'f' | '+' | '-' | '0' | '1' | '[' | ']' }
  | { type: 'pan'; phase: 'start' | 'move' | 'end'; point: Point }
  | { type: 'focus'; field: FocusedField | null }
  | { type: 'escape' };
export type Wrapped<T> = T & { channel: typeof BRIDGE_CHANNEL; nonce: string };
export const wrap = <T extends HostMsg | FrameMsg>(msg: T, nonce: string): Wrapped<T> => ({ ...msg, channel: BRIDGE_CHANNEL, nonce });
export const nonceFromHash = (hash: string): string | undefined => /(?:^#|&)wb=([A-Za-z0-9_-]{16,128})(?:&|$)/.exec(hash)?.[1];
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isReq = (v: unknown): v is number => Number.isSafeInteger(v);
const isMode = (v: unknown): v is BridgeMode => v === 'use' || v === 'markup';
const isPath = (v: unknown): v is string[] => Array.isArray(v) && v.every((k) => typeof k === 'string');
const isPoint = (v: unknown): v is Point => isObj(v) && isNum(v.x) && isNum(v.y);
const isAnchor = (v: unknown): v is Anchor => isObj(v) && isPoint(v.point) && (v.kind === 'point' || (v.kind === 'element' && isPoint(v.offset) && (typeof v.wbId === 'string' || typeof v.selector === 'string')));
const onBridge = (data: unknown, nonce: string) => isObj(data) && data.channel === BRIDGE_CHANNEL && typeof data.nonce === 'string' && nonce !== '' && data.nonce === nonce;
export function parseHostMsg(data: unknown, nonce: string): HostMsg | undefined {
  if (!onBridge(data, nonce)) return undefined;
  const d = data as Record<string, any>;
  switch (d.type) {
    case 'init':
      return isObj(d.card) && typeof d.card.id === 'string' && typeof d.card.title === 'string' && isObj(d.card.author) && isObj(d.state) && typeof d.rendering === 'boolean' && isMode(d.mode) && isNum(d.width)
        ? { type: 'init', card: { id: d.card.id, title: d.card.title, author: d.card.author as Author }, state: d.state, rendering: d.rendering, mode: d.mode, width: d.width }
        : undefined;
    case 'state':
      return isObj(d.state) && (d.changes === undefined || (Array.isArray(d.changes) && d.changes.every((c: unknown) => isObj(c) && isPath(c.path) && isObj(c.author))))
        ? { type: 'state', state: d.state, ...(d.changes ? { changes: d.changes } : {}) }
        : undefined;
    case 'anchorAt':
      return isReq(d.req) && isPoint(d.point) ? { type: 'anchorAt', req: d.req, point: { x: d.point.x, y: d.point.y } } : undefined;
    case 'locate':
      return isReq(d.req) && Array.isArray(d.anchors) && d.anchors.every((a: unknown) => isObj(a) && typeof a.id === 'string' && isAnchor(a.anchor)) ? { type: 'locate', req: d.req, anchors: d.anchors } : undefined;
    case 'mode':
      return isMode(d.mode) ? { type: 'mode', mode: d.mode } : undefined;
    case 'scrollTo':
      return isNum(d.x) && isNum(d.y) && (d.seq === undefined || (isReq(d.seq) && d.seq >= 0)) ? { type: 'scrollTo', x: d.x, y: d.y, ...(d.seq === undefined ? {} : { seq: d.seq }) } : undefined;
    case 'indexViewport':
      return isNum(d.x) && d.x >= 0 && isNum(d.y) && d.y >= 0 && isNum(d.width) && d.width > 0 && isNum(d.height) && d.height > 0 && isNum(d.zoom) && d.zoom > 0
        ? { type: 'indexViewport', x: d.x, y: d.y, width: d.width, height: d.height, zoom: d.zoom }
        : undefined;
    case 'focus': {
      const field = focusedField(d.field);
      return field ? { type: 'focus', field } : undefined;
    }
    case 'buttons':
      if ((d.to !== null && !(typeof d.to === 'string' && d.to)) || (d.reason !== undefined && typeof d.reason !== 'string')) return undefined;
      return d.to === null ? { type: 'buttons', to: null, ...(d.reason === undefined ? {} : { reason: d.reason }) } : { type: 'buttons', to: d.to };
    case 'seekMedia':
      return isNum(d.seconds) && d.seconds >= 0 ? { type: 'seekMedia', seconds: d.seconds } : undefined;
    default:
      return undefined;
  }
}
export function parseFrameMsg(data: unknown, nonce: string): FrameMsg | undefined {
  if (!onBridge(data, nonce)) return undefined;
  const d = data as Record<string, any>;
  switch (d.type) {
    case 'ready':
      return isNum(d.version) ? { type: 'ready', version: d.version } : undefined;
    case 'colorScheme':
      return { type: 'colorScheme', scheme: d.scheme === 'dark' || d.scheme === 'light' ? d.scheme : 'normal' };
    case 'markdownTheme':
      return d.theme === 'dark' || d.theme === 'light' ? { type: 'markdownTheme', theme: d.theme } : undefined;
    case 'write': {
      const w = d.write;
      if (!isObj(w) || !isPath(w.path)) return undefined;
      if (w.op === 'set' && w.value !== undefined) return { type: 'write', write: { op: 'set', path: w.path, value: w.value } };
      if (w.op === 'merge' && isObj(w.value)) return { type: 'write', write: { op: 'merge', path: w.path, value: w.value } };
      return w.op === 'del' && w.path.length > 0 ? { type: 'write', write: { op: 'del', path: w.path } } : undefined;
    }
    case 'action': {
      if (typeof d.name !== 'string' || d.name === '') return undefined;
      if (d.ping !== undefined && !(isObj(d.ping) && typeof d.ping.text === 'string' && (d.ping.label === undefined || typeof d.ping.label === 'string'))) return undefined;
      const ping = d.ping === undefined ? undefined : d.ping.label === undefined ? { text: d.ping.text } : { text: d.ping.text, label: d.ping.label };
      return { type: 'action', name: d.name, ...(d.data !== undefined ? { data: d.data } : {}), ...(ping ? { ping } : {}) };
    }
    case 'anchor':
      return isReq(d.req) && (d.anchor === null || isAnchor(d.anchor)) && (d.mediaTime === undefined || (isNum(d.mediaTime) && d.mediaTime >= 0))
        ? { type: 'anchor', req: d.req, anchor: d.anchor, ...(d.mediaTime === undefined ? {} : { mediaTime: d.mediaTime }) }
        : undefined;
    case 'positions':
      return isReq(d.req) && Array.isArray(d.positions) && d.positions.every((p: unknown) => isObj(p) && typeof p.id === 'string' && (p.point === null || isPoint(p.point)) && typeof p.detached === 'boolean')
        ? { type: 'positions', req: d.req, positions: d.positions }
        : undefined;
    case 'layout':
      return isNum(d.width) && isNum(d.height) && isNum(d.scrollX) && isNum(d.scrollY) && (d.seq === undefined || (isReq(d.seq) && d.seq >= 0))
        ? { type: 'layout', width: d.width, height: d.height, scrollX: d.scrollX, scrollY: d.scrollY, ...(d.seq === undefined ? {} : { seq: d.seq }) }
        : undefined;
    case 'wheel':
      return isPoint(d.point) && isNum(d.dx) && isNum(d.dy) && [0, 1, 2].includes(d.deltaMode) && typeof d.zoom === 'boolean' && typeof d.shift === 'boolean'
        ? { type: 'wheel', point: d.point, dx: d.dx, dy: d.dy, deltaMode: d.deltaMode, zoom: d.zoom, shift: d.shift }
        : undefined;
    case 'space':
      return typeof d.pressed === 'boolean' ? { type: 'space', pressed: d.pressed } : undefined;
    case 'shortcut':
      return ['m', 'h', 'f', '+', '-', '0', '1', '[', ']'].includes(d.key) ? { type: 'shortcut', key: d.key } : undefined;
    case 'pan':
      return ['start', 'move', 'end'].includes(d.phase) && isPoint(d.point) ? { type: 'pan', phase: d.phase, point: d.point } : undefined;
    case 'focus':
      if (d.field === null) return { type: 'focus', field: null };
      return focusedField(d.field) ? { type: 'focus', field: focusedField(d.field)! } : undefined;
    case 'escape':
      return { type: 'escape' };
    default:
      return undefined;
  }
}
export const writeOp = (card: string, write: StateWrite): Op =>
  write.op === 'del' ? { op: 'state.del', card, path: write.path } : write.op === 'merge' ? { op: 'state.merge', card, path: write.path, value: write.value } : { op: 'state.set', card, path: write.path, value: write.value };
export const actionOp = (card: string, name: string, data?: Json, ping?: ActionPing): Op => ({ op: 'state.action', card, name, ...(data === undefined ? {} : { data }), ...(ping === undefined ? {} : { ping }) });
function focusedField(v: unknown): FocusedField | undefined {
  if (!isObj(v)) return undefined;
  const str = (s: unknown, max: number) => typeof s === 'string' && s !== '' && s.length <= max;
  const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
  const hasKey = v.key !== undefined;
  const hasSel = v.selector !== undefined;
  if (hasKey === hasSel || (hasKey && !str(v.key, 500)) || (hasSel && !str(v.selector, 2000))) return undefined;
  if ((v.index !== undefined && !count(v.index)) || (v.start !== undefined && !count(v.start)) || (v.end !== undefined && !count(v.end))) return undefined;
  if (v.direction !== undefined && !['forward', 'backward', 'none'].includes(v.direction)) return undefined;
  if (v.value !== undefined && !(typeof v.value === 'string' && v.value.length <= MAX_FOCUS_VALUE)) return undefined;
  if (v.composing !== undefined && typeof v.composing !== 'boolean') return undefined;
  const f: FocusedField = hasKey ? { key: v.key } : { selector: v.selector };
  for (const k of ['index', 'start', 'end', 'direction', 'value', 'composing'] as const) if (v[k] !== undefined) (f as Record<string, unknown>)[k] = v[k];
  return f;
}
