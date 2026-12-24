import { JUKEBOX } from '../shared/layout';
import type { GongWhy } from '../shared/protocol';
import type { GunCue } from './world/gun-motion';
import type { HandCue } from './world/hand-life';
import type { WandCue } from './world/wand-motion';
import type { AlertKind, Buffers, JukeboxPlay, Listener, Pos, SynthKit, Typist } from './sound/types';
import { biquad, createPanner, makeBuffers, place, rms } from './sound/utils';
import { playAlertTone, playBonk, playGong, playHandCue, playHatch, playPaper, playRung, playThunder, scheduleTyping } from './sound/room-sfx';
import { playDoze, playFizzle, playGunCue, playGunshot, playHit, playImpact, playSidearmCharge, playSpellHit, playThud, playWandCue, playWandZap } from './sound/sidearm-sfx';
import { applyJukeboxPlayback, jukeboxBeat, type JukeboxSlots, MUSIC_REF, MUSIC_ROLLOFF, seekJukeboxStream, updateJukeboxSpatial, updateStreamAttenuation } from './sound/jukebox';
export type { AlertKind, JukeboxPlay, Listener } from './sound/types';
export class OfficeSound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private ambience!: GainNode;
  private alerts!: GainNode;
  private dings!: GainNode;
  private analyser!: AnalyserNode;
  private buf!: Buffers;
  private volume = 0.7;
  private muted = false;
  private alertsMuted = false;
  private typists = new Map<string, Typist>();
  private listener: Listener = { x: 0, y: 1.4, z: 0, fx: 0, fz: -1 };
  private musicIn!: PannerNode;
  private musicTone!: BiquadFilterNode;
  private musicBus!: GainNode;
  private musicMeter!: AnalyserNode;
  private musicVolume = 0.5;
  private musicMuted = false;
  private concert: HTMLAudioElement | null = null;
  private music?: JukeboxSlots;
  onMusicError?: (text: string) => void;
  readonly played: Record<string, number> = {};
  constructor() {
    const unlock = () => this.unlock();
    void (window.addEventListener('pointerdown', unlock, true), window.addEventListener('keydown', unlock, true), document.addEventListener('visibilitychange', () => this.applyVisibility()));
  }
  setVolume(volume: number, muted: boolean) {
    void ((this.volume = Math.max(0, Math.min(1, volume))), (this.muted = muted), this.applyVolume());
  }
  setAlertsMuted(muted: boolean) {
    void ((this.alertsMuted = muted), this.applyAlerts());
  }
  level(): number {
    return this.ctx ? rms(this.analyser) : 0;
  }
  musicLevel(): number {
    return this.ctx ? rms(this.musicMeter) : 0;
  }
  get state(): AudioContextState | 'locked' {
    return this.ctx?.state ?? 'locked';
  }
  private unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      if (this.music?.stream?.paused) void this.music.stream.play().catch(() => {});
      return;
    }
    let ctx: AudioContext;
    try {
      ctx = new AudioContext();
    } catch {
      return;
    }
    void ((this.ctx = ctx), (this.buf = makeBuffers(ctx)));
    const comp = ctx.createDynamicsCompressor();
    void ((comp.threshold.value = -14), (comp.knee.value = 12), (comp.ratio.value = 4), (comp.attack.value = 0.004), (comp.release.value = 0.25), (this.analyser = ctx.createAnalyser()), (this.analyser.fftSize = 2048));
    void ((this.master = ctx.createGain()), (this.master.gain.value = 0), this.master.connect(comp).connect(ctx.destination), comp.connect(this.analyser), (this.ambience = ctx.createGain()), this.ambience.connect(this.master));
    void ((this.alerts = ctx.createGain()), this.alerts.connect(this.master), (this.dings = ctx.createGain()), this.dings.connect(this.master), (this.musicIn = createPanner(ctx, JUKEBOX, MUSIC_REF, MUSIC_ROLLOFF)));
    void ((this.musicTone = biquad(ctx, 'lowpass', 16000, 0.5)), (this.musicBus = ctx.createGain()), (this.musicBus.gain.value = 0), (this.musicMeter = ctx.createAnalyser()), (this.musicMeter.fftSize = 2048));
    void (this.musicIn.connect(this.musicTone).connect(this.musicBus).connect(ctx.destination), this.musicBus.connect(this.musicMeter), this.applyVolume(), this.applyAlerts(), this.applyMusicVolume(), this.applyJukebox());
    void (this.applyVisibility(), void ctx.resume());
  }
  private applyVolume() {
    if (!this.ctx) return;
    const g = this.muted ? 0 : this.volume * this.volume;
    this.master.gain.setTargetAtTime(g, this.ctx.currentTime, 0.04);
  }
  private applyAlerts() {
    if (!this.ctx) return;
    this.dings.gain.setTargetAtTime(this.alertsMuted ? 0 : 1, this.ctx.currentTime, 0.03);
  }
  private applyVisibility() {
    if (!this.ctx) return;
    if (!document.hidden && this.ctx.state === 'suspended') void this.ctx.resume();
    this.ambience.gain.setTargetAtTime(document.hidden ? 0 : 1, this.ctx.currentTime, 0.15);
  }
  private count(what: string) {
    this.played[what] = (this.played[what] ?? 0) + 1;
  }
  private synth(): SynthKit | null {
    return !this.ctx ? null : { ctx: this.ctx, ambience: this.ambience, buf: this.buf, count: (what) => this.count(what) };
  }
  private musicSlots(): JukeboxSlots {
    if (!this.music) this.music = { jukebox: null, tune: null, stream: null, soundcloud: null, musicTimer: 0, musicCutoff: 16000 };
    return this.music;
  }
  update(l: Listener) {
    const ctx = this.ctx;
    if (ctx?.state !== 'running') return;
    this.listener = l;
    const len = Math.hypot(l.fx, l.fz) || 1;
    const L = ctx.listener;
    if (L.positionX)
      void ((L.positionX.value = l.x), (L.positionY.value = l.y), (L.positionZ.value = l.z), (L.forwardX.value = l.fx / len), (L.forwardY.value = 0), (L.forwardZ.value = l.fz / len), (L.upX.value = 0), (L.upY.value = 1), (L.upZ.value = 0));
    else void (L.setPosition(l.x, l.y, l.z), L.setOrientation(l.fx / len, 0, l.fz / len, 0, 1, 0));
    const now = ctx.currentTime;
    void (updateJukeboxSpatial(this.musicSlots(), this.listener, this.musicTone, this.musicGain(), now), scheduleTyping(this.synth()!, this.typists.values(), now));
  }
  setTyping(id: string, x: number, z: number, on: boolean) {
    let t = this.typists.get(id);
    if (!t) this.typists.set(id, (t = { x, z, on: false, panner: null, next: 0, left: 0, word: 0 }));
    if (t.panner && (t.x !== x || t.z !== z)) place(t.panner, x, 0.9, z);
    void ((t.x = x), (t.z = z));
    if (on && !t.on) t.next = 0;
    t.on = on;
  }
  removeTypist(id: string) {
    void (this.typists.get(id)?.panner?.disconnect(), this.typists.delete(id));
  }
  paper() {
    const kit = this.synth();
    if (kit) playPaper(kit);
  }
  handCue(cue: HandCue) {
    const kit = this.synth();
    if (kit) playHandCue(kit, cue);
  }
  rung(soft = false) {
    const kit = this.synth();
    if (kit) playRung(kit, soft);
  }
  hatch(at: Pos, open: boolean) {
    const kit = this.synth();
    if (kit) playHatch(kit, at, open);
  }
  bonk() {
    const kit = this.synth();
    if (kit) playBonk(kit);
  }
  thunder(delay: number, loud: number) {
    const kit = this.synth();
    if (kit) playThunder(kit, this.listener, delay, loud);
  }
  gong(why: GongWhy) {
    this.unlock();
    const kit = this.synth();
    if (kit) playGong(kit, this.alerts, why);
  }
  sidearmCharge(wand: boolean): () => void {
    this.unlock();
    const kit = this.synth();
    return kit ? playSidearmCharge(kit, wand) : () => {};
  }
  gunshot(superShot = false) {
    this.unlock();
    const kit = this.synth();
    if (kit) playGunshot(kit, superShot);
  }
  gunCue(cue: GunCue) {
    this.unlock();
    const kit = this.synth();
    if (kit) playGunCue(kit, cue);
  }
  wandZap() {
    this.unlock();
    const kit = this.synth();
    if (kit) playWandZap(kit);
  }
  spellHit(at: Pos, superShot = false) {
    const kit = this.synth();
    if (kit) playSpellHit(kit, at, superShot);
  }
  fizzle(at: Pos, superShot = false) {
    const kit = this.synth();
    if (kit) playFizzle(kit, at, superShot);
  }
  doze(at: Pos) {
    const kit = this.synth();
    if (kit) playDoze(kit, at);
  }
  wandCue(cue: WandCue) {
    this.unlock();
    const kit = this.synth();
    if (kit) playWandCue(kit, cue);
  }
  thud(at: Pos) {
    const kit = this.synth();
    if (kit) playThud(kit, at);
  }
  hit(at: Pos) {
    const kit = this.synth();
    if (kit) playHit(kit, at);
  }
  impact(at: Pos) {
    const kit = this.synth();
    if (kit) playImpact(kit, at);
  }
  ding(kind: AlertKind) {
    this.unlock();
    if (!this.ctx || this.alertsMuted) return;
    void (this.count(kind), playAlertTone(this.ctx, kind, this.dings));
  }
  floorChime() {
    this.unlock();
    if (!this.ctx) return;
    void (this.count('floor'), playAlertTone(this.ctx, 'done', this.master));
  }
  previewAlerts() {
    this.unlock();
    const ctx = this.ctx;
    if (!ctx || this.alertsMuted) return;
    const t0 = ctx.currentTime;
    (['needs_input', 'done', 'error'] as const).forEach((kind, i) => void (this.count(kind), playAlertTone(ctx, kind, this.dings, t0 + i * 0.32)));
  }
  setJukebox(play: JukeboxPlay | null) {
    const slots = this.musicSlots();
    const was = slots.jukebox;
    slots.jukebox = play;
    if (was && play && was.startedAt === play.startedAt && was.track === play.track && was.url === play.url) {
      if (slots.stream && Math.abs(was.since - play.since) > 250) seekJukeboxStream(slots.stream, play);
      return;
    }
    this.applyJukebox(true);
  }
  setMusicVolume(volume: number, muted: boolean) {
    void ((this.musicVolume = Math.max(0, Math.min(1, volume))), (this.musicMuted = muted), this.applyMusicVolume());
  }
  // Duck the shared player locally. Its clock, stream and playlist survive a show.
  setConcert(audio: HTMLAudioElement | null) {
    this.concert = audio;
    this.applyMusicVolume();
  }
  beat(): number {
    return jukeboxBeat(this.musicSlots());
  }
  private musicGain(): number {
    return this.concert || this.musicMuted ? 0 : this.musicVolume * this.musicVolume;
  }
  private applyMusicVolume() {
    if (this.concert) this.concert.volume = this.musicMuted ? 0 : this.musicVolume ** 2;
    if (!this.ctx) return;
    const gain = this.musicGain();
    void (this.musicBus.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.04), updateStreamAttenuation(this.musicSlots(), this.listener, gain));
  }
  private applyJukebox(changed = false) {
    if (!this.ctx) return;
    applyJukeboxPlayback(
      this.ctx,
      this.musicIn,
      this.musicSlots(),
      this.listener,
      this.musicGain(),
      (what) => this.count(what),
      (text) => this.onMusicError?.(text),
      changed,
    );
  }
}
