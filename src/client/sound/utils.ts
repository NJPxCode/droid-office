import type { Buffers, Pos, SynthKit } from './types';
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const randInt = (a: number, b: number) => Math.floor(rand(a, b + 1));
export const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];
export function rms(a: AnalyserNode): number {
  const d = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(d);
  let s = 0;
  for (const v of d) s += v * v;
  return Math.sqrt(s / d.length);
}
export const place = (pn: PannerNode, x: number, y: number, z: number) => (pn.positionX ? ([pn.positionX.value, pn.positionY.value, pn.positionZ.value] = [x, y, z]) : pn.setPosition(x, y, z));
export function createPanner(ctx: BaseAudioContext, p: Pos, ref = 1.5, rolloff = 1.2): PannerNode {
  const pn = Object.assign(ctx.createPanner(), { panningModel: 'equalpower' as const, distanceModel: 'inverse' as const, refDistance: ref, rolloffFactor: rolloff });
  return place(pn, p.x, p.y, p.z), pn;
}
export const panTo = (kit: SynthKit, at: Pos, ref = 3, rolloff = 0.9, dest: AudioNode = kit.ambience): PannerNode => {
  const out = createPanner(kit.ctx, at, ref, rolloff);
  return out.connect(dest), out;
};
export const createNoise = (ctx: BaseAudioContext, buffer: AudioBuffer, loop = false): AudioBufferSourceNode => Object.assign(ctx.createBufferSource(), { buffer, loop });
export function playBuffer(kit: SynthKit, buffer: AudioBuffer, o: { at?: Pos; when?: number; gain?: number; rate?: number; dest?: AudioNode; ref?: number; rolloff?: number }) {
  const { ctx } = kit;
  const [src, g] = [Object.assign(ctx.createBufferSource(), { buffer }), ctx.createGain()];
  void (([src.playbackRate.value, g.gain.value] = [o.rate ?? 1, o.gain ?? 1]), src.connect(g), (o.at ? g.connect(createPanner(ctx, o.at, o.ref, o.rolloff)) : g).connect(o.dest ?? kit.ambience));
  src.start(o.when ?? ctx.currentTime);
}
export function biquad(ctx: BaseAudioContext, type: BiquadFilterType, freq: number, q: number): BiquadFilterNode {
  const f = Object.assign(ctx.createBiquadFilter(), { type });
  return ([f.frequency.value, f.Q.value] = [freq, q]), f;
}
export function envelope(param: AudioParam, t0: number, pts: number[]) {
  param.setValueAtTime(0, t0);
  for (let i = 0; i < pts.length; i += 2) param.linearRampToValueAtTime(pts[i + 1], t0 + pts[i]);
}
export function noiseBurst(
  kit: SynthKit,
  o: { buf?: AudioBuffer; loop?: boolean; type: BiquadFilterType; freq: number; q: number; freqEnd?: [number, number, 'exp' | 'lin']; t0: number; stop: number; offset?: number; env?: number[]; exp?: number[]; dest?: AudioNode },
) {
  const { ctx } = kit;
  const [n, f, g] = [createNoise(ctx, o.buf ?? kit.buf.white, o.loop ?? false), biquad(ctx, o.type, o.freq, o.q), ctx.createGain()];
  if (o.freqEnd) {
    f.frequency.setValueAtTime(o.freq, o.t0);
    if (o.freqEnd[2] === 'exp') f.frequency.exponentialRampToValueAtTime(o.freqEnd[0], o.t0 + o.freqEnd[1]);
    else f.frequency.linearRampToValueAtTime(o.freqEnd[0], o.t0 + o.freqEnd[1]);
  }
  if (o.env) envelope(g.gain, o.t0, o.env);
  if (o.exp) {
    g.gain.setValueAtTime(0.0001, o.t0);
    for (let i = 0; i < o.exp.length; i += 2) g.gain.exponentialRampToValueAtTime(o.exp[i + 1], o.t0 + o.exp[i]);
  }
  void (n.connect(f).connect(g), g.connect(o.dest ?? kit.ambience));
  if (o.offset !== undefined) n.start(o.t0, o.offset);
  else n.start(o.t0);
  n.stop(o.t0 + o.stop);
}
export function blip(ctx: BaseAudioContext, dest: AudioNode, when: number, freq: number, ratio: number, len: number, gain: number, type: OscillatorType = 'sine') {
  const [o, g] = [Object.assign(ctx.createOscillator(), { type }), ctx.createGain()];
  void (o.frequency.setValueAtTime(freq, when), o.frequency.exponentialRampToValueAtTime(freq * ratio, when + len), g.gain.setValueAtTime(0.0001, when), g.gain.exponentialRampToValueAtTime(gain, when + 0.006));
  void (g.gain.exponentialRampToValueAtTime(0.0001, when + len), o.connect(g).connect(dest), o.start(when), o.stop(when + len + 0.02));
}
export const shimmer = (kit: SynthKit, dest: AudioNode, t0: number, len: number, gain: number) => noiseBurst(kit, { type: 'bandpass', freq: 7000, q: 2, t0, stop: len + 0.02, env: [len * 0.2, gain, len, 0], dest });
export const click = (kit: SynthKit, t0: number, freq: number, gain: number) => (
  noiseBurst(kit, { type: 'highpass', freq: freq * 0.8, q: 0.7, t0, stop: 0.03, env: [0.001, gain, 0.018, 0] }), blip(kit.ctx, kit.ambience, t0, freq, 0.94, 0.035, gain * 0.5, 'square')
);
export const swish = (kit: SynthKit, when: number, len: number, from: number, to: number, gain: number, q: number) =>
  noiseBurst(kit, { type: 'bandpass', freq: from, q, freqEnd: [to, len, 'exp'], t0: Math.max(when, kit.ctx.currentTime), stop: len + 0.02, env: [len * 0.45, gain, len, 0] });
