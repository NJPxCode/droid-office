import * as THREE from 'three';
import { gunSkin, type GunSkin } from '../gun-skins';
import { toonUnique } from './toon';

// The hand pass has no world reflections. A broad window, a narrow ceiling strip
// and a warm floor in view space keep the metal readable as the wrist rolls.
const FINISH = /* glsl */ `
  vec3 Vg = normalize(vViewPosition);
  vec3 Rg = reflect(-Vg, normal);
  float edge = 1.0 - max(0.0, dot(Vg, normal));
  float h = Rg.y + 0.22 * Rg.x;
  float windowBand = smoothstep(-0.14, 0.17, h) * (1.0 - smoothstep(0.25, 0.6, h));
  float strip = 1.0 - smoothstep(0.025, 0.14, abs(h - 0.78));
  float glint = 1.0 - smoothstep(0.01, 0.09, abs(Rg.x + 0.33 * Rg.z + 0.52));
  vec3 sky = mix(vec3(0.58, 0.42, 0.32), vec3(0.26, 0.41, 0.6), smoothstep(-0.75, -0.18, h));
  sky += vec3(0.8, 0.93, 1.0) * (windowBand + 1.55 * strip + 0.62 * glint);
  if (uSatin) {
    float softbox = 1.0 - smoothstep(0.0, 0.55, abs(h - 0.22));
    sky = vec3(0.38, 0.39, 0.41) + vec3(0.64 * softbox + 0.45 * strip + 0.18 * glint);
  }
  vec3 p = vAlloy * 1000.0;
  float brush = p.y + 0.4 * p.x;
  float grain = sin(brush * 5.4 + 0.2 * sin(brush * 1.8) + p.z * 0.11) * (1.0 - smoothstep(0.2, 1.4, fwidth(brush)));
  float inlay = 0.0;
  float dark = 0.0;
  if (uPart == 1) {
    float around = atan(p.x, p.z + 9.0) * (24.0 / 6.2831853);
    vec2 d = p.y / 4.8 + vec2(around, -around);
    vec2 weave = smoothstep(vec2(0.22), vec2(0.5), abs(fract(d) - 0.5));
    dark = max(weave.x, weave.y) * 0.48 * (1.0 - smoothstep(0.15, 0.58, length(fwidth(d))));
    inlay = 1.0 - smoothstep(0.5, 1.1, abs(p.y + 71.0 - p.z * 0.13));
  } else if (uPart == 2) {
    float rim = abs(p.z);
    dark = 0.7 * (1.0 - smoothstep(1.2, 1.9, abs(rim - 26.0)));
    inlay = 1.0 - smoothstep(0.3, 0.82, abs(rim - 26.0));
  } else if (uPart == 3) {
    float stripe = p.z - 0.45 * (p.y - 45.0);
    float badge = 1.0 - smoothstep(0.7, 1.4, abs(mod(stripe, 6.0) - 3.0));
    inlay = badge * step(96.0, stripe) * step(stripe, 114.0) * smoothstep(39.0, 41.0, p.y) * (1.0 - smoothstep(49.0, 51.0, p.y));
    dark = 0.68 * (1.0 - smoothstep(0.4, 1.2, abs(p.y - 45.0))) * smoothstep(115.0, 117.0, stripe) * (1.0 - smoothstep(214.0, 216.0, stripe));
  }
  float fresnel = edge * edge * edge;
  vec3 shine = mix(diffuseColor.rgb, vec3(1.0), uSatin ? 0.012 + 0.2 * fresnel : 0.045 + 0.45 * fresnel);
  float light = 1.0;
  #if NUM_DIR_LIGHTS > 0
    light = clamp(directionalLights[0].color.r * 0.5, 0.15, 1.0);
  #endif
  outgoingLight = (outgoingLight * 0.34 + light * sky * shine * (0.53 + grain * 0.06)) * (1.0 - dark);
  outgoingLight = mix(outgoingLight, uAccent * (0.85 + 0.35 * windowBand), inlay);
  float band = 1.0 - smoothstep(2.0, 22.0, abs(p.z - mix(-80.0, 280.0, uSweep)));
  outgoingLight += (uAccent + vec3(0.18)) * (band * 1.4 + uGlow * (inlay + 0.65 * edge * edge));
`;
let skin = gunSkin();
const accent = { value: new THREE.Color(skin.accent) };
const satin = { value: skin.id === 'space-gray' };
const sweep = { value: 0 };
const glow = { value: 0 };
const parts = {
  GunFrame: ['frame', 0],
  GunWalnut: ['grip', 1],
  GunSteel: ['steel', 3],
  GunDrum: ['steel', 2],
  GunDark: ['trim', 0],
  GunOrange: ['accent', 0],
  GunBrass: ['frame', 0],
} as const;
type Part = keyof typeof parts;
const materials = new Map<Part, THREE.MeshToonMaterial>();

// The owner, avatar and warm-up stand-in share one palette and shader program.
export function setGunSkin(id: GunSkin) {
  skin = gunSkin(id);
  accent.value.set(skin.accent);
  satin.value = skin.id === 'space-gray';
  for (const [part, mat] of materials) mat.color.set(skin[parts[part][0]]);
}
export function gunLight(progress: number, intensity: number) {
  sweep.value = progress;
  glow.value = intensity;
}
export function gunMaterial(name: string, drum: boolean) {
  const part = drum && name === 'GunSteel' ? 'GunDrum' : Object.hasOwn(parts, name) ? (name as Part) : 'GunFrame';
  const existing = materials.get(part);
  if (existing) return existing;
  const [color, pattern] = parts[part];
  const mat = toonUnique(skin[color], 'metal');
  mat.name = part === 'GunWalnut' ? 'GunGrip' : part;
  mat.onBeforeCompile = function (shader, renderer) {
    THREE.Material.prototype.onBeforeCompile.call(this, shader, renderer);
    Object.assign(shader.uniforms, { uPart: { value: pattern }, uAccent: accent, uSatin: satin, uSweep: sweep, uGlow: glow });
    shader.vertexShader = `varying vec3 vAlloy;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlloy = position;');
    shader.fragmentShader = `varying vec3 vAlloy;
      uniform int uPart;
      uniform vec3 uAccent;
      uniform bool uSatin;
      uniform float uSweep, uGlow;
      ${shader.fragmentShader}`.replace('#include <opaque_fragment>', `${FINISH}\n#include <opaque_fragment>`);
  };
  materials.set(part, mat);
  return mat;
}

export class ChargeDial {
  private material = new THREE.MeshBasicMaterial({ color: accent.value, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  readonly ring = new THREE.Mesh(new THREE.RingGeometry(0.027, 0.028, 96), this.material);
  private ticks = new THREE.Mesh(new THREE.RingGeometry(0.022, 0.025, 48), this.material);
  constructor() {
    this.ring.name = 'magnum-charge-dial';
    this.ring.position.z = -0.036;
    this.ring.add(this.ticks);
    const index = this.ticks.geometry.index!;
    // Leave a gap between each pair of luminous segments.
    for (let i = 0; i < index.count; i += 12) for (let j = 0; j < 6; j++) index.setX(i + j, 0);
    this.update(0);
  }
  update(amount: number) {
    this.ring.visible = amount > 0;
    if (!this.ring.visible) return;
    this.material.color.copy(accent.value);
    this.material.opacity = Math.min(1, amount * 5);
    this.ring.scale.setScalar(0.82 + amount * 0.27);
    this.ring.rotation.z = amount * Math.PI;
    this.ticks.geometry.setDrawRange(0, Math.round(24 * amount) * 12);
  }
}
