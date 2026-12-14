import * as THREE from 'three';
import { LADDER, STOREY, WALL_HEIGHT } from '../shared/layout';
import type { PlayerController } from './player';
export type Way = 1 | -1;
export type Grip = 'ladder';
const CLIMB = 1.9;
const LADDER_TOP = WALL_HEIGHT - 1.15;
const LADDER_BOTTOM = -1.5;
const OFF_X = LADDER.hatch.maxX + 0.4;
const STEP_OFF = 0.45;
export type Arrival = { x: number; y: number; z: number; rotY: number };
export type ClimbHooks = { floorThere(way: Way): string | undefined; travel(way: Way, how: Grip, at: Arrival): void; sound(kind: 'grab' | 'rung' | 'bonk'): void; done(how: Grip, landed: boolean): void };
type State = { kind: 'ladder'; auto: 0 | Way; waiting: boolean; rung: number; off: { t: number; x: number; y: number; yaw: number; toYaw: number; facing: number } | null; bonked: boolean };
export class Climber {
  private state: State | null = null;
  constructor(
    private player: PlayerController,
    private hooks: ClimbHooks,
  ) {}
  get active(): boolean {
    return !!this.state;
  }
  get grip(): Grip | null {
    return this.state?.kind ?? null;
  }
  get ladder(): { y: number; waiting: boolean; auto: boolean } | null {
    const s = this.state;
    return s?.kind === 'ladder' ? { y: this.player.pos.y, waiting: s.waiting, auto: s.auto !== 0 || !!s.off } : null;
  }
  grabLadder() {
    if (this.state) return;
    const p = this.player;
    void ((p.pos.y = THREE.MathUtils.clamp(p.pos.y, 0, LADDER_TOP)), (this.state = { kind: 'ladder', auto: 0, waiting: false, rung: Math.round(p.pos.y / 0.3), off: null, bonked: false }), (p.facing = -Math.PI / 2));
    void ((p.camYaw = Math.PI / 2), (p.lookPitch = 0.45), (p.moving = false), (p.rig = (dt) => this.ladderStep(dt)), this.hooks.sound('grab'));
  }
  letGo(): string | null {
    const s = this.state;
    if (!s) return 'not on the ladder';
    if (s.off) return null;
    if (s.waiting || s.auto) return 'climbing through the hatch to another floor';
    const p = this.player;
    return p.pos.y < -0.05 ? 'down the hatch, with nothing to land on but the next floor' : p.pos.y < 0.4 ? (this.stepOff(s), null) : ((p.pos.x = LADDER.x + 0.3), this.release('ladder', false), null);
  }
  arrived() {
    const s = this.state;
    if (!s) return;
    const p = this.player;
    if (s.kind === 'ladder' && s.waiting) {
      const way: Way = p.pos.y > 1 ? 1 : -1;
      void ((p.pos.y += way > 0 ? -STOREY : STOREY), (s.waiting = false), (s.auto = way), (s.rung = Math.round(p.pos.y / 0.3)));
    }
  }
  abort() {
    const s = this.state;
    if (!s) return;
    const p = this.player;
    void (p.pos.set(OFF_X, 0, LADDER.z), this.release(s.kind, false));
  }
  private release(how: Grip, landed: boolean) {
    this.state = null;
    const p = this.player;
    void ((p.rig = null), (p.moving = false), (p.vy = 0), this.hooks.done(how, landed));
  }
  private stepOff(s: Extract<State, { kind: 'ladder' }>) {
    const p = this.player;
    const toYaw = -Math.PI / 2;
    let yaw = p.camYaw;
    void ((yaw = toYaw + Math.atan2(Math.sin(yaw - toYaw), Math.cos(yaw - toYaw))), (s.off = { t: 0, x: p.pos.x, y: p.pos.y, yaw, toYaw, facing: Math.PI / 2 }), (s.auto = 0));
  }
  private ladderStep(dt: number) {
    const s = this.state;
    if (s?.kind !== 'ladder') return;
    const p = this.player;
    if (s.off) {
      s.off.t += dt;
      const k = Math.min(1, s.off.t / STEP_OFF);
      const e = k * k * (3 - 2 * k);
      void ((p.pos.x = THREE.MathUtils.lerp(s.off.x, OFF_X, e)), (p.pos.y = THREE.MathUtils.lerp(s.off.y, 0, e) + Math.sin(Math.PI * k) * 0.12), (p.pos.z += (LADDER.z - p.pos.z) * Math.min(1, dt * 12)));
      void ((p.facing = THREE.MathUtils.lerp(-Math.PI / 2, s.off.facing, e)), (p.camYaw = THREE.MathUtils.lerp(s.off.yaw, s.off.toYaw, e)), (p.lookPitch += (-0.08 - p.lookPitch) * Math.min(1, dt * 8)), (p.moving = k < 1));
      if (k >= 1) void ((p.pos.y = 0), this.release('ladder', true));
      return;
    }
    void ((p.pos.x += (LADDER.x - p.pos.x) * Math.min(1, dt * 12)), (p.pos.z += (LADDER.z - p.pos.z) * Math.min(1, dt * 12)), (p.facing = -Math.PI / 2));
    if (!s.auto && !s.waiting && p.pos.y >= 0 && p.holding('Space')) {
      void ((p.pos.x = LADDER.x + 0.3), this.release('ladder', false), (p.vy = 3.5));
      return;
    }
    let dir = 0;
    if (s.waiting) dir = 0;
    else if (s.auto) dir = s.auto;
    else dir = (p.holding('KeyW') ? 1 : 0) - (p.holding('KeyS') ? 1 : 0);
    const up = this.hooks.floorThere(1);
    const down = this.hooks.floorThere(-1);
    let y = p.pos.y + dir * CLIMB * dt;
    if (dir < 0 && y <= 0 && p.pos.y >= 0 && (s.auto === -1 || !down)) {
      void ((p.pos.y = 0), this.stepOff(s));
      return;
    }
    if (dir > 0 && s.auto === 1 && y >= 0) {
      void ((p.pos.y = 0), this.stepOff(s));
      return;
    }
    if (dir > 0 && y > LADDER_TOP) {
      y = LADDER_TOP;
      if (!up) {
        if (!s.bonked) this.hooks.sound('bonk');
        s.bonked = true;
      } else this.go(s, 1, y);
    } else if (dir < 0) s.bonked = false;
    if (dir < 0 && y < LADDER_BOTTOM) void ((y = LADDER_BOTTOM), this.go(s, -1, y));
    void ((p.pos.y = y), (p.moving = dir !== 0 && !s.waiting), (p.walkPhase += Math.abs(dir) * dt * 7));
    const rung = Math.round(y / 0.3);
    if (rung !== s.rung) void ((s.rung = rung), this.hooks.sound('rung'));
  }
  private go(s: Extract<State, { kind: 'ladder' }>, way: Way, y: number) {
    if (s.waiting) return;
    s.waiting = true;
    const p = this.player;
    this.hooks.travel(way, 'ladder', { x: p.pos.x, y: y + (way > 0 ? -STOREY : STOREY), z: p.pos.z, rotY: p.facing });
  }
}
