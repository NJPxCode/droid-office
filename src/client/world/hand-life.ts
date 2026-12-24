import { blend, type HandShape, newShape, SHAPES, type WritableShape } from './glove';
import { type Key, sampleTrack, tr } from './gun-motion';
import { Spring } from './spring';

const CHANNELS = ['x', 'y', 'z', 'pitch', 'yaw', 'tilt', 'bend', 'swing', 'c0', 'c1', 'c2', 'c3', 'thumb', 'spread', 'roll', 'twirl', 'elbow'] as const;
type Channel = (typeof CHANNELS)[number];
/**
 * What the hands add on top of their pose. `x`, `yaw` and `tilt` are mirrored: positive always turns
 * toward the other hand. `bend` and `swing` turn the wrist, `c0`-`c3` curl index to little finger and
 * `elbow` drops the sleeve below the frame.
 */
export type HandOffset = Record<Channel, number>;
export type HandCue = 'crack' | 'cloth' | 'tap';
export type HandContext = 'free' | 'carry' | 'wand' | 'gun' | 'none';
type Tracks = Partial<Record<Channel, readonly Key[]>>;
type ShapeKey = readonly [at: number, shape: HandShape | null];
type HandPart = { tracks: Tracks; shapes?: readonly ShapeKey[] };
type Fidget = { context: HandContext; seconds: number; after: number; lead: HandPart; other?: HandPart; cues?: readonly (readonly [number, HandCue])[] };

const FINGERS = ['c0', 'c1', 'c2', 'c3'] as const;
const beats = (from: number, step: number, rest: number, peak: number, count: number): Key[] => {
  const keys: Key[] = [[from, rest]];
  for (let i = 0; i < count; i++) keys.push([from + step * (i + 0.4), peak], [from + step * (i + 1), rest]);
  return keys;
};
const ripple = (from: number, step: number, width: number, amount: number, count = 1, period = 0, order: readonly number[] = [3, 2, 1, 0]): Tracks =>
  Object.fromEntries(
    order.map((finger, i) => [
      FINGERS[finger],
      Array.from({ length: count }, (_, n) => {
        const at = from + n * period + i * step;
        return tr(at, 0, at + width * 0.4, amount, at + width, 0);
      }).flat(),
    ]),
  );
const orbit = (from: number, to: number, turns: number, radius: number, phase: number): Key[] => {
  const steps = Math.round(turns * 12);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const p = i / steps;
    const eased = Math.min(1, p * 4, (1 - p) * 4);
    return [from + (to - from) * p, radius * eased * Math.sin(p * turns * Math.PI * 2 + phase), 'linear'] as const;
  });
};

