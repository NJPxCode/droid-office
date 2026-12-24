export type RenderPace = 'full' | 'idle' | 'paused';
export const IDLE_FRAME_MS = 200;
export const IDLE_AFTER_MS = 30_000;
export const FRAME_DT_CAP = 0.1;
export const GONG_RING_MS = 6000;
const SKY_FALL = 0.02;
export type SceneMotion = { player: boolean; worker: boolean; confetti: boolean; gong: boolean; smoke: boolean; cars: boolean; elevator: boolean; boardCard: boolean; sky: boolean };
export const SCENE_MOTIONS = ['player', 'worker', 'confetti', 'gong', 'smoke', 'cars', 'elevator', 'boardCard', 'sky'] as const satisfies readonly (keyof SceneMotion)[];
export const stillScene = (): SceneMotion => ({ player: false, worker: false, confetti: false, gong: false, smoke: false, cars: false, elevator: false, boardCard: false, sky: false });
export type RenderSignals = { hidden: boolean; covered: boolean; fullRate: boolean; motion: SceneMotion; quietMs: number; fidget: boolean };
export const skyFalling = (rain: number, snow: number): boolean => rain > SKY_FALL || snow > SKY_FALL;
export const gongRinging = (nowMs: number, struckAtMs: number): boolean => struckAtMs > 0 && nowMs - struckAtMs < GONG_RING_MS;
export const sceneIsMoving = (motion: SceneMotion): boolean => SCENE_MOTIONS.some((key) => motion[key]);
export const renderPace = (signals: RenderSignals): RenderPace =>
  signals.fullRate ? 'full' : signals.hidden || signals.covered ? 'paused' : sceneIsMoving(signals.motion) || signals.fidget || signals.quietMs < IDLE_AFTER_MS ? 'full' : 'idle';
export function frameDelta(rawSeconds: number, pace: RenderPace, resumed: boolean): number {
  if (!(rawSeconds > 0) || pace === 'paused') return 0;
  const cap = pace === 'idle' && !resumed ? IDLE_FRAME_MS / 1000 : FRAME_DT_CAP;
  return Math.min(rawSeconds, cap);
}
export type FrameGate = { due: number | null; last: number | null; gaps: readonly number[] };
export const OPEN_GATE: FrameGate = { due: null, last: null, gaps: [] };
const REFRESH_GAPS = 8;
const REFRESH_GUESS_MS = 1000 / 120;
const EARLY_REFRESHES = 0.45;
export const displayRefresh = (gate: FrameGate): number => (gate.gaps.length ? Math.min(...gate.gaps) : REFRESH_GUESS_MS);
export function gateFrame(gate: FrameGate, now: number, fps: number): { draw: boolean; gate: FrameGate } {
  const gap = gate.last === null ? 0 : now - gate.last;
  const gaps = gap > 0 ? [...gate.gaps, gap].slice(-REFRESH_GAPS) : gate.gaps;
  const interval = 1000 / fps;
  const early = Math.min(interval, displayRefresh({ ...gate, gaps })) * EARLY_REFRESHES;
  if (gate.due !== null && now < gate.due - early) return { draw: false, gate: { due: gate.due, last: now, gaps } };
  const next = (gate.due ?? now) + interval;
  return { draw: true, gate: { due: next - early <= now ? now + interval : next, last: now, gaps } };
}
export type LoopMode = 'off' | 'full' | 'idle' | 'paused';
export type LoopSchedule = 'keep' | 'raf' | 'idle' | 'stop';
export type RenderClock = { mode: LoopMode; resume: boolean };
export type LoopPlan = { clock: RenderClock; draw: boolean; schedule: LoopSchedule; resumed: boolean };
export function advanceClock(clock: RenderClock, pace: RenderPace, event: 'tick' | 'wake'): LoopPlan {
  if (pace === 'paused') {
    const schedule: LoopSchedule = clock.mode === 'paused' || clock.mode === 'off' ? 'keep' : 'stop';
    return { clock: { mode: 'paused', resume: true }, draw: false, schedule, resumed: false };
  }
  if (event === 'wake') {
    if (clock.mode === 'full') return { clock, draw: false, schedule: 'keep', resumed: false };
    const resume = clock.resume || clock.mode === 'paused';
    return { clock: { mode: 'full', resume }, draw: false, schedule: 'raf', resumed: false };
  }
  const resumed = clock.resume;
  if (pace === 'idle') return { clock: { mode: 'idle', resume: false }, draw: true, schedule: 'idle', resumed };
  const schedule: LoopSchedule = clock.mode === 'full' ? 'keep' : 'raf';
  return { clock: { mode: 'full', resume: false }, draw: true, schedule, resumed };
}
