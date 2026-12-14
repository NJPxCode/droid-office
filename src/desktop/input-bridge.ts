export const BINDING_NAME = '__droidOfficeHost';
export const MAX_PAYLOAD = 512;
export type HostMessage = { t: 'lock'; id: number; raw: boolean; activation: boolean } | { t: 'exit' } | { t: 'escUp'; prevented: boolean } | { t: 'editable'; on: boolean; x: number; y: number; w: number; h: number };
export type ExecutionContext = { id: number; origin: string; auxData?: { frameId?: string; isDefault?: boolean } };
const num = (v: unknown, limit = 1e5) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null);
export function parseHostMessage(payload: unknown): HostMessage | null {
  if (typeof payload !== 'string' || payload.length > MAX_PAYLOAD) return null;
  let m: unknown;
  try {
    m = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  if (o.t === 'lock') {
    const id = num(o.id, 2 ** 31);
    return id !== null && typeof o.raw === 'boolean' && typeof o.activation === 'boolean' ? { t: 'lock', id, raw: o.raw, activation: o.activation } : null;
  }
  if (o.t === 'exit') return { t: 'exit' };
  if (o.t === 'escUp') return typeof o.prevented === 'boolean' ? { t: 'escUp', prevented: o.prevented } : null;
  if (o.t === 'editable' && typeof o.on === 'boolean') {
    const [x, y, w, h] = [num(o.x), num(o.y), num(o.w), num(o.h)];
    return x !== null && y !== null && w !== null && h !== null ? { t: 'editable', on: o.on, x, y, w, h } : null;
  }
  return null;
}
export const trustedContext = (ctx: ExecutionContext | undefined, mainFrameId: string | undefined, officeOrigin: string | undefined) =>
  Boolean(ctx && mainFrameId && officeOrigin && ctx.auxData?.isDefault === true && ctx.auxData.frameId === mainFrameId && ctx.origin === officeOrigin);
