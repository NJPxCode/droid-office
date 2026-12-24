import * as THREE from 'three';
import { buildProceduralWorkerRig, fillWorkerModel, FOOT_LOCAL_L, getWorkerModel, PUPIL_LOCAL_L, PUPIL_LOCAL_R, registerWaitingWorker, SHIN_LOCAL_L, unregisterWaitingWorker, WORKER_PIVOTS } from '../character/worker-model';
import { toonUnique } from '../toon';

export type BlissMove = 'type' | 'wave' | 'jump' | 'float' | 'dance' | 'reach';
const { sin, cos, PI, atan2, acos, hypot, max, abs } = Math;
const { smoothstep, clamp, euclideanModulo } = THREE.MathUtils;
const TAU = PI * 2;
const up = new THREE.Vector3(0, 1, 0);
const hips = new THREE.Vector3(0, WORKER_PIVOTS.thighL.y, WORKER_PIVOTS.thighL.z);
const thighLength = SHIN_LOCAL_L.length();
const shinLength = FOOT_LOCAL_L.length();
const thighRest = atan2(-SHIN_LOCAL_L.z, -SHIN_LOCAL_L.y);
const shinRest = atan2(-FOOT_LOCAL_L.z, -FOOT_LOCAL_L.y);

function stageRig(color: string) {
  // Use the office skeleton directly so a performer never enters the worker,
  // task, label or visit lifecycles.
  const joints = {
    body: new THREE.Group(),
    chassis: new THREE.Group(),
    rotor: new THREE.Group(),
    head: new THREE.Group(),
    headShell: new THREE.Group(),
    armL: new THREE.Group(),
    armR: new THREE.Group(),
    upperArmL: new THREE.Group(),
    upperArmR: new THREE.Group(),
    forearmL: new THREE.Group(),
    forearmR: new THREE.Group(),
    thighL: new THREE.Group(),
    thighR: new THREE.Group(),
    upperLegL: new THREE.Group(),
    upperLegR: new THREE.Group(),
    shinL: new THREE.Group(),
    shinR: new THREE.Group(),
    lowerLegL: new THREE.Group(),
    lowerLegR: new THREE.Group(),
    footL: new THREE.Group(),
    footR: new THREE.Group(),
  };
  const skin = toonUnique(color, 'ceramic');
  const rig = { ...joints, skin, ...buildProceduralWorkerRig(joints, skin, color) };
  const model = { fillModel: () => fillWorkerModel({ ...rig, bulbMesh: rig.bulb.mesh }) };
  if (getWorkerModel()) model.fillModel();
  else registerWaitingWorker(model);
  return { ...rig, model };
}
type Rig = ReturnType<typeof stageRig>;

// Solve the boot target in the platform's frame. Roll the leg plane toward
// the ankle, bend forward at the knee and cancel the torso's sway and twist.
const hip = new THREE.Vector3();
const orientation = new THREE.Quaternion();
const joint = new THREE.Euler();
function plant(rig: Rig, side: number, x: number, y: number, z: number, toe: number) {
  const thigh = side < 0 ? rig.thighL : rig.thighR;
  const shin = side < 0 ? rig.shinL : rig.shinR;
  const foot = side < 0 ? rig.footL : rig.footR;
  hip.copy(thigh.position).applyQuaternion(rig.body.quaternion).add(rig.body.position);
  const dx = x - hip.x;
  const dy = y - hip.y;
  const dz = z - hip.z;
  const d = clamp(hypot(dx, dy, dz), abs(thighLength - shinLength) + 0.001, thighLength + shinLength);
  const bend = acos(clamp((d * d - thighLength ** 2 - shinLength ** 2) / (2 * thighLength * shinLength), -1, 1));
  const roll = atan2(dx, -dy);
  const pitch = atan2(-dz, hypot(dx, dy)) - atan2(shinLength * sin(bend), thighLength + shinLength * cos(bend)) - thighRest;
  orientation.setFromEuler(joint.set(pitch, 0, roll, 'ZXY'));
  thigh.quaternion.copy(rig.body.quaternion).invert().multiply(orientation);
  shin.rotation.x = bend + thighRest - shinRest;
  orientation.multiply(shin.quaternion).invert();
  foot.quaternion.setFromEuler(joint.set(toe, side * 0.12, 0, 'YXZ')).premultiply(orientation);
}

