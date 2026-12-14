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
export function playGunshot(kit: SynthKit, superShot = false) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  kit.count(superShot ? 'gunSuperShot' : 'gunshot');
  const t0 = ctx.currentTime + 0.005;
  noiseBurst(kit, { type: 'bandpass', freq: superShot ? 1100 : 1600, q: 0.5, t0, stop: 0.35, env: [superShot ? 0.002 : 0.008, superShot ? 0.75 : 0.9, 0.09, superShot ? 0.3 : 0.25, superShot ? 0.22 : 0.3, 0] });
  noiseBurst(kit, {
    buf: kit.buf.brown,
    loop: true,
    type: 'lowpass',
    freq: superShot ? 300 : 420,
    q: 0.6,
    freqEnd: [superShot ? 55 : 90, superShot ? 0.7 : 0.5, 'exp'],
    t0,
    stop: superShot ? 1 : 0.75,
    exp: [0.015, superShot ? 0.8 : 0.7, superShot ? 0.95 : 0.7, 0.0001],
  });
  if (superShot) {
    void (blip(ctx, kit.ambience, t0, 92, 0.42, 0.38, 0.22, 'sine'), swish(kit, t0 + 0.025, 0.08, 1800, 420, 0.2, 0.6), blip(ctx, kit.ambience, t0 + 0.04, 2140, 0.94, 0.22, 0.025, 'triangle'));
    click(kit, t0 + 0.26, 2600, 0.07);
  }
}
export function playGunCue(kit: SynthKit, cue: GunCue) {
  const { ctx } = kit;
  if (ctx.state === 'suspended') void ctx.resume();
  const t0 = ctx.currentTime + 0.005;
  switch (cue) {
    case 'draw':
      return kit.count('gunDraw'), swish(kit, t0, 0.2, 500, 2600, 0.22, 1.1), playBuffer(kit, pick(kit.buf.steps), { gain: 0.3, rate: 1.6, when: t0 });
    case 'holster':
      return kit.count('gunHolster'), swish(kit, t0 - 0.08, 0.14, 2200, 600, 0.12, 1.1), playBuffer(kit, pick(kit.buf.steps), { gain: 0.5, rate: 0.9, when: t0 }), click(kit, t0 + 0.03, 1900, 0.05);
    case 'whoosh':
      return kit.count('gunWhoosh'), swish(kit, t0, 0.15, rand(700, 1000), rand(1500, 2100), 0.2, 2.2);
    case 'swap':
      return kit.count('gunSwap'), swish(kit, t0, 0.09, 1800, 700, 0.16, 1.4), playBuffer(kit, kit.buf.rustle, { gain: 0.18, rate: 2.4, when: t0 });
    case 'catch':
      return kit.count('gunCatch'), playBuffer(kit, pick(kit.buf.steps), { gain: 0.55, rate: 1.9, when: t0 }), noiseBurst(kit, { type: 'bandpass', freq: 1300, q: 0.9, t0, stop: 0.06, env: [0.003, 0.28, 0.04, 0] });
    case 'cock':
      return kit.count('gunCock'), click(kit, t0, 3300, 0.07), click(kit, t0 + 0.075, 2400, 0.12);
    case 'handle':
      return kit.count('gunHandle'), playBuffer(kit, kit.buf.rustle, { gain: 0.22, rate: rand(1.4, 1.7), when: t0 });
    case 'open':
      return kit.count('gunOpen'), click(kit, t0, 2800, 0.08), click(kit, t0 + 0.06, 2100, 0.1), blip(ctx, kit.ambience, t0 + 0.06, 1750, 0.99, 0.28, 0.025, 'triangle');
    case 'ratchet': {
      kit.count('gunRatchet');
      for (let i = 0, at = t0, gap = 0.032; at < t0 + 1.05 && i < 40; i++, at += gap, gap *= 1.09) click(kit, at, rand(3600, 4200), 0.05 * Math.max(0.35, 1 - (at - t0) * 0.6));
      return;
    }
    case 'shut':
      return kit.count('gunShut'), click(kit, t0, 2000, 0.2), click(kit, t0 + 0.012, 3100, 0.12), blip(ctx, kit.ambience, t0, 1380, 0.98, 0.35, 0.05, 'triangle'), playBuffer(kit, pick(kit.buf.steps), { gain: 0.5, rate: 1.4, when: t0 });
    case 'blow':
      return kit.count('gunBlow'), noiseBurst(kit, { type: 'bandpass', freq: 650, q: 0.8, freqEnd: [1050, 0.45, 'lin'], t0, stop: 0.6, env: [0.09, 0.32, 0.3, 0.22, 0.55, 0] });
    case 'puff':
      return;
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
