import * as THREE from 'three';
import { STREET_Y, type SeatPlace } from '../shared/layout';
import type { Collider } from './world/office';
import { Spring } from './world/spring';
const RADIUS = 0.32;
const HEIGHT = 1.7;
export const STEP = 0.3;
const WALK = 4.6;
const RUN = 7.5;
const JUMP_V = 6.4;
const GRAVITY = 18;
export const EYE_HEIGHT = 1.4;
export const MAX_EYE_HEIGHT = EYE_HEIGHT * 3;
export const HIPS = 0.42;
const GET_UP = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'];
const LOOK_SPEED = 0.0022;
const DRAG_LOOK_SPEED = 0.005;
export const SETTLE_REST = 100;
export const SETTLE_MAX = 150;
export const LOCK_WARP_PX = 250;
export const LOCK_WARP_MS = 250;
export const lockWarp = (dx: number, dy: number, sinceLockMs: number): boolean => sinceLockMs < LOCK_WARP_MS && Math.max(Math.abs(dx), Math.abs(dy)) > LOCK_WARP_PX;
export type Relock = { settleUntil: number; firstMove: boolean };
export const relockAt = (now: number): Relock => ({ settleUntil: now + SETTLE_MAX, firstMove: true });
export const idleRelock = (): Relock => ({ settleUntil: 0, firstMove: false });
export function takeRelockMove(relock: Relock, move: { dx: number; dy: number; now: number; rested: number }): { relock: Relock; look: boolean } {
  if (relock.firstMove) return move.dx === 0 && move.dy === 0 ? { relock, look: false } : { relock: { settleUntil: move.now < relock.settleUntil ? relock.settleUntil : 0, firstMove: false }, look: false };
  let settleUntil = relock.settleUntil;
  if (settleUntil) {
    if (move.rested < SETTLE_REST && move.now < settleUntil) return { relock, look: false };
    settleUntil = 0;
  }
  return { relock: { settleUntil, firstMove: false }, look: true };
}
export class PlayerController {
  pos = new THREE.Vector3();
  vy = 0;
  facing = Math.PI;
  moving = false;
  grounded = true;
  camYaw = Math.PI * 0.15;
  lookPitch = -0.08;
  walkPhase = 0;
  private bob = 0;
  private height = EYE_HEIGHT;
  private heightTarget = EYE_HEIGHT;
  stepOffset = 0;
  jitter = 0;
  running = false;
  /** Reduced motion: landings don't dip the view. */
  steady = false;
  private dip = new Spring(190, 20);
  street = STREET_Y;
  private jitterT = 0;
  seat: SeatPlace | null = null;
  onStand: (() => void) | null = null;
  private path: { x: number; z: number }[] | null = null;
  private stuckFor = 0;
  onPathEnd: ((why: 'arrived' | 'cancelled' | 'stuck') => void) | null = null;
  rig: ((dt: number) => void) | null = null;
  onClick: (() => void) | null = null;
  onPress: (() => boolean) | null = null;
  onRelease: (() => void) | null = null;
  onCancelPress: (() => void) | null = null;
  private pressed = false;
  onLook: (() => void) | null = null;
  private keys = new Set<string>();
  private drag: { x: number; y: number; moved: number; button: number } | null = null;
  private lockFailed = false;
  private lockPending = false;
  private everLocked = false;
  private lockOnGesture = false;
  private letting = false;
  private letGo = false;
  private lockAfter = false;
  private escDownAt = 0;
  private lockOnEscUp = false;
  private settleNext = false;
  private relock: Relock = idleRelock();
  private movedAt = 0;
  private lockedAt = 0;
  rawInput = false;
  lookSensitivity = 1;
  private rawUnsupported = false;
  private rawLocked: boolean | null = null;
  private lockRaw = false;
  private lockPromised = false;
  private controlsEnabled = true;
  get enabled(): boolean {
    return this.controlsEnabled;
  }
  set enabled(value: boolean) {
    this.controlsEnabled = value;
    if (!value) this.cancelPress();
  }
  mouseLook = true;
  constructor(
    private camera: THREE.PerspectiveCamera,
    private dom: HTMLElement,
    public colliders: Collider[],
  ) {
    camera.rotation.order = 'YXZ';
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || isTyping(e)) return;
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'ArrowDown') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => void (this.cancelPress(), (this.drag = null), this.keys.clear(), (this.escDownAt = 0), (this.lockOnEscUp = false)));
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        void ((this.escDownAt = performance.now()), this.cancelPress());
      },
      true,
    );
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.key !== 'Escape') return;
        this.escDownAt = 0;
        const again = this.lockOnEscUp && this.enabled && this.canLock;
        this.lockOnEscUp = false;
        if (!again) return;
        void (e.preventDefault(), this.lock());
      },
      true,
    );
    dom.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.pointerType === 'mouse' && !this.lockFailed) {
        if (this.locked) {
          if (!this.pressed && !(this.pressed = this.onPress?.() ?? false)) this.onClick?.();
          return;
        }
        this.lock();
      }
      this.drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button };
      if (!this.lockPending && (e.pointerType !== 'mouse' || this.lockFailed)) this.pressed = this.onPress?.() ?? false;
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button !== 0 && e.button !== undefined) return;
      const d = this.drag;
      this.drag = null;
      if (this.pressed) {
        this.pressed = false;
        if (this.enabled && (this.locked || e.target === dom)) this.onRelease?.();
        else this.onCancelPress?.();
        return;
      }
      if (!d || d.button !== e.button || d.moved > 5 || !this.enabled || this.locked || this.lockPending || e.target !== dom) return;
      this.onClick?.();
    });
    void (dom.addEventListener('pointercancel', () => void (this.cancelPress(), (this.drag = null))),
    dom.addEventListener('contextmenu', (e) => {
      if (this.enabled) e.preventDefault();
    }));
    window.addEventListener('pointermove', (e) => {
      const now = performance.now();
      const rested = now - this.movedAt;
      this.movedAt = now;
      if (!this.mouseLook) return;
      if (this.locked) {
        if (!this.enabled) return;
        const step = takeRelockMove(this.relock, { dx: e.movementX, dy: e.movementY, now, rested });
        this.relock = step.relock;
        if (!step.look) return;
        if (lockWarp(e.movementX, e.movementY, now - this.lockedAt)) return;
        const speed = LOOK_SPEED * this.lookSensitivity;
        this.look(e.movementX * speed, e.movementY * speed);
        return;
      }
      if (!this.drag) return;
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      void ((this.drag.x = e.clientX), (this.drag.y = e.clientY), (this.drag.moved += Math.abs(dx) + Math.abs(dy)), this.look(dx * DRAG_LOOK_SPEED, dy * DRAG_LOOK_SPEED));
    });
    document.addEventListener('pointerlockchange', () => {
      this.lockPending = false;
      if (!this.locked) {
        void (this.cancelPress(), (this.letGo = this.letting), (this.letting = false));
        const again = this.lockAfter && this.enabled && this.canLock;
        this.lockAfter = false;
        if (again) this.lock();
        return;
      }
      void ((this.everLocked = true), (this.lockedAt = performance.now()), (this.rawLocked = this.lockRaw), (this.drag = null));
      if (this.settleNext) this.movedAt = performance.now();
      void ((this.relock = this.settleNext ? relockAt(this.movedAt) : idleRelock()), (this.settleNext = false));
      if (!this.enabled) this.unlock();
    });
    void (document.addEventListener('pointerlockerror', () => setTimeout(() => !this.lockPromised && this.refused(), 0)), dom.addEventListener('wheel', (e) => e.preventDefault(), { passive: false }));
  }
  get locked(): boolean {
    return document.pointerLockElement === this.dom;
  }
  private cancelPress() {
    if (!this.pressed) return;
    void ((this.pressed = false), this.onCancelPress?.());
  }
  get hasMouse(): boolean {
    return this.locked && !this.letting;
  }
  get rawMouse(): boolean | null {
    return this.rawLocked;
  }
  get canLock(): boolean {
    return !this.lockFailed && typeof this.dom.requestPointerLock === 'function';
  }
  unlock() {
    void ((this.lockAfter = false), (this.lockOnEscUp = false));
    if (!this.locked) return;
    void ((this.letting = true), document.exitPointerLock());
  }
  yieldMouse() {
    if (this.locked) return this.unlock();
    if (this.letGo || !this.canLock || !navigator.userActivation?.isActive) return;
    this.lock();
  }
  clearKeys() {
    this.keys.clear();
  }
  holding(...codes: string[]): boolean {
    return this.enabled && codes.some((c) => this.keys.has(c));
  }
  lock(settle = false) {
    if (this.hasMouse) return;
    this.settleNext ||= settle;
    if (this.locked && this.letting) this.lockAfter = true;
    if (this.locked || this.lockPending) return;
    if (this.escDownAt && performance.now() - this.escDownAt < 1000) {
      this.lockOnEscUp = true;
      return;
    }
    this.lockOnEscUp = false;
    if (typeof this.dom.requestPointerLock !== 'function') {
      this.lockFailed = true;
      return;
    }
    void ((this.lockPending = true), (this.lockOnGesture = navigator.userActivation?.isActive ?? true), (this.letGo = false));
    const raw = this.rawInput && !this.rawUnsupported;
    try {
      const p = this.dom.requestPointerLock(raw ? { unadjustedMovement: true } : undefined) as unknown as Promise<void> | undefined;
      void ((this.lockPromised = !!p?.then), (this.lockRaw = raw && this.lockPromised));
      p?.catch?.((err: unknown) => {
        if (raw && (err as { name?: string } | null)?.name === 'NotSupportedError') {
          void ((this.rawUnsupported = true), (this.lockPending = false), this.lock());
          return;
        }
        this.refused();
      });
    } catch {
      void ((this.lockPending = false), (this.lockFailed = true));
    }
  }
  private refused() {
    this.lockPending = false;
    if (!this.everLocked && this.lockOnGesture) this.lockFailed = true;
  }
  private look(dx: number, dy: number) {
    const yaw = this.camYaw;
    const pitch = this.lookPitch;
    void ((this.camYaw -= dx), (this.lookPitch = THREE.MathUtils.clamp(this.lookPitch - dy, -1.45, 1.45)));
    if (this.camYaw !== yaw || this.lookPitch !== pitch) this.onLook?.();
  }
  sit(place: SeatPlace) {
    void ((this.seat = place), this.pos.set(place.x, place.y, place.z), (this.vy = 0), (this.grounded = true), (this.moving = false), (this.stepOffset = 0), (this.bob = 0), this.dip.reset(), (this.facing = place.rotY));
    void ((this.camYaw = place.rotY - Math.PI), (this.lookPitch = -0.08));
  }
  stand() {
    const at = this.standingSpot();
    this.seat = null;
    if (at) this.pos.set(at.x, at.y, at.z);
  }
  standingSpot(): { x: number; y: number; z: number } | null {
    const s = this.seat;
    if (!s) return { x: this.pos.x, y: this.pos.y, z: this.pos.z };
    const ahead = s.rotY + (s.out < 0 ? Math.PI : 0);
    const d = Math.abs(s.out);
    for (const turn of [0, 0.6, -0.6, 1.2, -1.2, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      const x = s.x + Math.sin(ahead + turn) * d;
      const z = s.z + Math.cos(ahead + turn) * d;
      if (!this.blocker(x, z, s.y)) return { x, y: s.y, z };
    }
    return null;
  }
  walkPath(points: { x: number; z: number }[]) {
    void ((this.path = points.length ? points.map((p) => ({ ...p })) : null), (this.stuckFor = 0));
  }
  stopWalking() {
    this.path = null;
  }
  private get lift(): number {
    return this.seat ? this.seat.hips - HIPS : 0;
  }
  get eyeHeight(): number {
    return this.height;
  }
  get changingHeight(): boolean {
    if (!this.enabled) return false;
    const dir = Number(this.holding('ArrowUp')) - Number(this.holding('ArrowDown'));
    return this.height !== this.heightTarget || (dir > 0 && this.heightTarget < MAX_EYE_HEIGHT) || (dir < 0 && this.heightTarget > EYE_HEIGHT);
  }
  setHeight(scale: number) {
    if (!Number.isFinite(scale) || scale < 1 || scale > 3) throw new Error('Height takes a scale from 1 to 3');
    this.heightTarget = EYE_HEIGHT * scale;
  }
  private updateHeight(dt: number) {
    if (!this.enabled) return;
    const dir = Number(this.holding('ArrowUp')) - Number(this.holding('ArrowDown'));
    void ((this.heightTarget = THREE.MathUtils.clamp(this.heightTarget + dir * EYE_HEIGHT * dt, EYE_HEIGHT, MAX_EYE_HEIGHT)), (this.height += (this.heightTarget - this.height) * (1 - Math.exp(-dt * 12))));
    if (Math.abs(this.heightTarget - this.height) < 0.0001) this.height = this.heightTarget;
  }
  update(dt: number) {
    dt = Math.min(dt, 0.05);
    const k = this.keys;
    this.updateHeight(dt);
    if (this.rig) {
      void (this.rig(dt), (this.vy = 0), (this.grounded = false), (this.stepOffset *= Math.exp(-dt * 16)), (this.bob = 0), this.dip.reset(), (this.jitterT += dt), this.updateCamera());
      return;
    }
    if (this.seat) {
      if (!this.enabled || !GET_UP.some((c) => k.has(c))) {
        void ((this.moving = false), (this.facing = this.seat.rotY), (this.jitterT += dt), this.updateCamera());
        return;
      }
      void (this.stand(), this.onStand?.());
    }
    let ix = 0;
    let iz = 0;
    if (this.enabled) {
      if (k.has('KeyW')) iz -= 1;
      if (k.has('KeyS')) iz += 1;
      if (k.has('KeyA')) ix -= 1;
      if (k.has('KeyD')) ix += 1;
    }
    const steering = ix !== 0 || iz !== 0;
    this.moving = steering;
    this.running = steering && (k.has('ShiftLeft') || k.has('ShiftRight'));
    if (this.path && (steering || (this.enabled && k.has('Space')))) void ((this.path = null), this.onPathEnd?.('cancelled'));
    if (this.path && this.enabled) this.followPath(dt);
    this.facing = Math.atan2(Math.sin(this.camYaw + Math.PI), Math.cos(this.camYaw + Math.PI));
    if (steering) {
      const len = Math.hypot(ix, iz);
      void ((ix /= len), (iz /= len));
      const sin = Math.sin(this.camYaw);
      const cos = Math.cos(this.camYaw);
      const dx = ix * cos + iz * sin;
      const dz = -ix * sin + iz * cos;
      const speed = k.has('ShiftLeft') || k.has('ShiftRight') ? RUN : WALK;
      void (this.tryMove(this.pos.x + dx * speed * dt, this.pos.z), this.tryMove(this.pos.x, this.pos.z + dz * speed * dt));
    }
    const ground = Math.max(groundAt(this.colliders, this.pos.x, this.pos.z, this.pos.y), this.street);
    const jump = this.enabled && k.has('Space') && this.grounded;
    if (jump) this.jump();
    else if (this.grounded && this.pos.y > ground && this.pos.y - ground <= STEP + 0.02) void ((this.stepOffset += this.pos.y - ground), (this.pos.y = ground));
    void ((this.vy -= GRAVITY * dt), (this.pos.y += this.vy * dt));
    if (this.pos.y <= ground && !this.grounded && this.vy < -3 && !this.steady) this.dip.velocity -= Math.min(1.1, -this.vy * 0.1);
    this.dip.step(0, dt);
    if (this.pos.y <= ground) void ((this.pos.y = ground), (this.vy = 0), (this.grounded = true));
    else if (this.pos.y > ground + 0.02) this.grounded = false;
    const ceiling = ceilingAt(this.colliders, this.pos.x, this.pos.z, this.pos.y);
    if (this.pos.y + HEIGHT > ceiling) void ((this.pos.y = Math.max(ground, ceiling - HEIGHT)), (this.vy = Math.min(this.vy, 0)));
    this.stepOffset *= Math.exp(-dt * 16);
    const walking = this.moving && this.grounded;
    this.walkPhase += dt * (walking ? (k.has('ShiftLeft') || k.has('ShiftRight') ? 14 : 11) : 0);
    const bob = walking ? Math.abs(Math.sin(this.walkPhase)) * 0.035 : 0;
    void ((this.bob += (bob - this.bob) * Math.min(1, dt * 18)), (this.jitterT += dt), this.updateCamera());
  }
  private followPath(dt: number) {
    const path = this.path!;
    const next = path[0];
    const dx = next.x - this.pos.x;
    const dz = next.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.25) {
      path.shift();
      if (!path.length) void ((this.path = null), this.onPathEnd?.('arrived'));
      return;
    }
    let left = dist;
    for (let i = 1; i < path.length; i++) left += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
    this.running = left > 6;
    const step = Math.min(dist, (this.running ? RUN : WALK) * dt);
    const x0 = this.pos.x;
    const z0 = this.pos.z;
    void (this.tryMove(this.pos.x + (dx / dist) * step, this.pos.z), this.tryMove(this.pos.x, this.pos.z + (dz / dist) * step), (this.moving = true));
    const want = Math.atan2(dx, dz);
    const ease = Math.min(1, dt * 8);
    this.camYaw += Math.atan2(Math.sin(want + Math.PI - this.camYaw), Math.cos(want + Math.PI - this.camYaw)) * ease;
    this.stuckFor = Math.hypot(this.pos.x - x0, this.pos.z - z0) < step * 0.2 ? this.stuckFor + dt : 0;
    if (this.stuckFor > 1) void ((this.path = null), this.onPathEnd?.('stuck'));
  }
  updateCamera() {
    void (this.camera.position.set(this.pos.x, this.pos.y + this.height + this.bob + this.stepOffset + this.dip.value + this.lift, this.pos.z), this.camera.rotation.set(this.lookPitch, this.camYaw, 0), this.shake());
  }
  private shake() {
    const t = this.jitterT;
    if (this.jitter <= 0) return;
    const a = this.jitter * 0.01;
    void ((this.camera.rotation.x += a * (Math.sin(t * 71) + 0.6 * Math.sin(t * 131 + 1))), (this.camera.rotation.y += a * (Math.sin(t * 89 + 2) + 0.6 * Math.sin(t * 157))));
    this.camera.rotation.z += a * Math.sin(t * 113 + 3);
  }
  forward(): THREE.Vector2 {
    return new THREE.Vector2(Math.sin(this.facing), Math.cos(this.facing));
  }
  stepTo(x: number, z: number) {
    void (this.tryMove(x, this.pos.z), this.tryMove(this.pos.x, z));
  }
  blockedAt(x: number, z: number, y: number): boolean {
    return this.blocker(x, z, y) !== null;
  }
  groundBelow(x: number, z: number, y: number): number {
    return groundAt(this.colliders, x, z, y);
  }
  jump(): void {
    if (!this.grounded || this.rig || this.seat) return;
    void ((this.vy = JUMP_V), (this.grounded = false));
  }
  private blocker(x: number, z: number, y: number, allowEscape = false): Collider | null {
    let hit: Collider | null = null;
    for (const c of this.colliders) {
      if (y >= c.top - 0.05 || y + HEIGHT <= (c.bottom ?? 0)) continue;
      if (allowEscape && touches(c, this.pos.x, this.pos.z, RADIUS)) {
        if (escapes(c, this.pos.x, this.pos.z, x, z)) continue;
      } else if (!touches(c, x, z, RADIUS)) continue;
      if (!hit || c.top > hit.top) hit = c;
    }
    return hit;
  }
  private tryMove(x: number, z: number) {
    const hit = this.blocker(x, z, this.pos.y, true);
    if (!hit) {
      void ((this.pos.x = x), (this.pos.z = z));
      return;
    }
    const up = hit.top - this.pos.y;
    if (this.grounded && up <= STEP && !this.blocker(x, z, hit.top) && this.pos.y + HEIGHT + up <= ceilingAt(this.colliders, x, z, this.pos.y)) {
      void (this.pos.set(x, hit.top, z), (this.stepOffset -= up));
      return;
    }
    const dx = x - this.pos.x;
    const dz = z - this.pos.z;
    let free = 0;
    let blocked = 1;
    for (let i = 0; i < 12; i++) {
      const fraction = (free + blocked) / 2;
      if (this.blocker(this.pos.x + dx * fraction, this.pos.z + dz * fraction, this.pos.y, true)) blocked = fraction;
      else free = fraction;
    }
    void ((this.pos.x += dx * free), (this.pos.z += dz * free));
  }
}
function escapes(c: Collider, fromX: number, fromZ: number, x: number, z: number): boolean {
  if (penetration(c, x, z) >= penetration(c, fromX, fromZ) - 1e-8) return false;
  const nx = fromX - THREE.MathUtils.clamp(fromX, c.minX, c.maxX);
  const nz = fromZ - THREE.MathUtils.clamp(fromZ, c.minZ, c.maxZ);
  if (nx || nz) return nx * (x - fromX) + nz * (z - fromZ) >= 0;
  const nearest = Math.min(fromX - c.minX, c.maxX - fromX, fromZ - c.minZ, c.maxZ - fromZ);
  return (nearest === fromX - c.minX && x < fromX) || (nearest === c.maxX - fromX && x > fromX) || (nearest === fromZ - c.minZ && z < fromZ) || (nearest === c.maxZ - fromZ && z > fromZ);
}
function penetration(c: Collider, x: number, z: number): number {
  const dx = Math.max(c.minX - x, 0, x - c.maxX);
  const dz = Math.max(c.minZ - z, 0, z - c.maxZ);
  return dx || dz ? RADIUS - Math.hypot(dx, dz) : RADIUS + Math.min(x - c.minX, c.maxX - x, z - c.minZ, c.maxZ - z);
}
function touches(c: Collider, x: number, z: number, r: number): boolean {
  const nx = THREE.MathUtils.clamp(x, c.minX, c.maxX);
  const nz = THREE.MathUtils.clamp(z, c.minZ, c.maxZ);
  return (x - nx) ** 2 + (z - nz) ** 2 < r * r;
}
export function groundAt(colliders: Collider[], x: number, z: number, y: number, fences = true): number {
  let g = -Infinity;
  for (const c of colliders) {
    if (c.top > 50 || y < c.top - 0.1 || c.top <= g || (c.fence && !fences)) continue;
    if (touches(c, x, z, RADIUS)) g = c.top;
  }
  return g;
}
function ceilingAt(colliders: Collider[], x: number, z: number, y: number): number {
  let top = Infinity;
  for (const c of colliders) {
    const b = c.bottom ?? 0;
    if (b <= y + 0.1 || b >= top) continue;
    if (touches(c, x, z, RADIUS)) top = b;
  }
  return top;
}
export function isTyping(e?: Event): boolean {
  const el = (e?.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable || !!el.closest?.('.office-wterm, .cm-editor');
}
