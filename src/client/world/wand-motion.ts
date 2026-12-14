import { cu, type Key, MotionBase, type MoveSpec, tr } from './gun-motion';
export const WAND_SPELLS = [
  { id: 'lumos', emoji: '💡', label: 'Lumos' },
  { id: 'leviosa', emoji: '🪶', label: 'Swish and flick' },
  { id: 'sparkler', emoji: '🎇', label: 'Sparkler' },
  { id: 'ship', emoji: '🎉', label: 'Ship it' },
  { id: 'build', emoji: '🔨', label: 'Run the build' },
] as const;
export type WandSpellId = (typeof WAND_SPELLS)[number]['id'];
type WandMoveId = 'draw' | 'holster' | 'cast' | 'super' | WandSpellId;
export type WandCue = 'draw' | 'holster' | 'whoosh' | 'boot' | 'ready' | 'charge' | 'release' | 'superRelease' | 'lumos' | 'swish' | 'flick' | 'spark' | 'party' | 'confetti' | 'tick' | 'done';
const WAND_CHANNELS = ['out', 'x', 'y', 'z', 'pitch', 'yaw', 'roll', 'twirl', 'spin', 'glow', 'charge', 'trail'] as const;
type WandChannel = (typeof WAND_CHANNELS)[number];
export type WandPose = Record<WandChannel, number>;
const TAU = Math.PI * 2;
const RELEASE_AT = 0.11;
const SUPER_RELEASE_AT = 0.08;
const CONFETTI_AT = 0.5;
const BUILD_FROM = 0.45;
const BUILD_STEP = 0.13;
const BUILD_TICKS = Array.from({ length: 10 }, (_, i) => [BUILD_FROM + 0.02 + i * BUILD_STEP, 'tick'] as const);
const SPARKS = Array.from({ length: 16 }, (_, i) => [0.24 + i * 0.075, 'spark'] as const);
const circle = (from: number, to: number, turns: number, r: number, c: number, f: (a: number) => number): Key[] => {
  const n = Math.round((to - from) / 0.025);
  return Array.from({ length: n + 1 }, (_, i) => [from + ((to - from) * i) / n, c + r * f((i / n) * turns * TAU), 'linear'] as const);
};
const WAND_MOVES: Record<WandMoveId, MoveSpec<WandChannel, WandCue>> = {
  draw: {
    seconds: 0.72,
    tracks: {
      out: tr(0, 0, 0.32, 1, 'out'),
      y: tr(0, 0, 0.32, 0.03, 'out', 0.5, -0.008, 0.72, 0),
      pitch: tr(0, -0.6, 0.32, 0.22, 'out', 0.52, -0.05, 0.72, 0),
      roll: tr(0, 0.5, 0.36, -0.15, 0.72, 0),
      twirl: tr(0.04, -TAU, 0.42, 0, 'inOut'),
      spin: tr(0, 0, 0.25, 1, 0.72, 0),
      charge: tr(0.18, 0, 0.48, 1, 'linear', 0.6, 1, 0.72, 0),
      glow: tr(0.46, 0, 0.52, 1, 'snap', 0.72, 0),
      trail: tr(0.08, 0, 0.16, 0.6, 0.4, 0.6, 0.46, 0),
    },
    cues: cu(0, 'draw', 0.1, 'whoosh', 0.2, 'boot', 0.5, 'ready'),
  },
  holster: { seconds: 0.45, tracks: { out: tr(0, 1, 0.12, 1, 0.45, 0, 'in'), pitch: tr(0, 0, 0.1, 0.12, 0.45, -0.7), roll: tr(0, 0, 0.45, 0.4) }, cues: cu(0, 'holster') },
  cast: {
    seconds: 0.46,
    tracks: {
      pitch: tr(0, 0, 0.06, 0.14, 'out', RELEASE_AT, -0.74, 'snap', 0.19, -0.7, 0.46, 0, 'inOut'),
      z: tr(0, 0, 0.06, 0.012, RELEASE_AT, -0.07, 'snap', 0.19, -0.062, 0.46, 0, 'inOut'),
      y: tr(0, 0, 0.06, 0.008, RELEASE_AT, -0.05, 'snap', 0.19, -0.046, 0.46, 0, 'inOut'),
      x: tr(0, 0, RELEASE_AT, -0.015, 'snap', 0.19, -0.013, 0.46, 0, 'inOut'),
      spin: tr(0, 0, 0.06, 1, 'out', 0.46, 0),
      charge: tr(0, 0, 0.07, 1, 'linear', 0.18, 1, 0.46, 0),
      glow: tr(0, 0.2, RELEASE_AT, 1, 'snap', 0.46, 0),
      trail: tr(0.05, 0, 0.08, 1, 0.15, 1, 0.24, 0),
    },
    cues: cu(0, 'charge', RELEASE_AT, 'release'),
  },
  super: {
    seconds: 0.72,
    tracks: {
      pitch: tr(0, 0.42, SUPER_RELEASE_AT, -0.95, 'snap', 0.3, -0.88, 0.72, 0, 'inOut'),
      roll: tr(0, -0.3, SUPER_RELEASE_AT, 0.16, 'snap', 0.72, 0, 'inOut'),
      z: tr(0, 0.045, SUPER_RELEASE_AT, -0.12, 'snap', 0.3, -0.1, 0.72, 0, 'inOut'),
      y: tr(0, 0.025, SUPER_RELEASE_AT, -0.065, 'snap', 0.72, 0, 'inOut'),
      x: tr(0, 0.015, SUPER_RELEASE_AT, -0.025, 'snap', 0.72, 0, 'inOut'),
      spin: tr(0, 1, 0.38, 1, 0.72, 0),
      charge: tr(0, 1, 0.24, 1, 0.48, 0),
      glow: tr(0, 0.8, SUPER_RELEASE_AT, 1.8, 'snap', 0.34, 0.5, 0.72, 0),
      trail: tr(0, 0.4, SUPER_RELEASE_AT, 1, 0.34, 1, 0.6, 0),
    },
    cues: cu(SUPER_RELEASE_AT, 'superRelease'),
  },
  lumos: {
    seconds: 0.7,
    tracks: {
      pitch: tr(0, 0, 0.22, 0.22, 'out', 0.7, 0),
      y: tr(0, 0, 0.22, 0.04, 'out', 0.7, 0),
      roll: tr(0, 0, 0.18, -0.5, 0.3, 0.1, 0.7, 0),
      spin: tr(0, 0, 0.25, 1, 0.7, 0),
      charge: tr(0, 0, 0.25, 1, 'linear', 0.4, 1, 0.7, 0),
      glow: tr(0.2, 0, 0.27, 1, 'snap', 0.7, 0),
    },
    cues: cu(0, 'whoosh', 0.26, 'lumos'),
  },
  leviosa: {
    seconds: 1.1,
    tracks: {
      x: tr(0, 0, 0.2, -0.06, 0.4, -0.02, 0.6, 0.05, 0.72, 0.03, 0.8, -0.01, 'snap', 1.1, 0),
      y: tr(0, 0, 0.2, 0.03, 0.4, 0.07, 0.6, 0.04, 0.72, 0.06, 0.8, -0.02, 'snap', 1.1, 0),
      pitch: tr(0, 0, 0.4, 0.15, 0.72, 0.22, 0.8, -0.7, 'snap', 1.1, 0),
      yaw: tr(0, 0, 0.2, 0.25, 0.45, 0.05, 0.6, -0.25, 0.75, -0.05, 1.1, 0),
      roll: tr(0, 0, 0.3, -0.25, 0.6, 0.2, 1.1, 0),
      spin: tr(0, 0, 0.3, 0.6, 0.8, 1, 1.1, 0),
      trail: tr(0, 0, 0.06, 1, 0.82, 1, 0.95, 0),
      glow: tr(0.72, 0, 0.8, 1, 'snap', 1.1, 0),
      charge: tr(0, 0, 0.75, 1, 'linear', 0.85, 1, 1.1, 0),
    },
    cues: cu(0.02, 'swish', 0.78, 'flick'),
  },
  sparkler: {
    seconds: 1.6,
    tracks: {
      x: [[0, 0], ...circle(0.24, 1.36, 2, 0.03, -0.06, Math.cos), [1.6, 0]],
      y: [[0, 0], ...circle(0.24, 1.36, 2, 0.03, 0.035, Math.sin), [1.6, 0]],
      z: tr(0, 0, 0.24, 0.03, 'out', 1.36, 0.03, 1.6, 0),
      pitch: tr(0, 0, 0.24, 0.2, 'out', 1.36, 0.2, 1.6, 0),
      yaw: tr(0, 0, 0.24, 0.15, 'out', 1.36, 0.15, 1.6, 0),
      spin: tr(0, 0, 0.2, 1, 1.36, 1, 1.6, 0),
      glow: tr(0.16, 0, 0.24, 1, 'snap', 1.36, 1, 1.6, 0),
      charge: tr(0, 0, 0.22, 1, 'out', 1.4, 0, 'linear'),
      trail: tr(0.2, 0, 0.26, 0.8, 1.36, 0.8, 1.45, 0),
    },
    cues: [[0, 'whoosh'], [0.24, 'party'], ...SPARKS],
  },
  ship: {
    seconds: 1.15,
    tracks: {
      pitch: tr(0, 0, 0.4, 0.35, 'out', CONFETTI_AT, -0.45, 'snap', 0.65, -0.4, 1.15, 0),
      z: tr(0, 0, 0.4, 0.035, 'out', CONFETTI_AT, -0.05, 'snap', 0.65, -0.045, 1.15, 0),
      y: tr(0, 0, 0.4, 0.025, 'out', CONFETTI_AT, -0.02, 'snap', 0.65, -0.018, 1.15, 0),
      roll: tr(0, 0, 0.4, -0.2, CONFETTI_AT, 0.05, 'snap', 1.15, 0),
      spin: tr(0, 0, 0.4, 1, 1.15, 0),
      charge: tr(0.05, 0, 0.4, 1, 'linear', 0.6, 1, 1.0, 0),
      glow: tr(0, 0, 0.4, 0.2, CONFETTI_AT, 1, 'snap', 1.15, 0),
      trail: tr(0.42, 0, 0.46, 1, 0.56, 1, 0.66, 0),
    },
    cues: cu(0.02, 'charge', CONFETTI_AT, 'confetti'),
  },
  build: {
    seconds: 2.4,
    tracks: {
      x: tr(0, 0, 0.4, -0.07, 2.0, -0.07, 2.4, 0),
      y: tr(0, 0, 0.4, 0.02, 2.0, 0.02, 2.4, 0),
      z: tr(0, 0, 0.4, 0.05, 2.0, 0.05, 2.4, 0),
      yaw: tr(0, 0, 0.4, 0.45, 1.2, 0.6, 2.0, 0.4, 2.4, 0),
      pitch: tr(0, 0, 0.4, -0.55, 2.0, -0.6, 2.4, 0),
      roll: tr(0, 0, 0.4, -0.5, 1.2, 0.3, 2.0, -0.2, 2.4, 0),
      charge: tr(BUILD_FROM, 0, BUILD_FROM + BUILD_STEP * 10, 1, 'linear', 2.05, 1, 2.2, 0),
      glow: tr(1.75, 0, 1.8, 1, 'snap', 2.2, 0),
      spin: tr(0, 0, 0.5, 0.3, 1.75, 0.3, 1.85, 1, 2.4, 0),
    },
    cues: [[0, 'whoosh'], ...BUILD_TICKS, [1.78, 'done'], [2.05, 'whoosh']],
  },
};
const CAST_BLEND = 0.05;
const CAST_RECOVER: MoveSpec<WandChannel, WandCue> = { seconds: CAST_BLEND, tracks: {}, cues: [] };
export class WandMotion extends MotionBase<WandChannel, WandCue, WandMoveId> {
  constructor() {
    super(WAND_CHANNELS, WAND_MOVES, { twirl: TAU }, 0.1);
  }
  spell(id: WandSpellId): boolean {
    return !this.wanted ? false : (this.start(id, WAND_MOVES[id]), true);
  }
  cast(superShot = false): boolean {
    if (!this.wanted) return false;
    const id = superShot ? 'super' : 'cast';
    return this.start(id, WAND_MOVES[id], CAST_BLEND), true;
  }
  charge(amount: number) {
    if (!this.wanted) return;
    if (this.charging === null) this.start('cast', CAST_RECOVER, CAST_BLEND);
    this.charging = Math.max(0, Math.min(1, amount));
  }
  cancelCharge() {
    if (this.charging === null) return;
    this.charging = null;
    if (this.wanted) this.start('cast', CAST_RECOVER, CAST_BLEND);
  }
  update(dt: number): WandCue[] {
    const { cues, pose } = this.step(dt);
    if (pose && this.charging !== null) {
      const p = this.charging;
      void ((pose.pitch += 0.42 * p), (pose.roll -= 0.3 * p), (pose.z += 0.045 * p), (pose.y += 0.025 * p), (pose.x += 0.015 * p), (pose.charge = pose.spin = p), (pose.glow = 0.8 * p * p), (pose.trail = 0.4 * p));
    }
    return cues;
  }
}