const FIDGETS = {
  ripple: { context: 'free', seconds: 1.7, after: 0, lead: { tracks: { ...ripple(0.1, 0.11, 0.62, 0.72, 2, 0.6), y: tr(0, 0, 0.4, 0.014, 1.3, 0.014, 1.7, 0), bend: tr(0, 0, 0.4, 0.12, 1.3, 0.12, 1.7, 0) } } },
  flex: {
    context: 'free',
    seconds: 2.3,
    after: 0,
    lead: {
      shapes: [
        [0, null],
        [0.5, SHAPES.fist],
        [0.95, SHAPES.fist],
        [1.3, SHAPES.open],
        [1.75, SHAPES.open],
        [2.3, null],
      ],
      tracks: { y: tr(0, 0, 0.5, 0.03, 1.75, 0.035, 2.3, 0), pitch: tr(0, 0, 0.5, 0.1, 1.75, 0.16, 2.3, 0), bend: tr(0, 0, 0.5, -0.12, 0.95, -0.12, 1.35, 0.2, 1.75, 0.2, 2.3, 0) },
    },
    cues: [[0.4, 'cloth']],
  },
  thumbRub: {
    context: 'free',
    seconds: 2.1,
    after: 0,
    lead: {
      shapes: [
        [0, null],
        [0.4, SHAPES.pinch],
        [1.65, SHAPES.pinch],
        [2.1, null],
      ],
      tracks: { y: tr(0, 0, 0.4, 0.018, 1.65, 0.018, 2.1, 0), thumb: beats(0.45, 0.38, 0, 0.42, 3), c0: beats(0.45, 0.38, 0, -0.14, 3), c1: beats(0.52, 0.38, 0, -0.1, 3) },
    },
  },
  wristRoll: {
    context: 'free',
    seconds: 2.9,
    after: 6,
    lead: {
      shapes: [
        [0, null],
        [0.45, SHAPES.cup],
        [2.4, SHAPES.cup],
        [2.9, null],
      ],
      tracks: { x: tr(0, 0, 0.5, 0.05, 2.4, 0.05, 2.9, 0), y: tr(0, 0, 0.5, 0.055, 2.4, 0.055, 2.9, 0), bend: orbit(0.35, 2.55, 2, 0.34, 0), swing: orbit(0.35, 2.55, 2, 0.3, Math.PI / 2), roll: orbit(0.35, 2.55, 2, 0.12, Math.PI) },
    },
  },
  inspect: {
    context: 'free',
    seconds: 3.6,
    after: 8,
    lead: {
      shapes: [
        [0, null],
        [0.7, SHAPES.cup],
        [1.2, SHAPES.open],
        [2.2, SHAPES.open],
        [2.75, SHAPES.cup],
        [3.6, null],
      ],
      tracks: {
        x: tr(0, 0, 0.7, 0.09, 2.8, 0.09, 3.6, 0),
        y: tr(0, 0, 0.7, 0.085, 2.8, 0.085, 3.6, 0),
        pitch: tr(0, 0, 0.7, 0.5, 2.8, 0.5, 3.6, 0),
        yaw: tr(0, 0, 0.7, 0.2, 2.8, 0.2, 3.6, 0),
        roll: tr(0, 0, 0.8, 2.05, 1.9, 2.05, 2.7, 0.2, 'inOut', 3.6, 0),
        ...ripple(1.2, 0.09, 0.5, 0.5),
      },
    },
  },
  shake: {
    context: 'free',
    seconds: 1.8,
    after: 8,
    lead: {
      tracks: {
        y: tr(0, 0, 0.3, 0.05, 1.3, 0.04, 1.8, 0),
        pitch: tr(0, 0, 0.3, 0.1, 1.3, 0.1, 1.8, 0),
        roll: orbit(0.25, 1.5, 6, 0.24, 0),
        bend: orbit(0.25, 1.5, 6, 0.2, 1),
        c0: orbit(0.25, 1.5, 6, 0.18, 2),
        c1: orbit(0.25, 1.5, 6, 0.22, 2.4),
        c2: orbit(0.25, 1.5, 6, 0.26, 2.8),
        c3: orbit(0.25, 1.5, 6, 0.3, 3.2),
      },
    },
    other: {
      tracks: {
        y: tr(0.05, 0, 0.35, 0.05, 1.3, 0.04, 1.8, 0),
        pitch: tr(0, 0, 0.3, 0.1, 1.3, 0.1, 1.8, 0),
        roll: orbit(0.3, 1.55, 6, 0.24, 1),
        bend: orbit(0.3, 1.55, 6, 0.2, 2),
        c0: orbit(0.3, 1.55, 6, 0.18, 3),
        c1: orbit(0.3, 1.55, 6, 0.22, 3.4),
        c2: orbit(0.3, 1.55, 6, 0.26, 3.8),
        c3: orbit(0.3, 1.55, 6, 0.3, 4.2),
      },
    },
    cues: [[0.4, 'cloth']],
  },
  knuckles: {
    context: 'free',
    seconds: 3.5,
    after: 14,
    lead: {
      shapes: [
        [0, null],
        [0.6, SHAPES.fist],
        [2.75, SHAPES.fist],
        [3.4, null],
      ],
      tracks: {
        x: tr(0, 0, 0.75, 0.187, 1.0, 0.202, 'out', 1.25, 0.189, 1.55, 0.204, 'out', 1.8, 0.189, 2.1, 0.207, 'out', 2.7, 0.187, 3.5, 0),
        y: tr(0, 0, 0.75, 0.066, 2.7, 0.066, 3.5, 0),
        z: tr(0, 0, 0.75, 0.02, 2.7, 0.02, 3.5, 0),
        elbow: tr(0, 0, 0.75, 0.7, 2.7, 0.7, 3.5, 0),
        pitch: tr(0, 0, 0.75, 0.1, 2.7, 0.1, 3.5, 0),
        yaw: tr(0, 0, 0.75, 0.66, 2.7, 0.66, 3.5, 0),
        roll: tr(0, 0, 0.75, 0.55, 1.0, 0.62, 1.25, 0.5, 1.55, 0.64, 1.8, 0.5, 2.1, 0.68, 2.7, 0.5, 3.5, 0),
        bend: tr(0.75, 0, 1.0, -0.12, 'out', 1.25, 0, 1.55, -0.14, 'out', 1.8, 0, 2.1, -0.18, 'out', 2.7, 0),
      },
    },
    other: {
      shapes: [
        [0, null],
        [0.55, SHAPES.flat],
        [0.8, SHAPES.cup],
        [2.7, SHAPES.cup],
        [3.4, null],
      ],
      tracks: {
        x: tr(0, 0, 0.75, 0.165, 1.0, 0.177, 'out', 1.25, 0.167, 1.55, 0.179, 'out', 1.8, 0.167, 2.1, 0.182, 'out', 2.7, 0.165, 3.5, 0),
        y: tr(0, 0, 0.75, 0.066, 2.7, 0.066, 3.5, 0),
        z: tr(0, 0, 0.75, -0.03, 2.7, -0.03, 3.5, 0),
        elbow: tr(0, 0, 0.75, 0.7, 2.7, 0.7, 3.5, 0),
        pitch: tr(0, 0, 0.75, 0.1, 2.7, 0.1, 3.5, 0),
        yaw: tr(0, 0, 0.75, 0.36, 2.7, 0.36, 3.5, 0),
        roll: tr(0, 0, 0.75, 0.95, 2.7, 0.95, 3.5, 0),
        c0: tr(0.75, 0, 1.0, 0.28, 'out', 1.25, 0.1, 1.55, 0.32, 'out', 1.8, 0.1, 2.1, 0.38, 'out', 2.7, 0),
        c1: tr(0.75, 0, 1.0, 0.34, 'out', 1.25, 0.1, 1.55, 0.38, 'out', 1.8, 0.1, 2.1, 0.46, 'out', 2.7, 0),
        c2: tr(0.75, 0, 1.0, 0.36, 'out', 1.25, 0.1, 1.55, 0.42, 'out', 1.8, 0.1, 2.1, 0.5, 'out', 2.7, 0),
        c3: tr(0.75, 0, 1.0, 0.32, 'out', 1.25, 0.1, 1.55, 0.38, 'out', 1.8, 0.1, 2.1, 0.46, 'out', 2.7, 0),
      },
    },
    cues: [
      [0.7, 'cloth'],
      [0.96, 'crack'],
      [1.5, 'crack'],
      [2.05, 'crack'],
      [2.12, 'crack'],
    ],
  },
  stretch: {
    context: 'free',
    seconds: 3.3,
    after: 14,
    lead: {
      shapes: [
        [0, null],
        [0.7, SHAPES.fist],
        [1.25, SHAPES.open],
        [2.4, SHAPES.open],
        [3.3, null],
      ],
      tracks: {
        y: tr(0, 0, 0.7, 0.03, 1.3, 0.1, 2.4, 0.105, 3.3, 0),
        z: tr(0, 0, 0.7, 0.05, 1.3, -0.11, 2.4, -0.125, 3.3, 0),
        x: tr(0, 0, 1.3, 0.07, 2.4, 0.075, 3.3, 0),
        pitch: tr(0, 0, 1.3, 0.18, 2.4, 0.2, 3.3, 0),
        bend: tr(0.7, 0, 1.4, 0.3, 2.4, 0.34, 3, 0),
        spread: tr(0.8, 0, 1.4, 0.22, 2.4, 0.3, 3, 0),
      },
    },
    other: {
      shapes: [
        [0, null],
        [0.7, SHAPES.fist],
        [1.3, SHAPES.open],
        [2.45, SHAPES.open],
        [3.3, null],
      ],
      tracks: {
        y: tr(0, 0, 0.75, 0.03, 1.35, 0.095, 2.4, 0.1, 3.3, 0),
        z: tr(0, 0, 0.75, 0.05, 1.35, -0.1, 2.4, -0.115, 3.3, 0),
        x: tr(0, 0, 1.35, 0.07, 2.4, 0.075, 3.3, 0),
        pitch: tr(0, 0, 1.35, 0.18, 2.4, 0.2, 3.3, 0),
        bend: tr(0.75, 0, 1.45, 0.3, 2.4, 0.34, 3, 0),
        spread: tr(0.85, 0, 1.45, 0.22, 2.4, 0.3, 3, 0),
      },
    },
    cues: [[0.6, 'cloth']],
  },
  tug: {
    context: 'free',
    seconds: 2.9,
    after: 14,
    lead: {
      shapes: [
        [0, null],
        [0.6, SHAPES.cup],
        [1.0, SHAPES.open],
        [1.9, SHAPES.open],
        [2.2, SHAPES.fist],
        [2.9, null],
      ],
      tracks: {
        x: tr(0, 0, 0.7, 0.13, 2.2, 0.13, 2.9, 0),
        y: tr(0, 0, 0.7, 0.085, 2.2, 0.085, 2.9, 0),
        z: tr(0, 0, 0.7, -0.07, 1.0, -0.085, 'out', 1.2, -0.07, 1.5, -0.088, 'out', 2.2, -0.07, 2.9, 0),
        pitch: tr(0, 0, 0.7, 0.2, 2.2, 0.2, 2.9, 0),
        yaw: tr(0, 0, 0.7, 0.3, 2.2, 0.3, 2.9, 0),
      },
    },
    other: {
      shapes: [
        [0, null],
        [0.55, SHAPES.cup],
        [0.8, SHAPES.pinch],
        [1.75, SHAPES.pinch],
        [2.1, SHAPES.cup],
        [2.7, null],
      ],
      tracks: {
        x: tr(0, 0, 0.7, 0.29, 1.75, 0.29, 2.7, 0),
        y: tr(0, 0, 0.45, 0.05, 0.75, 0.085, 1.75, 0.085, 2.7, 0),
        z: tr(0, 0, 0.7, -0.013, 1.0, 0.012, 'out', 1.2, -0.008, 1.5, 0.017, 'out', 1.75, 0.007, 2.7, 0),
        elbow: tr(0, 0, 0.7, 0.6, 1.75, 0.6, 2.7, 0),
        pitch: tr(0, 0, 0.7, 0.1, 1.75, 0.1, 2.7, 0),
        yaw: tr(0, 0, 0.7, 0.62, 1.75, 0.62, 2.7, 0),
        roll: tr(0, 0, 0.7, 0.6, 1.75, 0.6, 2.7, 0),
      },
    },
    cues: [
      [0.92, 'cloth'],
      [1.42, 'cloth'],
    ],
  },
  cardTap: { context: 'carry', seconds: 1.5, after: 0, lead: { tracks: { thumb: beats(0.2, 0.34, 0, -0.5, 3), c0: tr(0, 0, 0.2, 0.05, 1.2, 0.05, 1.5, 0) } }, cues: [0.54, 0.88, 1.22].map((at) => [at, 'tap'] as const) },
  cardRegrip: { context: 'carry', seconds: 1.4, after: 0, lead: { tracks: { ...ripple(0.1, 0.1, 0.5, -0.36) } }, other: { tracks: { ...ripple(0.35, 0.1, 0.5, -0.36) } } },
  wandRegrip: { context: 'wand', seconds: 1.5, after: 0, lead: { tracks: { ...ripple(0.1, 0.12, 0.6, -0.42), tilt: tr(0, 0, 0.5, 0.05, 1.0, -0.02, 1.5, 0), pitch: tr(0, 0, 0.6, 0.05, 1.5, 0) } } },
  wandCircle: { context: 'wand', seconds: 2.2, after: 5, lead: { tracks: { pitch: orbit(0, 2.2, 2, 0.13, 0), yaw: orbit(0, 2.2, 2, 0.13, Math.PI / 2), ...ripple(0.4, 0.14, 0.7, -0.2) } } },
  wandTwirl: {
    context: 'wand',
    seconds: 1.5,
    after: 10,
    lead: { tracks: { twirl: tr(0.25, 0, 1.15, Math.PI * 2, 'inOut'), pitch: tr(0, 0, 0.25, 0.1, 0.8, -0.05, 1.5, 0), ...ripple(0.2, 0.09, 0.75, -0.5, 1, 0, [0, 1, 2, 3]) } },
    cues: [[1.1, 'tap']],
  },
  gunRegrip: { context: 'gun', seconds: 1.4, after: 0, lead: { tracks: { ...ripple(0.1, 0.13, 0.55, -0.4, 1, 0, [3, 2, 1]), tilt: tr(0, 0, 0.5, 0.05, 1.4, 0) } }, cues: [[0.9, 'cloth']] },
  gunHeft: {
    context: 'gun',
    seconds: 2,
    after: 6,
    lead: { tracks: { pitch: tr(0, 0, 0.45, 0.13, 0.85, -0.04, 1.2, 0.05, 2, 0), y: tr(0, 0, 0.45, 0.012, 0.85, -0.008, 1.2, 0.004, 2, 0), tilt: tr(0, 0, 0.7, -0.16, 1.4, -0.12, 2, 0), ...ripple(0.9, 0.1, 0.5, -0.22, 1, 0, [3, 2, 1]) } },
  },
} as const satisfies Record<string, Fidget>;
export type HandFidgetId = keyof typeof FIDGETS;
export const HAND_FIDGETS = Object.keys(FIDGETS) as HandFidgetId[];
export const handFidget = (id: HandFidgetId): Fidget => FIDGETS[id];

