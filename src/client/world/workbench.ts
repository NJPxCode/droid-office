import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { restyle, toon, toonUnique } from './toon';

type Grain = 'wood' | 'fabric' | 'bronze' | 'brushed' | 'powder';
const tiles = new Map<Grain, { map: THREE.DataTexture; normalMap: THREE.DataTexture; aoMap: THREE.DataTexture }>();
const TAU = 2 * Math.PI;

function relief(kind: Grain, size: number): (x: number, y: number, noise: number) => number {
  // Sample the original phases at integer texel coordinates. Keep doubles until
  // the final height write so repeated rows and diagonals need no interpolation.
  const table = (n: number, sample: (u: number) => number) => Float64Array.from({ length: size * n }, (_, x) => sample(x / size));
  if (kind === 'brushed') {
    const shift = table(1, (u) => 0.6 * Math.cos(TAU * 3 * u));
    return (x, y, noise) => {
      const streak = Math.sin(TAU * 117 * (y / size) + shift[x]);
      return 0.68 + 0.11 * streak + 0.09 * Math.sin(TAU * ((73 * y + x) / size)) + 0.18 * noise;
    };
  }
  if (kind === 'powder') return (_, __, noise) => 0.78 + 0.42 * noise;
  if (kind === 'fabric') {
    const weave = table(1, (u) => Math.cos(TAU * 48 * u));
    const diagonal = table(2, (u) => Math.sin(TAU * 16 * u));
    return (x, y, noise) => {
      const warp = weave[x],
        weft = weave[y],
        twill = diagonal[x + y];
      return 0.63 + 0.19 * (warp + weft) + 0.14 * twill * (warp - weft) + 0.08 * twill + 0.24 * noise;
    };
  }
  if (kind === 'bronze')
    return (x, y, noise) => {
      const u = x / size,
        v = y / size;
      const r = Math.hypot(u - 0.5, v - 0.5);
      const theta = Math.atan2(v - 0.5, u - 0.5);
      const strikes = Math.sin(theta * 65 + r * 40) * Math.sin(r * 176 + Math.cos(theta * 25));
      const rim = r > 0.422 && r < 0.444;
      return (rim ? 0.24 : 0.7) + (r > 0.14 ? 0.16 * strikes : 0) + 0.09 * Math.sin(r * 800) + 0.08 * noise;
    };
  const sin = table(3, (u) => Math.sin(TAU * u));
  const cos = table(3, (u) => 0.34 * Math.cos(TAU * u));
  const phase = table(1, (u) => 2 * Math.cos(TAU * 4 * u));
  const amplitude = table(1, (u) => Math.cos(TAU * 7 * u));
  return (x, y, noise) => {
    const u = x / size,
      v = y / size;
    const knot = Math.exp(-180 * (u - 0.72) ** 2 - 350 * (v - 0.34) ** 2);
    const sweep = sin[x + 2 * y] + cos[Math.abs(3 * x - 2 * y)];
    const grain = v + 0.019 * sweep + 0.043 * knot;
    const ring = TAU * grain * 17 + 0.8 * Math.sin(TAU * (5 * grain + u));
    const band = Math.max(0, Math.sin(ring));
    const cube = band * band * band;
    const pores = Math.sin(9 * ring + phase[x]) * amplitude[x];
    return 0.8 - 0.44 * (cube * cube) - 0.31 * knot + 0.14 * Math.cos(TAU * grain * 4) + 0.14 * pores + 0.19 * noise;
  };
}

function tile(kind: Grain) {
  const cached = tiles.get(kind);
  if (cached) return cached;
  const size = kind === 'wood' ? 1024 : kind === 'powder' ? 256 : 512;
  const heights = new Float32Array(size * size);
  const height = relief(kind, size);
  let seed = 273;
  for (let i = 0; i < heights.length; i++) {
    seed = (seed * 16807) % 2147483647;
    heights[i] = height(i % size, Math.floor(i / size), seed / 2147483647 - 0.5);
  }
  const color = new Uint8ClampedArray(heights.length * 4);
  const normal = new Uint8ClampedArray(color.length);
  const finish = new Uint8ClampedArray(heights.length * 2);
  const sample = (x: number, y: number) => heights[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i += 4) {
      const h = sample(x, y);
      const dx = sample(x - 1, y) - sample(x + 1, y);
      const dy = sample(x, y - 1) - sample(x, y + 1);
      const k = 127 / Math.sqrt(1 + dx * dx + dy * dy);
      const tone = kind === 'bronze' ? 96 + 179 * h : 150 + 114 * h;
      const warmth = kind === 'wood' ? 26 * (1 - h) : 0;
      color[i] = tone + warmth;
      color[i + 1] = tone;
      color[i + 2] = tone - warmth;
      // The surface shader reads cavity occlusion and perceptual roughness from RG.
      finish[i / 2] = 255 - 54 * Math.max(0, 0.7 - h);
      finish[i / 2 + 1] = 128 + 142 * (0.68 - h);
      normal[i] = 128 + k * dx;
      normal[i + 1] = 128 + k * dy;
      normal[i + 2] = 128 + k;
      color[i + 3] = normal[i + 3] = 255;
    }
  }
  const texture = (data: Uint8ClampedArray, format: THREE.PixelFormat = THREE.RGBAFormat) => {
    const t = new THREE.DataTexture(new Uint8Array(data.buffer), size, size, format);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = ANISOTROPY;
    t.needsUpdate = true;
    return t;
  };
  const result = { map: texture(color), normalMap: texture(normal), aoMap: texture(finish, THREE.RGFormat) };
  result.map.colorSpace = THREE.SRGBColorSpace;
  tiles.set(kind, result);
  return result;
}

