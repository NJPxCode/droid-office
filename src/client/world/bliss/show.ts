import * as THREE from 'three';
import { JUKEBOX } from '../../../shared/layout';
import { warmConcertShaders } from '../../shader-warmup';
import type { Remaster } from '../remaster';
import type { Sky } from '../sky';
import { preloadProps, propScene } from '../props';
import { BlissCast } from './cast';
import { Chorus } from './chorus';
import { DesktopAct, dragOffset } from './desktop';
import { Landscape } from './landscape';
import { Orbit, LightRig, Keycaps } from './rig';
import { envelope, ramp, score, type Score } from './score';
import { Terminal } from './terminal';

type Shot = [from: number, to: number, x: number, y: number, z: number, focus: number, endX: number, endY: number, endZ: number, endFocus: number];
// Dolly and crane marks in stage metres. The cuts on bars separate the floating
// desktop, floor-level tracking shots and the top-down Grand Prismatic reveal.
const shots: Shot[] = [
  [6, 16, 0, 4.4, 0.52, 4.4, 0, 1.8, 8.6, 2.6],
  [16, 22, -3, 1.1, 5.2, 1.45, 0.8, 1.7, 4.5, 1.48],
  [22, 32, 0.7, 1.6, 7.3, 2.28, -1.1, 2.8, 8.1, 2.15],
  [32, 40, -0.95, 2.8, 7.45, 2.36, 0.1, 2.2, 7.14, 2.33],
  [40, 47, 0, 2, 7.8, 2.25, 1.32, 2.1, 8.25, 2.7],
  [47, 56, 0.25, 2.65, 7.3, 2.43, 1.38, 2, 7.8, 2.25],
  [56, 64, 1.3, 2.25, 8.5, 2.06, -1.8, 1.73, 6.72, 1.82],
  [64, 80, -0.5, 2.4, 8.41, 2.5, 0, 2.7, 5.5, 2.72],
  [80, 88, 0, 2.1, 6.3, 1.82, -3.2, 4, 12, 1.57],
  [88, 96, -3.1, 0.66, 5.63, 1.16, 2.2, 0.88, 5.73, 1.23],
  [96, 112, 3, 2.1, 9.2, 1.4, -5, 4.3, 9.4, 2.12],
  [112, 128, -7, 3.3, 7.8, 2.43, 5, 1.4, 7, 1.63],
  [144, 152, 0.6, 1.8, 7.5, 2.21, 0, 2.08, 6, 2.34],
  [152, 160, -0.62, 2.6, 8.54, 2.1, 0.72, 2.84, 7.8, 2.16],
  [160, 168, 1.7, 0.48, 6.1, 1.58, 0, 1.62, 6.84, 2],
  [192, 208, 1.6, 2.25, 7.4, 2.4, 0.1, 2.45, 5.35, 2.68],
  [208, 216, 0, 3.3, 11.3, 1.7, 2.3, 1.34, 5.2, 1.26],
  [216, 224, 4.2, 1.14, 6.8, 1.54, -3, 0.55, 5.83, 1.14],
  [224, 240, -5, 3.05, 8.7, 1.68, 6.24, 5.43, 11.86, 1.77],
  [240, 248, 0.1, 1.38, 3.72, 1.44, -0.55, 1.72, 3.62, 1.38],
  [248, 258, -0.55, 1.72, 3.62, 1.38, 3.4, 4.63, 9.42, 1.74],
  [258, 266, 3.4, 4.63, 9.42, 1.74, 1.5, 15, 3.5, 0.12],
  [266, 272, 1.5, 15, 3.5, 0.12, 0, 23.5, 0.38, 0.04],
  [272, 288, -1, 1.22, 5.8, 2.82, 6, 6, 13, 2.35],
  [288, 304, 5, 1.24, 7.42, 1.8, -4.3, 2.64, 8.1, 2.1],
  [304, 312, 0, 2.88, 6.13, 2.84, 0, 2.22, 7.94, 2.25],
  [312, 320, -2.1, 1.25, 10, 2.29, 1.9, 2.73, 11.21, 2.71],
  [320, 336, 5.7, 2.83, 6.5, 1.9, -6.1, 1.22, 7.3, 1.58],
  [336, 344, -2.5, 0.45, 4.1, 1.39, 0.46, 0.75, 5, 1.47],
  [344, 360, -3, 1.7, 11, 3.13, 4, 3.26, 14.3, 3.95],
  [360, 368, 4, 3.26, 14.3, 3.95, 0, 2.62, 6.72, 2.61],
  [368, 383, 0, 2.6, 3.1, 2.6, 0, 2.6, 5.7, 2.6],
];
const { lerp } = THREE.MathUtils;
export function cameraMove(c: THREE.PerspectiveCamera, s: Score, aspect: number) {
  const { b, soft } = s;
  const close = b < 6 || b >= 383;
  const office = (b >= 128 && b < 144) || (b >= 168 && b < 192);
  c.aspect = aspect;
  c.fov = THREE.MathUtils.radToDeg(2 * Math.atan(0.429 * Math.max(1, 1.47 / aspect))) + s.kick * 1.28;
  c.updateProjectionMatrix();
  if (close) {
    const push = soft ? 0 : ramp(b, 0, 6) * (1 - ramp(b, 383, 391));
    c.position.set(JUKEBOX.x - 2.35 + push * 1.21, 1.48 - 0.28 * push, JUKEBOX.z + 0.47 * (1 - push));
    c.lookAt(JUKEBOX.x - 0.4, 1.18, JUKEBOX.z);
  } else if (office) {
    const u = b < 144 ? ramp(b, 128, 144) : ramp(b, 168, 192);
    const v = soft ? 0.5 : b < 144 ? u : 1 - u;
    c.position.set(-7.24 + 2.48 * v, 3.45 - 2.25 * v, 8.41 - 4 * v);
    c.lookAt(-6, 1.3, 0);
  } else if (soft) {
    c.position.set(0, 2.65, 9.8);
    c.lookAt(0, 2.5, 0);
  } else {
    const [start, end, x, y, z, h, x1, y1, z1, h1] = shots.find(([a, d]) => b >= a && b < d)!;
    const u = ramp(b, start, end);
    c.position.set(lerp(x, x1, u), lerp(y, y1, u), lerp(z, z1, u));
    c.lookAt(0, lerp(h, h1, u), 0);
    c.rotateZ(0.041 * Math.sin(0.31 * b) * s.energy);
  }
  return { close, office };
}
type Host = { renderer: THREE.WebGLRenderer; remaster: Remaster; scene: THREE.Scene; sky: Sky; camera: THREE.PerspectiveCamera };
export async function prepareShow(host: Host, audio: HTMLAudioElement, soft: boolean, colors: string[]) {
  await preloadProps(['bliss-crt']);
  if (!propScene('bliss-crt')) throw new Error('Concert model could not be loaded');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, 1, 0.04, 160);
  const cast = new BlissCast(colors);
  const lead = cast.group.children[0];
  const chorus = new Chorus(lead);
  const keys = new Keycaps();
  const rig = new LightRig();
  const landscape = new Landscape();
  const terminal = new Terminal();
  const desktop = new DesktopAct();
  const orbit = new Orbit();
  const sky = new THREE.HemisphereLight(0xd4ebff, 0x8d81df, 1.7);
  const key = new THREE.DirectionalLight(0xffead9, 2.35);
  key.position.set(4, 6, 5);
  const stage = new THREE.Group().add(cast.group, rig.group, ...rig.lamps);
  const performers = new THREE.Group().add(stage, chorus.group);
  scene.add(performers, key, sky, landscape.group, terminal.group, desktop.group, orbit.group, keys.group);
  const update = (s: Score, office: boolean) => {
    rig.update(s, office);
    const u = landscape.uniforms;
    u.lime.value.copy(rig.cyan);
    u.berry.value.copy(rig.pink);
    key.intensity = 1.49 + s.daylight * 0.63 + 0.51 * s.kick;
    sky.intensity = 1.32 + s.daylight * 0.31;
    landscape.update(s);
    terminal.update(s);
    desktop.update(s.time, s.b, s.soft);
    orbit.update(s);
    const alone = envelope(s.b, 238, 241, 265, 270);
    const shutdown = ramp(s.b, 365, 368);
    cast.update(s.b, s.energy, s.lift * (1 - s.giant), s.soft && s.move === 'jump' ? 'dance' : s.move);
    cast.group.visible = s.b < 368;
    lead.position.x = dragOffset(s.time);
    cast.group.children.forEach((p, i) => {
      const size = i === 0 ? 1.65 + 4.25 * s.giant : 1.21;
      const side = i % 2 ? -1 : 1;
      p.position.z = i === 0 ? -s.giant * 2.88 : -Math.ceil(i / 2) * 0.8;
      const chat = envelope(s.b, 174, 177, 179, 181);
      p.rotation.y = i === 0 ? -0.54 * chat : -side * (Math.ceil(i / 2) * 0.12 + chat * 0.78);
      if (i > 0) p.position.x = side * (Math.ceil(i / 2) * 2.2 + s.giant * 1.4);
      const nap = i === 1 ? envelope(s.time, 74.35, 76.4, 77.48, 78) : 0;
      p.rotation.z = nap * 1.54;
      p.position.y = nap * 0.36;
      p.scale.setScalar(size * (1 - shutdown) * (i === 0 ? 1 : 1 - alone));
      p.visible = p.scale.x > 0.01;
    });
    rig.group.visible = s.b < 368;
    stage.scale.setScalar(office ? 0.704 : 1);
    stage.position.set(office ? -6 : 0, office ? 0.02 : 0, 0);
    keys.update(s, cast.group.children);
    chorus.group.visible = office || (s.b >= 112 && s.b < 128) || (s.b >= 272 && s.b < 304) || (s.b >= 344 && s.b < 368);
    if (chorus.group.visible) chorus.update(s.b, office, s.soft);
  };
  // The show owns the temporary materials. Its cloned office props share the
  // original geometry with live desks and the asset cache.
  const shared = new Set<THREE.BufferGeometry>();
  for (const part of [terminal.tube.children[0], orbit.group])
    part.traverse((n) => {
      if (n instanceof THREE.Mesh) shared.add(n.geometry);
    });
  const dispose = () => {
    chorus.dispose();
    cast.dispose();
    const resources = new Set<{ dispose(): void }>();
    scene.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) resources.add(o);
      if (!(o instanceof THREE.Mesh || o instanceof THREE.Points || o instanceof THREE.Line)) return;
      if (!shared.has(o.geometry)) resources.add(o.geometry);
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        resources.add(material);
        if (material.map) resources.add(material.map);
      }
    });
    for (const r of resources) r.dispose();
    scene.clear();
  };
  try {
    const preview = score(61, soft);
    cameraMove(camera, preview, host.camera.aspect);
    update(preview, true);
    await warmConcertShaders(host.renderer, scene, camera, performers, host.scene, host.remaster.settings.msaa);
  } catch (e) {
    dispose();
    throw e;
  }
  return {
    audio,
    dispose,
    draw() {
      const s = score(audio.currentTime, soft);
      const { close, office } = cameraMove(camera, s, host.camera.aspect);
      const active = close || office ? host.scene : scene;
      const paused = host.remaster.gi.paused;
      try {
        host.remaster.gi.paused = true;
        if (!close) update(s, office);
        if (office) host.scene.add(performers);
        host.sky.shading(close);
        host.remaster.draw(active, camera);
        host.remaster.drawLabels(active, camera);
      } finally {
        if (office) scene.add(performers);
        host.remaster.gi.paused = paused;
        host.sky.shading(true);
      }
    },
  };
}
