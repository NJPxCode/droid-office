import * as THREE from 'three';
import { EMOTE_BY_ID, type Emote, type EmoteId } from '../../shared/emotes';
import type { CarriedIssue } from '../../shared/protocol';
import { OpenBook } from './book';
import { HeldCard } from './card';
import { REACH_TIME, emoteEnvelope, reachCurve } from './character';
import { handMaterial, knitUV } from './character/hand-material';
import { Muzzle, SPIN_AT, disposeGun, magnum, setCylinder } from './gun';
import type { GunPose } from './gun-motion';
import { Glove, gunHand, type HandShape, SHAPES, WAND_GRIP_AT, WAND_GRIP_AXIS } from './glove';
import { mesh, toonUnique } from './toon';
import { Wand } from './wand';
import type { WandPose } from './wand-motion';
export type HandsInput = { yaw: number; pitch: number; walkPhase: number; walking: boolean; airborne: boolean; jitter: number; grip?: 'ladder' | null };
const GLOVE = '#35445a';
const CUFF = '#56667f';
const TOSS_SLIDE = 0.06;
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
type Arm = { group: THREE.Group; base: THREE.Vector3; baseRot: THREE.Euler; side: 1 | -1; glove: Glove };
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
    if (this.gun && !pose) void (disposeGun(this.gun.prop), this.gun.mount.removeFromParent(), (this.gun = null));
    if (!pose) return;
    if (this.gun) {
      this.gun.pose = pose;
      return;
    }
    const mount = new THREE.Group();
    void ((mount.rotation.y = Math.PI), this.right.glove.shape(gunHand(pose.finger), true));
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
    const sleeve = new THREE.CapsuleGeometry(0.058, 0.42, 6, 14).rotateX(Math.PI / 2);
    group.add(mesh(knitUV(sleeve, 0.364, 0.602), this.sleeve, 0, 0, 0.34));
    group.add(mesh(new THREE.CylinderGeometry(0.044, 0.04, 0.025, 28).rotateX(Math.PI / 2), this.cuffMat, 0, 0, 0.07));
    const glove = new Glove(side, { glove: this.glove, steel: this.cuffMat, pinwheel: this.pinwheel });
    group.add(glove.group);
    const base = new THREE.Vector3(side * 0.25, -0.185, -0.44);
    const baseRot = new THREE.Euler(0.2, side * 0.22, side * -0.25);
    return group.position.copy(base), group.rotation.copy(baseRot), this.scene.add(group), { group, base, baseRot, side, glove };
  }
  update(dt: number, t: number, s: HandsInput) {
    if (this.last && dt > 0) {
      const dyaw = Math.atan2(Math.sin(s.yaw - this.last.yaw), Math.cos(s.yaw - this.last.yaw));
      const dpitch = s.pitch - this.last.pitch;
      const tx = THREE.MathUtils.clamp((dyaw / dt) * 0.012, -0.05, 0.05);
      const ty = THREE.MathUtils.clamp((-dpitch / dt) * 0.01, -0.04, 0.04);
      void ((this.sway.x += (tx - this.sway.x) * Math.min(1, dt * 10)), (this.sway.y += (ty - this.sway.y) * Math.min(1, dt * 10)));
    }
    void ((this.last = { yaw: s.yaw, pitch: s.pitch }), (this.air += ((s.airborne && !s.grip ? 1 : 0) - this.air) * Math.min(1, dt * 8)), (this.ladderK += ((s.grip === 'ladder' ? 1 : 0) - this.ladderK) * Math.min(1, dt * 10)));
    this.walk += ((s.walking ? 1 : 0) - this.walk) * Math.min(1, dt * 8);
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
    this.holder.position.set(this.sway.x + step * 0.008, this.sway.y + breathe + bounce + this.air * 0.05 - 0.115 - 0.3 * (1 - carry), -0.5);
    if (this.book) void (this.bookHolder.position.set(this.holder.position.x, this.holder.position.y, -0.48), this.book.update(dt));
    const r = this.right.group;
    void ((r.position.x -= 0.16 * k), (r.position.y += 0.09 * k), (r.position.z -= 0.2 * k), (r.rotation.x += 0.3 * k), (r.rotation.y += 0.15 * k), (r.rotation.z += 0.22 * k), (this.left.group.position.y -= 0.025 * k));
    this.left.group.position.z += 0.03 * k;
    const l = this.left.group;
    void (this.right.glove.shape(this.rightShape(k)), this.left.glove.shape(this.leftShape()), this.right.glove.update(dt), this.left.glove.update(dt));
    if (this.gun) this.gunStep(dt, r, l);
    if (this.wand) this.wandStep(dt, r, l);
    if (this.emoting) this.emoteStep(dt, l);
  }
  private rightShape(reach: number): HandShape {
    const g = this.gun;
    if (g) return gunHand(g.onFinger);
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
    if (g && g.pose.left > 0.25) return SHAPES.cylinder;
    const id = this.emoting?.emote.id;
    return id === 'clap' ? SHAPES.flat : id === 'dance' ? SHAPES.fist : SHAPES.relaxed;
  }
  private bothShape(): HandShape | null {
    return this.ladderK > 0.5 ? SHAPES.rung : this.card.held || this.book ? SHAPES.pinch : null;
  }
  private gunStep(dt: number, r: THREE.Group, l: THREE.Group) {
    const g = this.gun!;
    const p = g.pose;
    const down = 1 - p.out;
    void ((r.position.x += 0.05 + p.x + 0.06 * down), (r.position.y += -0.035 + p.y - 0.4 * down + p.kick * 0.09), (r.position.z += -0.06 + p.z + 0.12 * down + p.kick * 0.06));
    void (r.rotation.set(0.25 + p.pitch - 1.1 * down + p.kick * 0.18, 0.3 + p.yaw - 0.25 * down, -0.08 + p.roll), r.updateMatrixWorld(true), (g.onFinger += (p.finger - g.onFinger) * (1 - Math.exp(-dt * 30))));
    void (this.right.glove.shape(gunHand(g.onFinger), true), this.right.glove.gunMount(g.onFinger, g.mount.position));
    if (p.lift) {
      g.mount.position.x -= Math.min(p.lift, TOSS_SLIDE);
      const up = p.lift - TOSS_SLIDE;
      if (up > 0) g.mount.position.add(lift.set(0, up, 0).applyQuaternion(handTurn.copy(r.quaternion).invert()));
    }
    void (g.pivot.rotation.set(p.spin, p.turn, p.tilt), setCylinder(g.prop, p.crane, p.cylinder), (l.position.y -= 0.2 * p.out));
    if (p.left > 0) {
      const prop = g.prop;
      prop.updateMatrixWorld(true);
      const drum = prop.worldToLocal(prop.getObjectByName('gun-drum')!.getWorldPosition(lift));
      const hinge = prop.worldToLocal(prop.getObjectByName('gun-crane')!.getWorldPosition(away));
      void (away.set(drum.x - hinge.x, drum.y - hinge.y, 0).normalize(), along.set(-away.y, away.x, 0), drum.addScaledVector(away, CYLINDER_PALM).addScaledVector(along, -p.palm * 0.03));
      void (palmAt.makeBasis(along, away, back).setPosition(drum).premultiply(prop.matrixWorld), palmAt.decompose(lift, handTurn, scale), l.position.lerp(lift, p.left), l.quaternion.slerp(handTurn, p.left));
    }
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
    const grip = lift.copy(WAND_HOLD.grip).add(sway);
    void ((grip.x += p.x + 0.06 * down), (grip.y += p.y - 0.42 * down), (grip.z += p.z + 0.12 * down), aimDir.copy(WAND_HOLD.dir), aimDir.applyAxisAngle(camX, p.pitch - 1.1 * down), sideAxis.copy(upAxis));
    void (aimDir.applyAxisAngle(sideAxis, p.yaw), palmDir.copy(WAND_HOLD.palm).applyAxisAngle(sideAxis, p.yaw), palmDir.applyAxisAngle(aimDir, -p.roll), glove.group.updateMatrix());
    void (wandAxis.copy(WAND_GRIP_AXIS).applyQuaternion(glove.group.quaternion).normalize(), palmInArm.set(0, -1, 0).applyQuaternion(glove.group.quaternion));
    void (turnQ.setFromRotationMatrix(frame(basisA, wandAxis, palmInArm)).invert(), r.quaternion.setFromRotationMatrix(frame(basisB, aimDir, palmDir)).multiply(turnQ));
    void (gripInArm.copy(WAND_GRIP_AT).applyMatrix4(glove.group.matrix).applyQuaternion(r.quaternion), r.position.copy(grip).sub(gripInArm), r.updateMatrixWorld(true), (w.twirl.rotation.y = p.twirl));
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