export type HandLifeInput = {
  context: HandContext;
  /** Something the owner asked for is moving the hands, so a fidget has to give way. */
  disturbed: boolean;
  /** Reduced motion: the hands keep only their pose. */
  still: boolean;
  /** New fidgets may start; false behind an open window. */
  fidgets: boolean;
  /** Nothing else is moving, so each fidget costs a burst of full-rate frames. */
  resting: boolean;
  walking: boolean;
  running: boolean;
  airborne: boolean;
  stride: number;
  /** Look velocity, in the units the hands already sway by. */
  swayX: number;
  swayY: number;
};

const zero = (): HandOffset => Object.fromEntries(CHANNELS.map((c) => [c, 0])) as HandOffset;
const approach = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-dt * rate));

type Twitch = { finger: number; t: number; seconds: number; amount: number; wait: number };
type Side = { offset: HandOffset; shape: WritableShape; part: WritableShape; twitch: Twitch; seed: number };
const drift = (t: number, seed: number) => 0.5 * Math.sin(t * 0.53 + seed) + 0.3 * Math.sin(t * 0.91 + seed * 2.3) + 0.2 * Math.sin(t * 1.63 + seed * 4.1);
const MAX_FIDGET_STEP = 1 / 20;
const LANDING = 0.75;

export class HandLife {
  readonly right: Side;
  readonly left: Side;
  private playing: { id: HandFidgetId; spec: Fidget; lead: 1 | -1; t: number; cue: number; weight: number; ending: boolean } | null = null;
  private wait: number;
  private calm = 0;
  private context: HandContext = 'none';
  private deck: HandFidgetId[] = [];
  private lastFidget: HandFidgetId | null = null;
  private lagX = new Spring(150, 15);
  private lagY = new Spring(150, 15);
  private landing = new Spring(170, 15);
  private airTime = 0;
  private walk = 0;
  private run = 0;
  private air = 0;

