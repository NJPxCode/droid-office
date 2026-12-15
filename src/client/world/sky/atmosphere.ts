import * as THREE from 'three';
import type { SkyState, Weather } from '../../../shared/protocol';
import type { NightParts } from '../outside';
import { BUILDING_BOUNDS, skyUniforms } from './shaders';
export const DEG = Math.PI / 180;
export const lerp = THREE.MathUtils.lerp;
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const ease = (x: number, to: number, dt: number, secs: number) => x + (to - x) * (1 - Math.exp(-dt / secs));
const LABEL: Record<Weather, string> = { clear: 'Clear', cloudy: 'Cloudy', rain: 'Rain', storm: 'Thunderstorm', snow: 'Snow', fog: 'Fog' };
const ICON: Record<Weather, string> = { clear: '☀️', cloudy: '☁️', rain: '🌧️', storm: '⛈️', snow: '🌨️', fog: '🌫️' };
export function describeSky(s: SkyState, now = Date.now()): string {
  const icon = s.weather === 'clear' ? '🌙' : ICON[s.weather];
  const time = new Date(now + s.utcOffset * 60_000).toLocaleTimeString([], { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  const where = s.city ? ` · ${s.city}${s.temp !== undefined ? `, ${s.temp} °C` : ''}` : '';
  return `${icon} ${LABEL[s.weather]} · ${time} office time${where}`;
}
export const SKY_COLORS = {
  dusk: new THREE.Color('#ffb48c'),
  night: new THREE.Color('#493e59'),
  greyNight: new THREE.Color('#2a3649'),
  fogNight: new THREE.Color('#454c5d'),
  flash: new THREE.Color('#e4e9ff'),
  moon: new THREE.Color('#9aa4c4'),
  hemiSkyNight: new THREE.Color('#33353f'),
  hemiGroundNight: new THREE.Color('#161616'),
  ambientNight: new THREE.Color('#56586a'),
  white: new THREE.Color('#ffffff'),
  officeNight: new THREE.Color('#383a46'),
  garage: new THREE.Color('#3a3c42'),
  cloudGrey: new THREE.Color('#a3abb6'),
  screen: new THREE.Color('#ee6018'),
};
export const NIGHT = { moon: 0.18, hemi: 0.3, ambient: 0.1, office: 1.6, garage: 1.4 } as const;
export const CLEAR_NIGHT = { moon: NIGHT.moon, hemi: NIGHT.hemi, ambient: NIGHT.ambient } as const;
export const MOON_AT = { el: 35 * DEG, az: 200 * DEG } as const;
export const INDOOR_HANDS = 0.4;
export const FULL_DAY = 1.5 + 0.5 + 0.6 * 2.2;
export const skyward = (el: number, az: number, out: THREE.Vector3) => out.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
export const shelteredBounds = (x: number, z: number) => x > BUILDING_BOUNDS.minX - 0.05 && x < BUILDING_BOUNDS.maxX + 0.05 && z > BUILDING_BOUNDS.minZ - 0.05 && z < BUILDING_BOUNDS.maxZ + 0.05;
export function setOfficeFill(overhead: number) {
  skyUniforms.skyOverhead.value = clamp01(overhead);
  skyUniforms.skyOffice.value.copy(SKY_COLORS.officeNight).multiplyScalar(NIGHT.office * skyUniforms.skyOverhead.value);
}
export function withBaselineOfficeFill(overhead: number, fn: () => void): void {
  const savedOverhead = skyUniforms.skyOverhead.value;
  const savedOffice = skyUniforms.skyOffice.value.clone();
  const savedScreenCount = skyUniforms.skyScreenCount.value;
  void (setOfficeFill(overhead), (skyUniforms.skyScreenCount.value = 0));
  try {
    fn();
  } finally {
    void ((skyUniforms.skyOverhead.value = savedOverhead), skyUniforms.skyOffice.value.copy(savedOffice), (skyUniforms.skyScreenCount.value = savedScreenCount));
  }
}
function moonTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  void ((c.width = 256), (c.height = 128));
  const g = c.getContext('2d')!;
  void ((g.fillStyle = '#ffffff'), g.fillRect(0, 0, 256, 128));
  for (let i = 0; i < 26; i++) {
    void ((g.fillStyle = `rgba(120, 110, 130, ${0.12 + Math.random() * 0.2})`), g.beginPath());
    void (g.ellipse(Math.random() * 256, 20 + Math.random() * 88, 6 + Math.random() * 18, 5 + Math.random() * 12, Math.random() * 3, 0, Math.PI * 2), g.fill());
  }
  const t = new THREE.CanvasTexture(c);
  return (t.colorSpace = THREE.SRGBColorSpace), t;
}
export function blobTexture(inner: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  void (grad.addColorStop(0, 'rgba(255,255,255,1)'), grad.addColorStop(inner, 'rgba(255,255,255,0.35)'), grad.addColorStop(1, 'rgba(255,255,255,0)'), (g.fillStyle = grad), g.fillRect(0, 0, 64, 64));
  return new THREE.CanvasTexture(c);
}
export function buildCelestialDome(): { dome: THREE.Group; stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>; moonDisc: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> } {
  const dome = new THREE.Group();
  const starPos: number[] = [];
  for (let i = 0; i < 700; i++) {
    const y = rand(0.08, 1);
    const a = rand(0, Math.PI * 2);
    const r = Math.sqrt(1 - y * y);
    starPos.push(Math.cos(a) * r * 170, y * 170, Math.sin(a) * r * 170);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: '#ffffff', size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }));
  const moonDisc = new THREE.Mesh(new THREE.SphereGeometry(3.2, 24, 16), new THREE.MeshBasicMaterial({ color: '#f2f1ea', transparent: true, fog: false, depthWrite: false }));
  return (moonDisc.material.userData.outlineParameters = { visible: false }), (moonDisc.material.map = moonTexture()), dome.add(stars, moonDisc), { dome, stars, moonDisc };
}
export function buildLampHalos(night: NightParts, scene: THREE.Scene, groundHalos: THREE.Group): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>[] {
  const halos: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>[] = [];
  const halo = blobTexture(0.25);
  const bySize = new Map<string, { size: number; ground: boolean; pos: number[]; col: number[] }>();
  for (const h of night.halos) {
    const key = `${h.size}|${!!h.ground}`;
    let set = bySize.get(key);
    if (!set) bySize.set(key, (set = { size: h.size, ground: !!h.ground, pos: [], col: [] }));
    set.pos.push(h.at.x, h.at.y, h.at.z);
    const c = new THREE.Color(h.color);
    set.col.push(c.r, c.g, c.b);
  }
  for (const { size, ground, pos, col } of bySize.values()) {
    const geo = new THREE.BufferGeometry();
    void (geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)), geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)));
    const p = new THREE.Points(geo, new THREE.PointsMaterial({ size, map: halo, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    void ((p.visible = false), halos.push(p), (ground ? groundHalos : scene).add(p));
  }
  return halos;
}
