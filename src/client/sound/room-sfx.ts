import { FLOOR, GONG } from '../../shared/layout';
import type { GongWhy } from '../../shared/protocol';
import type { AlertKind, Listener, Pos, SynthKit, Typist } from './types';
import type { HandCue } from '../world/hand-life';
import { biquad, blip, createNoise, createPanner, envelope, noiseBurst, panTo, pick, playBuffer, rand, randInt, swish } from './utils';
const GONG_AT: Pos = { x: GONG.x, y: GONG.height - 1.36, z: GONG.z };
const GONG_PARTIALS = [1, 0.8, 7, 1.51, 0.75, 5.5, 2.13, 0.65, 4.6, 2.66, 0.55, 3.8, 3.19, 0.45, 3.1, 3.84, 0.38, 2.5, 4.48, 0.3, 2, 5.27, 0.22, 1.6, 6.35, 0.16, 1.2, 7.61, 0.1, 0.9, 9.08, 0.07, 0.6];
const ALERTS: Record<AlertKind, [OscillatorType, number, number, number, number, number, number, number, number]> = {
  needs_input: ['sine', 784, 0, 0.09, 0.22, 1175, 0.1, 0.11, 0.2],
  done: ['triangle', 659, 0, 0.1, 0.24, 880, 0.11, 0.14, 0.22],
  error: ['square', 392, 0, 0.08, 0.08, 247, 0.1, 0.12, 0.07],
};
function playKey(kit: SynthKit, t: Typist, when: number, kind: 'key' | 'space' | 'enter' | 'mouse') {
  const b = kit.buf;
  const buf = kind === 'key' ? pick(b.keys) : kind === 'mouse' ? b.mouse : pick(b.spaces);
  const gain = kind === 'enter' ? 0.55 : kind === 'space' ? 0.4 : kind === 'mouse' ? 0.3 : rand(0.24, 0.34);
  void (playBuffer(kit, buf, { gain, rate: rand(0.93, 1.07), when, dest: t.panner! }), kit.count(kind));
}
export function scheduleTyping(kit: SynthKit, typists: Iterable<Typist>, now: number) {
  const horizon = now + 0.12;
  for (const t of typists) {
    if (!t.on) continue;
    t.panner ??= panTo(kit, { x: t.x, y: 0.9, z: t.z }, 1.2, 1.3);
    if (t.next < now - 0.25) [t.next, t.left] = [now + rand(0.05, 0.8), 0];
    while (t.next < horizon) {
      const when = t.next;
      if (t.left === 0) {
        [t.left, t.word] = [randInt(6, 36), randInt(2, 8)];
        if (Math.random() < 0.3) {
          playKey(kit, t, when, 'mouse');
          if (Math.random() < 0.5) playKey(kit, t, when + rand(0.1, 0.16), 'mouse');
          t.next = when + rand(0.4, 1.2);
          continue;
        }
      }
      if (--t.left === 0) void (playKey(kit, t, when, Math.random() < 0.4 ? 'enter' : 'key'), (t.next = when + (Math.random() < 0.15 ? rand(4, 9) : rand(0.6, 3))));
      else if (--t.word <= 0) void (playKey(kit, t, when, 'space'), ([t.word, t.next] = [randInt(2, 8), when + rand(0.1, 0.22)]));
      else void (playKey(kit, t, when, 'key'), (t.next = when + rand(0.065, 0.16)));
    }
  }
}
export const playPaper = (kit: SynthKit) => (playBuffer(kit, kit.buf.rustle, { gain: 0.5, rate: rand(1.1, 1.3) }), kit.count('paper'));
export function playHandCue(kit: SynthKit, cue: HandCue) {
  kit.count(`hand.${cue}`);
  const t0 = kit.ctx.currentTime + 0.005;
  if (cue === 'cloth') return swish(kit, t0, 0.24, 700, 420, 0.022, 0.8);
  if (cue === 'tap') return playBuffer(kit, pick(kit.buf.keys), { gain: 0.07, rate: rand(0.6, 0.7) });
  const pops = randInt(2, 3);
  for (let i = 0; i < pops; i++) {
    const at = t0 + i * rand(0.018, 0.04);
    noiseBurst(kit, { type: 'bandpass', freq: rand(1500, 2300), q: 1.4, t0: at, stop: 0.02, env: [0.001, rand(0.1, 0.17), 0.012, 0] });
    blip(kit.ctx, kit.ambience, at, rand(210, 290), 0.7, 0.022, 0.05);
  }
}
export function playRung(kit: SynthKit, soft = false) {
  kit.count('rung');
  const [t0, f] = [kit.ctx.currentTime + 0.005, rand(820, 980) * (soft ? 0.7 : 1)];
  void (blip(kit.ctx, kit.ambience, t0, f, 0.97, 0.12, soft ? 0.05 : 0.08), blip(kit.ctx, kit.ambience, t0, f * 2.71, 0.98, 0.06, 0.03), playBuffer(kit, pick(kit.buf.steps), { gain: 0.12, rate: rand(1.6, 1.9) }));
}
export function playHatch(kit: SynthKit, at: Pos, open: boolean) {
  const { ctx } = kit;
  kit.count(open ? 'hatchOpen' : 'hatchShut');
  const out = panTo(kit, at, 2, 1.1);
  if (!open) return playBuffer(kit, pick(kit.buf.steps), { gain: 0.5, rate: 0.62, dest: out });
  const [t0, o, wobble, depth, g] = [ctx.currentTime + 0.01, Object.assign(ctx.createOscillator(), { type: 'sawtooth' as const }), ctx.createOscillator(), ctx.createGain(), ctx.createGain()];
  void (o.frequency.setValueAtTime(420, t0), o.frequency.linearRampToValueAtTime(640, t0 + 0.18), o.frequency.linearRampToValueAtTime(380, t0 + 0.36), ([wobble.frequency.value, depth.gain.value] = [23, 40]));
  void (wobble.connect(depth).connect(o.frequency), envelope(g.gain, t0, [0.04, 0.05, 0.3, 0.04, 0.4, 0]), o.connect(biquad(ctx, 'bandpass', 1400, 2.5)).connect(g), g.connect(out));
  for (const n of [o, wobble]) void (n.start(t0), n.stop(t0 + 0.45));
}
export const playBonk = (kit: SynthKit) => (kit.count('bonk'), playBuffer(kit, pick(kit.buf.steps), { gain: 0.35, rate: 0.5 }), blip(kit.ctx, kit.ambience, kit.ctx.currentTime + 0.01, 180, 0.6, 0.18, 0.12));
export function playThunder(kit: SynthKit, l: Listener, delay: number, loud: number) {
  if (kit.ctx.state !== 'running') return;
  kit.count('thunder');
  const t0 = kit.ctx.currentTime + delay;
  const peak = 0.45 * loud * (l.x > FLOOR.minX && l.x < FLOOR.maxX && l.z > FLOOR.minZ && l.z < FLOOR.maxZ && l.y > -0.5 ? 0.6 : 1);
  noiseBurst(kit, {
    buf: kit.buf.brown,
    loop: true,
    type: 'lowpass',
    freq: 700,
    q: 0.7,
    freqEnd: [110, 3.5, 'exp'],
    t0,
    stop: 7,
    offset: rand(0, 5),
    exp: [0.08 + (1 - loud) * 0.5, peak, 1.3, peak * 0.35, 1.9, peak * 0.6, 4 + loud * 2.5, 0.0001],
  });
  if (delay < 1) noiseBurst(kit, { type: 'bandpass', freq: 1800, q: 0.6, t0, stop: 0.3, env: [0.01, peak * 0.5, 0.25, 0] });
}
export function playGong(kit: SynthKit, alertsBus: AudioNode, why: GongWhy) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  kit.count(`gong.${why}`);
  const out = createPanner(ctx, GONG_AT, why === 'hit' ? 4 : 8, why === 'hit' ? 0.6 : 0.45);
  out.connect(why === 'hit' ? kit.ambience : alertsBus);
  const [t0, strength, f0, ring] = [ctx.currentTime + 0.03, why === 'merged' ? 1 : rand(0.6, 0.8), 118 * rand(0.98, 1.02), ctx.createGain()];
  void ((ring.gain.value = 0.3 * strength), ring.connect(out));
  const long = 0.6 + 0.4 * strength;
  for (let i = 0; i < GONG_PARTIALS.length; i += 3) {
    const [ratio, amp, decay] = [GONG_PARTIALS[i], GONG_PARTIALS[i + 1], GONG_PARTIALS[i + 2]];
    const [f, end] = [f0 * ratio, t0 + decay * long];
    for (const cents of [-1, 1]) {
      const [o, g] = [ctx.createOscillator(), ctx.createGain()];
      void (o.frequency.setValueAtTime(f * (1 + 0.012 * strength), t0), o.frequency.exponentialRampToValueAtTime(f, t0 + 1.2), (o.detune.value = cents * rand(2, 5)), g.gain.setValueAtTime(0.0001, t0));
      void (g.gain.exponentialRampToValueAtTime(amp * 0.5, t0 + 0.01 + ratio * 0.004), g.gain.exponentialRampToValueAtTime(0.0001, end), o.connect(g).connect(ring), o.start(t0), o.stop(end + 0.05));
    }
  }
  noiseBurst(kit, { type: 'lowpass', freq: 420, q: 0.8, t0, stop: 0.15, exp: [0.005, 0.45 * strength, 0.12, 0.0001], dest: out });
  const [wash, washG] = [createNoise(ctx, kit.buf.white, true), ctx.createGain()];
  void (washG.gain.setValueAtTime(0, t0), washG.gain.linearRampToValueAtTime(0.03 * strength, t0 + 0.45), washG.gain.exponentialRampToValueAtTime(0.0001, t0 + 3.5 * long));
  void (wash.connect(biquad(ctx, 'bandpass', 3200, 1.2)).connect(washG), washG.connect(out), wash.start(t0), wash.stop(t0 + 3.5 * long + 0.05));
}
export function playAlertTone(ctx: AudioContext, kind: AlertKind, dest: AudioNode, at?: number) {
  if (ctx.state === 'suspended') void ctx.resume();
  const [base, [type, ...notes]] = [at ?? ctx.currentTime, ALERTS[kind]];
  for (let i = 0; i < notes.length; i += 4) {
    const [o, g, t0] = [Object.assign(ctx.createOscillator(), { type }), ctx.createGain(), base + notes[i + 1]];
    void ((o.frequency.value = notes[i]), g.gain.setValueAtTime(0.0001, t0), g.gain.exponentialRampToValueAtTime(notes[i + 3], t0 + 0.012), g.gain.exponentialRampToValueAtTime(0.0001, t0 + notes[i + 2]));
    void (o.connect(g).connect(dest), o.start(t0), o.stop(t0 + notes[i + 2] + 0.02));
  }
}
