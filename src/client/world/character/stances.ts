import type * as THREE from 'three';
import type { TodoProgress, WorkerAction, WorkerStatus, WorkerTask } from '../../../shared/protocol';
import { isAsleep, type WorkerPr } from '../../../shared/status';
import { todoCount, todoFraction, todoLine } from '../../../shared/todos';
import { cardSprite, plainLabel, textSprite } from '../toon';
export const STATUS_BULB: Record<string, string> = { starting: '#8c8c8c', idle: '#5aa9e6', working: '#f2b84b', needs_input: '#ef4444', done: '#3ccf91', exited: '#6c757d', offline: '#6c757d' };
const TASK_CHIP: Record<string, [string, string, string]> = {
  starting: ['STARTING', STATUS_BULB.starting, '#2b2d42'],
  idle: ['READY', STATUS_BULB.idle, '#2b2d42'],
  working: ['WORKING', STATUS_BULB.working, '#2b2d42'],
  needs_input: ['NEEDS YOU', STATUS_BULB.needs_input, '#ffffff'],
  done: ['DONE', STATUS_BULB.done, '#2b2d42'],
  exited: ['ASLEEP', STATUS_BULB.exited, '#ffffff'],
  offline: ['ASLEEP', STATUS_BULB.offline, '#ffffff'],
};
export const CHIP_BG = '#101010';
export type PrBadge = { state: WorkerPr['state']; label: string };
export const LOST_CHIP: [string, string, string] = ['WORKTREE DELETED', '#ffb703', '#2b2d42'];
export const PR_INK: Record<WorkerPr['state'], string> = { open: '#2da44e', merged: '#9d4edd' };
export const prShown = (status: WorkerStatus, pr: PrBadge | undefined): PrBadge | undefined => (pr && status !== 'working' && status !== 'needs_input' && status !== 'starting' ? pr : undefined);
export function cardChip(status: WorkerStatus, pr: PrBadge | undefined, lost: boolean): readonly [string, string, string] {
  if (lost) return LOST_CHIP;
  const shown = prShown(status, pr);
  return shown ? [plainLabel(shown.label).toUpperCase(), PR_INK[shown.state], '#ffffff'] : (TASK_CHIP[status] ?? TASK_CHIP.idle);
}
export type Act = 'rest' | 'up' | 'waiting' | 'type' | WorkerAction | VisitPose;
export type VisitPose = 'stand' | 'talk';
export type WorkerSeat = 'chair' | 'beanbag' | 'plinth' | null;
export type Stance = {
  armLx: number;
  armRx: number;
  armLz: number;
  armRz: number;
  forearmLx: number;
  forearmRx: number;
  forearmLz: number;
  forearmRz: number;
  reach: number;
  drop: number;
  lean: number;
  turn: number;
  roll: number;
  lift: number;
  headX: number;
  headY: number;
  headZ: number;
  tap: number;
  kick: number;
  lid: number;
  look: number;
  lookX: number;
  browLift: number;
  browTilt: number;
  mouthW: number;
  mouthH: number;
  frown: number;
};
export const STANCE_KEYS = [
  'armLx',
  'armRx',
  'armLz',
  'armRz',
  'forearmLx',
  'forearmRx',
  'forearmLz',
  'forearmRz',
  'reach',
  'drop',
  'lean',
  'turn',
  'roll',
  'lift',
  'headX',
  'headY',
  'headZ',
  'tap',
  'kick',
  'lid',
  'look',
  'lookX',
  'browLift',
  'browTilt',
  'mouthW',
  'mouthH',
  'frown',
] as const;
export function stanceOf(act: Act, t: number, seated: boolean, s: Stance, beanbag = false): Stance {
  void ((s.armLx = s.armRx = seated ? -0.98 : -0.18), (s.armLz = seated ? -0.06 : -0.05), (s.armRz = seated ? 0.06 : 0.05), (s.forearmLx = s.forearmRx = seated ? -0.78 : -0.22), (s.forearmLz = seated ? 0.16 : 0.04));
  void ((s.forearmRz = seated ? -0.16 : -0.04), (s.reach = s.drop = s.lean = s.turn = s.roll = s.headX = s.headY = s.headZ = s.tap = s.kick = s.look = s.lookX = s.browLift = s.browTilt = s.frown = 0));
  void ((s.lift = Math.sin(t * 2.1) * 0.01), (s.lid = 1), (s.mouthW = 1), (s.mouthH = 1));
  switch (act) {
    case 'rest': {
      const attention = Math.max(0, Math.sin(t * 0.72) - 0.35) / 0.65;
      const glance = Math.tanh(Math.sin(t * 0.39) * 5) * attention;
      const breath = Math.sin(t * 2.1);
      s.headY = glance * (seated ? 0.16 : 0.24) + Math.sin(t * 0.87) * 0.025;
      s.headX = breath * 0.018 + (seated ? 0.055 : 0) - attention * 0.065;
      s.headZ = Math.sin(t * 0.5 + 0.8) * 0.035 - glance * 0.05;
      s.lookX = Math.tanh(5 * glance) * 0.009;
      s.look = attention * 0.006;
      s.browLift = 0.002 + breath * 0.002 + attention * 0.005;
      s.roll = Math.sin(t * 0.78) * (seated ? 0.006 : 0.018);
      s.forearmLx += breath * 0.04;
      s.forearmRx += breath * 0.035;
      break;
    }
    case 'up':
      s.armLx = s.armRx = -2.62;
      s.armLz = -0.26;
      s.armRz = 0.26;
      s.forearmLx = s.forearmRx = -0.22;
      s.forearmLz = s.forearmRz = 0;
      s.headX = -0.1;
      s.browLift = 0.008;
      s.browTilt = -0.1;
      s.mouthW = 1.32;
      s.mouthH = 1.45;
      s.lift = 0;
      break;
    case 'type':
    case 'edit': {
      const edit = act === 'edit';
      const pause = Math.max(0, Math.cos(t * 1.7)) ** 6;
      const beat = t * (edit ? 28 : 21) + Math.sin(t * 4);
      const left = (1 - pause) * (0.5 + 0.5 * Math.sin(beat)) ** 2;
      const right = (1 - pause) * (0.5 - 0.5 * Math.sin(beat + Math.sin(t * 3))) ** 2;
      // The lounge deck sits below elbow height, unlike the raised desk.
      const low = seated && beanbag;
      const shoulder = seated ? (low ? -1.6 : -2.31) : -1.18;
      const wrist = seated ? (low ? 0.39 : 0.28) : -0.66;
      s.armLx = shoulder + left * 0.03;
      s.armRx = shoulder + right * 0.03;
      s.armLz = -0.02;
      s.armRz = 0.02;
      s.forearmLx = wrist + left * 0.08;
      s.forearmRx = wrist + right * 0.08 + (seated ? 0.06 : 0);
      s.forearmLz = 0.26 + Math.sin(t * 4.2) * 0.06;
      s.forearmRz = -0.26 + Math.sin(t * 5.1) * 0.06;
      s.reach = seated ? 0.82 : 0.4;
      s.lean = seated ? (low ? 0.32 : 0.22) : edit ? 0.13 : 0.06;
      s.headX = (seated ? -0.115 : 0.05) - pause * 0.07;
      s.headY = Math.sin(t * 1.8) * 0.05;
      s.headZ = Math.sin(t * 1.3) * 0.03;
      s.lid = edit ? 0.88 : 1;
      s.look = -0.006 + pause * 0.009;
      s.lookX = Math.sin(t * 3.2) * 0.007;
      s.browLift = (edit ? -0.005 : -0.002) + pause * 0.004;
      s.browTilt = edit ? 0.22 : 0.12;
      s.mouthW = edit ? 0.68 : 0.82;
      s.mouthH = edit ? 0.55 : 0.72;
      s.lift = Math.sin(t * 2.1) * 0.003;
      break;
    }
    case 'read': {
      const lineFrac = (t * 0.85) % 1;
      void ((s.armLx = s.armRx = -0.88), (s.armLz = 0.13), (s.armRz = -0.13), (s.forearmLx = s.forearmRx = -1.16), (s.forearmLz = 0.28), (s.forearmRz = -0.28), (s.reach = 0.15), (s.lean = -0.05), (s.headX = 0.19), (s.headZ = -0.04));
      void ((s.lookX = (0.5 - lineFrac) * 0.014), (s.look = -0.008 - Math.floor((t * 0.85) % 4) * 0.004), (s.browLift = 0.006), (s.mouthW = 0.78), (s.mouthH = 0.68));
      break;
    }
    case 'test':
      s.armLx = s.armRx = -2.78;
      s.armLz = -0.52;
      s.armRz = 0.52;
      s.forearmLx = s.forearmRx = -1.35;
      s.forearmLz = 0.98;
      s.forearmRz = -0.98;
      s.lean = -0.22;
      s.roll = Math.sin(t * 1.3) * 0.035;
      s.headX = -0.12;
      s.headZ = Math.sin(t * 1.3) * 0.06;
      s.kick = 1;
      s.look = 0.012;
      s.browLift = 0.005;
      s.mouthW = 1.15;
      s.mouthH = 1.1;
      s.lift = 0;
      break;
    case 'web':
      s.armLx = seated ? -0.92 : -0.3;
      s.forearmLx = seated ? -0.64 : -0.28;
      s.armRx = -1.18;
      s.forearmRx = -0.66 + Math.sin(t * 8.5) * 0.14;
      s.forearmRz = -0.3;
      s.reach = 0.25;
      s.lean = -0.07;
      s.headX = -0.18;
      s.headY = -0.26 + Math.sin(t * 1.4) * 0.05;
      s.headZ = 0.08;
      s.lid = 1.06;
      s.look = 0.014;
      s.lookX = -0.01;
      s.browLift = 0.008;
      s.mouthW = 0.88;
      s.mouthH = 1.15;
      break;
    case 'failing':
      s.armLx = s.armRx = -1.76;
      s.armLz = -0.22;
      s.armRz = 0.22;
      s.forearmLx = s.forearmRx = -1.78;
      s.forearmLz = 0.18;
      s.forearmRz = -0.18;
      s.reach = 0.22;
      s.lean = 0.22;
      s.headX = 0.18;
      s.headY = Math.sin(t * 3.1) * 0.2;
      s.lid = 0.62;
      s.look = -0.016;
      s.browLift = 0.006;
      s.browTilt = -0.32;
      s.mouthW = 0.95;
      s.mouthH = 0.9;
      s.frown = 1;
      s.lift = 0;
      break;
    case 'stand':
      s.armLx = s.armRx = -0.16;
      s.armLz = -0.07;
      s.armRz = 0.07;
      s.forearmLx = s.forearmRx = -0.24;
      s.forearmLz = 0.05;
      s.forearmRz = -0.05;
      s.headZ = Math.sin(t * 0.9) * 0.04;
      break;
    case 'talk':
      s.armLx = -0.32 + Math.sin(t * 3.4) * 0.1;
      s.forearmLx = -0.45;
      s.armRx = -0.92 + Math.sin(t * 5.5) * 0.22;
      s.armRz = -0.14 + Math.sin(t * 3.1) * 0.1;
      s.forearmRx = -0.68 + Math.sin(t * 5.5 + 0.8) * 0.24;
      s.lean = 0.05;
      s.turn = Math.sin(t * 1.7) * 0.08;
      s.headX = Math.sin(t * 5.5) * 0.06;
      s.headZ = Math.sin(t * 2.3) * 0.06;
      s.browLift = 0.005;
      s.mouthW = 0.95 + Math.sin(t * 7) * 0.15;
      s.mouthH = 0.55 + Math.abs(Math.sin(t * 12)) * 0.95;
      s.lift = Math.abs(Math.sin(t * 5.5)) * 0.012;
      break;
    case 'waiting': {
      const tap = Math.max(0, Math.sin(t * 16));
      void ((s.armLx = -0.72),
      (s.armRx = -0.78),
      (s.armLz = 0.36),
      (s.armRz = -0.36),
      (s.forearmLx = -0.22),
      (s.forearmRx = -0.28),
      (s.forearmLz = 1.48),
      (s.forearmRz = -1.48),
      (s.reach = 0.85),
      (s.drop = 0.03),
      (s.roll = 0.05),
      (s.headZ = 0.09));
      void ((s.headY = -0.06), (s.tap = tap), (s.lift = tap * 0.01), (s.lid = 0.72), (s.browLift = -0.003), (s.browTilt = 0.22), (s.mouthW = 0.76), (s.mouthH = 0.5), (s.frown = 0.6));
      break;
    }
  }
  return s;
}
export const ACT_MIN = 1.2;
export const DESPAIR_MIN = 4;
export const WAIT_HOPS = 2;
export const WAIT_CYCLE = 4.6;
export const TWIRL_TIME = 0.9;
export const ease = (x: number) => x * x * (3 - 2 * x);
export const popIn = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 + 2.7 * (x - 1) ** 3 + 1.7 * (x - 1) ** 2);
export const CARD_SCALE = 0.55;
export const SPEECH_SCALE = 0.68;
export function buildWorkerBubble(
  state: { status: WorkerStatus; bounce: boolean; task: WorkerTask | undefined; pr: PrBadge | undefined; lost: boolean; todos: TodoProgress | undefined },
  prevKey: string,
): { key: string; isCard: boolean; sprite: THREE.Sprite | null } | null {
  const { status, bounce, task, pr, lost, todos } = state;
  const hot = status === 'needs_input' || (status === 'done' && bounce);
  const signal = hot || status === 'working' ? STATUS_BULB[status] : undefined;
  const border = (pr && PR_INK[pr.state]) || signal;
  const prLabel = prShown(status, pr)?.label;
  const bubble = lost
    ? 'WORKTREE DELETED'
    : prLabel !== undefined
      ? plainLabel(prLabel).toUpperCase()
      : status === 'needs_input'
        ? '! NEEDS YOU'
        : status === 'done' && bounce
          ? '\u2713 DONE'
          : status === 'working'
            ? `\u25B8 WORKING${todos ? ` ${todoCount(todos)}` : ''}`
            : isAsleep(status)
              ? 'ZZZ'
              : '';
  const key = `${lost}|${border}|${prLabel}|${task ? `${status}|${bounce}|${task.name}|${task.summary}|${todos ? todoLine(todos) : ''}` : bubble}`;
  if (key === prevKey) return null;
  let sprite: THREE.Sprite | null = null;
  if (task) {
    const [text, ink] = cardChip(status, pr, lost);
    sprite = cardSprite({
      chip: { text, bg: CHIP_BG, color: ink },
      title: task.name,
      body: task.summary,
      bg: '#0a0a0a',
      border: border ?? '#eeeeee',
      color: '#ffffff',
      muted: '#a6a6a6',
      ...(todos ? { progress: { label: todoLine(todos), fraction: todoFraction(todos), color: '#ee6018' } } : {}),
    });
    sprite.scale.multiplyScalar(CARD_SCALE);
  } else if (bubble) sprite = textSprite(bubble, { bg: '#0a0a0a', color: lost ? LOST_CHIP[1] : (border ?? '#eeeeee'), border: border ?? (lost ? LOST_CHIP[1] : '#2f2f2f'), size: 38 });
  return { key, isCard: !!task, sprite };
}