  constructor(private readonly random: () => number = Math.random) {
    this.right = this.side(1.3);
    this.left = this.side(4.7);
    this.wait = this.between(5, 9);
  }
  private between(a: number, b: number) {
    return a + this.random() * (b - a);
  }
  private side(seed: number): Side {
    return { offset: zero(), shape: newShape(), part: newShape(), twitch: { finger: 0, t: 1, seconds: 1, amount: 0, wait: this.between(1, 4) }, seed };
  }
  get fidgeting(): HandFidgetId | null {
    return this.playing?.id ?? null;
  }
  fidget(id: HandFidgetId, lead: 1 | -1 = 1): boolean {
    if (handFidget(id).context !== this.context) return false;
    this.playing = { id, spec: handFidget(id), lead, t: 0, cue: 0, weight: 1, ending: false };
    this.lastFidget = id;
    return true;
  }
  /** Mixes the running fidget's finger pose into the one the hand would otherwise hold. */
  shape(side: 1 | -1, base: HandShape): HandShape {
    const p = this.playing;
    const keys = p && (side === p.lead ? p.spec.lead : p.spec.other)?.shapes;
    if (!p || !keys) return base;
    let i = 1;
    while (i < keys.length - 1 && p.t >= keys[i][0]) i++;
    const [ta, a] = keys[i - 1];
    const [tb, b] = keys[i];
    const u = Math.min(1, Math.max(0, (p.t - ta) / (tb - ta)));
    const hand = side === 1 ? this.right : this.left;
    blend(a ?? base, b ?? base, u * u * (3 - 2 * u), hand.part);
    return blend(base, hand.part, p.weight, hand.shape);
  }
  update(dt: number, t: number, s: HandLifeInput): HandCue[] {
    const cues: HandCue[] = [];
    if (s.still) {
      this.playing = null;
      this.airTime = this.walk = this.run = this.air = 0;
      for (const spring of [this.lagX, this.lagY, this.landing]) spring.reset();
      for (const hand of [this.right, this.left]) for (const c of CHANNELS) hand.offset[c] = 0;
      return cues;
    }
    if (s.context !== this.context) {
      this.context = s.context;
      this.deck = [];
      this.calm = 0;
      this.wait = this.between(4, 8);
      if (this.playing) this.playing.ending = true;
    }
    this.schedule(dt, s);
    this.play(dt, cues);
    this.react(dt, s);
    const loose = s.context === 'free' ? 1 : s.context === 'none' ? 0.15 : 0.35;
    for (const [hand, side] of [
      [this.right, 1],
      [this.left, -1],
    ] as const)
      this.compose(hand, side, dt, t, s, loose);
    return cues;
  }
  private schedule(dt: number, s: HandLifeInput) {
    if (s.disturbed) {
      this.calm = 0;
      this.wait = Math.max(this.wait, 3);
      if (this.playing) this.playing.ending = true;
      return;
    }
    this.calm += dt;
    if (!s.fidgets || this.playing || s.context === 'none') return;
    this.wait -= s.resting ? dt * 0.4 : dt;
    if (this.wait > 0) return;
    const id = this.draw();
    if (!id) return;
    this.wait = this.between(8, 16);
    this.fidget(id, this.context === 'free' && this.random() < 0.4 ? -1 : 1);
  }
  private draw(): HandFidgetId | null {
    const ready = (id: HandFidgetId) => handFidget(id).after <= this.calm;
    if (!this.deck.some(ready)) {
      this.deck = HAND_FIDGETS.filter((id) => handFidget(id).context === this.context);
      for (let i = this.deck.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1));
        [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]];
      }
    }
    const at = this.deck.findIndex((id) => ready(id) && id !== this.lastFidget);
    return at < 0 ? null : this.deck.splice(at, 1)[0];
  }
  private play(dt: number, cues: HandCue[]) {
    const p = this.playing;
    if (!p) return;
    p.t += Math.min(dt, MAX_FIDGET_STEP);
    if (p.ending) p.weight = Math.max(0, p.weight - dt * 5.5);
    const due = p.spec.cues ?? [];
    while (p.cue < due.length && due[p.cue][0] <= p.t) {
      const cue = due[p.cue++][1];
      if (!p.ending) cues.push(cue);
    }
    if (p.t >= p.spec.seconds || p.weight <= 0) this.playing = null;
  }
  private react(dt: number, s: HandLifeInput) {
    this.lagX.step(s.swayX, dt);
    this.lagY.step(s.swayY, dt);
    if (s.airborne) this.airTime += dt;
    else if (this.airTime > 0) {
      if (this.airTime > 0.12) this.landing.velocity -= Math.min(1, 0.35 + this.airTime) * LANDING;
      this.airTime = 0;
    }
    this.landing.step(0, dt);
    this.air = approach(this.air, s.airborne ? 1 : 0, 9, dt);
    this.walk = approach(this.walk, s.walking ? 1 : 0, 6, dt);
    this.run = approach(this.run, s.walking && s.running ? 1 : 0, 5, dt);
  }
  private twitch(hand: Side, dt: number, calm: boolean): Twitch {
    const w = hand.twitch;
    if (w.t < 1) w.t = Math.min(1, w.t + dt / w.seconds);
    else if (calm && (w.wait -= dt) <= 0) {
      w.finger = Math.floor(this.random() * 5);
      w.seconds = this.between(0.28, 0.6);
      w.amount = this.between(0.12, 0.34) * (this.random() < 0.3 ? -0.5 : 1);
      w.wait = this.between(1.4, 5.5);
      w.t = 0;
    }
    return w;
  }
  private compose(hand: Side, side: 1 | -1, dt: number, t: number, s: HandLifeInput, loose: number) {
    const o = hand.offset;
    const { seed } = hand;
    const p = this.playing;
    const part = p && (side === p.lead ? p.spec.lead : p.spec.other);
    const twitch = this.twitch(hand, dt, !p && !s.disturbed && !s.resting);
    const pulse = twitch.t < 1 ? Math.sin(Math.PI * Math.sqrt(twitch.t)) ** 2 * twitch.amount : 0;
    const swing = Math.sin(s.stride) * side * this.walk;
    const impact = Math.min(1, Math.abs(this.landing.value) * 22);
    const free = s.context === 'free' ? 1 : 0;
    o.x = drift(t * 0.7, seed + 9) * 0.0035 * loose;
    o.y = drift(t * 0.8, seed + 5) * 0.004 * loose + this.landing.value * (free ? 1 : 0.55);
    o.z = drift(t * 0.6, seed + 2) * 0.004 * loose;
    o.pitch = drift(t, seed + 7) * 0.022 * loose + this.landing.value * 2.2 * loose + this.lagY.value * 1.7 * loose;
    o.yaw = drift(t * 0.9, seed + 3) * 0.022 * loose + side * this.lagX.value * 1.9 * loose;
    o.tilt = drift(t * 0.8, seed + 1) * 0.026 * loose + side * this.lagX.value * 1.5 * loose;
    o.bend = free * (drift(t * 1.1, seed + 6) * 0.055 + swing * 0.09 - this.air * 0.16 + this.lagY.value * 1.6);
    o.swing = free * (drift(t * 0.9, seed + 8) * 0.045 - side * this.lagX.value * 1.8);
    for (let f = 0; f < 4; f++) {
      const near = twitch.finger < 4 ? Math.max(0, 1 - Math.abs(f - twitch.finger) * 0.68) : 0;
      const gait = this.walk * (0.13 + 0.05 * f) + this.run * 0.62 + swing * 0.07;
      const curl = drift(t * 1.2, seed + f * 0.62) * 0.085 + 0.02 + near * pulse + gait - this.air * 0.12 + impact * 0.34 + Math.abs(this.lagX.value) * 1.8;
      // A closed grip already touches what it holds, so there the fingers may only ease off it.
      o[FINGERS[f]] = free ? curl : -Math.abs(drift(t * 0.8, seed + f * 0.9)) * 0.07 * loose;
    }
    o.thumb = free * (drift(t, seed + 12) * 0.09 + (twitch.finger === 4 ? pulse * 1.3 : 0) + this.walk * 0.1 + this.run * 0.35 + impact * 0.2);
    o.spread = free * (drift(t * 0.6, seed + 11) * 0.05 + this.air * 0.42 - this.run * 0.12 - impact * 0.1);
    o.roll = free * (drift(t * 0.7, seed + 10) * 0.035 + this.run * 0.3 + this.walk * 0.08);
    o.twirl = o.elbow = 0;
    if (!p || !part) return;
    for (const [c, keys] of Object.entries(part.tracks) as [Channel, readonly Key[]][]) o[c] += sampleTrack(keys, p.t, true) * p.weight;
  }
}
