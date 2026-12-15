import * as THREE from 'three';
import { FLOOR } from '../../shared/layout';
import { CELLS, STRIP } from './office/cells';
// Normal-incidence reflectance and perceptual roughness. All finishes share one shader.
const SURFACE_FINISHES = {
  paint: [0.04, 0.58],
  metal: [0.65, 0.29],
  brass: [0.9, 0.21],
  satin: [0.52, 0.42],
  enamel: [0.055, 0.26],
  glass: [0.043, 0.09],
  wood: [0.042, 0.39],
  fabric: [0.016, 0.96],
  rubber: [0.024, 0.78],
  ceramic: [0.055, 0.19],
  concrete: [0.026, 0.84],
  terrazzo: [0.055, 0.24],
} as const;
export type SurfaceFinish = keyof typeof SURFACE_FINISHES;
export const withFinish = <M extends THREE.Material>(material: M, finish: SurfaceFinish): M => ((material.userData.remasterFinish = finish), material);
export function surfaceFinish(material: THREE.Material): readonly [number, number] | null {
  const finish = material.userData.remasterFinish as SurfaceFinish | undefined;
  return finish ? (SURFACE_FINISHES[finish] ?? null) : null;
}
export const surfaceUniforms = { rmSurface: { value: 0 }, rmContact: { value: 0 }, rmContactMap: { value: null as THREE.DataTexture | null } };
export const SURFACE_VERTEX = /* glsl */ `
// Keep the ray unnormalized across large triangles (the entire floor can be two).
vRmSurface = cameraPosition - vSkyWorld;
`;
const [firstCell, , , lastCell] = CELLS;
const cellCenter = new THREE.Vector2(firstCell.x + lastCell.x, firstCell.z + lastCell.z).multiplyScalar(0.5);
const cellOffset = new THREE.Vector2(lastCell.x, lastCell.z).sub(cellCenter);
const vec2 = (v: THREE.Vector2) => `vec2( ${v.x.toFixed(2)}, ${v.y.toFixed(2)} )`;
// The fixtures are smaller than a rough cubemap sample. Trace their actual
// rectangles, widening the footprint with distance instead of boosting the probe.
const STRIP_REFLECTION = /* glsl */ `
  if ( R.y > 0.05 && vSkyWorld.y < ${STRIP.y.toFixed(2)} && rough < 0.7 ) {
    float t = ( ${STRIP.y.toFixed(2)} - vSkyWorld.y ) / R.y;
    vec2 hit = vSkyWorld.xz + R.xz * t;
    vec2 cell = abs( hit - ${vec2(cellCenter)} ) - ${vec2(cellOffset)};
    vec2 dist = abs( vec2( cell.x, abs( cell.y ) - ${STRIP.offset.toFixed(2)} ) );
    float blur = 0.045 + rough * rough * t * 0.62;
    vec2 band = 1.0 - smoothstep( vec2( ${(STRIP.length / 2 - 0.06).toFixed(2)}, 0.0 ), vec2( ${(STRIP.length / 2).toFixed(2)}, 0.08 ) + blur, dist );
    env += vec3( 1.0, 0.82, 0.61 ) * band.x * band.y * energy * ( 21.0 * (1.0 - rough) / ( 1.0 + blur * 2.0 ) ) * smoothstep( 0.05, 0.3, R.y );
  }
`;
const RADIANCE = /* glsl */ `
  float energy = dot( skyOffice, vec3( 0.2126, 0.7152, 0.0722 ) ) * rmFill;
  #ifdef OFFICE_RADIANCE
    vec3 env = officeRadiance( R, rough );
  #else
    vec3 env = mix( vec3( 0.13, 0.15, 0.18 ), vec3( 0.5, 0.68, 1.0 ), smoothstep( -0.25, 0.45, R.y ) ) * energy;
  #endif
  ${STRIP_REFLECTION}
`;
export const GLASS_LIGHT = /* glsl */ `
if ( skyInside > 0.0 && rmGIOnly < 0.5 ) {
  vec3 V = normalize( cameraPosition - vSkyWorld );
  vec3 N = normalize( cross( dFdx( vSkyWorld ), dFdy( vSkyWorld ) ) );
  vec3 R = reflect( -V, N );
  float rough = ${SURFACE_FINISHES.glass[1]};
  ${RADIANCE}
  float edge = 1.0 - abs( dot( N, V ) );
  float f = mix( ${SURFACE_FINISHES.glass[0]}, 0.6, pow( clamp( edge, 0.0, 1.0 ), 4.0 ) );
  // Longer paths through a laminated pane pick up more of its blue-green tint.
  float tint = opacity * ( 0.62 + 1.7 * edge * edge );
  diffuseColor.a = min( f + tint, 0.72 );
  outgoingLight = ( env * f + diffuseColor.rgb * tint ) / diffuseColor.a;
}
`;
export const SURFACE_LIGHT = /* glsl */ `
if ( rmSurface > 0.0 && skyIndoor > 0.0 && rmGIOnly < 0.5 ) {
  vec3 V = normalize( vRmSurface );
  vec3 R = reflect( -V, skyN );
  float rough = rmFinish.y;
  float cavity = 1.0;
  #ifdef OFFICE_ORM
    vec2 finishMap = texture2D( aoMap, vAoMapUv ).rg;
    cavity = finishMap.r;
    rough = clamp( rough * ( 0.45 + finishMap.g * 1.1 ), 0.12, 1.0 );
  #endif
  float gloss = 1.0 - rough;
  float edge = 1.0 - clamp( dot( skyN, V ), 0.0, 1.0 );
  float grazing = edge * edge * edge * edge * edge;
  float metal = step( 0.3, rmFinish.x );
  vec3 f0 = rmFinish.x * mix( vec3( 1.0 ), sqrt( material.diffuseColor ), metal );
  vec3 fresnel = mix( f0, max( f0, vec3( gloss ) ), grazing );
  ${RADIANCE}
  float a = max( 0.015, rough * rough * 0.48 );
  float d = 1.0 - max( dot( R, normalize( vec3( -0.6, 0.75, 0.36 ) ) ), 0.0 );
  float lobe = a / ( a + d );
  env += vec3( 1.0, 0.84, 0.65 ) * lobe * lobe * gloss * energy * 7.0;
  vec3 sheen = material.diffuseColor * ( smoothstep( 0.8, 0.96, rmFinish.y ) * edge * edge * 4.0 * energy );
  reflectedLight.indirectDiffuse *= 1.0 - 0.34 * metal;
  reflectedLight.indirectSpecular += ( env * fresnel + sheen ) * cavity * skyIndoor;
}
`;
export const WALL_CONTACT = /* glsl */ `
if ( rmContact > 0.0 && skyOn > 0.0 ) {
  float rmWallX = min( abs( vSkyWorld.x - ${FLOOR.minX.toFixed(3)} ), abs( vSkyWorld.x - ${FLOOR.maxX.toFixed(3)} ) );
  float rmWallZ = min( abs( vSkyWorld.z - ${FLOOR.minZ.toFixed(3)} ), abs( vSkyWorld.z - ${FLOOR.maxZ.toFixed(3)} ) );
  float rmJunction = min( max( rmWallX, rmWallZ ), abs( vSkyWorld.y ) );
  reflectedLight.indirectDiffuse *= mix( 1.0, 0.76 + 0.24 * smoothstep( 0.0, 0.65, rmJunction ), rmContact );
}
`;
export const CONTACT_LIGHT = /* glsl */ `
if ( rmContact > 0.0 && skyOn > 0.0 ) {
  vec2 rmContactUv = vec2(
    ( vSkyWorld.x - ${FLOOR.minX.toFixed(3)} ) / ${(FLOOR.maxX - FLOOR.minX).toFixed(3)},
    ( ${FLOOR.maxZ.toFixed(3)} - vSkyWorld.z ) / ${(FLOOR.maxZ - FLOOR.minZ).toFixed(3)}
  );
  float rmOcclusion = mix( 1.0, texture2D( rmContactMap, rmContactUv ).r, rmContact );
  reflectedLight.indirectDiffuse *= rmOcclusion;
  reflectedLight.indirectSpecular *= rmOcclusion * rmOcclusion;
}
`;
export type ContactFootprint = { minX: number; maxX: number; minZ: number; maxZ: number; strength: number; feather: number };
export function contactPixels(bounds: Pick<ContactFootprint, 'minX' | 'maxX' | 'minZ' | 'maxZ'>, footprints: readonly ContactFootprint[], width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height).fill(255);
  const sx = width / (bounds.maxX - bounds.minX);
  const sz = height / (bounds.maxZ - bounds.minZ);
  for (const f of footprints) {
    const feather = Math.max(0.001, f.feather);
    const x0 = Math.max(0, Math.floor((f.minX - feather - bounds.minX) * sx));
    const x1 = Math.min(width, Math.ceil((f.maxX + feather - bounds.minX) * sx));
    const y0 = Math.max(0, Math.floor((bounds.maxZ - f.maxZ - feather) * sz));
    const y1 = Math.min(height, Math.ceil((bounds.maxZ - f.minZ + feather) * sz));
    const strength = THREE.MathUtils.clamp(f.strength, 0, 1);
    for (let y = y0; y < y1; y++) {
      const z = bounds.maxZ - (y + 0.5) / sz;
      const dz = Math.max(f.minZ - z, z - f.maxZ, 0);
      for (let x = x0; x < x1; x++) {
        const wx = bounds.minX + (x + 0.5) / sx;
        const dx = Math.max(f.minX - wx, wx - f.maxX, 0);
        const t = Math.min(1, Math.hypot(dx, dz) / feather);
        const falloff = 1 - t * t * (3 - 2 * t);
        const i = y * width + x;
        data[i] = Math.round(data[i] * (1 - strength * falloff));
      }
    }
  }
  return data;
}
export function setContactFootprints(footprints: readonly ContactFootprint[]): void {
  if (surfaceUniforms.rmContactMap.value) return;
  const width = 1024;
  const height = Math.round((width * (FLOOR.maxZ - FLOOR.minZ)) / (FLOOR.maxX - FLOOR.minX));
  const texture = new THREE.DataTexture(contactPixels(FLOOR, footprints, width, height), width, height, THREE.RedFormat);
  void ((texture.unpackAlignment = 1), (texture.generateMipmaps = true), (texture.minFilter = THREE.LinearMipmapLinearFilter), (texture.magFilter = THREE.LinearFilter), (texture.anisotropy = 4), (texture.needsUpdate = true));
  surfaceUniforms.rmContactMap.value = texture;
}
