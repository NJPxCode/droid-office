import type { BlissMove } from './cast';

export const BLISS_DURATION = 181.28;
export const BPM = 130;
export const downbeat = (b: number) => ((b + 1) * 60) / BPM;
export const ramp = (x: number, from: number, to: number) => {
  const k = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return k * k * (3 - 2 * k);
};
export const envelope = (x: number, a: number, b: number, c: number, d: number) => ramp(x, a, b) * (1 - ramp(x, c, d));

// Count the pickup as -1. Ranges are downbeat-inclusive, cut-exclusive. No clock
// integration: scrubbing into a breakdown must look identical to playing through it.
const kicks = [
  [32, 64],
  [80, 144],
  [152, 192],
  [208, 240],
  [272, 304],
  [312, 368],
];

const steps: [number, BlissMove][] = [
  [-1, 'wave'],
  [16, 'dance'],
  [22, 'reach'],
  [32, 'type'],
  [39, 'wave'],
  [47, 'reach'],
  [55, 'dance'],
  [64, 'wave'],
  [76, 'reach'],
  [80, 'jump'],
  [88, 'reach'],
  [96, 'dance'],
  [104, 'float'],
  [112, 'dance'],
  [128, 'jump'],
  [144, 'type'],
  [152, 'jump'],
  [160, 'type'],
  [168, 'wave'],
  [176, 'dance'],
  [184, 'reach'],
  [192, 'wave'],
  [204, 'reach'],
  [208, 'dance'],
  [216, 'jump'],
  [224, 'reach'],
  [232, 'float'],
  [240, 'type'],
  [248, 'wave'],
  [256, 'reach'],
  [272, 'float'],
  [288, 'dance'],
  [296, 'jump'],
  [304, 'reach'],
  [312, 'jump'],
  [320, 'dance'],
  [328, 'jump'],
  [336, 'reach'],
  [344, 'dance'],
  [352, 'float'],
  [360, 'jump'],
  [368, 'wave'],
  [376, 'type'],
];
export function score(time: number, soft = false) {
  const b = Math.round(((time * BPM) / 60 - 1) * 1e6) / 1e6;
  const driving = kicks.some(([from, to]) => b >= from && b < to);

  const daylight = envelope(b, 83, 88, 111, 119) + envelope(b, 211, 216, 232, 241) + envelope(b, 247, 257, 272, 284) + envelope(b, 307, 312, 337, 348);
  const sunset = envelope(b, 207, 216, 246, 256) + envelope(b, 331, 338, 343, 348);
  const geyser = envelope(b, 239, 248, 270, 274);
  const lift = envelope(b, 101, 105, 111, 115) + envelope(b, 229, 234, 238, 240) + envelope(b, 266, 272, 282, 288) + envelope(b, 349, 354, 359, 361);
  const kick = driving ? Math.exp(-5.5 * (b - Math.floor(b))) : 0;
  const clap = b >= 0 && b < 368 && !(b >= 240 && b < 272) ? Math.exp(-6 * ((b + 1) % 2)) : 0;
  const build = envelope(b, 64, 79, 80, 81) + envelope(b, 192, 207, 208, 209) + envelope(b, 256, 271, 272, 273);
  const strength = soft ? 0.14 : 1;
  const energy = driving ? (b < 64 ? 0.62 : b >= 312 ? 1 : 0.9) : 0.16 + 0.36 * build;
  let move: BlissMove = 'wave';
  for (const [beat, next] of steps) if (b >= beat) move = next;
  return {
    time,
    b,
    soft,
    daylight,
    sunset,
    geyser,
    lift: lift * (soft ? 0.32 : 1),
    driving,
    kick: kick * strength,
    clap: clap * strength,
    giant: envelope(b, 343, 351, 358, 364) * (soft ? 0.42 : 1),
    energy: energy * (soft ? 0.5 : 1),
    move,
    finale: envelope(b, 303, 312, 364, 369),
  };
}
export type Score = ReturnType<typeof score>;
