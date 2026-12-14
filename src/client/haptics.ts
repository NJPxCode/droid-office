import { withToken } from './token';
export type HapticPattern = 'tick' | 'charged' | 'super';
const CHARGE_HAPTIC_SEGMENTS = 8;
export const chargeHapticSegment = (progress: number, segments = CHARGE_HAPTIC_SEGMENTS): number => (!Number.isFinite(progress) || progress <= 0 ? 0 : Math.min(segments, Math.floor(progress * segments) + 1));
export type HapticSender = (pattern: HapticPattern) => Promise<boolean>;
const sendToOffice: HapticSender = async (pattern) => {
  try {
    const res = await fetch(withToken('/api/haptics'), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pattern }) });
    if (!res.ok) return res.status !== 403;
    const body = (await res.json().catch(() => null)) as { supported?: unknown } | null;
    return body?.supported !== false;
  } catch {
    return true;
  }
};
export class ChargeHaptics {
  private segment = 0;
  private reachable = true;
  private readonly send: HapticSender;
  constructor(send: HapticSender = sendToOffice) {
    this.send = send;
  }
  private tap(pattern: HapticPattern) {
    if (!this.reachable) return;
    void this.send(pattern)
      .then((ok) => {
        if (!ok) this.reachable = false;
      })
      .catch(() => {});
  }
  charge(progress: number) {
    const segment = chargeHapticSegment(progress);
    if (segment <= this.segment) return;
    this.segment = segment;
    if (progress < 1) this.tap('tick');
  }
  charged() {
    this.tap('charged');
  }
  release(superShot: boolean) {
    this.reset();
    if (superShot) this.tap('super');
  }
  reset() {
    this.segment = 0;
  }
}
