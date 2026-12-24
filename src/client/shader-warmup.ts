import * as THREE from 'three';
import type { LightProbeGridWebGL } from 'three/examples/jsm/lighting/LightProbeGridWebGL.js';
import { casualtyMarkers } from './world/casualties';
import { toonifyProp } from './world/factory-props';
import { BloodSpray, Muzzle, Puff, magnum, setCylinder } from './world/gun';
import { allocateAtlas } from './world/remaster';
import { bakeRoomLight } from './world/sky/room-light';
import { toonUnique } from './world/toon';
import { surfaceFinish } from './world/surface';
import { teamKitStandIn } from './world/team-kit';
import { SpellBolt, SpellImpact, Sparkles, TipTrail, Wand } from './world/wand';
export const WORLD_POINT_LIGHTS = 4;
export type DrawPipeline = 'canvas' | 'float';
export function materialFeatures(root: THREE.Object3D): string[] {
  const found = new Set<string>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    const material = mesh.material;
    if (!material) return;
    const list = Array.isArray(material) ? material : [material];
    const normals = mesh.isMesh === true && !!mesh.geometry?.getAttribute('normal');
    for (const entry of list) {
      const bits = [entry.type];
      if (entry.transparent) bits.push('transparent');
      if ('map' in entry && (entry as THREE.MeshBasicMaterial).map) bits.push('map');
      if ('normalMap' in entry && (entry as THREE.MeshToonMaterial).normalMap) bits.push('normal');
      if ('aoMap' in entry && (entry as THREE.MeshToonMaterial).aoMap) bits.push('ao');
      if ('gradientMap' in entry && (entry as THREE.MeshToonMaterial).gradientMap) bits.push('gradient');
      if ('vertexColors' in entry && (entry as THREE.MeshBasicMaterial).vertexColors) bits.push('vertexColors');
      if (surfaceFinish(entry)) bits.push('surface');
      if (entry.userData.floorContact === true) bits.push('contact');
      if (entry.userData.wallContact === true) bits.push('wallContact');
      if (entry.blending === THREE.AdditiveBlending) bits.push('additive');
      if (entry.side === THREE.DoubleSide) bits.push('double');
      if (mesh.isMesh === true && mesh.geometry && !normals) bits.push('noNormals');
      found.add(bits.join('|'));
    }
  });
  return [...found].sort();
}
const retained: THREE.Object3D[] = [];
export const retainedStandIns = (): number => retained.length;
export function spellStandIns(): { world: THREE.Group; hands: THREE.Group } {
  const at = new THREE.Vector3(0, -40, 0);
  const world = new THREE.Group();
  const hands = new THREE.Group();
  void ((world.name = 'shader-warmup-stand-in'), (hands.name = 'shader-warmup-stand-in'), world.add(new Sparkles(at, null, { count: 1 }).group), world.add(new SpellBolt(at, new THREE.Vector3(0, -40, 1)).group));
  void (world.add(new SpellImpact(at, new THREE.Vector3(0, 1, 0), false).group), world.add(new SpellBolt(at, new THREE.Vector3(0, -40, 1), undefined, true).group));
  void (world.add(new SpellImpact(at, new THREE.Vector3(0, 1, 0), true, true).group), world.add(new TipTrail().points), world.add(new Puff(at, new THREE.Vector3(0, 1, 0)).group));
  void (world.add(new BloodSpray(at, new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1)).group), world.add(casualtyMarkers()));
  world.add(smokeWisp(), pageLeaf(false), pageLeaf(true), cord(), teamKitStandIn(dotTexture()));
  const finish = toonUnique('#ffffff', 'paint');
  finish.vertexColors = true;
  const detail = new THREE.BoxGeometry();
  detail.setAttribute('color', detail.getAttribute('normal').clone());
  world.add(new THREE.Mesh(detail, finish));
  const superMuzzle = new Muzzle();
  const sidearm = magnum();
  setCylinder(sidearm, 1, 0, 1);
  void (superMuzzle.fire(true), hands.add(new Wand().group, sidearm, new Muzzle().group, superMuzzle.group, pageLeaf(true)));
  for (const root of [world, hands])
    void (hideLights(root),
    root.traverse((object) => {
      if (isDrawable(object)) object.frustumCulled = false;
    }));
  return { world, hands };
}
function dotTexture(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  return (texture.colorSpace = THREE.SRGBColorSpace), (texture.needsUpdate = true), texture;
}
function pageLeaf(turning: boolean): THREE.Mesh {
  const material = toonUnique('#ffffff');
  material.map = dotTexture();
  if (turning) material.side = THREE.DoubleSide;
  const geometry = new THREE.BufferGeometry();
  void (geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)), geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2)));
  if (!turning) geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setIndex([0, 1, 2]);
  const mesh = new THREE.Mesh(geometry, material);
  return (mesh.name = turning ? 'shader-warmup-leaf' : 'shader-warmup-page'), mesh;
}
function smokeWisp(): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({ map: dotTexture(), color: '#dde2e8', transparent: true, depthWrite: false, opacity: 0 });
  material.userData.outlineParameters = { visible: false };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  return (mesh.name = 'shader-warmup-smoke'), mesh;
}
function cord(): THREE.LineSegments {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3));
  const line = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#2b2d42' }));
  return (line.name = 'shader-warmup-cord'), line;
}
function hideLights(root: THREE.Object3D) {
  root.traverse((object) => {
    if ((object as THREE.Light).isLight === true) object.visible = false;
  });
}
function isDrawable(object: THREE.Object3D): boolean {
  const drawable = object as THREE.Object3D & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
  return drawable.isMesh === true || drawable.isPoints === true || drawable.isLine === true || drawable.isSprite === true;
}
function reveal(root: THREE.Object3D): () => void {
  const shown: THREE.Object3D[] = [];
  const culled: { object: THREE.Object3D; frustumCulled: boolean }[] = [];
  const seen = new Set<THREE.Object3D>();
  const skip = (object: THREE.Object3D) => (object as THREE.Light).isLight === true || (object as { isLightProbeGrid?: boolean }).isLightProbeGrid === true;
  const unculled = (object: THREE.Object3D) => {
    if (!isDrawable(object) || seen.has(object)) return;
    void (seen.add(object), culled.push({ object, frustumCulled: object.frustumCulled }), (object.frustumCulled = false));
  };
  root.traverse((object) => {
    if (skip(object)) return;
    if (!object.visible) void (shown.push(object), (object.visible = true));
    unculled(object);
  });
  return () => {
    for (const entry of culled) entry.object.frustumCulled = entry.frustumCulled;
    for (const object of shown) object.visible = false;
  };
}
export type ShaderCompiler = {
  compileAsync(scene: THREE.Object3D, camera: THREE.Camera, targetScene?: THREE.Scene | null): Promise<unknown>;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
  setRenderTarget(target: THREE.WebGLRenderTarget | null): void;
  initRenderTarget(target: THREE.RenderTarget): void;
  debug: { checkShaderErrors: boolean };
  info: { programs: Array<{ isReady?: () => boolean; getUniforms?: () => unknown }> | null };
};
export type ShaderPass = { material: THREE.Material; pipeline: DrawPipeline };
export type WarmOptions = {
  renderer: ShaderCompiler & THREE.CubeCameraRenderer;
  world: { scene: THREE.Scene; camera: THREE.Camera; wandLight: THREE.PointLight };
  hands: { scene: THREE.Scene; camera: THREE.Camera };
  grid: LightProbeGridWebGL | null;
  passes?: readonly ShaderPass[];
  extras?: readonly THREE.Object3D[];
  pulse?: () => void;
};
type Targets = { screen: THREE.WebGLRenderTarget; float: THREE.WebGLRenderTarget };
function makeTargets(): Targets {
  const screen = new THREE.WebGLRenderTarget(4, 4, { type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace, depthBuffer: true });
  (screen as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
  const float = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: true });
  return { screen, float };
}
const targetFor = (targets: Targets, pipeline: DrawPipeline): THREE.WebGLRenderTarget => (pipeline === 'float' ? targets.float : targets.screen);
async function settle(renderer: ShaderCompiler) {
  const pending = () => (renderer.info.programs ?? []).filter((program) => program.isReady && !program.isReady());
  const started = Date.now();
  while (pending().length > 0 && Date.now() - started < 8000) await new Promise((resolve) => setTimeout(resolve, 10));
  for (const program of renderer.info.programs ?? []) program.getUniforms?.();
}
const beat = async (pulse?: () => void) => void void (pulse?.(), await new Promise((resolve) => setTimeout(resolve, 0)));
async function warmDraw(renderer: ShaderCompiler, view: WarmOptions['hands'], pulse?: () => void) {
  await renderer.compileAsync(view.scene, view.camera);
  await settle(renderer);
  try {
    renderer.render(view.scene, view.camera);
  } catch (err) {
    console.warn('office: a shader warmup draw failed', err);
  }
  await beat(pulse);
}
export async function warmOfficeShaders(opts: WarmOptions): Promise<void> {
  const { renderer, world, hands } = opts;
  const wandWas = world.wandLight.visible;
  const targets = makeTargets();
  const spares: THREE.PointLight[] = [];
  const extras: THREE.Object3D[] = [];
  let stand: { world: THREE.Group; hands: THREE.Group } | null = null;
  const handsLight = new THREE.PointLight('#ffffff', 0, 1, 2);
  handsLight.name = 'shader-warmup-light';
  try {
    bakeRoomLight(renderer, world.scene);
    void ((stand = spellStandIns()), retained.push(stand.world, stand.hands));
    for (const src of opts.extras ?? []) {
      const raw = src.clone(true);
      void ((raw.name = 'shader-warmup-extra'), hideLights(raw));
      const tooned = src.clone(true);
      void (toonifyProp(tooned), (tooned.name = 'shader-warmup-extra'), hideLights(tooned), extras.push(raw, tooned));
    }
    retained.push(...extras);
    if (opts.grid && !opts.grid.texture) allocateAtlas(renderer, opts.grid);
    for (let i = 0; i < WORLD_POINT_LIGHTS - 1; i++) {
      const light = new THREE.PointLight('#fff2cc', 0, 4, 2);
      void ((light.name = 'shader-warmup-light'), (light.visible = false), world.scene.add(light), spares.push(light));
    }
    world.scene.add(stand.world, ...extras);
    const restoreWorld = reveal(world.scene);
    try {
      void (world.scene.updateMatrixWorld(true), world.camera.updateMatrixWorld(true), renderer.setRenderTarget(targets.float));
      const activeLights = wandWas ? 1 : 0;
      const counts = Array.from({ length: WORLD_POINT_LIGHTS + 1 }, (_, i) => i).filter((count) => count !== activeLights);
      for (const count of [...counts, activeLights]) {
        world.wandLight.visible = count > 0;
        for (let n = 0; n < spares.length; n++) spares[n].visible = n < count - 1;
        await warmDraw(renderer, world, opts.pulse);
      }
    } finally {
      restoreWorld();
    }
    hands.scene.add(stand.hands);
    const restoreHands = reveal(hands.scene);
    try {
      void (hands.scene.updateMatrixWorld(true), hands.camera.updateMatrixWorld(true), renderer.setRenderTarget(targets.screen));
      void (hands.scene.add(handsLight), handsLight.updateMatrixWorld(true));
      await renderer.compileAsync(hands.scene, hands.camera);
      handsLight.removeFromParent();
      await warmDraw(renderer, hands, opts.pulse);
    } finally {
      restoreHands();
    }
    const passList = opts.passes ?? [];
    if (passList.length > 0) {
      const passScene = new THREE.Scene();
      const passCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const passMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
      void ((passMesh.frustumCulled = false), passScene.add(passMesh));
      try {
        const pending = passList.map((pass) => {
          passMesh.material = pass.material;
          renderer.setRenderTarget(targetFor(targets, pass.pipeline));
          return renderer.compileAsync(passScene, passCamera);
        });
        void (await Promise.all(pending), await settle(renderer), await beat(opts.pulse));
      } finally {
        passMesh.geometry.dispose();
      }
    }
  } finally {
    world.wandLight.visible = wandWas;
    for (const light of spares) light.removeFromParent();
    void (handsLight.removeFromParent(), stand?.world.removeFromParent(), stand?.hands.removeFromParent());
    for (const extra of extras) extra.removeFromParent();
    void (renderer.setRenderTarget(null), targets.float.dispose(), targets.screen.dispose());
  }
}

// A cast material needs both the arena and office variants (fog, probes and
// lights differ). Warm both on selection, before starting the audio clock.
export async function warmConcertShaders(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, cast: THREE.Group, office: THREE.Scene, samples: number) {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples });
  const previous = renderer.getRenderTarget();
  const restore = reveal(scene);
  try {
    renderer.setRenderTarget(target);
    const ready = Promise.all([renderer.compileAsync(scene, camera), renderer.compileAsync(cast, camera, office)]);
    renderer.setRenderTarget(previous);
    await ready;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    // Never leave performers in the live scene across an async boundary.
    office.add(cast);
    renderer.render(office, camera);
  } finally {
    scene.add(cast);
    renderer.setRenderTarget(previous);
    restore();
    target.dispose();
  }
}
