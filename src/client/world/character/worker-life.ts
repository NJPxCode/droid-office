import { type Key, sampleTrack, tr } from '../gun-motion';
import type { Act, Stance } from './stances';

type Tracks = Partial<Record<keyof Stance, readonly Key[]>>;
type WorkerFidget = { acts: readonly Act[]; seconds: number; seated?: boolean; pose?: Partial<Stance>; add?: Tracks };

const sway = (from: number, to: number, turns: number, amount: number): Key[] => {
  const steps = turns * 8;
  return Array.from({ length: steps + 1 }, (_, i) => [from + ((to - from) * i) / steps, amount * Math.sin((i / steps) * turns * Math.PI * 2), 'linear'] as const);
};
const taps = (from: number, step: number, count: number, amount: number): Key[] => [
  [from, 0],
  ...Array.from({ length: count }, (_, i): Key[] => [
    [from + step * (i + 0.4), amount],
    [from + step * (i + 1), 0],
  ]).flat(),
];

export const WORKER_FIDGETS = {
  stretch: {
    acts: ['rest'],
    seconds: 3,
    pose: { armLx: -2.75, armRx: -2.75, armLz: -0.34, armRz: 0.34, forearmLx: -0.3, forearmRx: -0.3, forearmLz: 0, forearmRz: 0, lean: -0.13, headX: -0.2, lid: 0.14, mouthW: 1.05, mouthH: 1.5 },
    add: { roll: sway(0.6, 2.5, 1, 0.05), armLz: sway(0.8, 2.3, 5, 0.02), armRz: sway(0.8, 2.3, 5, 0.02) },
  },
  yawn: { acts: ['rest'], seconds: 2.5, pose: { armRx: -1.7, armRz: -0.2, forearmRx: -1.75, forearmRz: -0.3, reach: 0.2, headX: -0.16, lid: 0.1, browLift: 0.01, mouthW: 1.05, mouthH: 2.1 } },
  scratch: {
    acts: ['rest', 'type', 'edit'],
    seconds: 2.3,
    pose: { armRx: -2.7, armRz: 0.5, forearmRx: -1.35, forearmRz: -0.95, headZ: -0.13, headX: 0.04, lookX: 0.008, look: 0.01, browLift: 0.005 },
    add: { forearmRx: sway(0.5, 1.8, 4, 0.13) },
  },
  neck: { acts: ['rest'], seconds: 2.4, pose: { lid: 0.45 }, add: { headZ: tr(0, 0, 0.6, 0.3, 1, 0.32, 1.7, -0.3, 2, -0.31, 2.4, 0), headX: tr(0, 0, 1, 0.02, 1.35, 0.16, 1.8, 0.02, 2.4, 0) } },
  lookAround: {
    acts: ['rest', 'waiting'],
    seconds: 3.4,
    add: { headY: tr(0, 0, 0.5, 0.5, 1.4, 0.46, 2, -0.5, 2.8, -0.46, 3.4, 0), lookX: tr(0, 0, 0.25, 0.011, 1.4, 0.004, 1.65, -0.011, 2.8, -0.004, 3.4, 0), browLift: tr(0, 0, 0.5, 0.005, 2.8, 0.005, 3.4, 0) },
  },
  drum: { acts: ['rest'], seconds: 2, seated: true, add: { forearmLx: taps(0.25, 0.3, 5, -0.13), forearmRx: taps(0.4, 0.3, 5, -0.13), headZ: sway(0.2, 1.9, 2, 0.05) } },
  footTap: { acts: ['rest'], seconds: 2.5, add: { tap: taps(0.2, 0.36, 6, 1), headX: taps(0.2, 0.36, 6, 0.05) } },
  legSwing: { acts: ['rest'], seconds: 3, seated: true, add: { kick: taps(0.2, 0.85, 3, 0.55), roll: sway(0.2, 2.8, 3, 0.014) } },
  knuckles: {
    acts: ['type', 'edit'],
    seconds: 2,
    seated: true,
    pose: { armLx: -1.42, armRx: -1.42, armLz: 0.16, armRz: -0.16, forearmLx: -0.24, forearmRx: -0.24, forearmLz: 0.5, forearmRz: -0.5, reach: 0.9, lean: 0.02, headX: 0.02, lid: 0.7, mouthW: 1.1, mouthH: 0.9 },
    add: { armLx: taps(0.6, 0.45, 2, -0.12), armRx: taps(0.6, 0.45, 2, -0.12) },
  },
  leanIn: {
    acts: ['type', 'edit', 'read', 'web'],
    seconds: 2.6,
    add: { lean: tr(0, 0, 0.6, 0.09, 1.9, 0.09, 2.6, 0), headX: tr(0, 0, 0.6, -0.05, 1.9, -0.05, 2.6, 0), lid: tr(0, 0, 0.6, -0.28, 1.9, -0.28, 2.6, 0), browTilt: tr(0, 0, 0.6, 0.1, 1.9, 0.1, 2.6, 0) },
  },
  nod: { acts: ['type', 'edit', 'read', 'test', 'web'], seconds: 1.3, add: { headX: taps(0.15, 0.4, 2, 0.13), browLift: tr(0, 0, 0.3, 0.005, 1, 0.005, 1.3, 0) } },
  sigh: { acts: ['waiting'], seconds: 2.2, pose: { lid: 0.4 }, add: { lift: tr(0, 0, 0.6, 0.018, 1.3, -0.012, 2.2, 0), headX: tr(0, 0, 0.6, -0.12, 1.3, 0.14, 2.2, 0), mouthH: tr(0.5, 0, 0.9, 0.9, 1.6, 0) } },
} as const satisfies Record<string, WorkerFidget>;
export type WorkerFidgetId = keyof typeof WORKER_FIDGETS;
const IDS = Object.keys(WORKER_FIDGETS) as WorkerFidgetId[];
const specOf = (id: WorkerFidgetId): WorkerFidget => WORKER_FIDGETS[id];