export function furnitureFinish(color: THREE.ColorRepresentation, kind: Grain) {
  const mat = toonUnique(color, kind === 'powder' ? 'paint' : kind === 'wood' || kind === 'fabric' ? kind : 'metal');
  const maps = tile(kind);
  mat.map = maps.map;
  mat.normalMap = maps.normalMap;
  mat.aoMap = maps.aoMap;
  mat.defines = { ...mat.defines, OFFICE_ORM: 1 };
  mat.normalScale.setScalar(kind === 'wood' || kind === 'brushed' || kind === 'powder' ? 0.22 : 0.52);
  return mat;
}

export function casework(m: THREE.MeshStandardMaterial) {
  if (m.name.endsWith('Top') || m.name === 'TableInlay') return furnitureFinish(m.color, 'wood');
  if (m.name.endsWith('Rubber')) return toon(m.color, { finish: 'rubber' });
  if (m.name.endsWith('Signal')) return toon(m.color, { emissive: m.emissive });
  return toon(m.color, { finish: m.metalness > 0.5 ? 'metal' : 'paint' });
}

export function installWorkbenches(source: THREE.Object3D, desks: Iterable<THREE.Group>): void {
  const model = restyle(source.clone(true), (m) => {
    if (m.name === 'BenchWorktop') return furnitureFinish(m.color, 'wood');
    if (m.name === 'BenchRubber') return toon(m.color, { finish: 'rubber' });
    if (m.name === 'BenchSignal') return toon(m.color, { emissive: '#89350e' });
    return furnitureFinish(m.color, m.name === 'BenchSteel' ? 'brushed' : 'powder');
  });
  model.name = 'workbench-model';
  const mounts: { desk: THREE.Group; mount: THREE.Object3D }[] = [];
  for (const desk of desks) {
    const mount = desk.getObjectByName('workbench');
    if (mount) mounts.push({ desk, mount });
  }
  if (!mounts.length) return;
  const host = mounts[0].desk.parent;
  if (host && mounts.every(({ desk }) => desk.parent === host)) {
    host.getObjectByName('workbench-instances')?.removeFromParent();
    void (host.updateMatrixWorld(true), model.updateMatrixWorld(true));
    const hostInv = host.matrixWorld.clone().invert();
    const batches = new THREE.Group();
    batches.name = 'workbench-instances';
    for (const { mount } of mounts) mount.clear();
    // Cluster nearby desks (one batch per bay) so frustum culling skips off-screen bays.
    const clusters: { seed: THREE.Vector3; items: typeof mounts }[] = [];
    for (const item of mounts) {
      const pos = new THREE.Vector3().setFromMatrixPosition(item.mount.matrixWorld);
      const found = clusters.find((c) => Math.abs(c.seed.y - pos.y) <= 1.5 && Math.hypot(c.seed.x - pos.x, c.seed.z - pos.z) <= 5.5);
      if (found) found.items.push(item);
      else clusters.push({ seed: pos, items: [item] });
    }
    const parts: THREE.Mesh[] = [];
    model.traverse((node) => {
      if (node instanceof THREE.Mesh) parts.push(node);
    });
    const partLocal = new THREE.Matrix4();
    const instanceMatrix = new THREE.Matrix4();
    for (const { items } of clusters) {
      const interacts = items.map(({ desk }) => desk.userData.interact);
      for (const node of parts) {
        const batch = new THREE.InstancedMesh(node.geometry, node.material, items.length);
        batch.name = node.name || 'workbench-part';
        batch.userData.instanceInteract = interacts;
        batch.userData.staticCaster = true;
        for (let i = 0; i < items.length; i++) {
          partLocal.multiplyMatrices(hostInv, items[i].mount.matrixWorld);
          batch.setMatrixAt(i, instanceMatrix.multiplyMatrices(partLocal, node.matrixWorld));
        }
        void ((batch.instanceMatrix.needsUpdate = true), batch.computeBoundingBox(), batch.computeBoundingSphere(), batches.add(batch));
      }
    }
    host.add(batches);
    return;
  }
  for (const { mount } of mounts) void (mount.clear(), mount.add(model.clone(true)));
}
