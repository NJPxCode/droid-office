import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { glyphFlat } from '../glyph3d';
import { withFinish } from '../surface';
import { setTeamKitModel } from '../team-kit';
import { mesh, roundedBox, toon, toonUnique } from '../toon';
import { mergeWorkerPaint, type WorkerPart } from '../worker-parts';
import { ledMaterial } from './crew-kit';
export const FADE_NEAR = 1.4;
export const FADE_FAR = 6.4;
export const LEVITATE_TIME = 3;
export const LEVITATE_HEIGHT = 1.4;
export function labelFade(d: number): number {
  const u = Math.min(1, Math.max(0, (d - FADE_NEAR) / (FADE_FAR - FADE_NEAR)));
  return u * u * (3 - 2 * u);
}
export const WORKER_PIVOTS = {
  neck: new THREE.Vector3(0, 0.98, 0.005),
  // Common axis of ChestPinwheel, RotorCap and TurbineHousing in the Blender model.
  rotor: new THREE.Vector3(0.048, 0.842, 0.156),
  armL: new THREE.Vector3(-0.232, 0.912, 0.005),
  armR: new THREE.Vector3(0.232, 0.912, 0.005),
  forearmL: new THREE.Vector3(-0.24, 0.708, 0.005),
  forearmR: new THREE.Vector3(0.24, 0.708, 0.005),
  thighL: new THREE.Vector3(-0.118, 0.678, 0.032),
  thighR: new THREE.Vector3(0.118, 0.678, 0.032),
  shinL: new THREE.Vector3(-0.118, 0.378, 0.024),
  shinR: new THREE.Vector3(0.118, 0.378, 0.024),
  footL: new THREE.Vector3(-0.118, 0.165, 0.015),
  footR: new THREE.Vector3(0.118, 0.165, 0.015),
  eyeL: new THREE.Vector3(-0.084, 1.106, 0.167),
  eyeR: new THREE.Vector3(0.084, 1.106, 0.167),
  pupilL: new THREE.Vector3(-0.084, 1.106, 0.172),
  pupilR: new THREE.Vector3(0.084, 1.106, 0.172),
  browL: new THREE.Vector3(-0.088, 1.168, 0.169),
  browR: new THREE.Vector3(0.088, 1.168, 0.169),
  mouth: new THREE.Vector3(0, 1.057, 0.17),
  bulb: new THREE.Vector3(0, 1.356, -0.005),
} as const;
export const EYE_LOCAL_L = WORKER_PIVOTS.eyeL.clone().sub(WORKER_PIVOTS.neck);
export const EYE_LOCAL_R = WORKER_PIVOTS.eyeR.clone().sub(WORKER_PIVOTS.neck);
export const PUPIL_LOCAL_L = WORKER_PIVOTS.pupilL.clone().sub(WORKER_PIVOTS.neck);
export const PUPIL_LOCAL_R = WORKER_PIVOTS.pupilR.clone().sub(WORKER_PIVOTS.neck);
export const BROW_LOCAL_L = WORKER_PIVOTS.browL.clone().sub(WORKER_PIVOTS.neck);
export const BROW_LOCAL_R = WORKER_PIVOTS.browR.clone().sub(WORKER_PIVOTS.neck);
export const MOUTH_LOCAL = WORKER_PIVOTS.mouth.clone().sub(WORKER_PIVOTS.neck);
export const BULB_LOCAL = WORKER_PIVOTS.bulb.clone().sub(WORKER_PIVOTS.neck);
export const FOREARM_LOCAL_L = WORKER_PIVOTS.forearmL.clone().sub(WORKER_PIVOTS.armL);
export const FOREARM_LOCAL_R = WORKER_PIVOTS.forearmR.clone().sub(WORKER_PIVOTS.armR);
export const SHIN_LOCAL_L = WORKER_PIVOTS.shinL.clone().sub(WORKER_PIVOTS.thighL);
export const SHIN_LOCAL_R = WORKER_PIVOTS.shinR.clone().sub(WORKER_PIVOTS.thighR);
export const FOOT_LOCAL_L = WORKER_PIVOTS.footL.clone().sub(WORKER_PIVOTS.shinL);
export const FOOT_LOCAL_R = WORKER_PIVOTS.footR.clone().sub(WORKER_PIVOTS.shinR);
export type WorkerModel = {
  skin: THREE.BufferGeometry;
  body: WorkerPart[];
  rotor: WorkerPart[];
  head: WorkerPart[];
  armL: WorkerPart[];
  armR: WorkerPart[];
  forearmL: WorkerPart[];
  forearmR: WorkerPart[];
  thighL: WorkerPart[];
  thighR: WorkerPart[];
  shinL: WorkerPart[];
  shinR: WorkerPart[];
  footL: WorkerPart[];
  footR: WorkerPart[];
  eyeL: THREE.BufferGeometry;
  eyeR: THREE.BufferGeometry;
  pupilL: WorkerPart[];
  pupilR: WorkerPart[];
  browL: THREE.BufferGeometry;
  browR: THREE.BufferGeometry;
  mouth: THREE.BufferGeometry;
  bulb: THREE.BufferGeometry;
};
export type ModelFillable = { fillModel(): void };
export type WorkerRigParts = {
  skin: THREE.MeshToonMaterial;
  skinMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>;
  chassis: THREE.Group;
  rotor: THREE.Group;
  headShell: THREE.Group;
  upperArmL: THREE.Group;
  upperArmR: THREE.Group;
  forearmL: THREE.Group;
  forearmR: THREE.Group;
  upperLegL: THREE.Group;
  upperLegR: THREE.Group;
  lowerLegL: THREE.Group;
  lowerLegR: THREE.Group;
  footL: THREE.Group;
  footR: THREE.Group;
  pupilGroups: [THREE.Group, THREE.Group];
  eyeMeshes: [THREE.Mesh, THREE.Mesh];
  browMeshes: [THREE.Mesh, THREE.Mesh];
  mouthMesh: THREE.Mesh;
  bulbMesh: THREE.Mesh;
};
let workerModel: WorkerModel | null = null;
const waitingWorkers = new Set<ModelFillable>();
let workerMats: Record<string, THREE.MeshToonMaterial> | null = null;
export const getWorkerModel = (): WorkerModel | null => workerModel;
export const registerWaitingWorker = (w: ModelFillable) => void waitingWorkers.add(w);
export const unregisterWaitingWorker = (w: ModelFillable) => void waitingWorkers.delete(w);
export function getWorkerMats(): Record<string, THREE.MeshToonMaterial> {
  if (workerMats) return workerMats;
  const noOutline = (m: THREE.MeshToonMaterial) => ((m.userData.outlineParameters = { visible: false }), m);
  workerMats = {
    DroidBlack: toon('#222a38'),
    DroidGraphite: toon('#45536a'),
    DroidSteel: toon('#9aaec7'),
    DroidLight: noOutline(toonUnique('#f0f6ff')),
    DroidOrange: ledMaterial(),
    DroidVisor: noOutline(toonUnique('#091c37', 'ceramic')),
    DroidRubber: toon('#131c2a', { finish: 'rubber' }),
    DroidEye: noOutline(toon('#ecf9ff', { emissive: '#a2c8ed', finish: 'ceramic' })),
    DroidPupil: noOutline(toonUnique('#0b1932', 'ceramic')),
    DroidBlush: noOutline(toon('#ff859a', { emissive: '#ab3a53' })),
  };
  return workerMats;
}
function finishJoint(parts: WorkerPart[]): WorkerPart[] {
  // Batch the GLB's interleaved structural metals before assigning their shared finish.
  const structural = (p: WorkerPart) => p.mat !== 'skin' && !p.mat.userData.outlineParameters && !p.mat.userData.remasterFinish;
  const batches = mergeWorkerPaint(parts.sort((a, b) => Number(structural(b)) - Number(structural(a))));
  for (const { mat } of batches) if (mat !== 'skin' && mat.vertexColors) withFinish(mat, 'metal');
  return batches;
}
// The exported face plates have flat cap normals even where the glass bows outward.
// Tilt just the front cap normals, leaving the animated layers and bezel in place.
function dome(geo: THREE.BufferGeometry, cx: number, cy: number, rx: number, ry: number) {
  const { position, normal } = geo.attributes;
  const n = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    if (normal.getZ(i) < 0.99) continue;
    n.set((position.getX(i) - cx) / rx, (position.getY(i) - cy) / ry, 1).normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
}
export function setWorkerModel(scene: THREE.Object3D) {
  const mats = getWorkerMats();
  const centered = (geo: THREE.BufferGeometry, pivot?: THREE.Vector3): THREE.BufferGeometry => {
    const g = geo.clone();
    if (pivot) g.translate(-pivot.x, -pivot.y, -pivot.z);
    return g;
  };
  const part = (m: THREE.Mesh, pivot?: THREE.Vector3, optic = false): WorkerPart => {
    const matName = (m.material as THREE.Material)?.name ?? '';
    const geo = centered(m.geometry, pivot);
    if (optic && matName === 'DroidLight') return { geo, mat: mats.DroidEye };
    if (matName === 'DroidVisor') dome(geo, 0, 0.128, 0.435, 0.38);
    if (matName === 'DroidPupil') dome(geo, pivot === WORKER_PIVOTS.pupilL ? 0.005 : -0.005, -0.004, 0.092, 0.105);
    return { geo, mat: matName === 'DroidSkin' ? 'skin' : (mats[matName] ?? mats.DroidGraphite) };
  };
  const next: Partial<WorkerModel> = { body: [], rotor: [], head: [], armL: [], armR: [], forearmL: [], forearmR: [], thighL: [], thighR: [], shinL: [], shinR: [], footL: [], footR: [], pupilL: [], pupilR: [] };
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const node = o.parent?.name && o.parent.name !== 'Scene' ? o.parent.name : o.name;
    switch (node) {
      case 'DroidSkin':
        next.skin = centered(o.geometry);
        break;
      case 'DroidRotor':
        next.rotor!.push(part(o, WORKER_PIVOTS.rotor));
        break;
      case 'DroidHead':
        next.head!.push(part(o, WORKER_PIVOTS.neck));
        break;
      case 'DroidArmL':
        next.armL!.push(part(o, WORKER_PIVOTS.armL));
        break;
      case 'DroidArmR':
        next.armR!.push(part(o, WORKER_PIVOTS.armR));
        break;
      case 'DroidForearmL':
        next.forearmL!.push(part(o, WORKER_PIVOTS.forearmL));
        break;
      case 'DroidForearmR':
        next.forearmR!.push(part(o, WORKER_PIVOTS.forearmR));
        break;
      case 'DroidThighL':
        next.thighL!.push(part(o, WORKER_PIVOTS.thighL));
        break;
      case 'DroidThighR':
        next.thighR!.push(part(o, WORKER_PIVOTS.thighR));
        break;
      case 'DroidShinL':
        next.shinL!.push(part(o, WORKER_PIVOTS.shinL));
        break;
      case 'DroidShinR':
        next.shinR!.push(part(o, WORKER_PIVOTS.shinR));
        break;
      case 'DroidFootL':
        next.footL!.push(part(o, WORKER_PIVOTS.footL));
        break;
      case 'DroidFootR':
        next.footR!.push(part(o, WORKER_PIVOTS.footR));
        break;
      case 'EyeL':
        next.eyeL = centered(o.geometry, WORKER_PIVOTS.eyeL);
        break;
      case 'EyeR':
        next.eyeR = centered(o.geometry, WORKER_PIVOTS.eyeR);
        break;
      case 'PupilL':
        next.pupilL!.push(part(o, WORKER_PIVOTS.pupilL, true));
        break;
      case 'PupilR':
        next.pupilR!.push(part(o, WORKER_PIVOTS.pupilR, true));
        break;
      case 'BrowL':
        next.browL = centered(o.geometry, WORKER_PIVOTS.browL);
        break;
      case 'BrowR':
        next.browR = centered(o.geometry, WORKER_PIVOTS.browR);
        break;
      case 'Mouth':
        next.mouth = centered(o.geometry, WORKER_PIVOTS.mouth);
        break;
      case 'Bulb':
        next.bulb = centered(o.geometry, WORKER_PIVOTS.bulb);
        break;
      default:
        next.body!.push(part(o));
        break;
    }
  });
  if (next.skin && next.eyeL && next.eyeR && next.pupilL?.length && next.pupilR?.length && next.browL && next.browR && next.mouth && next.bulb) {
    const model = next as WorkerModel;
    for (const eye of [model.eyeL, model.eyeR]) dome(eye, 0, 0, 0.105, 0.118);
    for (const joint of ['body', 'rotor', 'head', 'armL', 'armR', 'forearmL', 'forearmR', 'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR', 'pupilL', 'pupilR'] as const) {
      model[joint] = finishJoint(model[joint]);
    }
    workerModel = model;
    for (const w of waitingWorkers) w.fillModel();
    waitingWorkers.clear();
  }
}
export const parseWorker = (glb: ArrayBuffer): Promise<void> => new Promise((resolve, reject) => void new GLTFLoader().parse(glb, '', (gltf) => void (setWorkerModel(gltf.scene), resolve()), reject));
export const setTeamKit = (scene: THREE.Object3D) => void setTeamKitModel(scene, getWorkerMats(), WORKER_PIVOTS.neck);
export const workerReady = (): boolean => workerModel !== null;
export function proceduralWorkerSkin(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) void (parts.push(new THREE.BoxGeometry(0.08, 0.16, 0.22).translate(sx * 0.145, 0.86, 0.005)), parts.push(new THREE.BoxGeometry(0.08, 0.03, 0.22).translate(sx * 0.12, 0.7, 0.01)));
  return mergeGeometries(parts)!;
}
export function fillWorkerModel(rig: WorkerRigParts): void {
  if (!workerModel) return;
  const replaceGroup = (group: THREE.Group, parts: WorkerPart[]) => {
    for (const child of group.children) if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).geometry.dispose();
    group.clear();
    for (const p of parts) {
      const m = new THREE.Mesh(p.geo.clone(), p.mat === 'skin' ? rig.skin : p.mat);
      void ((m.castShadow = true), group.add(m));
    }
  };
  void (rig.skinMesh.geometry.dispose(), (rig.skinMesh.geometry = workerModel.skin.clone()), replaceGroup(rig.chassis, workerModel.body), replaceGroup(rig.rotor, workerModel.rotor));
  void (replaceGroup(rig.headShell, workerModel.head), replaceGroup(rig.upperArmL, workerModel.armL), replaceGroup(rig.upperArmR, workerModel.armR), replaceGroup(rig.forearmL, workerModel.forearmL));
  void (replaceGroup(rig.forearmR, workerModel.forearmR), replaceGroup(rig.upperLegL, workerModel.thighL), replaceGroup(rig.upperLegR, workerModel.thighR), replaceGroup(rig.lowerLegL, workerModel.shinL));
  void (replaceGroup(rig.lowerLegR, workerModel.shinR), replaceGroup(rig.footL, workerModel.footL), replaceGroup(rig.footR, workerModel.footR), replaceGroup(rig.pupilGroups[0], workerModel.pupilL));
  void (replaceGroup(rig.pupilGroups[1], workerModel.pupilR), rig.eyeMeshes[0].geometry.dispose(), (rig.eyeMeshes[0].geometry = workerModel.eyeL.clone()), rig.eyeMeshes[1].geometry.dispose());
  void ((rig.eyeMeshes[1].geometry = workerModel.eyeR.clone()), rig.browMeshes[0].geometry.dispose(), (rig.browMeshes[0].geometry = workerModel.browL.clone()), rig.browMeshes[1].geometry.dispose());
  void ((rig.browMeshes[1].geometry = workerModel.browR.clone()), rig.mouthMesh.geometry.dispose(), (rig.mouthMesh.geometry = workerModel.mouth.clone()), rig.bulbMesh.geometry.dispose());
  rig.bulbMesh.geometry = workerModel.bulb.clone();
}
export type ProceduralWorkerRig = {
  body: THREE.Group;
  skinMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>;
  chassis: THREE.Group;
  rotor: THREE.Group;
  head: THREE.Group;
  headShell: THREE.Group;
  bulb: { mat: THREE.MeshToonMaterial; mesh: THREE.Mesh };
  armL: THREE.Group;
  armR: THREE.Group;
  upperArmL: THREE.Group;
  upperArmR: THREE.Group;
  forearmL: THREE.Group;
  forearmR: THREE.Group;
  thighL: THREE.Group;
  thighR: THREE.Group;
  upperLegL: THREE.Group;
  upperLegR: THREE.Group;
  shinL: THREE.Group;
  shinR: THREE.Group;
  lowerLegL: THREE.Group;
  lowerLegR: THREE.Group;
  footL: THREE.Group;
  footR: THREE.Group;
  eyeMeshes: [THREE.Mesh, THREE.Mesh];
  pupilGroups: [THREE.Group, THREE.Group];
  browMeshes: [THREE.Mesh, THREE.Mesh];
  mouthMesh: THREE.Mesh;
};
export function buildProceduralWorkerRig(
  rig: Omit<ProceduralWorkerRig, 'skinMesh' | 'bulb' | 'eyeMeshes' | 'pupilGroups' | 'browMeshes' | 'mouthMesh'>,
  skin: THREE.MeshToonMaterial,
  startingBulbColor: string,
): Pick<ProceduralWorkerRig, 'skinMesh' | 'bulb' | 'eyeMeshes' | 'pupilGroups' | 'browMeshes' | 'mouthMesh'> {
  const mats = getWorkerMats();
  const skinMesh = new THREE.Mesh(proceduralWorkerSkin(), skin);
  void ((skinMesh.castShadow = true), rig.body.add(skinMesh), rig.body.add(rig.chassis), rig.chassis.add(mesh(roundedBox(0.32, 0.22, 0.24, 0.03), mats.DroidBlack, 0, 0.85, 0.005)));
  rig.chassis.add(mesh(roundedBox(0.28, 0.1, 0.22, 0.024), mats.DroidGraphite, 0, 0.67, 0.01));
  rig.rotor.position.copy(WORKER_PIVOTS.rotor);
  // The temporary chassis has no raised housing. Keep its flat glyph 1 mm above the face.
  rig.rotor.add(mesh(glyphFlat(0.082, 2), mats.DroidLight, 0, 0, 0.126 - WORKER_PIVOTS.rotor.z));
  void (rig.body.add(rig.rotor), rig.head.position.copy(WORKER_PIVOTS.neck), rig.head.add(rig.headShell), rig.headShell.add(mesh(roundedBox(0.42, 0.26, 0.29, 0.06), mats.DroidBlack, 0, 0.134, 0)));
  rig.headShell.add(mesh(roundedBox(0.33, 0.18, 0.02, 0.02), mats.DroidVisor, 0, 0.128, 0.155));
  const eyeL = mesh(new THREE.BoxGeometry(0.086, 0.098, 0.01), mats.DroidEye, EYE_LOCAL_L.x, EYE_LOCAL_L.y, EYE_LOCAL_L.z);
  const eyeR = mesh(new THREE.BoxGeometry(0.086, 0.098, 0.01), mats.DroidEye, EYE_LOCAL_R.x, EYE_LOCAL_R.y, EYE_LOCAL_R.z);
  const pupilL = new THREE.Group();
  void (pupilL.position.copy(PUPIL_LOCAL_L), pupilL.add(mesh(new THREE.BoxGeometry(0.066, 0.076, 0.008), mats.DroidPupil, 0, 0, 0)));
  const pupilR = new THREE.Group();
  void (pupilR.position.copy(PUPIL_LOCAL_R), pupilR.add(mesh(new THREE.BoxGeometry(0.066, 0.076, 0.008), mats.DroidPupil, 0, 0, 0)));
  const browL = mesh(new THREE.BoxGeometry(0.064, 0.011, 0.008), skin, BROW_LOCAL_L.x, BROW_LOCAL_L.y, BROW_LOCAL_L.z);
  const browR = mesh(new THREE.BoxGeometry(0.064, 0.011, 0.008), skin, BROW_LOCAL_R.x, BROW_LOCAL_R.y, BROW_LOCAL_R.z);
  const mouthMesh = mesh(new THREE.BoxGeometry(0.044, 0.01, 0.006), mats.DroidEye, MOUTH_LOCAL.x, MOUTH_LOCAL.y, MOUTH_LOCAL.z);
  const bulbMat = toonUnique(startingBulbColor);
  bulbMat.emissive = new THREE.Color(startingBulbColor).multiplyScalar(0.6);
  const bulb = { mat: bulbMat, mesh: mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.064, 10), bulbMat, BULB_LOCAL.x, BULB_LOCAL.y, BULB_LOCAL.z) };
  void (rig.head.add(eyeL, eyeR, pupilL, pupilR, browL, browR, mouthMesh, bulb.mesh), rig.body.add(rig.head));
  const setupArm = (arm: THREE.Group, upper: THREE.Group, forearm: THREE.Group, shoulderPos: THREE.Vector3, forearmOff: THREE.Vector3, side: number) => {
    void (arm.position.copy(shoulderPos), upper.add(mesh(new THREE.BoxGeometry(0.07, 0.18, 0.07), mats.DroidBlack, side * 0.006, -0.1, 0)), forearm.position.copy(forearmOff));
    void (forearm.add(mesh(new THREE.BoxGeometry(0.072, 0.2, 0.072), mats.DroidGraphite, 0, -0.11, 0.008)), arm.add(upper, forearm), rig.body.add(arm));
  };
  void (setupArm(rig.armL, rig.upperArmL, rig.forearmL, WORKER_PIVOTS.armL, FOREARM_LOCAL_L, -1), setupArm(rig.armR, rig.upperArmR, rig.forearmR, WORKER_PIVOTS.armR, FOREARM_LOCAL_R, 1));
  const setupLeg = (thigh: THREE.Group, upper: THREE.Group, shin: THREE.Group, lower: THREE.Group, foot: THREE.Group, hipPos: THREE.Vector3, shinOff: THREE.Vector3, footOff: THREE.Vector3) => {
    void (thigh.position.copy(hipPos), upper.add(mesh(new THREE.BoxGeometry(0.1, 0.26, 0.1), mats.DroidBlack, 0, -0.15, 0)), shin.position.copy(shinOff));
    void (lower.add(mesh(new THREE.BoxGeometry(0.088, 0.19, 0.09), mats.DroidGraphite, 0, -0.1, 0)), foot.position.copy(footOff));
    void (foot.add(mesh(new THREE.BoxGeometry(0.118, 0.075, 0.195), mats.DroidGraphite, 0, -0.042, 0.028)), shin.add(lower, foot), thigh.add(upper, shin), rig.body.add(thigh));
  };
  setupLeg(rig.thighL, rig.upperLegL, rig.shinL, rig.lowerLegL, rig.footL, WORKER_PIVOTS.thighL, SHIN_LOCAL_L, FOOT_LOCAL_L);
  setupLeg(rig.thighR, rig.upperLegR, rig.shinR, rig.lowerLegR, rig.footR, WORKER_PIVOTS.thighR, SHIN_LOCAL_R, FOOT_LOCAL_R);
  return { skinMesh, bulb, eyeMeshes: [eyeL, eyeR], pupilGroups: [pupilL, pupilR], browMeshes: [browL, browR], mouthMesh };
}