/** Where the owner's eyes are, seen from the worker: 0 is straight ahead, positive to its left and down. */
export type Onlooker = { yaw: number; pitch: number };
export type WorkerLifeInput = { act: Act; seated: boolean; asleep: boolean; still: boolean; fidgets: boolean; onlooker: Onlooker | null };

const GLANCE = 1.5;
const NECK = 0.95;
const BEHIND = 1.9;
const MAX_STEP = 1 / 20;
const approach = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-dt * rate));
const smooth = (x: number) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};
function attention(act: Act, noticed: number): number {
  if (act === 'rest' || act === 'waiting') return 1;
  if (act === 'type' || act === 'edit' || act === 'read' || act === 'web' || act === 'test') return noticed < GLANCE ? 1 : 0;
  return 0;
}

export class WorkerLife {
  private playing: { id: WorkerFidgetId; t: number; weight: number; ending: boolean } | null = null;
  private wait: number;
  private last: WorkerFidgetId | null = null;
  private noticed = 0;
  private watch = 0;
  private headYaw = 0;
  private headPitch = 0;
  private eyes = 0;
  constructor(private readonly random: () => number = Math.random) {
    this.wait = 3 + random() * 14;
  }
  get fidgeting(): WorkerFidgetId | null {
    return this.playing?.id ?? null;
  }
  fidget(id: WorkerFidgetId) {
    this.playing = { id, t: 0, weight: 1, ending: false };
    this.last = id;
  }
  stop() {
    this.playing = null;
    this.watch = this.eyes = this.headYaw = this.headPitch = 0;
  }
  apply(s: Stance, dt: number, input: WorkerLifeInput) {
    if (input.still || input.asleep) return this.stop();
    this.schedule(dt, input);
    const settled = this.fidgetStep(s, dt);
    this.look(s, dt, input, settled);
  }
  private schedule(dt: number, { act, seated, fidgets }: WorkerLifeInput) {
    const p = this.playing;
    if (p) {
      if (!specOf(p.id).acts.includes(act)) p.ending = true;
      return;
    }
    if (!fidgets || (this.wait -= dt) > 0) return;
    this.wait = 9 + this.random() * 17;
    const ready = IDS.filter((id) => id !== this.last && specOf(id).acts.includes(act) && (seated || !specOf(id).seated));
    if (ready.length) this.fidget(ready[Math.floor(this.random() * ready.length)]);
  }
  private fidgetStep(s: Stance, dt: number): number {
    const p = this.playing;
    if (!p) return 1;
    const spec = specOf(p.id);
    p.t += Math.min(dt, MAX_STEP);
    if (p.ending) p.weight = Math.max(0, p.weight - dt * 5);
    if (p.t >= spec.seconds || p.weight <= 0) {
      this.playing = null;
      return 1;
    }
    const hold = smooth(p.t / 0.45) * smooth((spec.seconds - p.t) / 0.55) * p.weight;
    for (const [key, to] of Object.entries(spec.pose ?? {}) as [keyof Stance, number][]) s[key] += (to - s[key]) * hold;
    for (const [key, keys] of Object.entries(spec.add ?? {}) as [keyof Stance, readonly Key[]][]) s[key] += sampleTrack(keys, p.t, true) * p.weight;
    return 1 - hold * 0.75;
  }
  private look(s: Stance, dt: number, { act, onlooker }: WorkerLifeInput, settled: number) {
    const seen = onlooker && Math.abs(onlooker.yaw) < BEHIND ? onlooker : null;
    this.noticed = seen ? this.noticed + dt : 0;
    const want = seen ? attention(act, this.noticed) : 0;
    this.watch = approach(this.watch, want, want ? 5 : 3, dt);
    // Eyes arrive before the head does, which is what makes a glance read as noticing.
    this.eyes = approach(this.eyes, want, 16, dt);
    if (this.watch < 0.002 && !want) {
      this.watch = this.eyes = 0;
      return;
    }
    let gaze = this.headYaw;
    if (seen) {
      const turn = Math.max(-NECK, Math.min(NECK, seen.yaw));
      gaze = turn;
      const tilt = Math.max(-0.42, Math.min(0.3, seen.pitch));
      this.headYaw = this.watch < 0.02 ? turn : approach(this.headYaw, turn, 7, dt);
      this.headPitch = this.watch < 0.02 ? tilt : approach(this.headPitch, tilt, 7, dt);
    }
    const k = this.watch * settled;
    s.headY += (this.headYaw - s.headY) * k;
    s.headX += (this.headPitch - s.headX) * k * 0.85;
    const ahead = this.eyes * settled;
    const lead = Math.tanh((gaze - s.headY) * 3) * 0.011;
    s.lookX += (lead - s.lookX) * ahead;
    s.look += (0.004 - s.look) * ahead;
    s.browLift += 0.004 * ahead;
  }
}
