export const GUN_TRICKS = [
  { id: 'twirl', emoji: '🤠', label: 'Twirl' },
  { id: 'inspect', emoji: '🔍', label: 'Inspect' },
  { id: 'cylinder', emoji: '🎰', label: 'Spin the cylinder' },
  { id: 'yy', emoji: '⚡', label: 'YY' },
  { id: 'smoke', emoji: '💨', label: 'Blow the smoke off' },
  { id: 'toss', emoji: '🪙', label: 'Flip it' },
] as const;
export type GunTrickId = (typeof GUN_TRICKS)[number]['id'];
type GunMoveId = 'draw' | 'holster' | GunTrickId;
export type GunCue = 'draw' | 'holster' | 'whoosh' | 'catch' | 'cock' | 'handle' | 'open' | 'ratchet' | 'shut' | 'swap' | 'blow' | 'puff';
const GUN_CHANNELS = ['out', 'x', 'y', 'z', 'pitch', 'yaw', 'roll', 'spin', 'turn', 'tilt', 'lift', 'crane', 'cylinder', 'finger', 'left', 'palm', 'kick'] as const;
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
    seconds: 0.62,
    tracks: {
      out: tr(0, 0, 0.26, 1, 'out'),
      y: tr(0, 0, 0.26, 0.04, 'out', 0.44, -0.012, 0.62, 0),
      pitch: tr(0, 0, 0.26, 0.3, 'out', 0.44, -0.08, 0.62, 0),
      roll: tr(0, 0.35, 0.3, -0.12, 0.62, 0),
      spin: tr(0.06, 0, 0.4, -TAU, 'inOut'),
      finger: tr(0, 1, 0.38, 1, 0.42, 0, 'linear'),
    },
    cues: cu(0, 'draw', 0.12, 'whoosh', 0.4, 'catch', 0.47, 'cock'),
  },
  holster: {
    seconds: 0.55,
    tracks: { out: tr(0, 1, 0.2, 1, 0.55, 0, 'in'), y: tr(0, 0, 0.1, 0.035, 'out', 0.55, 0), roll: tr(0, 0, 0.22, 0.22, 0.55, 0.35), spin: tr(0.04, 0, 0.44, TAU, 'inOut'), finger: tr(0, 0, 0.06, 1, 'linear') },
    cues: cu(0.04, 'whoosh', 0.24, 'whoosh', 0.48, 'holster'),
  },
  twirl: {
    seconds: 1.75,
    tracks: {
      x: tr(0, 0, 0.18, -0.05, 'out', 1.48, -0.05, 1.75, 0, 'inOut'),
      y: tr(0, 0, 0.18, 0.05, 'out', 1.46, 0.05, 1.54, 0.02, 'out', 1.75, 0, 'inOut'),
      z: tr(0, 0, 0.18, -0.1, 'out', 1.46, -0.1, 1.75, 0, 'inOut'),
      yaw: tr(0, 0, 0.18, 0.75, 'out', 1.46, 0.75, 1.75, 0, 'inOut'),
      roll: tr(0, 0, 0.18, -0.15, 'out', 1.0, -0.2, 1.12, 0.1, 'out', 1.46, -0.15, 1.75, 0, 'inOut'),
      pitch: tr(0, 0, 1.46, 0, 1.53, -0.16, 'out', 1.75, 0, 'inOut'),
      spin: tr(0.14, 0, 0.56, TAU, 'in', 1.0, TAU * 3, 'linear', 1.12, TAU * 3 + 0.7, 'out', 1.46, TAU * 2, 'inOut'),
      finger: tr(0, 0, 0.1, 1, 'linear', 1.44, 1, 1.48, 0, 'linear'),
    },
    cues: cu(0.02, 'handle', 0.36, 'whoosh', 0.62, 'whoosh', 0.8, 'whoosh', 0.96, 'whoosh', 1.26, 'whoosh', 1.46, 'catch', 1.6, 'cock'),
  },
  inspect: {
    seconds: 2.8,
    tracks: {
      x: tr(0, 0, 0.38, -0.16, 'inOut', 2.42, -0.16, 2.8, 0, 'inOut'),
      y: tr(0, 0, 0.38, 0.1, 'inOut', 1.0, 0.115, 1.5, 0.2, 'inOut', 1.95, 0.19, 2.42, 0.1, 'inOut', 2.8, 0, 'inOut'),
      z: tr(0, 0, 0.38, 0.1, 'inOut', 2.42, 0.1, 2.8, 0, 'inOut'),
      yaw: tr(0, 0, 0.38, 1.2, 'inOut', 0.95, 1.3, 1.45, 1.0, 2.0, 0.95, 2.42, 0.55, 2.8, 0, 'inOut'),
      pitch: tr(0, 0, 0.38, 0.18, 'inOut', 0.95, 0.06, 1.45, 0.14, 2.0, 0.22, 2.3, 0.5, 2.8, 0, 'inOut'),
      roll: tr(0, 0, 0.38, -0.2, 'inOut', 1.0, -0.28, 1.5, 2.55, 'inOut', 1.95, 2.4, 2.4, 0.15, 'inOut', 2.8, 0, 'inOut'),
    },
    cues: cu(0.02, 'handle', 1.0, 'handle', 1.95, 'handle', 2.6, 'cock'),
  },
  cylinder: {
    seconds: 2.5,
    tracks: {
      x: tr(0, 0, 0.3, -0.12, 'inOut', 1.64, -0.12, 1.78, -0.08, 'snap', 2.5, 0, 'inOut'),
      y: tr(0, 0, 0.3, 0.075, 'inOut', 1.64, 0.075, 1.78, 0.11, 'snap', 2.5, 0, 'inOut'),
      z: tr(0, 0, 0.3, 0.06, 'inOut', 1.64, 0.06, 2.5, 0, 'inOut'),
      yaw: tr(0, 0, 0.3, 0.8, 'inOut', 1.64, 0.8, 1.78, 0.45, 'snap', 2.5, 0, 'inOut'),
      pitch: tr(0, 0, 0.3, 0.12, 'inOut', 1.64, 0.12, 1.78, 0.32, 'snap', 2.5, 0, 'inOut'),
      roll: tr(0, 0, 0.3, 0.6, 'inOut', 1.62, 0.6, 1.77, -0.4, 'snap', 2.1, 0.06, 'inOut', 2.5, 0, 'inOut'),
      crane: tr(0.32, 0, 0.48, 1, 'back', 1.66, 1, 1.75, 0, 'in'),
      cylinder: tr(0.56, 0, 0.64, 1.4, 'linear', 1.58, TAU * 3, 'out'),
      left: tr(0.28, 0, 0.48, 1, 'out', 0.68, 1, 0.9, 0, 'inOut'),
      palm: tr(0.3, 0, 0.48, 1, 'out', 0.66, -1, 'out', 0.9, 0),
    },
    cues: cu(0.02, 'handle', 0.4, 'open', 0.58, 'ratchet', 1.74, 'shut', 2.2, 'cock'),
  },
  yy: {
    seconds: 0.72,
    tracks: {
      out: tr(0, 1, 0.09, 0.42, 'out', 0.19, 1, 'out', 0.28, 0.42, 'out', 0.4, 1, 'out'),
      pitch: tr(0, 0, 0.09, -0.35, 'out', 0.19, 0.14, 'out', 0.28, -0.35, 'out', 0.4, 0.18, 'out', 0.72, 0, 'inOut'),
      roll: tr(0, 0, 0.09, 0.4, 'out', 0.19, -0.1, 'out', 0.28, -0.4, 'out', 0.4, 0.1, 'out', 0.72, 0, 'inOut'),
      y: tr(0.4, 0, 0.48, 0.02, 'out', 0.72, 0, 'inOut'),
    },
    cues: cu(0, 'swap', 0.17, 'cock', 0.19, 'swap', 0.38, 'cock'),
  },
  smoke: {
    seconds: 2.3,
    tracks: {
      x: tr(0, 0, 0.4, -0.1, 'inOut', 1.32, -0.1, 1.72, 0, 'inOut'),
      y: tr(0, 0, 0.4, 0.03, 'inOut', 1.32, 0.04, 1.72, 0, 'inOut'),
      z: tr(0, 0, 0.4, 0.02, 'inOut', 1.32, 0.02, 1.72, 0, 'inOut'),
      pitch: tr(0, 0, 0.4, 0.95, 'inOut', 1.32, 0.9, 1.72, 0, 'inOut', 1.84, -0.12, 'out', 2.3, 0, 'inOut'),
      yaw: tr(0, 0, 0.4, 0.45, 'inOut', 1.32, 0.45, 1.72, 0, 'inOut'),
      roll: tr(0, 0, 0.4, 0.2, 'inOut', 1.32, 0.2, 1.72, 0, 'inOut'),
      spin: tr(1.3, 0, 1.74, -TAU, 'inOut'),
      finger: tr(1.26, 0, 1.3, 1, 'linear', 1.72, 1, 1.76, 0, 'linear'),
    },
    cues: cu(0.02, 'handle', 0.6, 'blow', 0.64, 'puff', 0.74, 'puff', 0.86, 'puff', 1.0, 'puff', 1.42, 'whoosh', 1.76, 'catch', 1.96, 'cock'),
  },
  toss: {
    seconds: 1.9,
    tracks: {
      x: tr(0, 0, 0.16, -0.05, 'inOut', 1.5, -0.05, 1.9, 0, 'inOut'),
      y: tr(0, 0, 0.16, -0.05, 'inOut', 0.26, 0.04, 'snap', 0.5, 0, 'inOut', 1.2, 0, 1.28, -0.06, 'out', 1.6, 0, 'inOut'),
      pitch: tr(0, 0, 0.16, -0.22, 'inOut', 0.26, 0.38, 'snap', 0.5, 0.1, 'inOut', 1.2, 0.1, 1.3, -0.16, 'out', 1.62, 0, 'inOut'),
      lift: tr(0.24, 0, 0.72, 0.34, 'out', 1.2, 0, 'in'),
      spin: tr(0.3, 0, 1.14, -TAU * 2, 'inOut'),
      finger: tr(0.02, 0, 0.1, 1, 'linear', 1.3, 1, 1.36, 0, 'linear'),
    },
    cues: cu(0.22, 'whoosh', 0.56, 'whoosh', 0.88, 'whoosh', 1.2, 'catch', 1.46, 'cock'),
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
export function sampleTrack(keys: readonly Key[], t: number): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [tb, vb, e = 'inOut'] = keys[i];
    if (t < tb) {
      const [ta, va] = keys[i - 1];
      return va + (vb - va) * ease(e, (t - ta) / (tb - ta));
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
    for (const c of this.channels) out[c] = spec.tracks[c] ? sampleTrack(spec.tracks[c]!, t) : this.ready[c];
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
export class GunMotion extends MotionBase<GunChannel, GunCue, GunMoveId | 'recover'> {
  private kickT = -1;
  private heavy = false;
  constructor() {
    super(GUN_CHANNELS, GUN_MOVES, PERIOD, 0.12);
  }
  override get doing(): GunMoveId | null {
    const id = super.doing;
    return id && id !== 'recover' ? id : null;
  }
  override stow() {
    void (super.stow(), (this.kickT = -1));
  }
  trick(id: GunTrickId): boolean {
    return !this.wanted ? false : (this.start(id, GUN_MOVES[id], 0.12, { kick: 0 }), true);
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
    if (!this.wanted) return (this.wanted = true), this.start('draw', GUN_MOVES.draw, 0.12, { kick: 0 });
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
      const dur = this.heavy ? 0.42 : 0.22;
      const p = Math.min(1, this.kickT / dur);
      pose.kick = this.heavy ? 1.85 * (1 - p) ** 2 : 1 - p;
      if (this.heavy) pose.roll += 0.12 * (1 - p) ** 2 - 0.035 * Math.sin(p * Math.PI);
      if ((this.kickT += dt) >= dur) this.kickT = -1;
    }
    if (this.charging !== null) void ((pose.pitch += this.charging * 0.14), (pose.roll -= this.charging * 0.08), (pose.z += this.charging * 0.035));
    return cues;
  }
}
