export const SHOT_CHARGE_MS = 750;
export const SHOT_CHARGE_PREVIEW_MS = 120;
export class SidearmCharge {
  private since: number | null = null;
  get held(): boolean {
    return this.since !== null;
  }
  begin(now: number): boolean {
    return this.held ? false : ((this.since = now), true);
  }
  elapsed(now: number): number {
    return this.since === null ? 0 : Math.max(0, now - this.since);
  }
  progress(now: number): number {
    return Math.min(1, this.elapsed(now) / SHOT_CHARGE_MS);
  }
  release(now: number): { superShot: boolean } | null {
    if (!this.held) return null;
    const superShot = this.progress(now) === 1;
    return this.cancel(), { superShot };
  }
  cancel() {
    this.since = null;
  }
}
