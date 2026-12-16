import * as THREE from 'three';
export type ProbeAtlas = { width: number; height: number; depth: number; data: Float32Array };
export const axisProbeUniforms = { rmAxisSH: { value: null as THREE.Data3DTexture | null }, rmAxisReady: { value: 0 } };
const HALF_MAX = 65504;
const clampHalf = (v: number): number => (Number.isFinite(v) ? (v > HALF_MAX ? HALF_MAX : v < -HALF_MAX ? -HALF_MAX : v) : 0);
export function toHalfProbeAtlas({ width, height, depth, data }: ProbeAtlas): THREE.Data3DTexture {
  const output = new Uint16Array(data.length);
  const toHalf = THREE.DataUtils.toHalfFloat;
  for (let i = 0; i < data.length; i++) output[i] = toHalf(clampHalf(data[i]));
  const texture = new THREE.Data3DTexture(output, width, height, depth);
  return (texture.format = THREE.RGBAFormat), (texture.type = THREE.HalfFloatType), (texture.minFilter = texture.magFilter = THREE.LinearFilter), (texture.needsUpdate = true), texture;
}
export function axisProbeTexture({ width, height, depth, data }: ProbeAtlas): THREE.Data3DTexture {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1 || !Number.isInteger(depth) || depth < 28 || depth % 7 !== 0 || data.length !== width * height * depth * 4)
    throw new RangeError('Invalid packed probe atlas');
  const voxels = width * height * (depth / 7);
  const stride = voxels * 4;
  const output = new Uint16Array(stride * 6);
  const toHalf = THREE.DataUtils.toHalfFloat;
  for (let i = 0; i < voxels; i++)
    for (let c = 0; c < 3; c++) {
      const coefficient = (n: number) => {
        const packed = n * 3 + c;
        return data[Math.floor(packed / 4) * stride + i * 4 + (packed % 4)];
      };
      const base = coefficient(0) * 0.886227 - coefficient(6) * 0.247708;
      const x = coefficient(3) * 1.023328;
      const y = coefficient(1) * 1.023328;
      const z = coefficient(2) * 1.023328;
      const zz = coefficient(6) * 0.743125;
      const diff = coefficient(8) * 0.429043;
      const values = [base + diff + x, base + diff - x, base - diff + y, base - diff - y, base + zz + z, base + zz - z];
      for (let slot = 0; slot < 6; slot++) output[slot * stride + i * 4 + c] = toHalf(clampHalf(values[slot]));
    }
  const texture = new THREE.Data3DTexture(output, width, height, (depth / 7) * 6);
  return (texture.format = THREE.RGBAFormat), (texture.type = THREE.HalfFloatType), (texture.minFilter = texture.magFilter = THREE.LinearFilter), (texture.needsUpdate = true), texture;
}
export const AXIS_PROBE_GLSL = /* glsl */ `
#if NUM_LIGHT_PROBE_GRIDS > 0
uniform highp sampler3D rmAxisSH;
uniform float rmAxisReady;
vec3 rmAxisIrradiance( highp sampler3D probesSH, vec3 probesMin, vec3 probesMax, vec3 probesResolution, vec3 worldPos, vec3 worldNormal ) {
  if ( rmAxisReady > 0.0 ) {
    vec3 a = abs( worldNormal );
    float slot = -1.0;
    // Allow only transform round-off, not a coarser approximation of curved surfaces.
    if ( abs( a.x - 1.0 ) <= 0.000001 && a.y <= 0.000001 && a.z <= 0.000001 ) slot = worldNormal.x > 0.0 ? 0.0 : 1.0;
    else if ( abs( a.y - 1.0 ) <= 0.000001 && a.x <= 0.000001 && a.z <= 0.000001 ) slot = worldNormal.y > 0.0 ? 2.0 : 3.0;
    else if ( abs( a.z - 1.0 ) <= 0.000001 && a.x <= 0.000001 && a.y <= 0.000001 ) slot = worldNormal.z > 0.0 ? 4.0 : 5.0;
    if ( slot >= 0.0 ) {
      vec3 res = probesResolution;
      vec3 gridRange = probesMax - probesMin;
      vec3 samplePos = worldPos + worldNormal * ( gridRange / res ) * 0.5;
      vec3 uvw = clamp( ( samplePos - probesMin ) / gridRange, 0.5 / res, 1.0 - 0.5 / res );
      float padded = res.z + 2.0;
      return max( texture( rmAxisSH, vec3( uvw.xy, ( uvw.z * res.z + 1.0 + slot * padded ) / ( 6.0 * padded ) ) ).rgb, vec3( 0.0 ) );
    }
  }
  return getLightProbeGridIrradiance( probesSH, probesMin, probesMax, probesResolution, worldPos, worldNormal );
}
#define getLightProbeGridIrradiance rmAxisIrradiance
#endif
`;
