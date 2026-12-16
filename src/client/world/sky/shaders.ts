import * as THREE from 'three';
import { FLOOR, SLAB, STREET_Y, WALL_T } from '../../../shared/layout';
import { AXIS_PROBE_GLSL, axisProbeUniforms } from '../probe-axis';
import { ROOM_LIGHT, ROOM_PARS, roomUniforms } from './room-light';
import { RADIANCE_PARS, reflectionUniforms } from './reflections';
import { CONTACT_LIGHT, SURFACE_LIGHT, SURFACE_VERTEX, surfaceFinish, surfaceUniforms, WALL_CONTACT } from '../surface';
export const MAX_LAMPS = 24;
export const MAX_INDOOR_LAMPS = 4;
export const MAX_SCREENS = 16;
export const SCREEN_REACH = 3.4;
export const SCREEN_POWER = 2.6;
export const HAZE_MAX = 300;
const HAZE_CLEAR = 6;
const HAZE_ABOVE = 17.5;
export const BUILDING_BOUNDS = { minX: FLOOR.minX - WALL_T, maxX: FLOOR.maxX + WALL_T, minZ: FLOOR.minZ - WALL_T, maxZ: FLOOR.maxZ + WALL_T } as const;
const slotArrays = new WeakMap<Float32Array, Slots>();
export class Slots {
  readonly data: Float32Array;
  version = 1;
  constructor(
    count: number,
    private readonly size: number,
  ) {
    this.data = new Float32Array(count * size);
    slotArrays.set(this.data, this);
  }
  set(i: number, x: number, y: number, z: number, w = 0): void {
    const d = this.data;
    const o = i * this.size;
    const p0 = d[o];
    const p1 = d[o + 1];
    const p2 = d[o + 2];
    const p3 = this.size === 4 ? d[o + 3] : 0;
    void ((d[o] = x), (d[o + 1] = y), (d[o + 2] = z));
    if (this.size === 4) d[o + 3] = w;
    if (d[o] !== p0 || d[o + 1] !== p1 || d[o + 2] !== p2 || (this.size === 4 && d[o + 3] !== p3)) this.version++;
  }
  setColor(i: number, c: THREE.Color, scale: number): void {
    this.set(i, c.r * scale, c.g * scale, c.b * scale);
  }
}
// Three.js PureArrayUniform does not cache array uniforms, re-uploading unchanged
// lamp/screen Float32Arrays on every material draw. Skip identical (location, version) uploads.
export function cacheSlotUniforms(gl: WebGL2RenderingContext): void {
  const uploaded = new WeakMap<WebGLUniformLocation, number>();
  const orig3 = gl.uniform3fv.bind(gl);
  const orig4 = gl.uniform4fv.bind(gl);
  gl.uniform3fv = (location: WebGLUniformLocation | null, data: Float32List, srcOffset?: number, srcLength?: number) => {
    if (location !== null && srcOffset === undefined && srcLength === undefined && data instanceof Float32Array) {
      const slot = slotArrays.get(data);
      if (slot) {
        if (uploaded.get(location) === slot.version) return;
        uploaded.set(location, slot.version);
      }
    }
    if (srcOffset === undefined) orig3(location, data);
    else if (srcLength === undefined) orig3(location, data, srcOffset);
    else orig3(location, data, srcOffset, srcLength);
  };
  gl.uniform4fv = (location: WebGLUniformLocation | null, data: Float32List, srcOffset?: number, srcLength?: number) => {
    if (location !== null && srcOffset === undefined && srcLength === undefined && data instanceof Float32Array) {
      const slot = slotArrays.get(data);
      if (slot) {
        if (uploaded.get(location) === slot.version) return;
        uploaded.set(location, slot.version);
      }
    }
    if (srcOffset === undefined) orig4(location, data);
    else if (srcLength === undefined) orig4(location, data, srcOffset);
    else orig4(location, data, srcOffset, srcLength);
  };
}
export const lampSlots = new Slots(MAX_LAMPS, 4);
export const lampColorSlots = new Slots(MAX_LAMPS, 3);
export const indoorLampSlots = new Slots(MAX_INDOOR_LAMPS, 4);
export const indoorLampColorSlots = new Slots(MAX_INDOOR_LAMPS, 3);
export const screenSlots = new Slots(MAX_SCREENS, 4);
export const screenDirSlots = new Slots(MAX_SCREENS, 3);
export const screenColorSlots = new Slots(MAX_SCREENS, 3);
export const skyUniforms = {
  skyOn: { value: 1 },
  skyInside: { value: 1 },
  skyOffice: { value: new THREE.Color(0, 0, 0) },
  skyOverhead: { value: 1 },
  skyGarage: { value: new THREE.Color(0, 0, 0) },
  skyLampCount: { value: 0 },
  skyLamps: { value: lampSlots.data },
  skyLampColors: { value: lampColorSlots.data },
  skyLampMin: { value: new THREE.Vector3() },
  skyLampMax: { value: new THREE.Vector3() },
  skyIndoorLampMin: { value: new THREE.Vector3() },
  skyIndoorLampMax: { value: new THREE.Vector3() },
  skyIndoorLampCount: { value: 0 },
  skyIndoorLamps: { value: indoorLampSlots.data },
  skyIndoorLampColors: { value: indoorLampColorSlots.data },
  skyScreenCount: { value: 0 },
  skyScreens: { value: screenSlots.data },
  skyScreenDirs: { value: screenDirSlots.data },
  skyScreenColors: { value: screenColorSlots.data },
  skyScreenMin: { value: new THREE.Vector3() },
  skyScreenMax: { value: new THREE.Vector3() },
  skyWet: { value: 0 },
  skySnow: { value: 0 },
  skyClearRooms: { value: 1 },
  skyDrop: { value: 0 },
  skyStreet: { value: STREET_Y },
  rmGlow: { value: 1 },
  rmBakeGlow: { value: 1 },
  rmEmissive: { value: 1 },
  rmScreens: { value: 1 },
  rmFill: { value: 1 },
  rmLamps: { value: 1 },
  rmGI: { value: 0 },
  rmGIOnly: { value: 0 },
};
export const remasterUniforms = {
  glow: skyUniforms.rmGlow,
  bakeGlow: skyUniforms.rmBakeGlow,
  emissive: skyUniforms.rmEmissive,
  screens: skyUniforms.rmScreens,
  fill: skyUniforms.rmFill,
  lamps: skyUniforms.rmLamps,
  gi: skyUniforms.rmGI,
  giOnly: skyUniforms.rmGIOnly,
};
const PROBE_PICK = 'if ( isInsideLightProbeGrid( probeWorldPos, probeWorldNormal, probesMin[ i ], probesMax[ i ], probesResolution[ i ] ) ) probeGrid = UNROLLED_LOOP_INDEX;';
const PROBE_LINE = 'if ( probeGrid == UNROLLED_LOOP_INDEX ) irradiance += getLightProbeGridIrradiance( probesSH[ i ], probesMin[ i ], probesMax[ i ], probesResolution[ i ], probeWorldPos, probeWorldNormal );';
if (THREE.ShaderChunk.lights_fragment_begin.includes(PROBE_PICK) && THREE.ShaderChunk.lights_fragment_begin.includes(PROBE_LINE)) {
  THREE.ShaderChunk.lights_fragment_begin = THREE.ShaderChunk.lights_fragment_begin.replace(PROBE_PICK, 'probeGrid = UNROLLED_LOOP_INDEX;').replace(
    PROBE_LINE,
    `if ( probeGrid == UNROLLED_LOOP_INDEX ) {
				vec3 rmProbeHalf = 0.5 * ( probesMax[ i ] - probesMin[ i ] ) / probesResolution[ i ];
				vec3 rmProbeOut = max( max( probesMin[ i ] + rmProbeHalf - probeWorldPos, probeWorldPos - probesMax[ i ] + rmProbeHalf ), 0.0 );
				float rmProbeWeight = rmGI * ( 1.0 - smoothstep( 0.0, 1.0, length( rmProbeOut ) ) );
				// Outside the fade the contribution is exactly zero: skip all seven 3D atlas samples.
				if ( rmProbeWeight > 0.0 ) rmProbeIrr = rmProbeWeight * getLightProbeGridIrradiance( probesSH[ i ], probesMin[ i ], probesMax[ i ], probesResolution[ i ], probeWorldPos, probeWorldNormal );
				irradiance += rmProbeIrr;
			}`,
  );
} else console.warn('sky: three.js light-probe chunk changed; probe GI is unscaled');
const v3 = (x: number, y: number, z: number) => `vec3(${x.toFixed(3)}, ${y.toFixed(3)}, ${z.toFixed(3)})`;
const B = BUILDING_BOUNDS;
const PARS = /* glsl */ `
varying vec3 vSkyWorld;
uniform float skyOn;
uniform float skyInside;
uniform vec3 skyOffice;
uniform float skyOverhead;
uniform vec3 skyGarage;
uniform int skyLampCount;
uniform vec4 skyLamps[${MAX_LAMPS}];
uniform vec3 skyLampColors[${MAX_LAMPS}];
uniform vec3 skyLampMin;
uniform vec3 skyLampMax;
uniform vec3 skyIndoorLampMin;
uniform vec3 skyIndoorLampMax;
uniform int skyIndoorLampCount;
uniform vec4 skyIndoorLamps[${MAX_INDOOR_LAMPS}];
uniform vec3 skyIndoorLampColors[${MAX_INDOOR_LAMPS}];
uniform int skyScreenCount;
uniform vec4 skyScreens[${MAX_SCREENS}];
uniform vec3 skyScreenDirs[${MAX_SCREENS}];
uniform vec3 skyScreenColors[${MAX_SCREENS}];
uniform vec3 skyScreenMin;
uniform vec3 skyScreenMax;
uniform float skyWet;
uniform float skySnow;
uniform float skyClearRooms, skyDrop, skyStreet;
uniform float rmEmissive, rmScreens, rmFill, rmLamps, rmGI, rmGIOnly;
vec3 rmProbeIrr = vec3( 0.0 );

// Inside the office's walls (and up through its open top).
float skyInOffice( vec3 p ) {
  vec3 d = max( ${v3(FLOOR.minX - 0.02, -0.06, FLOOR.minZ - 0.02)} - p, p - ${v3(FLOOR.maxX + 0.02, 40, FLOOR.maxZ + 0.02)} );
  return 1.0 - smoothstep( 0.0, 0.12, length( max( d, 0.0 ) ) );
}

// Under the bottom floor: walled at the back and on the west side, open to the street on the south and east.
float skyInGarage( vec3 p ) {
  if ( p.x < ${(B.minX + 0.05).toFixed(3)} || p.z < ${(B.minZ + 0.05).toFixed(3)} || p.y + skyDrop < ${(STREET_Y - 0.5).toFixed(3)} || p.y + skyDrop > ${(-SLAB + 0.02).toFixed(3)} ) return 0.0;
  return 1.0 - smoothstep( 0.0, 3.0, length( max( p.xz - vec2( ${B.maxX.toFixed(3)}, ${B.maxZ.toFixed(3)} ), 0.0 ) ) );
}

vec3 skyLampsAt( vec3 p, vec3 n ) {
  vec3 sum = vec3( 0.0 );
  if ( any( lessThan( p, skyLampMin ) ) || any( greaterThan( p, skyLampMax ) ) ) return sum;
  for ( int i = 0; i < ${MAX_LAMPS}; i ++ ) {
    if ( i >= skyLampCount ) break;
    vec3 d = skyLamps[ i ].xyz - p;
    float r = length( d );
    float k = 1.0 - clamp( r / skyLamps[ i ].w, 0.0, 1.0 );
    sum += skyLampColors[ i ] * k * k * ( 0.3 + 0.7 * max( dot( n, d / max( r, 0.001 ) ), 0.0 ) );
  }
  return sum;
}

// A separate short loop avoids a per-light room branch in the street lamps' much longer loop.
vec3 skyIndoorLampsAt( vec3 p, vec3 n ) {
  vec3 sum = vec3( 0.0 );
  if ( any( lessThan( p, skyIndoorLampMin ) ) || any( greaterThan( p, skyIndoorLampMax ) ) ) return sum;
  for ( int i = 0; i < ${MAX_INDOOR_LAMPS}; i ++ ) {
    if ( i >= skyIndoorLampCount ) break;
    vec3 d = skyIndoorLamps[ i ].xyz - p;
    float r = length( d );
    float k = 1.0 - clamp( r / skyIndoorLamps[ i ].w, 0.0, 1.0 );
    sum += skyIndoorLampColors[ i ] * k * k * ( 0.3 + 0.7 * max( dot( n, d / max( r, 0.001 ) ), 0.0 ) );
  }
  return sum;
}

// A laptop screen throws its light forward, and a little all round from the glow off the lid.
vec3 skyScreensAt( vec3 p, vec3 n ) {
  vec3 sum = vec3( 0.0 );
  if ( any( lessThan( p, skyScreenMin ) ) || any( greaterThan( p, skyScreenMax ) ) ) return sum;
  for ( int i = 0; i < ${MAX_SCREENS}; i ++ ) {
    if ( i >= skyScreenCount ) break;
    vec3 d = skyScreens[ i ].xyz - p;
    float r = max( length( d ), 0.001 );
    float k = 1.0 - clamp( r / skyScreens[ i ].w, 0.0, 1.0 );
    float front = 0.12 + 0.88 * smoothstep( -0.1, 0.7, dot( -d / r, skyScreenDirs[ i ] ) );
    sum += skyScreenColors[ i ] * k * k * front * ( 0.35 + 0.65 * max( dot( n, d / r ), 0.0 ) );
  }
  return sum;
}
`;
const SURFACE = /* glsl */ `
vec3 skyN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
float skyIndoor = skyOn * skyInside * skyInOffice( vSkyWorld );
float skyGar = skyOn * skyInside * skyInGarage( vSkyWorld );
float skyUp = skyOn * ( 1.0 - max( skyIndoor, skyGar ) ) * smoothstep( 0.45, 0.85, skyN.y );
material.diffuseColor *= 1.0 - 0.38 * skyWet * skyUp;
material.diffuseColor = mix( material.diffuseColor, vec3( 0.93, 0.96, 1.0 ), skySnow * skyUp );
`;
const LIGHT = /* glsl */ `
if ( skyOn > 0.0 ) {
  vec3 skyLight = rmFill * skyIndoor * skyOffice * ( 0.65 + 0.35 * skyN.y ) + rmScreens * skyScreensAt( vSkyWorld, skyN );
  ${ROOM_LIGHT}
  // Each side of the walls gets only its own lamps. The tiny indoor box skips the loop elsewhere.
  if ( skyIndoor > 0.0 ) skyLight += rmLamps * skyIndoor * skyIndoorLampsAt( vSkyWorld, skyN );
  if ( skyIndoor < 1.0 ) skyLight += rmLamps * ( 1.0 - skyIndoor ) * ( skyGar * skyGarage + skyLampsAt( vSkyWorld, skyN ) );
  reflectedLight.indirectDiffuse += skyLight * BRDF_Lambert( material.diffuseColor );
  if ( rmGIOnly > 0.5 ) {
    reflectedLight.directDiffuse = vec3( 0.0 );
    reflectedLight.directSpecular = vec3( 0.0 );
    reflectedLight.indirectDiffuse = rmProbeIrr * BRDF_Lambert( material.diffuseColor );
    totalEmissiveRadiance = vec3( 0.0 );
  }
}
`;
const EMISSIVE = /* glsl */ `
totalEmissiveRadiance *= mix( 1.0, rmEmissive, skyOn );
`;
const WORLD = /* glsl */ `
{
  vec4 skyW = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    skyW = batchingMatrix * skyW;
  #endif
  #ifdef USE_INSTANCING
    skyW = instanceMatrix * skyW;
  #endif
  vSkyWorld = ( modelMatrix * skyW ).xyz;
}
`;
const WORLD_FROM_VIEW = /* glsl */ `
vSkyWorld = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz + cameraPosition;
`;
const HAZE_PARS_VERTEX = /* glsl */ `
#ifdef USE_FOG
  varying float vSkyFogY;
#endif
`;
const HAZE_VERTEX = /* glsl */ `
#ifdef USE_FOG
  vSkyFogY = dot( viewMatrix[ 1 ].xyz, mvPosition.xyz ) + cameraPosition.y;
#endif
`;
const HAZE_PARS = /* glsl */ `
#ifdef USE_FOG
  varying float vSkyFogY;
#endif
`;
const HAZE = /* glsl */ `
#ifdef USE_FOG
  float skyRoom = skyClearRooms * max( skyInOffice( vSkyWorld ), skyInGarage( vSkyWorld ) );
  float skyFogDepth = vFogDepth * ( 1.0 - skyRoom );
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * skyFogDepth * skyFogDepth );
  #else
    // How many times as far off the haze is as down on the street; and past HAZE_MAX, from 45% of
    // the way there, as the haze on the roof always went.
    float skyReach = 1.0 + max( max( cameraPosition.y, vSkyFogY ) - skyStreet - ${HAZE_CLEAR.toFixed(1)}, 0.0 ) / ${HAZE_ABOVE.toFixed(1)};
    float fogFactor = max( smoothstep( fogNear, fogFar, skyFogDepth / skyReach ), smoothstep( ${(HAZE_MAX * 0.45).toFixed(1)}, ${HAZE_MAX.toFixed(1)}, skyFogDepth ) );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;
THREE.Material.prototype.onBeforeCompile = function (this: THREE.Material, shader) {
  const fogged = shader.fragmentShader.includes('#include <fog_fragment>');
  const lit = shader.fragmentShader.includes('#include <lights_fragment_end>');
  if (!lit && shader.fragmentShader.includes('#include <opaque_fragment>')) {
    const glow = this.toneMapped === false;
    shader.uniforms.rmBakeGlow = skyUniforms.rmBakeGlow;
    if (glow) shader.uniforms.rmGlow = skyUniforms.rmGlow;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float rmBakeGlow;${glow ? '\nuniform float rmGlow;' : ''}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>\ngl_FragColor.rgb *= rmBakeGlow${glow ? ' * rmGlow' : ''};`);
  }
  if (!fogged && !lit) return;
  Object.assign(shader.uniforms, skyUniforms);
  const world = shader.vertexShader.includes('#include <project_vertex>') ? ['#include <project_vertex>', WORLD] : ['#include <fog_vertex>', WORLD_FROM_VIEW];
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSkyWorld;').replace(world[0], `${world[0]}\n${world[1]}`);
  const finish = surfaceFinish(this);
  if (finish) Object.assign(shader.uniforms, reflectionUniforms);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${PARS}\n${finish ? RADIANCE_PARS : ''}`);
  if (fogged) {
    shader.vertexShader = shader.vertexShader.replace('#include <fog_pars_vertex>', `#include <fog_pars_vertex>\n${HAZE_PARS_VERTEX}`).replace('#include <fog_vertex>', `#include <fog_vertex>\n${HAZE_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <fog_pars_fragment>', `#include <fog_pars_fragment>\n${HAZE_PARS}`).replace('#include <fog_fragment>', HAZE);
  }
  if (lit) {
    void (Object.assign(shader.uniforms, surfaceUniforms, axisProbeUniforms, roomUniforms),
    (shader.fragmentShader = shader.fragmentShader.replace('#include <lights_pars_begin>', `#include <lights_pars_begin>\n${AXIS_PROBE_GLSL}\n${ROOM_PARS}`)));
    if (finish) {
      shader.uniforms.rmFinish = { value: new THREE.Vector2(...finish) };
      const surfacePars = 'uniform float rmSurface;\nuniform vec2 rmFinish;\nvarying vec3 vRmSurface;';
      shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${surfacePars}\nuniform vec3 skyOffice;\nuniform float rmFill;`).replace(WORLD, `${WORLD}\n${SURFACE_VERTEX}`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${surfacePars}`);
      if ((this as THREE.MeshToonMaterial).isMeshToonMaterial) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', 'outgoingLight += reflectedLight.indirectSpecular;\n#include <opaque_fragment>');
    }
    const contact = this.userData.floorContact === true;
    const wall = this.userData.wallContact === true;
    if (contact || wall) shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float rmContact;');
    if (contact) shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D rmContactMap;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_fragment_begin>', `${SURFACE}\n#include <lights_fragment_begin>`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${LIGHT}\n${finish ? SURFACE_LIGHT : ''}\n${contact ? CONTACT_LIGHT : ''}\n${wall ? WALL_CONTACT : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${EMISSIVE}`);
  }
};
THREE.Material.prototype.customProgramCacheKey = function (this: THREE.Material) {
  const own = Object.hasOwn(this, 'onBeforeCompile') ? `|${this.onBeforeCompile.toString()}` : '';
  return `${this.toneMapped === false ? 'sky:glow' : 'sky'}|surface:${surfaceFinish(this) ? 'on' : 'off'}|contact:${this.userData.floorContact === true}|wall:${this.userData.wallContact === true}${own}`;
};
