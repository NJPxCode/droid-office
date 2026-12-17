export type OsrPixelFormat = 'argb' | 'rgbaf16';
export type PresentMode = 'direct' | 'paced' | 'link';
export const DISABLED_CHROMIUM_FEATURES = ['IsolateSandboxedIframes'] as const;
export const HIDDEN_FRAME_RATE = 1;
export const INPUT_REAPPLY_TICK_MS = 3;
export const INPUT_REAPPLY_TRAIL_MS = 300;
export const SAMPLE_STRIDE = 6;
export const osrPixelFormat = (edrCapable: boolean): OsrPixelFormat => (edrCapable ? 'rgbaf16' : 'argb');
export const layerPixelFormat = (osr: OsrPixelFormat): 'rgbaf16' | 'bgra' => (osr === 'rgbaf16' ? 'rgbaf16' : 'bgra');
export const presentMode = (env: Record<string, string | undefined>): PresentMode => (env.DROID_OFFICE_PRESENT_MODE === 'link' || env.DROID_OFFICE_PRESENT_MODE === 'paced' ? env.DROID_OFFICE_PRESENT_MODE : 'direct');
export const windowVisible = (state: { visible?: boolean }): boolean => state.visible !== false;
export const osrFrameRate = (maxFps: number | undefined): number => (!maxFps || !Number.isFinite(maxFps) || maxFps <= 0 ? 60 : Math.min(120, Math.max(30, Math.round(maxFps))));
// One Chromium paint keeps the transparent UI and the smaller scene on the same frame.
export function pageSize(content: { width: number; height: number }, percent = 100) {
  const height = Math.max(1, Math.round(content.height));
  return { width: Math.max(1, Math.round(content.width)), height: percent === 100 ? height : height + Math.ceil((height * percent) / 100) };
}
export type PageVisibilityEffects = { startPainting(): void; stopPainting(): void; setFrameRate(fps: number): void; notify(visible: boolean): void };
export class PageVisibility {
  private visible = true;
  private fps = 60;
  constructor(private readonly effects: PageVisibilityEffects) {}
  isVisible() {
    return this.visible;
  }
  expectedRate() {
    return this.visible ? this.fps : HIDDEN_FRAME_RATE;
  }
  setDisplayRate(fps: number) {
    void ((this.fps = fps), this.reapply());
  }
  reapply() {
    this.effects.setFrameRate(this.expectedRate());
  }
  set(visible: boolean) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) this.effects.startPainting();
    else this.effects.stopPainting();
    void (this.reapply(), this.effects.notify(visible));
  }
}
export type FullScreenWindow = { isFullScreen(): boolean; setFullScreen(on: boolean): void };
export class HtmlFullScreen {
  private active = false;
  private raised = false;
  constructor(
    private readonly win: FullScreenWindow,
    private readonly exitPage: () => void,
  ) {}
  get isActive() {
    return this.active;
  }
  enter() {
    this.active = true;
    if (this.raised || this.win.isFullScreen()) return;
    void ((this.raised = true), this.win.setFullScreen(true));
  }
  leave() {
    this.active = false;
    if (!this.raised) return;
    void ((this.raised = false), this.win.setFullScreen(false));
  }
  windowLeft() {
    this.raised = false;
    if (this.active) this.exitPage();
  }
}
export type InputFrameRateEffects = { now(): number; repeat(fn: () => void, ms: number): () => void; reapply(): void; isVisible(): boolean };
export class InputFrameRate {
  private lastInput = Number.NEGATIVE_INFINITY;
  private stop_: (() => void) | undefined;
  private disposed = false;
  constructor(private readonly effects: InputFrameRateEffects) {}
  onInput() {
    if (this.disposed || !this.effects.isVisible()) return;
    this.lastInput = this.effects.now();
    if (this.stop_) return;
    try {
      this.effects.reapply();
    } catch {
      return;
    }
    this.stop_ = this.effects.repeat(() => this.tick(), INPUT_REAPPLY_TICK_MS);
  }
  private tick() {
    if (!this.effects.isVisible()) return this.stop();
    try {
      this.effects.reapply();
    } catch {
      return this.stop();
    }
    if (this.effects.now() - this.lastInput >= INPUT_REAPPLY_TRAIL_MS) this.stop();
  }
  stop() {
    void (this.stop_?.(), (this.stop_ = undefined));
  }
  dispose() {
    void ((this.disposed = true), this.stop());
  }
}
export class TextureLedger<T extends { release(): void }> {
  private readonly held = new Map<number, T>();
  private next = 1;
  hold(texture: T) {
    const id = this.next++;
    return this.held.set(id, texture), id;
  }
  release(id: number) {
    const texture = this.held.get(id);
    return !texture ? false : (this.held.delete(id), texture.release(), true);
  }
  releaseAll() {
    for (const id of [...this.held.keys()]) this.release(id);
  }
  get size() {
    return this.held.size;
  }
}
export type NativeStats = {
  submitted: number;
  dropped: number;
  presented: number;
  notShown: number;
  ticks: number;
  ticksWithFrame: number;
  importFailures: number;
  deadlineMs: number;
  released: number;
  inFlight: number;
  maxInFlight: number;
  now: number;
  samples: ArrayLike<number>;
};
export type Spread = { p50: number; p95: number; p99: number; max: number };
export type PresenterReport = {
  mode: PresentMode;
  submitted: number;
  presented: number;
  dropped: number;
  notShown: number;
  importFailures: number;
  deadlineMs: number;
  ticks: number;
  ticksWithFrame: number;
  maxInFlight: number;
  fps: number;
  interval: Spread;
  latency: Spread;
  wait: Spread;
  gpu: Spread;
  late: number;
  early: number;
  plannedMs: number;
  samples?: number[];
};
const ZERO: Spread = { p50: 0, p95: 0, p99: 0, max: 0 };
const pct = (s: number[], p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * p) - 1))]!;
export function spread(values: number[]): Spread {
  if (!values.length) return ZERO;
  const s = [...values].sort((a, b) => a - b);
  return { p50: pct(s, 0.5), p95: pct(s, 0.95), p99: pct(s, 0.99), max: s[s.length - 1]! };
}
export function summarizeNativeStats(stats: NativeStats, plannedMs: number, withSamples = false, mode: PresentMode = 'direct'): PresenterReport {
  const interval: number[] = [];
  const latency: number[] = [];
  const wait: number[] = [];
  const gpu: number[] = [];
  let late = 0,
    early = 0,
    firstAt = 0,
    lastAt = 0,
    prevAt = 0;
  const count = Math.floor(stats.samples.length / SAMPLE_STRIDE);
  for (let i = 0; i < count; i++) {
    const at = i * SAMPLE_STRIDE;
    const submittedAt = stats.samples[at + 1]!,
      tickAt = stats.samples[at + 2]!,
      presentedAt = stats.samples[at + 4]!,
      gpuMs = stats.samples[at + 5]!;
    void (latency.push((presentedAt - submittedAt) * 1000), wait.push((tickAt - submittedAt) * 1000), gpu.push(gpuMs));
    if (prevAt > 0) {
      const gap = (presentedAt - prevAt) * 1000;
      interval.push(gap);
      if (gap > plannedMs * 1.5) late++;
      else if (gap < plannedMs * 0.5) early++;
    } else firstAt = presentedAt;
    prevAt = lastAt = presentedAt;
  }
  const span = lastAt - firstAt;
  return {
    mode,
    submitted: stats.submitted,
    presented: stats.presented,
    dropped: stats.dropped,
    notShown: stats.notShown,
    importFailures: stats.importFailures,
    deadlineMs: stats.deadlineMs,
    ticks: stats.ticks,
    ticksWithFrame: stats.ticksWithFrame,
    maxInFlight: stats.maxInFlight,
    fps: span > 0 ? (count - 1) / span : 0,
    interval: spread(interval),
    latency: spread(latency),
    wait: spread(wait),
    gpu: spread(gpu),
    late,
    early,
    plannedMs,
    ...(withSamples ? { samples: Array.from(stats.samples) } : {}),
  };
}
