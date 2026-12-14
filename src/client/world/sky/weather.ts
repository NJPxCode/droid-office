import * as THREE from 'three';
import { blobTexture, rand } from './atmosphere';
export type PrecipitationParts = { rainLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>; drops: Float32Array; flakes: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>; flakeState: Float32Array };
export type LightningState = { flash: number; flashes: number[]; nextFlash: number };
export function createPrecipitation(scene: THREE.Scene): PrecipitationParts {
  const RAIN = 3000;
  const drops = new Float32Array(RAIN * 4);
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RAIN * 6), 3).setUsage(THREE.DynamicDrawUsage));
  const rainLines = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: '#bcd0e6', transparent: true, opacity: 0.5, depthWrite: false }));
  void ((rainLines.frustumCulled = false), (rainLines.visible = false));
  for (let i = 0; i < RAIN; i++) drops.set([rand(-24, 24), rand(0, 26), rand(-24, 24), rand(14, 20)], i * 4);
  scene.add(rainLines);
  const SNOW = 3500;
  const flakeState = new Float32Array(SNOW * 4);
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SNOW * 3), 3).setUsage(THREE.DynamicDrawUsage));
  const flakes = new THREE.Points(snowGeo, new THREE.PointsMaterial({ size: 0.14, map: blobTexture(0.5), transparent: true, depthWrite: false, color: '#ffffff' }));
  void ((flakes.frustumCulled = false), (flakes.visible = false));
  for (let i = 0; i < SNOW; i++) flakeState.set([rand(-20, 20), rand(0, 22), rand(-20, 20), rand(0.7, 1.3)], i * 4);
  return scene.add(flakes), { rainLines, drops, flakes, flakeState };
}
export function stepLightning(state: LightningState, t: number, dt: number, storm: number, onThunder: ((delay: number, loud: number) => void) | null) {
  if (storm > 0.5 && t >= state.nextFlash) {
    if (state.nextFlash > 0) {
      state.flashes.push(t, t + rand(0.1, 0.25));
      if (Math.random() < 0.5) state.flashes.push(t + rand(0.35, 0.6));
      onThunder?.(rand(0.3, 3), rand(0.5, 1));
    }
    state.nextFlash = t + rand(6, 20);
  }
  state.flash *= Math.exp(-dt * 10);
  while (state.flashes.length && state.flashes[0] <= t) void (state.flashes.shift(), (state.flash = Math.max(state.flash, rand(0.7, 1))));
}
export function stepPrecipitation(parts: PrecipitationParts, dt: number, t: number, camPos: THREE.Vector3, street: number, storm: number, rain: number, snow: number, isSheltered: (x: number, z: number) => boolean) {
  const cx = camPos.x;
  const cz = camPos.z;
  const floor = Math.max(street, camPos.y - 12);
  const wrap = (v: number, c: number, half: number) => (v - c > half ? v - 2 * half : v - c < -half ? v + 2 * half : v);
  const rainN = Math.round((parts.drops.length / 4) * rain);
  parts.rainLines.visible = rainN > 0;
  if (rainN > 0) {
    const pos = parts.rainLines.geometry.attributes.position as THREE.BufferAttribute;
    const a = pos.array as Float32Array;
    const slant = 0.1 + 0.3 * storm;
    for (let i = 0; i < rainN; i++) {
      const d = i * 4;
      const speed = parts.drops[d + 3];
      let x = wrap(parts.drops[d] + slant * speed * dt, cx, 24);
      let y = parts.drops[d + 1] - speed * dt;
      let z = wrap(parts.drops[d + 2], cz, 24);
      if (y < floor || y > floor + 26) void ((y = y < floor && y > floor - 1 ? y + 26 : floor + rand(0, 26)), (x = cx + rand(-24, 24)), (z = cz + rand(-24, 24)));
      void ((parts.drops[d] = x), (parts.drops[d + 1] = y), (parts.drops[d + 2] = z));
      const len = isSheltered(x, z) ? 0 : 0.5;
      const o = i * 6;
      void ((a[o] = x), (a[o + 1] = y), (a[o + 2] = z), (a[o + 3] = x - slant * len), (a[o + 4] = y + len), (a[o + 5] = z));
    }
    void ((pos.needsUpdate = true), parts.rainLines.geometry.setDrawRange(0, rainN * 2));
  }
  const snowN = Math.round((parts.flakeState.length / 4) * snow);
  parts.flakes.visible = snowN > 0;
  if (snowN > 0) {
    const pos = parts.flakes.geometry.attributes.position as THREE.BufferAttribute;
    const a = pos.array as Float32Array;
    for (let i = 0; i < snowN; i++) {
      const f = i * 4;
      const speed = parts.flakeState[f + 3];
      let x = wrap(parts.flakeState[f] + Math.sin(t * 0.9 + i) * 0.3 * dt + 0.15 * dt, cx, 20);
      let y = parts.flakeState[f + 1] - speed * dt;
      let z = wrap(parts.flakeState[f + 2] + Math.cos(t * 0.7 + i * 1.3) * 0.3 * dt, cz, 20);
      if (y < floor || y > floor + 22) void ((y = y < floor && y > floor - 1 ? y + 22 : floor + rand(0, 22)), (x = cx + rand(-20, 20)), (z = cz + rand(-20, 20)));
      void ((parts.flakeState[f] = x), (parts.flakeState[f + 1] = y), (parts.flakeState[f + 2] = z));
      const o = i * 3;
      void ((a[o] = x), (a[o + 1] = isSheltered(x, z) ? -1000 : y), (a[o + 2] = z));
    }
    void ((pos.needsUpdate = true), parts.flakes.geometry.setDrawRange(0, snowN));
  }
}