export const makeBuffers = (ctx: BaseAudioContext): Buffers => ({
  keys: [0, 1, 2, 3, 4, 5].map(() => keyClick(ctx, rand(190, 300), rand(0.7, 1), rand(0.06, 0.09), 95, 0.12)),
  spaces: [0, 1].map(() => keyClick(ctx, rand(105, 130), 0.55, rand(0.09, 0.12), 55, 0.2)),
  mouse: keyClick(ctx, 900, 1, 0.07, 400, 0.1),
  steps: [0, 1, 2].map(() => footstep(ctx)),
  rustle: rustle(ctx),
  brown: loopable(ctx, 6, brownNoise()),
  white: sample(ctx, 5, () => Math.random() * 2 - 1),
});
function sample(ctx: BaseAudioContext, seconds: number, next: (t: number) => number, peak?: number): AudioBuffer {
  const [sr, b] = [ctx.sampleRate, ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate)];
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = next(i / sr);
  if (peak) {
    let max = 0;
    for (const v of d) max = Math.max(max, Math.abs(v));
    if (max > 0) for (let i = 0; i < d.length; i++) d[i] *= peak / max;
  }
  return b;
}
function loopable(ctx: BaseAudioContext, seconds: number, next: () => number): AudioBuffer {
  const [sr, n, fade] = [ctx.sampleRate, Math.ceil(ctx.sampleRate * seconds), Math.floor(ctx.sampleRate * 0.25)];
  const raw = Float32Array.from({ length: n + fade }, next);
  const b = ctx.createBuffer(1, n, sr);
  const d = b.getChannelData(0);
  d.set(raw.subarray(0, n));
  for (let i = 0; i < fade; i++) d[i] = raw[i] * Math.sqrt(i / fade) + raw[n + i] * Math.sqrt(1 - i / fade);
  return b;
}
function brownNoise(): () => number {
  let last = 0;
  return () => (last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02) * 3.5;
}
function keyClick(ctx: BaseAudioContext, body: number, bright: number, release: number, decay: number, len: number): AudioBuffer {
  let [prev, hiss, low] = [0, 0, 0];
  return sample(
    ctx,
    len,
    (t) => {
      const w = Math.random() * 2 - 1;
      [hiss, prev, low] = [hiss + (w - prev - hiss) * 0.5, w, low + (w - low) * 0.15];
      const r = t - release;
      return hiss * Math.exp(-t * 700) * bright + (Math.sin(2 * Math.PI * body * t) * 0.5 + low) * Math.exp(-t * decay) + (r > 0 ? hiss * Math.exp(-r * 900) * bright * 0.45 : 0);
    },
    0.9,
  );
}
function footstep(ctx: BaseAudioContext): AudioBuffer {
  let [low, prev] = [0, 0];
  const scuffAt = rand(0.025, 0.045);
  return sample(
    ctx,
    0.25,
    (t) => {
      const [w, s] = [Math.random() * 2 - 1, t - scuffAt];
      low += (w - low) * 0.03;
      const v = (low * 3 + Math.sin(2 * Math.PI * 62 * t) * 0.5) * Math.min(1, t / 0.004) * Math.exp(-t * 30) + (s > 0 ? (w - prev) * 0.06 * Math.exp(-s * 50) : 0);
      return (prev = w), v;
    },
    0.9,
  );
}
function rustle(ctx: BaseAudioContext): AudioBuffer {
  const [len, sr] = [0.8, ctx.sampleRate];
  let [a, b, amp, target, hold] = [0, 0, 0, 0, 0];
  return sample(
    ctx,
    len,
    (t) => {
      const w = Math.random() * 2 - 1;
      [a, b] = [a + (w - a) * 0.5, b + (w - b) * 0.05];
      if (--hold <= 0) [target, hold] = [Math.random() ** 3, Math.floor(rand(0.008, 0.03) * sr)];
      return (a - b) * (amp += (target - amp) * 0.02) * Math.sin((Math.PI * t) / len);
    },
    0.8,
  );
}
