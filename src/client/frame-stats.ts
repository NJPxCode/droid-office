const FRAME_PASSES = ['update', 'scene', 'hands', 'finish'] as const;
export type FramePass = (typeof FRAME_PASSES)[number];
export type FrameSample = { at: number; paced: boolean; cpu: Record<FramePass, number> };
export type Spread = { p50: number; p95: number; p99: number; max: number };
export type FrameReport = {
  frames: number;
  spanMs: number;
  fps: number;
  fpsCap: number;
  refreshMs: number;
  refreshHz: number;
  frameTime: Spread;
  missed: number;
  repeated: number;
  cpu: Record<FramePass | 'total', Spread>;
  gpu: { scene: number | null; hands: number | null };
};
export type FrameWindow = Pick<FrameReport, 'frames' | 'frameTime' | 'missed'>;
const KEEP = 7200;
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}
export function spread(values: readonly number[]): Spread {
  const s = [...values].sort((a, b) => a - b);
  return { p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), max: s.length ? s[s.length - 1] : 0 };
}
export function extraRefreshes(gapMs: number, intervalMs: number, refreshMs: number): number {
  if (!(refreshMs > 0)) return 0;
  const planned = Math.max(1, Math.ceil(intervalMs / refreshMs - 1e-6));
  return Math.max(0, Math.round(gapMs / refreshMs) - planned);
}
export class FrameStats {
  private buf = new Array<FrameSample | undefined>(KEEP);
  private head = 0;
  private count = 0;
  private lastAt = Number.NEGATIVE_INFINITY;
  private monotonic = true;
  record(sample: FrameSample) {
    if (sample.at < this.lastAt) this.monotonic = false;
    this.lastAt = sample.at;
    if (this.count < KEEP) void ((this.buf[(this.head + this.count) % KEEP] = sample), this.count++);
    else void ((this.buf[this.head] = sample), (this.head = (this.head + 1) % KEEP));
  }
  reset() {
    void (this.buf.fill(undefined), (this.head = 0), (this.count = 0), (this.lastAt = Number.NEGATIVE_INFINITY), (this.monotonic = true));
  }
  private sampleAt(i: number): FrameSample {
    return this.buf[(this.head + i) % KEEP]!;
  }
  private firstSince(since: number): number {
    if (this.count === 0 || !Number.isFinite(since) || this.sampleAt(0).at >= since) return 0;
    if (this.sampleAt(this.count - 1).at < since) return this.count;
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.sampleAt(mid).at < since) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  private collectWindow(since: number): FrameSample[] | null {
    if (this.monotonic) return null;
    const out: FrameSample[] = [];
    for (let i = 0; i < this.count; i++) {
      const s = this.sampleAt(i);
      if (s.at >= since) out.push(s);
    }
    return out;
  }
  pacing(o: { fpsCap: number; refreshMs: number; since?: number }): FrameWindow & Pick<FrameReport, 'repeated'> {
    const since = o.since ?? Number.NEGATIVE_INFINITY;
    const filtered = this.collectWindow(since);
    const start = filtered ? 0 : this.firstSince(since);
    const len = filtered ? filtered.length : this.count - start;
    const get = filtered ? (i: number) => filtered[i] : (i: number) => this.sampleAt(start + i);
    const interval = 1000 / o.fpsCap;
    const gaps: number[] = [];
    let missed = 0;
    let repeated = 0;
    for (let i = 1; i < len; i++) {
      const prev = get(i - 1);
      const s = get(i);
      if (!s.paced || !prev.paced) continue;
      const gap = s.at - prev.at;
      gaps.push(gap);
      const extra = extraRefreshes(gap, interval, o.refreshMs);
      if (extra > 0) missed++;
      repeated += extra;
    }
    return { frames: gaps.length, frameTime: spread(gaps), missed, repeated };
  }
  report(o: { fpsCap: number; refreshMs: number; gpu?: FrameReport['gpu']; since?: number }): FrameReport {
    const since = o.since ?? Number.NEGATIVE_INFINITY;
    const filtered = this.collectWindow(since);
    const start = filtered ? 0 : this.firstSince(since);
    const len = filtered ? filtered.length : this.count - start;
    const get = filtered ? (i: number) => filtered[i] : (i: number) => this.sampleAt(start + i);
    const interval = 1000 / o.fpsCap;
    const gaps: number[] = [];
    const update = new Array<number>(len);
    const scene = new Array<number>(len);
    const hands = new Array<number>(len);
    const finish = new Array<number>(len);
    const total = new Array<number>(len);
    let missed = 0;
    let repeated = 0;
    let spanMs = 0;
    let prev: FrameSample | undefined;
    for (let i = 0; i < len; i++) {
      const s = get(i);
      const c = s.cpu;
      void ((update[i] = c.update), (scene[i] = c.scene), (hands[i] = c.hands), (finish[i] = c.finish), (total[i] = c.update + c.scene + c.hands + c.finish));
      if (prev && s.paced && prev.paced) {
        const gap = s.at - prev.at;
        void (gaps.push(gap), (spanMs += gap));
        const extra = extraRefreshes(gap, interval, o.refreshMs);
        if (extra > 0) missed++;
        repeated += extra;
      }
      prev = s;
    }
    return {
      frames: gaps.length,
      spanMs,
      fps: spanMs > 0 ? (gaps.length * 1000) / spanMs : 0,
      fpsCap: o.fpsCap,
      refreshMs: o.refreshMs,
      refreshHz: o.refreshMs > 0 ? 1000 / o.refreshMs : 0,
      frameTime: spread(gaps),
      missed,
      repeated,
      cpu: { update: spread(update), scene: spread(scene), hands: spread(hands), finish: spread(finish), total: spread(total) },
      gpu: o.gpu ?? { scene: null, hands: null },
    };
  }
}
export function pacingSample({ frames, frameTime: { p50, p95, p99 }, missed }: FrameWindow) {
  return frames ? { n: Math.min(frames, 65535), p50, p95, p99, missed } : { n: 0 };
}
export function pacingText(r: Pick<FrameReport, 'frameTime' | 'missed' | 'repeated'>): string {
  const t = r.frameTime;
  return `p50 ${t.p50.toFixed(1)} · p95 ${t.p95.toFixed(1)} · p99 ${t.p99.toFixed(1)} ms · ${r.missed} missed · ${r.repeated} repeated`;
}
