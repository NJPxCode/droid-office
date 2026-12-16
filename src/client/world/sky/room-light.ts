import * as THREE from 'three';
import { BALCONY_DOOR, FLOOR, GLASS_ROOM, GLASS_ROOM_TABLE, WALL_HEIGHT, WINDOWS } from '../../../shared/layout';
import { captureReflections } from './reflections';

const width = FLOOR.maxX - FLOOR.minX;
const depth = FLOOR.maxZ - FLOOR.minZ;
const origin = new THREE.Vector3(FLOOR.minX, 0, FLOOR.minZ);
const span = new THREE.Vector3(width, WALL_HEIGHT, depth);
const shadowSize = new THREE.Vector2(1536, 1024);
const slopes = [new THREE.Vector2(0.8, -0.48), new THREE.Vector2(-0.88, 0.5), new THREE.Vector2(0.25, 0.68), new THREE.Vector2(-0.33, -0.72)];
const clipHeight = GLASS_ROOM.height - 0.1;
const slopeDir = (s: THREE.Vector2) => {
  const v = new THREE.Vector3(-s.x, 1, -s.y).normalize();
  return `vec3(${v.x.toFixed(6)}, ${v.y.toFixed(6)}, ${v.z.toFixed(6)})`;
};
const keyDir = slopeDir(slopes[0]);
const bounceDir = slopeDir(slopes[1]);

const roomOriginGlsl = `vec3(${origin.x.toFixed(6)}, ${origin.y.toFixed(6)}, ${origin.z.toFixed(6)})`;
const roomSpanGlsl = `vec3(${span.x.toFixed(6)}, ${span.y.toFixed(6)}, ${span.z.toFixed(6)})`;
const roomSpanXZGlsl = `vec2(${span.x.toFixed(6)}, ${span.z.toFixed(6)})`;
const slopeGlsl = slopes.map((s) => `vec2(${s.x.toFixed(6)}, ${s.y.toFixed(6)})`);

export const roomUniforms = {
  roomVolume: { value: null as THREE.Data3DTexture | null },
  roomDepth: { value: null as THREE.DepthTexture | null },
};

