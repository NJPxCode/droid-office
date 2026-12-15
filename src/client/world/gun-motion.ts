export const GUN_TRICKS = [
  { id: 'pendulum', emoji: '🌀', label: 'Pendulum' },
  { id: 'showroom', emoji: '💎', label: 'Showroom' },
  { id: 'jackpot', emoji: '🎰', label: 'Jackpot' },
  { id: 'quickstep', emoji: '⚡', label: 'Quickstep' },
  { id: 'halo', emoji: '🪐', label: 'Halo' },
  { id: 'meteor', emoji: '☄️', label: 'Meteor' },
] as const;
export type GunTrickId = (typeof GUN_TRICKS)[number]['id'];
type GunMoveId = 'draw' | 'holster' | 'reload' | GunTrickId;
export type GunCue = 'draw' | 'holster' | 'whoosh' | 'catch' | 'cock' | 'handle' | 'open' | 'tick' | 'shut' | 'swap' | 'chime' | 'pulse' | 'puff';
const GUN_CHANNELS = ['out', 'bare', 'x', 'y', 'z', 'pitch', 'yaw', 'roll', 'spin', 'turn', 'tilt', 'lift', 'finger', 'left', 'palm', 'kick', 'crane', 'cylinder', 'dial', 'glow', 'sweep'] as const;
type GunChannel = (typeof GUN_CHANNELS)[number];
export type GunPose = Record<GunChannel, number>;
type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'back' | 'snap';
export type Key = readonly [number, number, Ease?];
export type MoveSpec<C extends string, Q extends string> = { seconds: number; tracks: Partial<Record<C, readonly Key[]>>; cues: readonly (readonly [number, Q])[] };
export function tr(...args: (number | Ease)[]): Key[] {
  const out: Key[] = [];
  for (let i = 0; i < args.length; ) {
    const t = args[i++] as number;
    const v = args[i++] as number;
    const e = typeof args[i] === 'string' ? (args[i++] as Ease) : undefined;
    out.push(e ? [t, v, e] : [t, v]);
  }
  return out;
}
export function cu<Q extends string>(...args: (number | Q)[]): [number, Q][] {
  const out: [number, Q][] = [];
  for (let i = 0; i < args.length; i += 2) out.push([args[i] as number, args[i + 1] as Q]);
  return out;
}
const TAU = Math.PI * 2;
const PERIOD: Partial<Record<GunChannel, number>> = { spin: TAU, turn: TAU, tilt: TAU, cylinder: Math.PI / 3 };
const GUN_MOVES: Record<GunMoveId, MoveSpec<GunChannel, GunCue>> = {
  draw: {
    seconds: 0.58,
    tracks: {
      bare: tr(0, 1, 0.1, 0, 'in'),
      out: tr(0.1, 0, 0.3, 1, 'out'),
      x: tr(0, 0.07, 0.22, -0.045, 0.39, 0.009, 0.58, 0),
      y: tr(0, 0, 0.23, 0.055, 0.4, -0.012, 0.58, 0),
      pitch: tr(0, -0.24, 0.25, 0.33, 0.4, -0.07, 0.58, 0),
      roll: tr(0, 0.65, 0.22, -0.28, 0.41, 0.07, 0.58, 0),
      yaw: tr(0, -0.32, 0.23, 0.31, 0.52, 0),
      sweep: tr(0.11, 0, 0.46, 1, 'linear'),
    },
    cues: cu(0, 'draw', 0.19, 'whoosh', 0.32, 'catch', 0.4, 'cock'),
  },
  holster: {
    seconds: 0.55,
    tracks: {
      out: tr(0, 1, 0.13, 1, 0.41, 0, 'in'),
      bare: tr(0.41, 0, 0.55, 1, 'out'),
      x: tr(0, 0, 0.14, -0.04, 0.46, 0.12),
      y: tr(0, 0, 0.12, 0.035, 0.46, 0),
      pitch: tr(0, 0, 0.15, 0.18, 0.46, -0.45),
      yaw: tr(0, 0, 0.17, 0.42, 0.46, -0.45),
      roll: tr(0, 0, 0.13, -0.17, 0.46, 0.92),
    },
    cues: cu(0.05, 'handle', 0.17, 'whoosh', 0.37, 'holster'),
  },
  reload: {
    seconds: 1.33,
    tracks: {
      x: tr(0, 0, 0.12, 0.024, 0.32, -0.104, 0.74, -0.12, 0.9, -0.088, 1.01, -0.044, 1.19, 0.007, 1.33, 0),
      y: tr(0, 0, 0.1, -0.009, 0.34, 0.107, 0.59, 0.085, 0.74, 0.103, 0.9, 0.089, 1.01, 0.125, 1.18, -0.009, 1.33, 0),
      z: tr(0, 0, 0.32, 0.06, 0.72, 0.079, 0.99, 0.018, 1.16, -0.009, 1.33, 0),
      yaw: tr(0, 0, 0.28, 0.46, 0.55, 0.17, 0.9, 0.21, 1.04, 0.48, 1.33, 0),
      pitch: tr(0, 0, 0.12, -0.14, 0.29, 0.34, 0.55, -0.21, 0.77, -0.26, 1.02, 0.28, 1.19, -0.07, 1.33, 0),
      roll: tr(0, 0, 0.18, -0.28, 0.33, 0.42, 0.65, 0.27, 0.87, 0.4, 1, -0.44, 1.18, 0.07, 1.33, 0),
      crane: tr(0.2, 0, 0.34, 1, 'back', 0.89, 1, 0.99, 0, 'in'),
      left: tr(0.32, 0, 0.54, 0.92, 0.67, 1, 0.74, 0.94, 0.95, 0),
      palm: tr(0.32, -0.6, 0.56, -0.28, 0.7, 0.2, 0.9, 0.85, 1, 0),
      cylinder: tr(0.32, 0, 0.56, -1.25, 0.86, TAU, 'out'),
      dial: tr(0.37, 0, 0.66, 1, 0.77, 1, 0.89, 0),
      glow: tr(0.38, 0, 0.69, 0.84, 0.84, 0.13, 0.99, 0.42, 1.24, 0),
      sweep: tr(0.68, 0, 1.11, 1, 'linear'),
    },
    cues: cu(0.03, 'handle', 0.18, 'swap', 0.28, 'open', 0.41, 'pulse', 0.56, 'tick', 0.61, 'tick', 0.67, 'catch', 0.74, 'chime', 0.87, 'whoosh', 0.99, 'shut', 1.13, 'cock'),
  },
  pendulum: {
    seconds: 1.69,
    tracks: {
      x: tr(0, 0, 0.16, 0.025, 0.59, -0.204, 0.89, -0.115, 1.24, 0.024, 1.42, -0.028, 1.69, 0),
      y: tr(0, 0, 0.2, 0.11, 0.45, 0.086, 0.72, 0.139, 1, 0.082, 1.26, 0.105, 1.43, -0.009, 1.69, 0),
      z: tr(0, 0, 0.36, -0.119, 0.74, -0.03, 1.07, -0.123, 1.69, 0),
      yaw: tr(0, 0, 0.28, 0.86, 0.69, 0.57, 1.16, 0.89, 1.69, 0),
      roll: tr(0, 0, 0.3, -0.24, 0.7, 0.4, 1.24, -0.24, 1.69, 0),
      pitch: tr(0, 0, 0.2, 0.29, 0.55, -0.1, 0.78, 0.27, 1.38, -0.16, 1.69, 0),
      spin: tr(0.17, 0, 0.72, TAU * 1.23, 1.35, 0),
      finger: tr(0.04, 0, 0.15, 1, 1.32, 1, 1.4, 0),
    },
    cues: cu(0.04, 'handle', 0.24, 'whoosh', 0.5, 'swap', 0.71, 'tick', 0.86, 'whoosh', 1.14, 'swap', 1.38, 'catch'),
  },
  showroom: {
    seconds: 2.74,
    tracks: {
      x: tr(0, 0, 0.39, -0.123, 1.03, -0.178, 1.61, -0.115, 2.21, -0.078, 2.74, 0),
      y: tr(0, 0, 0.42, 0.122, 1.02, 0.151, 1.55, 0.097, 2.22, 0.137, 2.54, -0.012, 2.74, 0),
      z: tr(0, 0, 0.41, 0.091, 1.27, 0.106, 1.94, 0.071, 2.74, 0),
      pitch: tr(0, 0, 0.42, 0.17, 1.12, -0.18, 2, 0.19, 2.74, 0),
      yaw: tr(0, 0, 0.44, 1.03, 1.23, 1.23, 1.86, 0.96, 2.2, 0.58, 2.74, 0),
      roll: tr(0, 0, 0.52, -0.37, 1.24, 0.08, 1.78, 0.87, 2.22, -0.48, 2.74, 0),
      sweep: tr(0.51, 0, 1.48, 1, 'linear'),
    },
    cues: cu(0.06, 'handle', 0.45, 'tick', 0.79, 'chime', 1.45, 'handle', 1.98, 'swap', 2.44, 'catch'),
  },
  jackpot: {
    seconds: 1.96,
    tracks: {
      x: tr(0, 0, 0.3, -0.111, 0.66, -0.147, 1.35, -0.092, 1.52, -0.047, 1.96, 0),
      y: tr(0, 0, 0.31, 0.084, 0.6, 0.113, 1.31, 0.097, 1.49, 0.14, 1.74, -0.009, 1.96, 0),
      z: tr(0, 0, 0.4, 0.054, 1.25, 0.072, 1.55, 0.024, 1.96, 0),
      yaw: tr(0, 0, 0.33, 0.73, 0.76, 0.44, 1.31, 0.29, 1.57, 0.66, 1.96, 0),
      pitch: tr(0, 0, 0.34, 0.24, 0.64, -0.11, 1.38, 0, 1.55, 0.25, 1.96, 0),
      roll: tr(0, 0, 0.31, 0.72, 0.63, 0.18, 1.4, 0.39, 1.55, -0.46, 1.96, 0),
      crane: tr(0.19, 0, 0.31, 1, 'back', 1.43, 1, 1.54, 0, 'in'),
      cylinder: tr(0.43, 0, 0.55, 5.3, 'in', 1.36, TAU * 5, 'out'),
      left: tr(0.14, 0, 0.43, 1, 0.58, 1, 0.78, 0),
      palm: tr(0.14, 0, 0.43, 1, 0.61, -1, 0.81, 0),
      dial: tr(0.58, 0, 0.74, 0.35, 1.05, 0.62, 1.29, 1, 1.46, 0),
      glow: tr(1.18, 0, 1.34, 0.9, 1.62, 0),
    },
    cues: cu(0, 'handle', 0.24, 'open', 0.4, 'swap', 0.49, 'tick', 0.53, 'tick', 0.58, 'tick', 0.64, 'tick', 0.71, 'tick', 0.79, 'tick', 0.89, 'tick', 1.01, 'tick', 1.15, 'tick', 1.32, 'chime', 1.54, 'shut', 1.7, 'catch'),
  },
  quickstep: {
    seconds: 0.93,
    tracks: {
      x: tr(0, 0, 0.16, -0.181, 0.34, 0.027, 0.51, -0.128, 0.72, 0.012, 0.93, 0),
      y: tr(0, 0, 0.14, 0.078, 0.32, -0.005, 0.53, 0.098, 0.72, -0.009, 0.93, 0),
      z: tr(0, 0, 0.17, -0.06, 0.34, -0.004, 0.53, -0.085, 0.93, 0),
      roll: tr(0, 0, 0.16, -0.93, 0.33, 0.42, 0.51, -0.59, 0.74, 0.1, 0.93, 0),
      yaw: tr(0, 0, 0.18, 0.28, 0.34, -0.15, 0.52, 0.53, 0.93, 0),
      pitch: tr(0, 0, 0.16, 0.19, 0.34, -0.22, 0.54, 0.34, 0.7, -0.08, 0.93, 0),
      glow: tr(0, 0, 0.16, 0.25, 0.3, 0, 0.53, 0.42, 0.7, 0),
    },
    cues: cu(0.04, 'swap', 0.16, 'tick', 0.25, 'swap', 0.43, 'whoosh', 0.54, 'cock', 0.69, 'catch'),
  },
  halo: {
    seconds: 1.58,
    tracks: {
      x: tr(0, 0, 0.26, -0.091, 0.7, -0.186, 1.14, -0.082, 1.58, 0),
      y: tr(0, 0, 0.18, -0.032, 0.32, 0.076, 0.75, 0.045, 1.09, 0.081, 1.21, 0.007, 1.58, 0),
      z: tr(0, 0, 0.28, -0.055, 0.69, -0.08, 1.17, -0.028, 1.58, 0),
      yaw: tr(0, 0, 0.32, 0.54, 0.7, 0.12, 1.11, 0.59, 1.58, 0),
      roll: tr(0, 0, 0.26, -0.53, 0.78, 0.48, 1.19, -0.25, 1.58, 0),
      pitch: tr(0, 0, 0.28, 0.21, 0.68, -0.17, 1.12, 0.22, 1.23, -0.11, 1.58, 0),
      lift: tr(0.25, 0, 0.69, 0.21, 'out', 1.13, 0, 'in'),
      turn: tr(0.31, 0, 1.05, TAU),
      tilt: tr(0.31, 0, 1.05, -TAU),
      finger: tr(0.1, 0, 0.25, 1, 1.09, 1, 1.19, 0),
      sweep: tr(0.29, 0, 1.07, 1, 'linear'),
      glow: tr(0.24, 0, 0.66, 0.4, 1.14, 0),
    },
    cues: cu(0.03, 'handle', 0.24, 'whoosh', 0.42, 'pulse', 0.58, 'whoosh', 0.85, 'whoosh', 1.14, 'catch', 1.25, 'cock'),
  },
  meteor: {
    seconds: 1.97,
    tracks: {
      x: tr(0, 0, 0.19, -0.021, 0.48, -0.104, 0.85, -0.148, 1.34, -0.092, 1.56, -0.065, 1.97, 0),
      y: tr(0, 0, 0.18, -0.028, 0.31, 0.037, 0.68, -0.032, 1.31, 0.06, 1.45, -0.016, 1.67, 0.031, 1.97, 0),
      z: tr(0, 0, 0.29, -0.082, 0.9, -0.181, 1.33, -0.073, 1.55, 0.006, 1.97, 0),
      pitch: tr(0, 0, 0.18, -0.21, 0.33, 0.31, 0.89, -0.13, 1.31, 0.18, 1.46, -0.18, 1.68, 0.29, 1.97, 0),
      yaw: tr(0, 0, 0.27, 0.64, 0.84, 0.85, 1.37, 0.45, 1.97, 0),
      roll: tr(0, 0, 0.32, -0.27, 0.82, 0.16, 1.39, -0.36, 1.74, 0.08, 1.97, 0),
      lift: tr(0.26, 0, 0.81, 0.24, 'out', 1.36, 0, 'in'),
      spin: tr(0.31, 0, 0.8, -TAU, 1.31, -TAU * 2),
      tilt: tr(0.46, 0, 1.19, TAU),
      finger: tr(0.14, 0, 0.26, 1, 1.32, 1, 1.42, 0),
      glow: tr(0.3, 0, 0.79, 0.6, 1.32, 0),
    },
    cues: cu(0.05, 'handle', 0.22, 'whoosh', 0.45, 'swap', 0.72, 'chime', 0.9, 'whoosh', 1.13, 'whoosh', 1.36, 'catch', 1.52, 'cock', 1.62, 'puff', 1.69, 'puff'),
  },
};
function ease(kind: Ease, p: number): number {
  if (kind === 'linear') return p;
  if (kind === 'in') return p * p;
  if (kind === 'out') return 1 - (1 - p) * (1 - p);
  if (kind === 'inOut') return p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
  if (kind === 'snap') return 1 - (1 - p) ** 5;
  const u = p - 1;
  return 1 + 2.70158 * u * u * u + 1.70158 * u * u;
}
// A harmonic mean preserves velocity through passing keys without overshooting
// a reversal or creeping into a hold.
function tangent(keys: readonly Key[], i: number) {
  if (!i || i === keys.length - 1) return 0;
  const [t, v] = keys[i];
  const a = (v - keys[i - 1][1]) / (t - keys[i - 1][0]);
  const b = (keys[i + 1][1] - v) / (keys[i + 1][0] - t);
  return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
}
export function sampleTrack(keys: readonly Key[], t: number, smooth = false): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [tb, vb, e] = keys[i];
    if (t < tb) {
      const [ta, va] = keys[i - 1];
      const p = (t - ta) / (tb - ta);
      if (e || !smooth) return va + (vb - va) * ease(e ?? 'inOut', p);
      const velocity = (1 - p) * tangent(keys, i - 1) - p * tangent(keys, i);
      return va + (vb - va) * p * p * (3 - 2 * p) + (tb - ta) * p * (1 - p) * velocity;
    }
  }
  return keys[keys.length - 1][1];
}
export class MotionBase<C extends string, Q extends string, M extends string> {
  protected wanted = false;
  protected move: { id: M; spec: MoveSpec<C, Q>; t: number; from: Record<C, number> | null; blend: number; cue: number } | null = null;
  protected current: Record<C, number> | null = null;
  protected charging: number | null = null;
  private readonly ready: Readonly<Record<C, number>>;
  constructor(
    private readonly channels: readonly C[],
    private readonly moves: Record<string, MoveSpec<C, Q>>,
    private readonly period: Partial<Record<C, number>>,
    private readonly defaultBlend: number,
    private readonly smooth = false,
  ) {
    this.ready = Object.freeze(this.rest(1));
  }
  get pose(): Readonly<Record<C, number>> | null {
    return this.current;
  }
  get drawn(): boolean {
    return this.wanted;
  }
  get doing(): M | null {
    return this.move?.id ?? null;
  }
  draw() {
    if (!this.wanted) return (this.wanted = true), this.start('draw' as M, this.moves.draw);
  }
  holster() {
    if (!this.wanted) return;
    if (!this.current) return this.stow();
    void ((this.wanted = false), this.start('holster' as M, this.moves.holster));
  }
  stow() {
    void ((this.wanted = false), (this.move = this.current = this.charging = null));
  }
  protected rest(out: number): Record<C, number> {
    const p = {} as Record<C, number>;
    for (const c of this.channels) p[c] = 0;
    return (p['out' as C] = out), p;
  }
  protected sample(spec: MoveSpec<C, Q>, t: number, out: Record<C, number> = this.rest(1)): Record<C, number> {
    for (const c of this.channels) out[c] = spec.tracks[c] ? sampleTrack(spec.tracks[c]!, t, this.smooth) : this.ready[c];
    return out;
  }
  protected start(id: M, spec: MoveSpec<C, Q>, blend = this.defaultBlend, patch?: Partial<Record<C, number>>) {
    this.charging = null;
    let from: Record<C, number> | null = null;
    if (this.current) {
      from = { ...this.current, ...patch };
      const first = this.sample(spec, 0);
      for (const [c, per] of Object.entries(this.period) as [C, number][]) from[c] = first[c] + (from[c] - first[c] - per * Math.round((from[c] - first[c]) / per));
    }
    this.move = { id, spec, t: 0, from, blend, cue: 0 };
  }
  protected step(dt: number): { cues: Q[]; pose: Record<C, number> | null } {
    const cues: Q[] = [];
    const m = this.move;
    if (m) {
      m.t += dt;
      while (m.cue < m.spec.cues.length && m.spec.cues[m.cue][0] <= m.t) cues.push(m.spec.cues[m.cue++][1]);
      if (m.t >= m.spec.seconds) this.move = null;
    }
    if (!this.wanted && !this.move) return { cues, pose: (this.current = null) };
    const pose = (this.current ??= this.rest(1));
    const live = this.move;
    if (live) this.sample(live.spec, live.t, pose);
    else Object.assign(pose, this.ready);
    if (live?.from && live.t < live.blend) {
      const p = live.t / live.blend;
      const w = p * p * (3 - 2 * p);
      for (const c of this.channels) pose[c] = live.from[c] + (pose[c] - live.from[c]) * w;
    }
    return { cues, pose };
  }
}
const FIRE_BLEND = 0.07;
const RECOVER: MoveSpec<GunChannel, GunCue> = { seconds: FIRE_BLEND, tracks: {}, cues: [] };
const REDRAW = { ...GUN_MOVES.draw, tracks: { ...GUN_MOVES.draw.tracks, bare: undefined, out: tr(0, 0, 0.28, 1, 'out') } };
export class GunMotion extends MotionBase<GunChannel, GunCue, GunMoveId | 'recover'> {
  private kickT = -1;
  private heavy = false;
  constructor() {
    super(GUN_CHANNELS, GUN_MOVES, PERIOD, 0.14, true);
  }
  override get doing(): GunMoveId | null {
    const id = super.doing;
    return id && id !== 'recover' ? id : null;
  }
  override stow() {
    void (super.stow(), (this.kickT = -1));
  }
  trick(id: GunTrickId | 'reload'): boolean {
    if (!this.wanted) return false;
    this.start(id, GUN_MOVES[id], this.move ? 0.16 : 0, { kick: 0 });
    return true;
  }
  fire(superShot = false) {
    if (!this.wanted) return;
    void ((this.heavy = superShot), (this.charging = null), (this.kickT = 0));
    if (this.move && this.move.id !== 'recover') this.start('recover', RECOVER, FIRE_BLEND, { kick: 0 });
  }
  charge(amount: number) {
    if (!this.wanted) return;
    if (this.charging === null) this.start('recover', RECOVER, FIRE_BLEND, { kick: 0 });
    void ((this.charging = Math.max(0, Math.min(1, amount))), (this.kickT = -1));
  }
  cancelCharge() {
    if (this.charging === null) return;
    this.charging = null;
    if (this.wanted) this.start('recover', RECOVER, FIRE_BLEND, { kick: 0 });
  }
  override draw() {
    if (this.wanted) return;
    this.wanted = true;
    this.start('draw', this.current?.bare === 0 ? REDRAW : GUN_MOVES.draw, 0.16, { kick: 0 });
  }
  override holster() {
    if (!this.wanted) return;
    if (!this.current) return this.stow();
    void ((this.wanted = false), this.start('holster', GUN_MOVES.holster, 0.12, { kick: 0 }));
  }
  update(dt: number): GunCue[] {
    const { cues, pose } = this.step(dt);
    if (!pose) return (this.kickT = -1), cues;
    pose.kick = 0;
    if (this.kickT >= 0) {
      const dur = this.heavy ? 0.47 : 0.29;
      const p = Math.min(1, this.kickT / dur);
      const response = Math.cos(p * 5.4) * (1 - p) ** 3;
      pose.kick = response * (this.heavy ? 1.65 : 1);
      pose.roll += pose.kick * 0.085;
      pose.glow += Math.max(0, response) * 0.45;
      if ((this.kickT += dt) >= dur) this.kickT = -1;
    }
    if (this.charging !== null) {
      const intensity = this.charging * this.charging;
      pose.pitch += intensity * 0.12;
      pose.roll -= intensity * 0.16;
      pose.z += intensity * 0.034;
      pose.glow += intensity * 0.62;
    }
    return cues;
  }
}
