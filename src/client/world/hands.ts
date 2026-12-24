import * as THREE from 'three';
import { EMOTE_BY_ID, type Emote, type EmoteId } from '../../shared/emotes';
import type { CarriedIssue } from '../../shared/protocol';
import { OpenBook } from './book';
import { HeldCard } from './card';
import { REACH_TIME, emoteEnvelope, reachCurve } from './character';
import { handMaterial, knitUV } from './character/hand-material';
import { Muzzle, SPIN_AT, disposeGun, magnum, setCylinder } from './gun';
import { gunLight, gunMaterial } from './gun-finish';
import type { GunPose } from './gun-motion';
import { type HandContext, type HandCue, type HandFidgetId, HandLife } from './hand-life';
import { Glove, gunHand, type HandShape, SHAPES, WAND_GRIP_AT, WAND_GRIP_AXIS } from './glove';
import { mesh, toonUnique } from './toon';
import { Wand } from './wand';
import type { WandPose } from './wand-motion';
export type HandsInput = { yaw: number; pitch: number; walkPhase: number; walking: boolean; airborne: boolean; jitter: number; grip?: 'ladder' | null; running: boolean; still: boolean; fidgets: boolean; resting: boolean; armBusy: boolean };
const GLOVE = '#101113';
const CUFF = '#56667f';
const TOSS_SLIDE = 0.048;
const lift = new THREE.Vector3();
const handTurn = new THREE.Quaternion();
const away = new THREE.Vector3();
const along = new THREE.Vector3();
const back = new THREE.Vector3(0, 0, -1);
const scale = new THREE.Vector3();
const palmAt = new THREE.Matrix4();
const CYLINDER_PALM = 0.024 + 0.0235;
export const WAND_HOLD = { grip: new THREE.Vector3(0.2, -0.2, -0.5), dir: new THREE.Vector3(-0.14, 0.84, -0.52).normalize(), palm: new THREE.Vector3(-1, 0, -0.12).normalize(), spin: 0.35 + Math.PI };
const WRIST = 0.9;
const WRIST_FORWARD = 0.7;
const WRIST_BACK = 0.35;
const WRIST_AT = new THREE.Vector3(0, 0, 0.05);
const wristTurned = new THREE.Vector3();
const LUMOS_RATE = 5;
const aimDir = new THREE.Vector3();
const palmDir = new THREE.Vector3();
const palmInArm = new THREE.Vector3();
const wandAxis = new THREE.Vector3();
const gripInArm = new THREE.Vector3();
const basisA = new THREE.Matrix4();
const basisB = new THREE.Matrix4();
const turnQ = new THREE.Quaternion();
const sideAxis = new THREE.Vector3();
const upAxis = new THREE.Vector3(0, 1, 0);
const camX = new THREE.Vector3(1, 0, 0);
type Arm = { group: THREE.Group; forearm: THREE.Group; liner: THREE.Group; base: THREE.Vector3; baseRot: THREE.Euler; side: 1 | -1; glove: Glove };
export class Hands {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, 0.01, 5);
  private sleeve: THREE.MeshToonMaterial;
  private skin: THREE.MeshToonMaterial;
  private glove: THREE.MeshToonMaterial;
  private cuffMat: THREE.MeshToonMaterial;
  private pinwheel: THREE.MeshToonMaterial;
  private right: Arm;
  private left: Arm;
  private reachT = -1;
  private holder = new THREE.Group();
  private card: HeldCard;
  private bookHolder = new THREE.Group();
  private book: OpenBook | null = null;
  private carryK = 0;
  private sway = new THREE.Vector2();
  private last: { yaw: number; pitch: number } | null = null;
  private air = 0;
  private walk = 0;
  private ladderK = 0;
  private lights: [THREE.Light, number][] = [];
  private lightLevel = 1;
  private emoting: { emote: Emote; t: number } | null = null;
  private shirt: string;
  private skinTone: string;
  private gun: { mount: THREE.Group; pivot: THREE.Group; prop: THREE.Group; muzzle: Muzzle; pose: Readonly<GunPose>; onFinger: number } | null = null;
  private wand: { mount: THREE.Group; twirl: THREE.Group; item: Wand; pose: Readonly<WandPose> } | null = null;
  private readonly life = new HandLife();
  private lumosOn = false;
  private lumosK = 0;
  constructor(shirt: string, skin: string) {
    void ((this.shirt = shirt),
    (this.skinTone = skin),
    (this.sleeve = handMaterial(shirt, 'fabric')),
    (this.skin = toonUnique(skin)),
    (this.glove = handMaterial(GLOVE, 'rubber')),
    (this.cuffMat = handMaterial(CUFF, 'metal')),
    (this.pinwheel = toonUnique('#ee6018')));
    this.glove.vertexColors = true;
    void (this.pinwheel.emissive.set('#5a2408'), (this.pinwheel.userData.outlineParameters = { visible: false }));
    const sun = new THREE.DirectionalLight('#fff1d6', 2);
    sun.position.set(-0.6, 1.4, 0.9);
    for (const l of [new THREE.HemisphereLight('#fff5e6', '#c9a27a', 1.5), new THREE.AmbientLight('#ffffff', 0.5), sun]) void (this.scene.add(l), this.lights.push([l, l.intensity]));
    void ((this.right = this.arm(1)), (this.left = this.arm(-1)), (this.holder.rotation.x = -0.35), this.scene.add(this.holder), (this.card = new HeldCard(this.holder, 0.24)), (this.bookHolder.rotation.x = -0.8));
    void (this.bookHolder.scale.setScalar(0.7), this.scene.add(this.bookHolder));
  }
  wandTip(out: THREE.Vector3): THREE.Vector3 | null {
    return !this.wand ? null : (this.right.group.updateMatrixWorld(true), this.wand.item.tip.getWorldPosition(out));
  }
  wandDir(out: THREE.Vector3): THREE.Vector3 | null {
    return !this.wand ? null : (this.right.group.updateMatrixWorld(true), out.set(0, 0, 1).transformDirection(this.wand.item.group.matrixWorld));
  }
  setLumos(on: boolean) {
    this.lumosOn = on;
  }
  get lumos(): number {
    return this.lumosK;
  }
  muzzleTip(out: THREE.Vector3): THREE.Vector3 | null {
    return !this.gun ? null : (this.right.group.updateMatrixWorld(true), this.gun.muzzle.group.localToWorld(out.set(0, 0, 0.12)));
  }
  setColor(shirt: string) {
    void ((this.shirt = shirt), this.paint());
  }
  setSkin(skin: string) {
    void ((this.skinTone = skin), this.paint());
  }
  private paint() {
    void (this.sleeve.color.set(this.shirt), this.skin.color.set(this.skinTone), this.glove.color.set(GLOVE), this.cuffMat.color.set(CUFF));
  }
  setLight(level: number) {
    const k = 0.25 + 0.75 * level;
    if (Math.abs(k - this.lightLevel) < 0.01) return;
    this.lightLevel = k;
    for (const [l, full] of this.lights) l.intensity = full * k;
  }
  setAspect(aspect: number) {
    void ((this.camera.aspect = aspect), this.camera.updateProjectionMatrix());
  }
  reach() {
    this.reachT = 0;
  }
  carry(card: CarriedIssue | null) {
    const was = this.card.held;
    this.card.set(card);
    if (!was) this.carryK = 0;
  }
  read(on: boolean) {
    if (on === !!this.book) return;
    if (on) void ((this.book = new OpenBook()), this.bookHolder.add(this.book.group), (this.carryK = 0));
    else if (this.book) void (this.bookHolder.remove(this.book.group), this.book.dispose(), (this.book = null));
    this.holder.visible = !on;
  }
  turnPage() {
    this.book?.turn();
  }
  emote(id: EmoteId) {
    const emote = EMOTE_BY_ID.get(id);
    this.emoting = emote ? { emote, t: 0 } : null;
  }
  setGunPose(pose: Readonly<GunPose> | null) {
    if (this.gun && !pose) {
      disposeGun(this.gun.prop);
      this.gun.mount.removeFromParent();
      this.gun = null;
      for (const arm of [this.right, this.left]) {
        arm.forearm.quaternion.identity();
        arm.liner.visible = false;
      }
      gunLight(0, 0);
    }
    if (!pose) return;
    if (this.gun) {
      this.gun.pose = pose;
      return;
    }
    const mount = new THREE.Group();
    this.emoting = null;
    mount.rotation.y = Math.PI;
    const pivot = new THREE.Group();
    pivot.position.copy(SPIN_AT);
    const prop = magnum();
    const muzzle = new Muzzle();
    void (prop.position.copy(SPIN_AT).negate(), prop.add(muzzle.group), pivot.add(prop), mount.add(pivot), this.right.group.add(mount), (this.gun = { mount, pivot, prop, muzzle, pose, onFinger: pose.finger }));
  }
  setWandPose(pose: Readonly<WandPose> | null) {
    if (this.wand && !pose)
      void (this.wand.item.dispose(), this.wand.mount.removeFromParent(), (this.wand = null), (this.right.glove.group.rotation.y = 0), this.right.glove.group.position.set(0, 0, 0), (this.lumosOn = false), (this.lumosK = 0));
    if (!pose) return;
    if (this.wand) {
      this.wand.pose = pose;
      return;
    }
    const glove = this.right.glove;
    glove.shape(SHAPES.wand, true);
    const mount = new THREE.Group();
    void ((mount.name = 'wand-mount'), mount.position.copy(WAND_GRIP_AT));
    const z = WAND_GRIP_AXIS.clone().normalize();
    const y = new THREE.Vector3(0, 1, 0);
    const x = new THREE.Vector3().crossVectors(y, z).normalize();
    mount.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    const twirl = new THREE.Group();
    const item = new Wand();
    void ((item.group.rotation.z = WAND_HOLD.spin), twirl.add(item.group), mount.add(twirl), glove.group.add(mount), (this.wand = { mount, twirl, item, pose }));
  }
  fireGun(superShot = false) {
    this.gun?.muzzle.fire(superShot);
  }
  private arm(side: 1 | -1): Arm {
    const group = new THREE.Group();
    const forearm = new THREE.Group();
    forearm.position.copy(WRIST_AT);
    group.add(forearm);
    const sleeve = new THREE.CapsuleGeometry(0.058, 0.42, 6, 14).rotateX(Math.PI / 2);
    forearm.add(mesh(knitUV(sleeve, 0.364, 0.602), this.sleeve, 0, 0, 0.34 - WRIST_AT.z));
    forearm.add(mesh(new THREE.CylinderGeometry(0.044, 0.04, 0.025, 28).rotateX(Math.PI / 2), this.cuffMat, 0, 0, 0.07 - WRIST_AT.z));
    const liner = new THREE.Group();
    const fabric = knitUV(new THREE.SphereGeometry(0.029, 24, 12), 0.182, 0.091);
    fabric.setAttribute('color', new THREE.BufferAttribute(new Float32Array(fabric.getAttribute('position').count * 3).fill(0.74), 3));
    const seal = mesh(fabric, this.glove);
    seal.scale.z = 0.7;
    liner.add(seal, mesh(new THREE.CylinderGeometry(0.043, 0.042, 0.0025, 28).rotateX(Math.PI / 2), gunMaterial('GunOrange', false), 0, 0, 0.019));
    liner.visible = false;
    forearm.add(liner);
    const glove = new Glove(side, { glove: this.glove, steel: this.cuffMat, pinwheel: this.pinwheel });
    group.add(glove.group);
    const base = new THREE.Vector3(side * 0.25, -0.185, -0.44);
    const baseRot = new THREE.Euler(0.2, side * 0.22, side * -0.25);
    return group.position.copy(base), group.rotation.copy(baseRot), this.scene.add(group), { group, forearm, liner, base, baseRot, side, glove };
  }
  get fidgeting(): HandFidgetId | null {
    return this.life.fidgeting;
  }
  fidget(id: HandFidgetId, lead?: 1 | -1): boolean {
    return this.life.fidget(id, lead);
  }
  private context(): HandContext {
    if (this.ladderK > 0.05 || this.emoting || this.reachT >= 0 || this.book) return 'none';
    return this.wand ? 'wand' : this.gun ? 'gun' : this.card.held ? 'carry' : 'free';
  }
  update(dt: number, t: number, s: HandsInput): HandCue[] {
    if (this.last && dt > 0) {
      const dyaw = Math.atan2(Math.sin(s.yaw - this.last.yaw), Math.cos(s.yaw - this.last.yaw));
      const dpitch = s.pitch - this.last.pitch;
      const tx = THREE.MathUtils.clamp((dyaw / dt) * 0.012, -0.05, 0.05);
      const ty = THREE.MathUtils.clamp((-dpitch / dt) * 0.01, -0.04, 0.04);
      void ((this.sway.x += (tx - this.sway.x) * Math.min(1, dt * 10)), (this.sway.y += (ty - this.sway.y) * Math.min(1, dt * 10)));
    }
    void ((this.last = { yaw: s.yaw, pitch: s.pitch }), (this.air += ((s.airborne && !s.grip ? 1 : 0) - this.air) * Math.min(1, dt * 8)), (this.ladderK += ((s.grip === 'ladder' ? 1 : 0) - this.ladderK) * Math.min(1, dt * 10)));
    this.walk += ((s.walking ? 1 : 0) - this.walk) * Math.min(1, dt * 8);
    const cues = this.life.update(dt, t, {
      context: this.context(),
      disturbed: s.walking || s.airborne || s.armBusy || s.jitter > 0 || this.reachT >= 0 || !!this.emoting || !!s.grip,
      still: s.still,
      fidgets: s.fidgets,
      resting: s.resting,
      walking: s.walking,
      running: s.running,
      airborne: s.airborne && !s.grip,
      stride: s.walkPhase,
      swayX: this.sway.x,
      swayY: this.sway.y,
    });
    const breathe = Math.sin(t * 1.7) * 0.004;
    const step = Math.sin(s.walkPhase) * this.walk;
    const bounce = Math.sin(s.walkPhase * 2) * 0.006 * this.walk;
    const k = this.reachT >= 0 ? reachCurve(this.reachT / REACH_TIME) : 0;
    if (this.reachT >= 0) {
      this.reachT += dt;
      if (this.reachT >= REACH_TIME) this.reachT = -1;
    }
    const shake = s.jitter * 0.004;
    this.carryK += ((this.card.held || this.book ? 1 : 0) - this.carryK) * Math.min(1, dt * 7);
    const carry = this.carryK;
    for (const [arm, side] of [
      [this.right, 1],
      [this.left, -1],
    ] as const) {
      const p = arm.group.position.copy(arm.base);
      void ((p.x += this.sway.x + side * this.air * 0.03 + step * 0.008), (p.y += this.sway.y + breathe + bounce + this.air * 0.05), (p.z += side * step * 0.025), (p.x += shake * Math.sin(t * 97 + side)));
      void ((p.y += shake * Math.sin(t * 131 + side * 2)), arm.group.rotation.copy(arm.baseRot), (arm.group.rotation.x += this.air * 0.2), (p.x -= side * 0.08 * carry), (p.z -= 0.03 * carry));
      arm.group.rotation.z += side * 0.35 * carry;
    }
    const climb = Math.sin(s.walkPhase);
    for (const [arm, side] of [
      [this.right, 1],
      [this.left, -1],
    ] as const) {
      const g = arm.group;
      const lk = this.ladderK;
      void ((g.position.x += (side * 0.19 - g.position.x) * lk), (g.position.y += (0.06 + side * climb * 0.09 - g.position.y) * lk), (g.position.z += (-0.46 - g.position.z) * lk), (g.rotation.x += -0.55 * lk));
    }
    for (const arm of [this.right, this.left]) {
      const { group, side, glove } = arm;
      const o = side === 1 ? this.life.right.offset : this.life.left.offset;
      void ((group.position.x -= side * o.x), (group.position.y += o.y), (group.position.z += o.z));
      void ((group.rotation.x += o.pitch), (group.rotation.y += side * o.yaw), (group.rotation.z += side * o.tilt));
      glove.flex = o;
    }
    this.holder.position.set(this.sway.x + step * 0.008, this.sway.y + breathe + bounce + this.air * 0.05 - 0.115 - 0.3 * (1 - carry) + this.life.right.offset.y, -0.5);
    if (this.book) void (this.bookHolder.position.set(this.holder.position.x, this.holder.position.y, -0.48), this.book.update(dt));
    const r = this.right.group;
    void ((r.position.x -= 0.16 * k), (r.position.y += 0.09 * k), (r.position.z -= 0.2 * k), (r.rotation.x += 0.3 * k), (r.rotation.y += 0.15 * k), (r.rotation.z += 0.22 * k), (this.left.group.position.y -= 0.025 * k));
    this.left.group.position.z += 0.03 * k;
    const l = this.left.group;
    void (this.right.glove.shape(this.life.shape(1, this.rightShape(k))), this.left.glove.shape(this.life.shape(-1, this.leftShape())), this.right.glove.update(dt), this.left.glove.update(dt));
    if (!this.wand) this.turnWrist(this.right, this.life.right.offset);
    this.turnWrist(this.left, this.life.left.offset);
    for (const [arm, { offset }] of [
      [this.right, this.life.right],
      [this.left, this.life.left],
    ] as const)
      this.dropElbow(arm, offset.elbow);
    if (this.gun) this.gunStep(dt, r, l);
    if (this.wand) this.wandStep(dt, r, l);
    if (this.emoting) this.emoteStep(dt, l);
    return cues;
  }
  private rightShape(reach: number): HandShape {
    const g = this.gun;
    if (g) return g.pose.bare > 0 ? SHAPES.relaxed : gunHand(g.onFinger);
    if (this.wand) return SHAPES.wand;
    const both = this.bothShape();
    if (both) return both;
    switch (this.emoting?.emote.id) {
      case 'wave':
      case 'facepalm':
        return SHAPES.open;
      case 'thumbs':
        return SHAPES.thumbsUp;
      case 'clap':
        return SHAPES.flat;
      case 'dance':
        return SHAPES.fist;
      case 'point':
        return SHAPES.point;
    }
    return reach > 0.05 ? SHAPES.press : SHAPES.relaxed;
  }
  private leftShape(): HandShape {
    const both = this.bothShape();
    if (both) return both;
    const g = this.gun;
    if (g && g.pose.left > 0.15) return g.pose.dial > 0 ? SHAPES.cup : SHAPES.cylinder;
    const id = this.emoting?.emote.id;
    return id === 'clap' ? SHAPES.flat : id === 'dance' ? SHAPES.fist : SHAPES.relaxed;
  }
  private bothShape(): HandShape | null {
    return this.ladderK > 0.5 ? SHAPES.rung : this.card.held || this.book ? SHAPES.pinch : null;
  }
  private turnWrist({ glove, side }: Arm, { bend, swing }: { bend: number; swing: number }) {
    const { group } = glove;
    void (group.rotation.set(bend, side * swing, group.rotation.z, 'ZYX'), wristTurned.copy(WRIST_AT).applyQuaternion(group.quaternion));
    group.position.copy(WRIST_AT).sub(wristTurned);
  }
  // The cuff pivots at the wrist, keeping the sleeve connected to an elbow
  // below the frame even when the palm turns across the camera.
  private bendWrist(arm: Arm, amount: number) {
    arm.liner.visible = amount > 0;
    this.dropElbow(arm, Math.max(amount, (arm.side === 1 ? this.life.right : this.life.left).offset.elbow));
  }
  private dropElbow({ group, forearm, side }: Arm, amount: number) {
    if (amount <= 0) {
      forearm.quaternion.identity();
      return;
    }
    const wrist = wristTurned.copy(WRIST_AT).applyQuaternion(group.quaternion).add(group.position);
    const dir = aimDir
      .set(side * 0.39, -0.46, -0.17)
      .sub(wrist)
      .normalize();
    dir.applyQuaternion(handTurn.copy(group.quaternion).invert());
    forearm.quaternion.identity().slerp(turnQ.setFromUnitVectors(along.set(0, 0, 1), dir), amount);
  }
  private gunStep(dt: number, r: THREE.Group, l: THREE.Group) {
    const g = this.gun!;
    const p = g.pose;
    // Change grips below the bottom edge, not on a visible resting glove.
    g.mount.visible = p.bare === 0 || p.out > 0.25;
    if (!g.mount.visible) {
      r.position.y -= 0.4 * (1 - p.bare);
      this.bendWrist(this.right, 0);
      this.bendWrist(this.left, 0);
      return;
    }
    const down = 1 - p.out;
    const bob = r.position.y - this.right.base.y;
    r.position.x += -0.024 + p.x + 0.09 * down;
    r.position.y += 0.013 + p.y - 0.4 * down + p.kick * 0.046;
    r.position.z += -0.008 + p.z + 0.08 * down + p.kick * 0.043;
    const idle = this.life.right.offset;
    r.rotation.set(0.165 + p.pitch + idle.pitch - 0.85 * down + p.kick * 0.28 + bob * 0.65, 0.43 + p.yaw + idle.yaw - 0.25 * down + this.sway.x * 1.2, -0.15 + p.roll + idle.tilt + this.sway.x * 1.8);
    this.bendWrist(this.right, p.out);
    r.updateMatrixWorld(true);
    g.onFinger += (p.finger - g.onFinger) * (1 - Math.exp(-dt * 39));
    void (this.right.glove.shape(gunHand(g.onFinger), true), this.right.glove.gunMount(g.onFinger, g.mount.position));
    if (p.lift) {
      g.mount.position.x -= Math.min(p.lift, TOSS_SLIDE);
      const up = p.lift - TOSS_SLIDE;
      if (up > 0) g.mount.position.add(lift.set(0, up, 0).applyQuaternion(handTurn.copy(r.quaternion).invert()));
    }
    gunLight(p.sweep, p.glow);
    void (g.pivot.rotation.set(p.spin, p.turn, p.tilt), setCylinder(g.prop, p.crane, p.cylinder, p.dial), (l.position.y -= 0.2 * p.out));
    if (p.left > 0) {
      const prop = g.prop;
      prop.updateWorldMatrix(true, false);
      const drum = prop.worldToLocal(prop.getObjectByName('gun-drum')!.getWorldPosition(lift));
      const hinge = prop.worldToLocal(prop.getObjectByName('gun-crane')!.getWorldPosition(away));
      void (away.set(drum.x - hinge.x, drum.y - hinge.y, 0).normalize(), along.set(-away.y, away.x, 0), drum.addScaledVector(away, CYLINDER_PALM).addScaledVector(along, -p.palm * 0.03));
      void (palmAt.makeBasis(along, away, back).setPosition(drum).premultiply(prop.matrixWorld), palmAt.decompose(lift, handTurn, scale), l.position.lerp(lift, p.left), l.quaternion.slerp(handTurn, p.left));
      l.position.y += 0.17 * p.left * (1 - p.left);
    }
    this.bendWrist(this.left, p.left);
    g.muzzle.update(dt);
  }
  private wandStep(dt: number, r: THREE.Group, l: THREE.Group) {
    const w = this.wand!;
    const p = w.pose;
    const down = 1 - p.out;
    const glove = this.right.glove;
    void (glove.shape(SHAPES.wand, true), (glove.group.rotation.order = 'ZYX'), (glove.group.rotation.y = THREE.MathUtils.clamp(p.pitch * WRIST, -WRIST_FORWARD, WRIST_BACK)), glove.group.updateMatrix());
    void (wristTurned.copy(WRIST_AT).applyQuaternion(glove.group.quaternion), glove.group.position.copy(WRIST_AT).sub(wristTurned), (this.lumosK += ((this.lumosOn ? 1 : 0) - this.lumosK) * Math.min(1, dt * LUMOS_RATE)));
    const sway = r.position.clone().sub(this.right.base);
    const idle = this.life.right.offset;
    const pitch = p.pitch + idle.pitch;
    const yaw = p.yaw + idle.yaw;
    const grip = lift.copy(WAND_HOLD.grip).add(sway);
    void ((grip.x += p.x + 0.06 * down), (grip.y += p.y - 0.42 * down), (grip.z += p.z + 0.12 * down), aimDir.copy(WAND_HOLD.dir), aimDir.applyAxisAngle(camX, pitch - 1.1 * down), sideAxis.copy(upAxis));
    void (aimDir.applyAxisAngle(sideAxis, yaw), palmDir.copy(WAND_HOLD.palm).applyAxisAngle(sideAxis, yaw), palmDir.applyAxisAngle(aimDir, -p.roll - idle.tilt), glove.group.updateMatrix());
    void (wandAxis.copy(WAND_GRIP_AXIS).applyQuaternion(glove.group.quaternion).normalize(), palmInArm.set(0, -1, 0).applyQuaternion(glove.group.quaternion));
    void (turnQ.setFromRotationMatrix(frame(basisA, wandAxis, palmInArm)).invert(), r.quaternion.setFromRotationMatrix(frame(basisB, aimDir, palmDir)).multiply(turnQ));
    void (gripInArm.copy(WAND_GRIP_AT).applyMatrix4(glove.group.matrix).applyQuaternion(r.quaternion), r.position.copy(grip).sub(gripInArm), r.updateMatrixWorld(true), (w.twirl.rotation.y = p.twirl + idle.twirl));
    void ((l.position.y -= 0.2 * p.out), w.item.update(dt, { spin: p.spin, glow: p.glow, charge: p.charge, lumos: this.lumosK }));
  }
  private emoteStep(dt: number, l: THREE.Group) {
    const e = this.emoting!;
    e.t += dt;
    const u = e.t;
    const { seconds, id } = e.emote;
    if (u >= seconds) {
      this.emoting = null;
      return;
    }
    const k = emoteEnvelope(u, seconds);
    const r = this.right.group;
    switch (id) {
      case 'wave':
        r.position.x += (-0.09 + Math.sin(u * 12) * 0.035) * k;
        r.position.y += 0.2 * k;
        r.rotation.x += 0.9 * k;
        r.rotation.z += Math.sin(u * 12) * 0.35 * k;
        break;
      case 'thumbs':
        r.position.x -= 0.13 * k;
        r.position.y += (0.12 + Math.exp(-u * 3) * Math.sin(u * 14) * 0.03) * k;
        r.rotation.z += 0.25 * k;
        break;
      case 'clap': {
        const c = 0.5 - 0.5 * Math.cos(u * 19);
        for (const [g, side] of [
          [r, 1],
          [l, -1],
        ] as const)
          void ((g.position.x -= side * (0.1 + 0.085 * c) * k), (g.position.y += 0.06 * k), (g.rotation.z += side * 0.9 * k));
        break;
      }
      case 'dance': {
        const s = Math.sin(u * Math.PI * 2);
        void ((r.position.y += (0.1 + 0.1 * s) * k), (l.position.y += (0.1 - 0.1 * s) * k), (r.position.x += s * 0.03 * k), (l.position.x += s * 0.03 * k));
        break;
      }
      case 'point': {
        const jab = 1 + Math.exp(-u * 4) * Math.sin(u * 16) * 0.15;
        void ((r.position.x -= 0.16 * k), (r.position.y += 0.09 * k), (r.position.z -= 0.2 * k * jab), (r.rotation.x += 0.3 * k), (r.rotation.y += 0.15 * k));
        break;
      }
      case 'facepalm':
        r.position.x -= 0.12 * k;
        r.position.y += (0.17 + Math.sin(u * 5) * 0.01) * k;
        r.position.z += 0.2 * k;
        r.rotation.x += 0.9 * k;
        break;
    }
  }
}
function frame(out: THREE.Matrix4, a: THREE.Vector3, b: THREE.Vector3): THREE.Matrix4 {
  const x = a.clone().normalize();
  const y = b.clone().addScaledVector(x, -b.dot(x)).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return out.makeBasis(x, y, z);
}
