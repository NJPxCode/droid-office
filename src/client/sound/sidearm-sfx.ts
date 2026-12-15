import type { GunCue } from '../world/gun-motion';
import type { WandCue } from '../world/wand-motion';
import type { Pos, SynthKit } from './types';
import { blip, click, noiseBurst, panTo, pick, playBuffer, rand, shimmer, swish } from './utils';
const arp = (ctx: BaseAudioContext, dest: AudioNode, freqs: readonly number[], t0: number, step: number, ratio: number, len: number, gain: number) => freqs.forEach((f, i) => blip(ctx, dest, t0 + i * step, f, ratio, len, gain));
export function playSidearmCharge(kit: SynthKit, wand: boolean): () => void {
  const { ctx } = kit;
  kit.count(wand ? 'wandChargeHold' : 'gunChargeHold');
  const [bus, now] = [ctx.createGain(), ctx.currentTime];
  void (bus.gain.setValueAtTime(0, now), bus.gain.linearRampToValueAtTime(1, now + 0.08), bus.connect(kit.ambience));
  const voices = [1, wand ? 2.005 : 1.012].map((ratio) => {
    const [tone, gain] = [ctx.createOscillator(), ctx.createGain()];
    void ((tone.type = wand ? 'sine' : 'triangle'), tone.frequency.setValueAtTime((wand ? 220 : 65) * ratio, now), tone.frequency.exponentialRampToValueAtTime((wand ? 880 : 130) * ratio, now + 0.63));
    return gain.gain.setValueAtTime(0.012, now), gain.gain.linearRampToValueAtTime(wand ? 0.045 : 0.035, now + 0.63), tone.connect(gain).connect(bus), tone.start(now), tone.stop(now + 30), tone;
  });
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const t = ctx.currentTime;
    void (bus.gain.cancelScheduledValues(t), bus.gain.setValueAtTime(bus.gain.value, t), bus.gain.linearRampToValueAtTime(0, t + 0.035));
    for (const v of voices) v.stop(t + 0.04);
  };
}
function metal(kit: SynthKit, at: number, pitch: number, level: number) {
  const base = pitch * rand(0.965, 1.035);
  click(kit, at, base * 2.1, level * 0.7);
  blip(kit.ctx, kit.ambience, at, base, 0.98, 0.135, level * 0.37);
  blip(kit.ctx, kit.ambience, at + 0.003, base * 2.73, 0.995, 0.085, level * 0.14);
}
function knock(kit: SynthKit, at: number, level: number) {
  blip(kit.ctx, kit.ambience, at, rand(168, 194), 0.42, 0.15, level);
  noiseBurst(kit, { type: 'bandpass', freq: 830, q: 0.65, t0: at, stop: 0.09, env: [0.002, level, 0.075, 0] });
}
export function playGunshot(kit: SynthKit, superShot = false) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  kit.count(superShot ? 'gunSuperShot' : 'gunshot');
  const t0 = ctx.currentTime + 0.005;
  const pitch = rand(0.94, 1.06) * (superShot ? 0.73 : 1);
  const body = superShot ? 0.52 : 0.33;
  noiseBurst(kit, { type: 'bandpass', freq: 2650 * pitch, q: 0.58, freqEnd: [620, 0.105, 'exp'], t0, stop: 0.16, offset: rand(0, 3), exp: [0.002, 0.78, 0.036, 0.37, 0.15, 0.0001] });
  blip(ctx, kit.ambience, t0, 158 * pitch, 0.31, body, 0.4);
  noiseBurst(kit, { buf: kit.buf.brown, type: 'lowpass', freq: 500 * pitch, q: 0.6, freqEnd: [75, body, 'exp'], t0, stop: body + 0.08, offset: rand(0, 3), exp: [0.012, 0.64, body, 0.0001] });
  for (const delay of [0.049, 0.103]) {
    const tail = superShot ? 0.56 : 0.32;
    noiseBurst(kit, { type: 'bandpass', freq: (1260 - delay * 5400) * pitch, q: 0.8, t0: t0 + delay, stop: tail, offset: rand(0, 3), exp: [0.009, 0.18 - delay, tail, 0.0001] });
  }
  metal(kit, t0 + 0.093, 1450 * pitch, 0.075);
  if (superShot) {
    swish(kit, t0 + 0.018, 0.21, 2150, 270, 0.24, 0.65);
    blip(ctx, kit.ambience, t0 + 0.035, 88, 0.44, 0.59, 0.26);
    metal(kit, t0 + 0.25, 1120, 0.08);
  }
}
export function playGunCue(kit: SynthKit, cue: GunCue) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  const t0 = ctx.currentTime + 0.005;
  switch (cue) {
    case 'draw':
      kit.count('gunDraw');
      playBuffer(kit, kit.buf.rustle, { gain: 0.24, rate: 1.85, when: t0 });
      return swish(kit, t0, 0.19, 430, 2230, 0.18, 0.9);
    case 'holster':
      kit.count('gunHolster');
      knock(kit, t0, 0.19);
      return metal(kit, t0 + 0.024, 840, 0.084);
    case 'whoosh':
      return kit.count('gunWhoosh'), swish(kit, t0, 0.15, rand(700, 1000), rand(1500, 2100), 0.2, 2.2);
    case 'swap':
      kit.count('gunSwap');
      return swish(kit, t0, 0.116, rand(1800, 2400), 420, 0.18, 1.2);
    case 'catch':
      kit.count('gunCatch');
      knock(kit, t0, 0.23);
      return metal(kit, t0 + 0.017, 1120, 0.072);
    case 'cock':
      kit.count('gunCock');
      metal(kit, t0, 1280, 0.084);
      return metal(kit, t0 + 0.052, 1870, 0.105);
    case 'handle':
      return kit.count('gunHandle'), playBuffer(kit, kit.buf.rustle, { gain: 0.18, rate: rand(1.6, 2.1), when: t0 });
    case 'open':
      kit.count('gunOpen');
      metal(kit, t0, 2030, 0.1);
      return metal(kit, t0 + 0.042, 1010, 0.15);
    case 'tick':
      return kit.count('gunTick'), metal(kit, t0, 1640, 0.08);
    case 'shut':
      kit.count('gunShut');
      knock(kit, t0, 0.26);
      metal(kit, t0, 860, 0.18);
      return metal(kit, t0 + 0.018, 1590, 0.12);
    case 'pulse':
      kit.count('gunPulse');
      blip(ctx, kit.ambience, t0, 270, 3.1, 0.26, 0.083);
      return swish(kit, t0, 0.22, 560, 3800, 0.095, 2.4);
    case 'chime':
      kit.count('gunChime');
      metal(kit, t0, 1480, 0.066);
      return arp(ctx, kit.ambience, [1318.5, 1975.5], t0, 0.042, 1, 0.32, 0.037);
    case 'puff':
      return noiseBurst(kit, { type: 'bandpass', freq: 790, q: 0.76, t0, stop: 0.19, env: [0.04, 0.11, 0.17, 0] });
  }
}
export function playWandZap(kit: SynthKit) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  kit.count('wandZap');
  const t0 = ctx.currentTime + 0.005;
  void (blip(ctx, kit.ambience, t0, 520, 3.2, 0.22, 0.16, 'triangle'), arp(ctx, kit.ambience, [1319, 1568, 1976, 2637], t0 + 0.04, 0.045, 1.01, 0.28, 0.07), shimmer(kit, kit.ambience, t0, 0.45, 0.06));
}
export function playSpellHit(kit: SynthKit, at: Pos, superShot = false) {
  kit.count(superShot ? 'superSpellHit' : 'spellHit');
  const [out, t0] = [panTo(kit, at), kit.ctx.currentTime + 0.005];
  blip(kit.ctx, out, t0, superShot ? 262 : 880, superShot ? 2 : 0.5, superShot ? 0.55 : 0.3, superShot ? 0.16 : 0.14, superShot ? 'triangle' : 'sine');
  void (arp(kit.ctx, out, superShot ? [1047, 1568, 2093] : [2093, 2637, 3136], t0 + 0.05, 0.06, 1, superShot ? 0.6 : 0.22, 0.05), shimmer(kit, out, t0, superShot ? 0.85 : 0.5, 0.05));
}
export function playFizzle(kit: SynthKit, at: Pos, superShot = false) {
  kit.count('fizzle');
  const [out, t0] = [panTo(kit, at), kit.ctx.currentTime + 0.005];
  void (blip(kit.ctx, out, t0, superShot ? 660 : 1400, superShot ? 0.25 : 0.6, superShot ? 0.35 : 0.16, superShot ? 0.09 : 0.06, 'triangle'), shimmer(kit, out, t0, superShot ? 0.55 : 0.3, 0.04));
}
export function playDoze(kit: SynthKit, at: Pos) {
  kit.count('doze');
  const [out, t0] = [panTo(kit, at, 2.5, 1), kit.ctx.currentTime + 0.005];
  void (playBuffer(kit, pick(kit.buf.steps), { gain: 0.18, rate: 0.6, when: t0, dest: out }), arp(kit.ctx, out, [784, 659, 523], t0 + 0.12, 0.22, 0.97, 0.3, 0.07));
}
export function playWandCue(kit: SynthKit, cue: WandCue) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  const t0 = ctx.currentTime + 0.005;
  switch (cue) {
    case 'draw':
      return kit.count('wandDraw'), swish(kit, t0, 0.18, 600, 2400, 0.12, 1.1), arp(ctx, kit.ambience, [1047, 1319, 1568], t0 + 0.04, 0.05, 1.01, 0.2, 0.05);
    case 'holster':
      return kit.count('wandHolster'), swish(kit, t0, 0.16, 2200, 700, 0.09, 1.1), arp(ctx, kit.ambience, [1568, 1319, 1047], t0, 0.05, 0.99, 0.18, 0.045), blip(ctx, kit.ambience, t0 + 0.12, 420, 0.4, 0.3, 0.05, 'triangle');
    case 'whoosh':
      return playGunCue(kit, 'whoosh');
    case 'boot':
      return kit.count('wandBoot'), blip(ctx, kit.ambience, t0, 160, 2, 0.45, 0.06, 'sawtooth'), blip(ctx, kit.ambience, t0, 320, 2, 0.45, 0.04, 'triangle');
    case 'ready':
      return kit.count('wandReady'), blip(ctx, kit.ambience, t0, 1760, 1, 0.12, 0.05), blip(ctx, kit.ambience, t0 + 0.07, 2637, 1, 0.18, 0.04);
    case 'charge': {
      kit.count('wandCharge');
      for (let i = 0; i < 6; i++) blip(ctx, kit.ambience, t0 + i * 0.04, 880 * 2 ** (i / 4), 1.01, 0.12, 0.03);
      return shimmer(kit, kit.ambience, t0, 0.3, 0.03);
    }
    case 'release':
      return playWandZap(kit);
    case 'superRelease':
      kit.count('wandSuperRelease');
      swish(kit, t0, 0.14, 2800, 650, 0.2, 0.7);
      blip(ctx, kit.ambience, t0, 196, 0.3, 0.22, 0.17, 'triangle');
      [1568, 2093, 3136].forEach((f, i) => blip(ctx, kit.ambience, t0 + 0.025 + i * 0.035, f, 1.005, 0.55 - i * 0.07, 0.045 - i * 0.005));
      return shimmer(kit, kit.ambience, t0 + 0.03, 0.65, 0.045);
    case 'lumos':
      return kit.count('wandLumos'), blip(ctx, kit.ambience, t0, 660, 2, 0.5, 0.08, 'triangle'), arp(ctx, kit.ambience, [1319, 1976], t0 + 0.08, 0.08, 1, 0.6, 0.05), shimmer(kit, kit.ambience, t0, 0.7, 0.04);
    case 'swish':
      return kit.count('wandSwish'), swish(kit, t0, 0.32, 500, 2800, 0.18, 1.6);
    case 'flick':
      return kit.count('wandFlick'), swish(kit, t0, 0.08, 2600, 5200, 0.16, 2.4), blip(ctx, kit.ambience, t0 + 0.03, 1568, 1.5, 0.25, 0.08), shimmer(kit, kit.ambience, t0, 0.6, 0.05);
    case 'spark': {
      kit.count('wandSpark');
      for (let i = 0; i < 3; i++) click(kit, t0 + Math.random() * 0.06, rand(3200, 6400), 0.035);
      return shimmer(kit, kit.ambience, t0, 0.09, 0.025);
    }
    case 'confetti':
      return (
        kit.count('wandConfetti'),
        click(kit, t0, 1800, 0.22),
        blip(ctx, kit.ambience, t0, 320, 0.5, 0.08, 0.12, 'triangle'),
        swish(kit, t0 + 0.01, 0.4, 3500, 900, 0.1, 0.8),
        arp(ctx, kit.ambience, [784, 988, 1175, 1568], t0 + 0.06, 0.06, 1, 0.3, 0.05),
        shimmer(kit, kit.ambience, t0 + 0.1, 0.8, 0.035)
      );
    case 'tick':
      return kit.count('wandTick'), blip(ctx, kit.ambience, t0, rand(2300, 2500), 1, 0.04, 0.035, 'square');
    case 'done':
      return kit.count('wandDone'), arp(ctx, kit.ambience, [1047, 1319, 1568, 2093], t0, 0.07, 1, 0.35, 0.06), shimmer(kit, kit.ambience, t0 + 0.2, 0.6, 0.04);
  }
}
export function playThud(kit: SynthKit, at: Pos) {
  kit.count('thud');
  const [out, t0] = [panTo(kit, at, 2.5, 1), kit.ctx.currentTime + 0.005];
  noiseBurst(kit, { buf: kit.buf.brown, type: 'lowpass', freq: 260, q: 0.7, t0, stop: 0.35, exp: [0.02, 0.6, 0.3, 0.0001], dest: out });
  playBuffer(kit, pick(kit.buf.steps), { gain: 0.3, rate: 0.55, when: t0, dest: out });
}
export function playHit(kit: SynthKit, at: Pos) {
  kit.count('hit');
  const [out, t0] = [panTo(kit, at), kit.ctx.currentTime + 0.005];
  noiseBurst(kit, { type: 'bandpass', freq: 900, q: 1.1, t0, stop: 0.14, env: [0.004, 0.55, 0.04, 0.12, 0.12, 0], dest: out });
  noiseBurst(kit, { buf: kit.buf.brown, type: 'lowpass', freq: 180, q: 0.8, t0, stop: 0.22, exp: [0.012, 0.5, 0.2, 0.0001], dest: out });
}
export function playImpact(kit: SynthKit, at: Pos) {
  void (kit.count('impact'), noiseBurst(kit, { type: 'highpass', freq: 2000, q: 0.7, t0: kit.ctx.currentTime + 0.005, stop: 0.2, env: [0.006, 0.4, 0.05, 0.15, 0.16, 0], dest: panTo(kit, at) }));
}