function gesture(rig: Rig, move: BlissMove, side: number, beat: number, energy: number, flight: number) {
  const arm = side < 0 ? rig.armL : rig.armR;
  const elbow = side < 0 ? rig.forearmL : rig.forearmR;
  const phase = PI * beat;
  const alternating = side * sin(phase);
  switch (move) {
    case 'type': {
      const tap = side * sin(4 * phase);
      arm.rotation.set(-0.65 + 0.08 * tap, 0, 0);
      elbow.rotation.set(-0.98 + 0.19 * tap, 0, -side * 0.38);
      break;
    }
    case 'wave': {
      const crest = 0.5 + 0.5 * sin(0.5 * phase - side * 0.55);
      arm.rotation.set(-0.22 - 2.54 * crest, 0, side * (1.3 - 0.93 * crest));
      elbow.rotation.set(-0.47, 0, side * 0.45 * sin(phase - 0.6));
      break;
    }
    case 'jump':
      arm.rotation.set(0.4 - 3.06 * flight, 0, side * (0.32 + 0.85 * sin(PI * flight) + 0.22 * flight));
      elbow.rotation.set(-0.88 + 0.68 * flight, 0, 0);
      break;
    case 'float':
      arm.rotation.set(-0.28 - 0.28 * sin(phase / 4), 0, side * (1.4 + 0.4 * cos(phase / 3 + side * 0.7)));
      elbow.rotation.set(-0.25, 0, side * 0.37 * sin(phase / 3 + side * 0.7));
      break;
    case 'reach': {
      const stretch = 0.5 + 0.5 * side * cos(phase / 2);
      arm.rotation.set(-1.45 - 1.54 * stretch, 0, side * (1.12 - 0.79 * stretch));
      elbow.rotation.set(-0.7 + 0.6 * stretch, 0, 0);
      break;
    }
    case 'dance': {
      // Alternate diagonal punches and a wide, double-time shoulder pop.
      const punch = smoothstep(alternating, -0.5, 0.9);
      const wide = smoothstep(-cos(phase / 4), -0.35, 0.35);
      arm.rotation.set(-0.35 - punch * (1.5 + energy) * (1 - wide), 0, side * (0.35 + wide * (0.84 + 0.31 * cos(2 * phase))));
      elbow.rotation.set(-1.39 + punch * (1.2 - wide), 0, -side * (0.48 - 0.8 * punch + 0.37 * wide * sin(2 * phase)));
      break;
    }
  }
}

