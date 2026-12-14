import { execFile } from 'node:child_process';
export type HapticPattern = 'tick' | 'charged' | 'super';
const PATTERNS: readonly string[] = ['tick', 'charged', 'super'];
export const parseHapticPattern = (v: unknown): HapticPattern | null => (typeof v === 'string' && PATTERNS.includes(v) ? (v as HapticPattern) : null);
export function hapticScript(pattern: HapticPattern): string {
  const perform = (constant: string) => `p.performFeedbackPatternPerformanceTime(${constant}, $.NSHapticFeedbackPerformanceTimeNow);`;
  const sleep = (seconds: number) => `$.NSThread.sleepForTimeInterval(${seconds});`;
  const burst = (constant: string, times: number, gap: number) => `for(var i=0;i<${times};i++){${perform(constant)}${sleep(gap)}}`;
  const head = 'ObjC.import("AppKit");ObjC.import("Foundation");var p=$.NSHapticFeedbackManager.defaultPerformer;';
  if (pattern === 'tick') return head + burst('$.NSHapticFeedbackPatternGeneric', 3, 0.012);
  if (pattern === 'charged') return head + burst('$.NSHapticFeedbackPatternLevelChange', 3, 0.03);
  return `${head}${perform('$.NSHapticFeedbackPatternLevelChange')}${burst('$.NSHapticFeedbackPatternGeneric', 120, 0.005)}${perform('$.NSHapticFeedbackPatternLevelChange')}`;
}
export type HapticRunner = (script: string) => void;
const runOsascript: HapticRunner = (script) => void execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 2500 }, () => {});
const HAPTIC_TICK_MIN_MS = 70;
export type HapticResult = { ok: boolean; supported: boolean; throttled?: boolean };
export class TrackpadHaptics {
  private lastTickAt = Number.NEGATIVE_INFINITY;
  private readonly platform: string;
  private readonly now: () => number;
  private readonly run: HapticRunner;
  constructor(opts: { platform?: string; now?: () => number; run?: HapticRunner } = {}) {
    void ((this.platform = opts.platform ?? process.platform), (this.now = opts.now ?? Date.now), (this.run = opts.run ?? runOsascript));
  }
  get supported(): boolean {
    return this.platform === 'darwin';
  }
  perform(v: unknown): HapticResult {
    const pattern = parseHapticPattern(v);
    if (!pattern) return { ok: false, supported: this.supported };
    if (!this.supported) return { ok: false, supported: false };
    if (pattern === 'tick') {
      const at = this.now();
      if (at - this.lastTickAt < HAPTIC_TICK_MIN_MS) return { ok: true, supported: true, throttled: true };
      this.lastTickAt = at;
    }
    try {
      this.run(hapticScript(pattern));
    } catch {
      return { ok: false, supported: true };
    }
    return { ok: true, supported: true };
  }
}
