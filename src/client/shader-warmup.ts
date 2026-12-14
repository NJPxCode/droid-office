import * as THREE from 'three';
import { LightProbeGridWebGL } from 'three/examples/jsm/lighting/LightProbeGridWebGL.js';
import { casualtyMarkers } from './world/casualties';
import { toonifyProp } from './world/factory-props';
import { BloodSpray, Muzzle, Puff, magnum } from './world/gun';
import { allocateAtlas } from './world/remaster';
import { toonUnique } from './world/toon';
import { surfaceFinish } from './world/surface';
import { teamKitStandIn } from './world/team-kit';
import { SpellBolt, SpellImpact, Sparkles, TipTrail, Wand } from './world/wand';
export const WORLD_POINT_LIGHTS = 4;
export type DrawPipeline = 'canvas' | 'float' | 'srgb';
export type OfficeCombo = { lights: number; pipeline: DrawPipeline; grid: boolean };
export type HandsCombo = { lights: 0 | 1; toneMapping: THREE.ToneMapping };
export const HAND_TONE_MAPS: readonly THREE.ToneMapping[] = [THREE.NoToneMapping, THREE.LinearToneMapping, THREE.ReinhardToneMapping, THREE.CineonToneMapping, THREE.ACESFilmicToneMapping, THREE.AgXToneMapping, THREE.NeutralToneMapping];
export function officeCombos(input: { pipelines: readonly DrawPipeline[]; grid: boolean; active: { pipeline: DrawPipeline; grid: boolean; lights: 0 | 1 } }): OfficeCombo[] {
  const pipelines = input.pipelines.includes(input.active.pipeline) ? input.pipelines : [...input.pipelines, input.active.pipeline];
  const activeGrid = input.active.pipeline === 'float' && input.grid && input.active.grid;
  const combos: OfficeCombo[] = [];
  for (const pipeline of pipelines) {
    const grid = pipeline === 'float' && input.grid;
    for (let lights = 0; lights <= WORLD_POINT_LIGHTS; lights++) combos.push({ lights, pipeline, grid });
  }
  const index = combos.findIndex((combo) => combo.lights === input.active.lights && combo.pipeline === input.active.pipeline && combo.grid === activeGrid);
  if (index >= 0) combos.push(combos.splice(index, 1)[0]);
  return combos;
}
export function handsCombos(active: THREE.ToneMapping): HandsCombo[] {
  const tones = HAND_TONE_MAPS.includes(active) ? HAND_TONE_MAPS : [...HAND_TONE_MAPS, active];
  const combos: HandsCombo[] = [];
  for (const toneMapping of tones) combos.push({ lights: 1, toneMapping }, { lights: 0, toneMapping });
  const index = combos.findIndex((combo) => combo.lights === 0 && combo.toneMapping === active);
  if (index >= 0) combos.push(combos.splice(index, 1)[0]);
  return combos;
}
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
  const superMuzzle = new Muzzle();
  void (superMuzzle.fire(true), hands.add(new Wand().group, magnum(), new Muzzle().group, superMuzzle.group, pageLeaf(true)));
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
  toneMapping: THREE.ToneMapping;
  debug: { checkShaderErrors: boolean };
  info: { programs: Array<{ isReady?: () => boolean; getUniforms?: () => unknown }> | null };
};
export type ShaderPass = { material: THREE.Material; pipeline: DrawPipeline };
export type WarmOptions = {
  renderer: ShaderCompiler;
  outline(scene: THREE.Scene, camera: THREE.Camera): void;
  world: { scene: THREE.Scene; camera: THREE.Camera; wandLight: THREE.PointLight };
  hands: { scene: THREE.Scene; camera: THREE.Camera };
  grid: THREE.Object3D | null;
  pipeline: DrawPipeline;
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
function queueCompile(pending: Promise<unknown>[], renderer: ShaderCompiler, scene: THREE.Object3D, camera: THREE.Camera) {
  const job = renderer.compileAsync(scene, camera);
  void (job.catch(() => {}), pending.push(job));
}
async function flushCompiles(pending: Promise<unknown>[], renderer: ShaderCompiler) {
  if (pending.length > 0) {
    const batch = pending.splice(0, pending.length);
    await Promise.all(batch);
  }
  await settle(renderer);
}
export async function warmOfficeShaders(opts: WarmOptions): Promise<void> {
  const { renderer, world, hands } = opts;
  const toneWas = renderer.toneMapping;
  const gridWas = opts.grid?.visible ?? false;
  const wandWas = world.wandLight.visible;
  const targets = makeTargets();
  const spares: THREE.PointLight[] = [];
  const extras: THREE.Object3D[] = [];
  let stand: { world: THREE.Group; hands: THREE.Group } | null = null;
  let probe: THREE.Object3D | null = opts.grid;
  let temporary = false;
  const handsLight = new THREE.PointLight('#ffffff', 0, 1, 2);
  void ((handsLight.name = 'shader-warmup-light'), (handsLight.visible = false));
  try {
    void ((stand = spellStandIns()), retained.push(stand.world, stand.hands));
    for (const src of opts.extras ?? []) {
      const raw = src.clone(true);
      void ((raw.name = 'shader-warmup-extra'), hideLights(raw));
      const tooned = src.clone(true);
      void (toonifyProp(tooned), (tooned.name = 'shader-warmup-extra'), hideLights(tooned), extras.push(raw, tooned));
    }
    retained.push(...extras);
    if (!probe) void ((probe = new LightProbeGridWebGL(1, 1, 1, 2, 2, 2)), (probe.name = 'shader-warmup-grid'), (probe.visible = false), (temporary = true), world.scene.add(probe));
    if (probe instanceof LightProbeGridWebGL && !probe.texture) allocateAtlas(renderer, probe);
    for (let i = 0; i < WORLD_POINT_LIGHTS - 1; i++) {
      const light = new THREE.PointLight('#fff2cc', 0, 4, 2);
      void ((light.name = 'shader-warmup-light'), (light.visible = false), world.scene.add(light), spares.push(light));
    }
    world.scene.add(stand.world, ...extras);
    const worldCombos = officeCombos({ pipelines: ['canvas', 'float'], grid: true, active: { pipeline: opts.pipeline === 'srgb' ? 'canvas' : opts.pipeline, grid: opts.grid ? gridWas : false, lights: wandWas ? 1 : 0 } });
    const screenTones = toneWas === THREE.NoToneMapping ? [toneWas] : [THREE.NoToneMapping, toneWas];
    const pending: Promise<unknown>[] = [];
    const outlinedWorld = new Set<string>();
    const restoreWorld = reveal(world.scene);
    try {
      void (world.scene.updateMatrixWorld(true), world.camera.updateMatrixWorld(true));
      for (let pass = 0; pass < screenTones.length; pass++) {
        const tone = screenTones[pass];
        const lastPass = pass === screenTones.length - 1;
        for (let i = 0; i < worldCombos.length; i++) {
          const combo = worldCombos[i];
          if (!lastPass && combo.pipeline === 'float') continue;
          const effectiveTone = combo.pipeline === 'float' ? toneWas : tone;
          const draw = combo.grid || (lastPass && i === worldCombos.length - 1);
          const outlineKey = `${combo.pipeline}:${effectiveTone}`;
          const needOutline = !outlinedWorld.has(outlineKey);
          if (draw || needOutline) await flushCompiles(pending, renderer);
          world.wandLight.visible = combo.lights > 0;
          for (let n = 0; n < spares.length; n++) spares[n].visible = n < combo.lights - 1;
          void ((probe.visible = combo.grid), (renderer.toneMapping = effectiveTone), renderer.setRenderTarget(targetFor(targets, combo.pipeline)), queueCompile(pending, renderer, world.scene, world.camera));
          if (draw || needOutline) {
            await flushCompiles(pending, renderer);
            if (draw)
              try {
                renderer.render(world.scene, world.camera);
              } catch (err) {
                console.warn('office: a shader warmup draw failed', err);
              }
            if (needOutline) void (outlinedWorld.add(outlineKey), opts.outline(world.scene, world.camera));
            await beat(opts.pulse);
          }
        }
        await flushCompiles(pending, renderer);
      }
    } finally {
      restoreWorld();
    }
    hands.scene.add(stand.hands);
    const handCombos = handsCombos(toneWas);
    const outlinedHands = new Set<THREE.ToneMapping>();
    const restoreHands = reveal(hands.scene);
    try {
      void (hands.scene.updateMatrixWorld(true), hands.camera.updateMatrixWorld(true));
      for (let i = 0; i < handCombos.length; i++) {
        const combo = handCombos[i];
        const draw = i === handCombos.length - 1;
        const needOutline = !outlinedHands.has(combo.toneMapping);
        if (draw || needOutline) await flushCompiles(pending, renderer);
        void ((renderer.toneMapping = combo.toneMapping), (handsLight.visible = combo.lights === 1));
        if (combo.lights === 1) void (hands.scene.add(handsLight), handsLight.updateMatrixWorld(true));
        else handsLight.removeFromParent();
        void (renderer.setRenderTarget(targets.screen), queueCompile(pending, renderer, hands.scene, hands.camera));
        if (draw || needOutline) {
          await flushCompiles(pending, renderer);
          if (draw)
            try {
              renderer.render(hands.scene, hands.camera);
            } catch (err) {
              console.warn('office: a shader warmup draw failed', err);
            }
          if (needOutline) void (outlinedHands.add(combo.toneMapping), opts.outline(hands.scene, hands.camera));
          await beat(opts.pulse);
        }
      }
      await flushCompiles(pending, renderer);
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
        for (const pass of passList) void ((passMesh.material = pass.material), renderer.setRenderTarget(targetFor(targets, pass.pipeline)), queueCompile(pending, renderer, passScene, passCamera));
        void (await flushCompiles(pending, renderer), await beat(opts.pulse));
      } finally {
        passMesh.geometry.dispose();
      }
    }
  } finally {
    void ((renderer.toneMapping = toneWas), (world.wandLight.visible = wandWas));
    for (const light of spares) light.removeFromParent();
    void (handsLight.removeFromParent(), stand?.world.removeFromParent(), stand?.hands.removeFromParent());
    for (const extra of extras) extra.removeFromParent();
    if (temporary) void (probe?.removeFromParent(), (probe as LightProbeGridWebGL | null)?.dispose());
    else if (opts.grid) opts.grid.visible = gridWas;
    void (renderer.setRenderTarget(null), targets.float.dispose(), targets.screen.dispose());
  }
}
export type OutlineView = { scene: THREE.Scene; camera: THREE.Camera; pipeline: DrawPipeline };
export function warmOutlines(renderer: ShaderCompiler, outline: WarmOptions['outline'], views: readonly OutlineView[]) {
  const targets = makeTargets();
  try {
    for (const view of views) {
      renderer.setRenderTarget(targetFor(targets, view.pipeline));
      const restore = reveal(view.scene);
      try {
        void (view.scene.updateMatrixWorld(true), view.camera.updateMatrixWorld(true), outline(view.scene, view.camera));
      } finally {
        restore();
      }
    }
  } finally {
    void (renderer.setRenderTarget(null), targets.float.dispose(), targets.screen.dispose());
  }
}
