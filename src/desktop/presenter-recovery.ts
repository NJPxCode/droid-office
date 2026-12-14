export const CRASH_WINDOW_MS = 60_000;
export const GPU_REPAINT_MS = 3000;
export const IMPORT_FAILURE_LIMIT = 5;
export const STALL_KICK_MS = [1000, 2000] as const;
export const STALL_RELOAD_MS = 3500;
export const STALL_FAIL_MS = 3500;
export type CrashAction = 'ignore' | 'reload' | 'dialog';
export type GpuAction = 'reload' | 'fail';
export type StallAction = 'wait' | 'kick' | 'reload' | 'fail';
export class CrashPolicy {
  private crashes: number[] = [];
  onGone(reason: string, now: number, quitting: boolean): CrashAction {
    if (reason === 'clean-exit' || (reason === 'killed' && quitting)) return 'ignore';
    return (this.crashes = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS)), this.crashes.push(now), this.crashes.length >= 2 ? 'dialog' : 'reload';
  }
  reset() {
    this.crashes = [];
  }
}
export class GpuRecovery {
  private silent = 0;
  painted() {
    this.silent = 0;
  }
  silentFor(): GpuAction {
    return ++this.silent === 1 ? 'reload' : 'fail';
  }
}
export class FirstFrameGate {
  private drawnOnce = false;
  drawn() {
    return this.drawnOnce ? false : ((this.drawnOnce = true), true);
  }
  isDrawn() {
    return this.drawnOnce;
  }
  importFailed(count: number) {
    return !this.drawnOnce && count >= IMPORT_FAILURE_LIMIT;
  }
}
export function trustedFrame(frameUrl: string | undefined, origin: string | undefined): boolean {
  if (!frameUrl || !origin) return false;
  try {
    return new URL(frameUrl).origin === origin;
  } catch {
    return false;
  }
}
export class PaintStall {
  private armedAt: number | undefined;
  private kicks = 0;
  private reloaded = false;
  arm(now: number) {
    void ((this.armedAt = now), (this.kicks = 0));
  }
  painted() {
    void ((this.armedAt = undefined), (this.reloaded = false));
  }
  get armed() {
    return this.armedAt !== undefined;
  }
  check(now: number): StallAction {
    if (this.armedAt === undefined) return 'wait';
    const silent = now - this.armedAt;
    if (this.reloaded) return silent >= STALL_FAIL_MS ? 'fail' : 'wait';
    if (silent >= STALL_RELOAD_MS) return (this.reloaded = true), (this.armedAt = now), (this.kicks = 0), 'reload';
    const next = STALL_KICK_MS[this.kicks];
    return next !== undefined && silent >= next ? (this.kicks++, 'kick') : 'wait';
  }
}