// Keep electric light and window light separate so the overhead dimmer needn't rebuild the volume.
function lightVolume(scene: THREE.Scene) {
  const fixtures: { x: number; y: number; z: number; bar: boolean }[] = [{ x: GLASS_ROOM_TABLE.x, y: GLASS_ROOM.height, z: GLASS_ROOM_TABLE.z, bar: true }];
  scene.traverseVisible((node) => {
    if (node.name !== 'led-bar-housing' && node.name !== 'high-bay-lamp') return;
    const { x, y, z } = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
    fixtures.push({ x, y, z, bar: node.name === 'led-bar-housing' });
  });
  const nx = 128;
  const ny = 24;
  const nz = 96;
  const data = new Uint8Array(nx * ny * nz * 4);
  const windows = [...WINDOWS, BALCONY_DOOR];
  let offset = 0;
  for (let k = 0; k < nz; k++) {
    const z = origin.z + ((k + 0.5) * depth) / nz;
    for (let j = 0; j < ny; j++) {
      const y = ((j + 0.5) * WALL_HEIGHT) / ny;
      for (let i = 0; i < nx; i++) {
        const x = origin.x + ((i + 0.5) * width) / nx;
        let power = 0;
        let dx = 0;
        let dy = 0;
        let dz = 0;
        for (const lamp of fixtures) {
          const height = lamp.y - y;
          const u = (lamp.x - x) * (lamp.bar ? 0.68 : 1);
          const v = lamp.z - z;
          const r2 = u * u + v * v;
          const spread = 1.5 + 0.55 * Math.abs(height);
          const cone = Math.max(0, 1 - r2 / (spread * spread * 3));
          const strength = THREE.MathUtils.smoothstep(height, -0.35, 0.6);
          const spill = 0.24 / (1 + 0.12 * r2 + 0.35 * height * height);
          const flux = (lamp.bar ? 0.48 : 0.95) * (cone ** 3 * (0.27 + strength * 0.73) + spill);
          power += flux;
          dx += u * flux;
          dy += height * flux;
          dz += v * flux;
        }
        let sky = 0;
        for (const w of windows) {
          const dist = w.wall === 'south' ? FLOOR.maxZ - z : w.wall === 'west' ? x - FLOOR.minX : FLOOR.maxX - x;
          if (dist > 6) continue;
          const u = (w.wall === 'south' ? x : z) - w.u - 0.32 * dist;
          const v = y + 0.72 * dist;
          const edge = Math.min(w.width * 0.5 - Math.abs(u), v - w.y0, w.y1 - v);
          sky += THREE.MathUtils.smoothstep(edge, -0.38, 0.32) * (1 - dist / 6);
        }
        // Encode flux in vector length. Interpolation through opposing lights then
        // cancels smoothly, including above the lamps where the direction reverses.
        const scale = (127 * Math.min(1, power)) / Math.sqrt(dx * dx + dy * dy + dz * dz + 0.0001);
        data[offset++] = Math.round(128 + dx * scale);
        data[offset++] = Math.min(255, sky * 255);
        data[offset++] = Math.round(128 + dy * scale);
        data[offset++] = Math.round(128 + dz * scale);
      }
    }
  }
  const texture = new THREE.Data3DTexture(data, nx, ny, nz);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// A sheared top view keeps the clipping planes horizontal: no ceiling, upstairs floor or street
// can shadow the work area. Only frozen solids participate, never workers or moving furniture.
export function bakeRoomLight(renderer: THREE.CubeCameraRenderer & Pick<THREE.WebGLRenderer, 'setRenderTarget'>, world: THREE.Scene) {
  world.updateMatrixWorld(true);
  const casters = new THREE.Scene();
  const material = new THREE.ShaderMaterial({
    uniforms: { roomOrigin: { value: origin }, roomSpan: { value: span }, roomSkew: { value: slopes[0] } },
    side: THREE.DoubleSide,
    colorWrite: false,
    vertexShader: /* glsl */ `
      uniform vec3 roomOrigin, roomSpan;
      uniform vec2 roomSkew;
      void main() {
        vec3 p = (modelMatrix * vec4(position, 1.0)).xyz - roomOrigin;
        vec2 uv = (p.xz + roomSkew * p.y) / roomSpan.xz;
        gl_Position = vec4(uv * 2.0 - 1.0, 1.0 - 2.0 * p.y / ${clipHeight.toFixed(3)}, 1.0);
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
  });
  const instMatrix = new THREE.Matrix4();
  world.traverseVisible((node) => {
    if (!(node instanceof THREE.Mesh) || node.matrixAutoUpdate || node.parent?.matrixAutoUpdate) return;
    if (!(node.material instanceof THREE.MeshToonMaterial) || node.material.transparent || node.material.userData.wallContact) return;
    if (node instanceof THREE.InstancedMesh) {
      if (!node.userData.staticCaster) return;
      for (let i = 0; i < node.count; i++) {
        node.getMatrixAt(i, instMatrix);
        const proxy = new THREE.Mesh(node.geometry, material);
        proxy.matrix.multiplyMatrices(node.matrixWorld, instMatrix);
        proxy.matrixAutoUpdate = false;
        proxy.frustumCulled = false;
        casters.add(proxy);
      }
      return;
    }
    const proxy = new THREE.Mesh(node.geometry, material);
    proxy.matrix.copy(node.matrixWorld);
    proxy.matrixAutoUpdate = false;
    proxy.frustumCulled = false;
    casters.add(proxy);
  });
  const depthTexture = new THREE.DepthTexture(shadowSize.x * 2, shadowSize.y * 2);
  depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
  depthTexture.compareFunction = THREE.LessEqualCompare;
  const target = new THREE.WebGLRenderTarget(shadowSize.x * 2, shadowSize.y * 2, { depthTexture, format: THREE.RedFormat });
  target.scissorTest = true;
  const camera = new THREE.OrthographicCamera();
  try {
    for (const [i, slope] of slopes.entries()) {
      material.uniforms.roomSkew.value = slope;
      target.viewport.set((i % 2) * shadowSize.x, Math.floor(i / 2) * shadowSize.y, shadowSize.x, shadowSize.y);
      target.scissor.copy(target.viewport);
      renderer.setRenderTarget(target);
      renderer.render(casters, camera);
    }
    roomUniforms.roomDepth.value = depthTexture;
    roomUniforms.roomVolume.value = lightVolume(world);
  } finally {
    renderer.setRenderTarget(null);
    material.dispose();
  }
  captureReflections(renderer, world);
}

export const ROOM_PARS = /* glsl */ `
#if defined(TOON) && defined(USE_FOG)
uniform highp sampler3D roomVolume;
uniform highp sampler2DShadow roomDepth;
float roomShadow(vec3 p, vec2 slope, vec2 tile, float z) {
  vec2 uv = (p.xz + slope * p.y) / ${roomSpanXZGlsl};
  vec2 edge = min(uv, 1.0 - uv);
  if (min(edge.x, edge.y) < 0.002) return 1.0;
  vec3 coord = vec3((uv + tile) * 0.5, z);
  vec3 d = vec3(0.54 / ${2 * shadowSize.x}.0, 0.32 / ${2 * shadowSize.y}.0, 0.0);
  return 0.5 * (texture(roomDepth, coord + d) + texture(roomDepth, coord - d));
}
vec4 roomVisibility(vec3 p, vec3 n) {
  if (p.y > ${clipHeight.toFixed(3)}) return vec4(1.0);
  p += n * 0.033;
  float z = 1.0 - (p.y + 0.015) / ${clipHeight.toFixed(3)};
  return vec4(roomShadow(p,${slopeGlsl[0]},vec2(0.0),z), roomShadow(p,${slopeGlsl[1]},vec2(1.0,0.0),z),
              roomShadow(p,${slopeGlsl[2]},vec2(0.0,1.0),z), roomShadow(p,${slopeGlsl[3]},vec2(1.0),z));
}
#endif
`;
export const ROOM_LIGHT = /* glsl */ `
#if defined(TOON) && defined(USE_FOG)
if (skyIndoor > 0.0) {
  vec3 local = vSkyWorld - ${roomOriginGlsl};
  vec4 field = texture(roomVolume, local / ${roomSpanGlsl});
  vec3 flux = (field.rba * 255.0 - 128.0) / 127.0;
  float incidence = max(0.0, dot(skyN, flux));
  vec4 visibility = roomVisibility(local, skyN);
  float openness = dot(visibility, vec4(0.25));
  float key = max(0.0, dot(skyN, ${keyDir}));
  float bounce = max(0.0, dot(skyN, ${bounceDir}));
  vec3 pool = vec3(1.76, 1.10, 0.62) * (0.12 * length(flux) + 0.88 * incidence) * openness;
  vec3 windowLight = vec3(0.44, 0.99, 1.95) * field.g * (0.5 + 0.5 * skyN.y) * visibility.x;
  vec3 keyLight = vec3(0.77, 0.60, 0.43) * key * visibility.x;
  vec3 fill = vec3(0.14, 0.24, 0.44) * bounce * visibility.y;
  fill += vec3(0.095, 0.127, 0.18) * (0.7 + 0.3 * skyN.y) * openness;
  skyLight += skyIndoor * (rmFill * skyOverhead * (fill + keyLight + pool) + windowLight);
  reflectedLight.directDiffuse *= 0.35 + 0.65 * visibility.x;
  reflectedLight.indirectDiffuse *= 0.38 + 0.62 * openness;
}
if (skyIndoor < 1.0) {
  vec3 skylight = vec3(0.12, 0.21, 0.39) * (0.55 + 0.45 * skyN.y);
  skyLight += (1.0 - skyIndoor) * (1.0 - skyGar) * skylight;
}
#endif
`;