function perform(rig: Rig, slot: number, shadow: THREE.MeshBasicMaterial, beat: number, energy: number, lift: number, move: BlissMove) {
  const rank = abs(slot);
  const typing = move === 'type';
  const floating = move === 'float';
  const dancing = move === 'dance';
  // A left-to-right stadium wave. On other cues the two wings follow the lead.
  const b = beat - (move === 'wave' ? slot * 0.5 : rank * 0.06);
  const phase = PI * b;
  const hit = (0.5 + 0.5 * cos(2 * phase)) ** 3;
  const sway = sin(phase * (dancing ? 1 : 0.5));
  const drive = (0.55 + energy * 0.45) * (rank ? 0.87 : 1);
  const jump = move === 'jump';
  const launch = clamp((euclideanModulo(b, 2) - 0.55) / 1.45, 0, 1);
  const flight = jump ? 4 * launch * (1 - launch) : 0;
  const spin = jump && euclideanModulo(b, 8) >= 6 ? TAU * smoothstep(launch, 0, 1) * (slot < 0 ? -1 : 1) : 0;
  const hover = lift * (1.1 - rank * 0.13 + 0.08 * sin(phase / 3 + rank));
  const height = hover + 0.55 * flight * drive;
  const bob = jump ? max(0, sin(phase * 2)) * (1 - flight) * 0.105 : (typing ? 0.014 : 0.058) * hit * drive;
  const shift = (typing ? 0.016 : 0.063) * sway * drive;
  const lean = typing ? 0.16 : floating ? -0.16 : 0.06 + bob;
  const roll = (typing ? 0.025 : 0.15) * sway * drive;
  const twist = (dancing ? 0.37 : 0.15) * sin(phase * (dancing ? 1 : 0.25) - 0.55) * drive;
  const { body, head, bulb } = rig;
  body.rotation.set(lean, twist, roll, 'YXZ');
  body.position.copy(hips).applyQuaternion(body.quaternion).negate();
  body.position.x += shift;
  body.position.y += 0.549 + height - bob;
  shadow.opacity = 0.46 / (1 + height * 4);
  for (const side of [-1, 1]) {
    const step = dancing ? max(0, side * sway) * drive : 0;
    const tuck = flight * (0.09 + side * 0.065 * sin(phase * 0.5)) + lift * (0.08 + side * 0.044 * sin(phase * 0.4));
    plant(rig, side, side * (0.164 + 0.078 * step), height + 0.08 + tuck + 0.14 * step, 0.13 * step + tuck * 0.6, 0.12 * step + tuck * 1.7);
    gesture(rig, move, side, b, energy, flight);
  }
  // On the fourth leap, turn the entire airborne pose including both boots.
  if (spin) {
    body.rotateOnWorldAxis(up, spin);
    body.position.applyAxisAngle(up, spin);
  }
  const gaze = typing ? 0.24 : floating || move === 'reach' ? -0.33 : -0.1;
  head.rotation.set(gaze + hit * drive * 0.14, -twist * 0.65 + 0.15 * cos(phase / 2), -roll * 0.6);
  const blink = smoothstep(abs(euclideanModulo(beat + slot * 1.3, 9) - 6), 0, 0.22);
  const lid = 0.08 + blink * (typing ? 0.72 : 0.91);
  const glance = (typing ? 0.007 : 0.004) * sin(phase);
  for (let i = 0; i < 2; i++) {
    rig.eyeMeshes[i].scale.y = lid;
    rig.pupilGroups[i].scale.y = lid;
    rig.pupilGroups[i].position.x = (i ? PUPIL_LOCAL_R : PUPIL_LOCAL_L).x + glance;
    rig.browMeshes[i].rotation.z = (i ? -1 : 1) * (typing ? -0.18 : 0.14 + 0.12 * hit);
  }
  rig.mouthMesh.scale.set(typing ? 1 : 1.46 - 0.56 * hit, typing ? 1 : 1.2 + hit * energy, 1);
  rig.rotor.rotation.z = -phase * 2;
  rig.skin.emissive.copy(rig.skin.color).multiplyScalar(0.18 + energy * hit * 0.32);
  bulb.mesh.scale.setScalar(1 + hit * drive * 0.31);
  bulb.mat.emissiveIntensity = 1 + 2.8 * hit;
}

function shadowTexture() {
  const size = 32;
  const pixels = new Uint8Array(size * size * 4).fill(255);
  for (let i = 0; i < size * size; i++) {
    const r = hypot((i % size) + 0.5 - size / 2, Math.floor(i / size) + 0.5 - size / 2);
    pixels[4 * i + 3] = 255 * max(0, 1 - ((2 * r) / size) ** 2) ** 2;
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export class BlissCast {
  readonly group = new THREE.Group();
  private readonly map = shadowTexture();
  private readonly stage = new THREE.PlaneGeometry(0.96, 0.53).rotateX(-PI / 2);
  private readonly dancers: { rig: Rig; slot: number; shadow: THREE.MeshBasicMaterial }[];

  constructor(colors: readonly string[]) {
    const fallback = ['#ff652b', '#35e6ff', '#ac73ff', '#ff6399', '#b3ff61'];
    this.dancers = [0, -1, 1, -2, 2].map((slot, index) => {
      const rig = stageRig(colors[index] ?? fallback[index]);
      const platform = new THREE.Group();
      platform.position.set(slot * 2.2, 0, -abs(slot) * 0.8);
      platform.rotation.y = -slot * 0.12;
      const shadow = new THREE.MeshBasicMaterial({ color: '#10091f', map: this.map, transparent: true, depthWrite: false });
      const contact = new THREE.Mesh(this.stage, shadow);
      contact.position.y = 0.004;
      platform.add(contact, rig.body);
      this.group.add(platform);
      return { rig, slot, shadow };
    });
    this.update(0, 0, 0, 'type');
  }

  update(beat: number, energy: number, lift: number, move: BlissMove) {
    for (const { rig, slot, shadow } of this.dancers) perform(rig, slot, shadow, beat, energy, lift, move);
  }

  dispose() {
    this.group.removeFromParent();
    for (const { rig, shadow } of this.dancers) {
      unregisterWaitingWorker(rig.model);
      rig.body.traverse((node) => {
        if (node instanceof THREE.Mesh) node.geometry.dispose();
      });
      rig.bulb.mat.dispose();
      rig.skin.dispose();
      shadow.dispose();
    }
    this.stage.dispose();
    this.map.dispose();
    this.group.clear();
  }
}
