import * as THREE from 'three';
import { FLOOR, WALL_HEIGHT } from '../../../shared/layout';

const center = new THREE.Vector3((FLOOR.minX + FLOOR.maxX) / 2, WALL_HEIGHT * 0.35, (FLOOR.minZ + FLOOR.maxZ) / 2);
const centerGlsl = `vec3(${center.x.toFixed(6)}, ${center.y.toFixed(6)}, ${center.z.toFixed(6)})`;
export const reflectionUniforms = {
  officeProbe: { value: null as THREE.CubeTexture | null },
};

// Capture diffuse and emissive energy, never view-dependent highlights, screens or occupants.
// The proxy materials can't sample the attached target and don't compile another probe-grid variant.
export function captureReflections(renderer: THREE.CubeCameraRenderer, world: THREE.Scene) {
  const target = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const camera = new THREE.CubeCamera(0.1, 26, target);
  camera.position.copy(center);
  const capture = new THREE.Scene();
  capture.background = new THREE.Color(0.2, 0.36, 0.66);
  const materials = new Map<THREE.MeshToonMaterial, THREE.MeshBasicMaterial>();
  const instMatrix = new THREE.Matrix4();
  world.traverseVisible((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const source = node.material;
    if (!(source instanceof THREE.MeshToonMaterial) || source.transparent) return;
    if (node.matrixAutoUpdate && !source.userData.floorContact) return;
    if (node instanceof THREE.InstancedMesh && !node.userData.staticCaster) return;
    let material = materials.get(source);
    if (!material) {
      material = new THREE.MeshBasicMaterial({ map: source.map, side: source.side, fog: false });
      material.color.copy(source.color).multiplyScalar(0.32).add(source.emissive.clone().multiplyScalar(8));
      materials.set(source, material);
    }
    if (node instanceof THREE.InstancedMesh) {
      for (let i = 0; i < node.count; i++) {
        node.getMatrixAt(i, instMatrix);
        const proxy = new THREE.Mesh(node.geometry, material);
        proxy.matrix.multiplyMatrices(node.matrixWorld, instMatrix);
        proxy.matrixAutoUpdate = false;
        capture.add(proxy);
      }
      return;
    }
    const proxy = new THREE.Mesh(node.geometry, material);
    proxy.matrix.copy(node.matrixWorld);
    proxy.matrixAutoUpdate = false;
    capture.add(proxy);
  });
  try {
    camera.update(renderer, capture);
    reflectionUniforms.officeProbe.value = target.texture;
  } finally {
    for (const material of materials.values()) material.dispose();
  }
}

export const RADIANCE_PARS = /* glsl */ `
#ifdef USE_FOG
#define OFFICE_RADIANCE
uniform samplerCube officeProbe;
vec3 officeRadiance(vec3 worldDir, float roughness) {
  vec3 lo = vec3(${FLOOR.minX.toFixed(1)}, 0.0, ${FLOOR.minZ.toFixed(1)});
  vec3 hi = vec3(${FLOOR.maxX.toFixed(1)}, ${WALL_HEIGHT.toFixed(1)}, ${FLOOR.maxZ.toFixed(1)});
  vec3 p = clamp(vSkyWorld, lo + 0.01, hi - 0.01);
  vec3 plane = mix(lo, hi, step(vec3(0.0), worldDir));
  vec3 t = abs(plane - p) / max(abs(worldDir), vec3(0.0001));
  vec3 hit = p + worldDir * min(t.x, min(t.y, t.z));
  float lod = log2(1.0 + 80.0 * roughness * roughness);
  return textureLod(officeProbe, hit - ${centerGlsl}, lod).rgb * rmFill * skyOverhead;
}
#endif
`;
