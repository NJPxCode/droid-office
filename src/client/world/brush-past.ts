import * as THREE from 'three';

type Chair = { chair: THREE.Object3D; free: () => boolean };
type At = { x: number; y: number; z: number };
const REACH = 0.85;
const GONG_REACH = 1.1;
const SLOWEST = 1.2;
// Faster than a run means a teleport or an elevator ride, not a body moving past.
const FASTEST = 12;
const MAX_SPIN = 2.6;

/** Loose things give a little when the owner walks close by: empty chairs swivel and the gong stirs. */
export class BrushPast {
  private readonly spins: number[];
  private readonly turned: boolean[];
  private readonly places: THREE.Vector3[];
  private last: At | null = null;
  constructor(
    private readonly chairs: readonly Chair[],
    private readonly gong: { x: number; z: number; nudge(): void },
  ) {
    this.spins = chairs.map(() => 0);
    this.turned = chairs.map(() => false);
    this.places = chairs.map(({ chair }) => chair.getWorldPosition(new THREE.Vector3()));
  }
  update(dt: number, at: At) {
    if (dt <= 0) return;
    const was = this.last;
    this.last = { x: at.x, y: at.y, z: at.z };
    const vx = was ? (at.x - was.x) / dt : 0;
    const vz = was ? (at.z - was.z) / dt : 0;
    const speed = Math.hypot(vx, vz);
    const passing = speed > SLOWEST && speed < FASTEST;
    if (passing && at.y < 1 && Math.hypot(at.x - this.gong.x, at.z - this.gong.z) < GONG_REACH) this.gong.nudge();
    for (let i = 0; i < this.chairs.length; i++) {
      const { chair, free } = this.chairs[i];
      const place = this.places[i];
      const dx = at.x - place.x;
      const dz = at.z - place.z;
      const d = Math.hypot(dx, dz);
      const near = passing && d < REACH && d > 0.05 && Math.abs(at.y - place.y) < 1;
      if (!near && !this.turned[i]) continue;
      if (!free()) {
        // Whoever sits back down is posed facing the desk, so the chair has to face it too.
        if (this.turned[i]) chair.rotation.y = 0;
        this.turned[i] = false;
        this.spins[i] = 0;
        continue;
      }
      if (near) {
        const push = ((dz * vx - dx * vz) / d) * (1 - d / REACH) * 10 * dt;
        this.spins[i] = THREE.MathUtils.clamp(this.spins[i] + push, -MAX_SPIN, MAX_SPIN);
        this.turned[i] = true;
      }
      chair.rotation.y += this.spins[i] * dt;
      this.spins[i] *= Math.exp(-dt * 2.1);
      if (Math.abs(this.spins[i]) < 0.01) this.spins[i] = 0;
    }
  }
}
