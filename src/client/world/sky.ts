import * as THREE from 'three';
import { FLOOR, STREET_Y } from '../../shared/layout';
import type { SkyState, Weather } from '../../shared/protocol';
import { guessPlace } from '../../shared/sun';
import type { NightParts } from './outside';
import { indoorLampColorSlots, indoorLampSlots, lampColorSlots, lampSlots, MAX_INDOOR_LAMPS, MAX_LAMPS, MAX_SCREENS, SCREEN_POWER, SCREEN_REACH, screenColorSlots, screenDirSlots, screenSlots, skyUniforms } from './sky/shaders';
import { buildCelestialDome, buildLampHalos, clamp01, CLEAR_NIGHT, DEG, describeSky, ease, FULL_DAY, INDOOR_HANDS, lerp, MOON_AT, NIGHT, shelteredBounds, SKY_COLORS, skyward, withBaselineOfficeFill } from './sky/atmosphere';
import { createPrecipitation, type LightningState, type PrecipitationParts, stepLightning, stepPrecipitation } from './sky/weather';
export { HAZE_MAX, remasterUniforms } from './sky/shaders';
export { CLEAR_NIGHT, describeSky, withBaselineOfficeFill };
const _lampColor = new THREE.Color();
const _screenOrder: number[] = [];
const _screenDist: number[] = [];
let _appliedLampsOwner: Sky | null = null;
let _appliedLampsSeq = -1;
let _appliedLampsOn = Number.NaN;
let _appliedOverhead = Number.NaN;
let _appliedRoof: boolean | null = null;
let _appliedBulbs = -1;
let _appliedWindows = -1;
let _appliedHalos = -1;
export type ScreenGlow = { pos: THREE.Vector3; dir: THREE.Vector3; power: number };
export type SkyLights = { sun: THREE.DirectionalLight; hemi: THREE.HemisphereLight; ambient: THREE.AmbientLight };
export class Sky {
  private preview: { weather?: Weather; intensity?: number } = {};
  onThunder: ((delay: number, loud: number) => void) | null = null;
  rain = 0;
  snow = 0;
  readonly lampsOn = 1;
  private overhead = 1;
  private roof = false;
  private roofStreet = 0;
  private state: SkyState;
  private heard = false;
  private snap = true;
  private cover = 0;
  private fog = 0;
  private storm = 0;
  private wet = 0;
  private lying = 0;
  private readonly stormState: LightningState = { flash: 0, flashes: [], nextFlash: 0 };
  private level = 1;
  private readonly dir = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private readonly dome: THREE.Group;
  private readonly stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly moonDisc: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly halos: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>[];
  private readonly groundHalos = new THREE.Group();
  private street = NaN;
  private outdoorLamps: NightParts['lamps'] = [];
  private indoorLamps: NightParts['lamps'] = [];
  private readonly precip: PrecipitationParts;
  private lampsSeq = 0;
  constructor(
    private scene: THREE.Scene,
    private lights: SkyLights,
    private night: NightParts,
  ) {
    const here = guessPlace();
    void ((this.state = { ...here, utcOffset: -new Date().getTimezoneOffset(), weather: 'clear', intensity: 0 }), (scene.fog ??= new THREE.Fog(SKY_COLORS.night, 40, 90)));
    if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color(SKY_COLORS.night);
    void (this.setOverhead(this.overhead), skyUniforms.skyGarage.value.copy(SKY_COLORS.garage).multiplyScalar(NIGHT.garage), this.placeLamps());
    const celestial = buildCelestialDome();
    void ((this.dome = celestial.dome), (this.stars = celestial.stars), (this.moonDisc = celestial.moonDisc), scene.add(this.dome), (this.halos = buildLampHalos(night, scene, this.groundHalos)), scene.add(this.groundHalos));
    this.precip = createPrecipitation(scene);
  }
  set(state: SkyState) {
    if (!this.heard || state.lat !== this.state.lat || state.lon !== this.state.lon) this.snap = true;
    void ((this.state = state), (this.heard = true));
  }
  show(preview: { weather?: Weather; intensity?: number }) {
    void ((this.preview = preview), (this.snap = true));
  }
  private placeLamps() {
    void (this.lampsSeq++, (this.street = this.night.street));
    const drop = STREET_Y - this.street;
    void ((skyUniforms.skyDrop.value = drop), (this.groundHalos.position.y = -drop));
    const lo = skyUniforms.skyLampMin.value.set(Infinity, Infinity, Infinity);
    const hi = skyUniforms.skyLampMax.value.set(-Infinity, -Infinity, -Infinity);
    const indoorLo = skyUniforms.skyIndoorLampMin.value.set(Infinity, Infinity, Infinity);
    const indoorHi = skyUniforms.skyIndoorLampMax.value.set(-Infinity, -Infinity, -Infinity);
    void ((this.outdoorLamps = this.night.lamps.filter((l) => !l.indoor).slice(0, MAX_LAMPS)), (this.indoorLamps = this.night.lamps.filter((l) => l.indoor).slice(0, MAX_INDOOR_LAMPS)));
    for (let i = 0; i < this.outdoorLamps.length; i++) {
      const l = this.outdoorLamps[i];
      const y = l.ground ? l.y - drop : l.y;
      void (lampSlots.set(i, l.x, y, l.z, l.reach), (lo.x = Math.min(lo.x, l.x - l.reach)), (lo.y = Math.min(lo.y, y - l.reach)), (lo.z = Math.min(lo.z, l.z - l.reach)), (hi.x = Math.max(hi.x, l.x + l.reach)));
      void ((hi.y = Math.max(hi.y, y + l.reach)), (hi.z = Math.max(hi.z, l.z + l.reach)));
    }
    for (let i = 0; i < this.indoorLamps.length; i++) {
      const l = this.indoorLamps[i];
      void (indoorLampSlots.set(i, l.x, l.y, l.z, l.reach), (indoorLo.x = Math.min(indoorLo.x, l.x - l.reach)), (indoorLo.y = Math.min(indoorLo.y, l.y - l.reach)), (indoorLo.z = Math.min(indoorLo.z, l.z - l.reach)));
      void ((indoorHi.x = Math.max(indoorHi.x, l.x + l.reach)), (indoorHi.y = Math.max(indoorHi.y, l.y + l.reach)), (indoorHi.z = Math.max(indoorHi.z, l.z + l.reach)));
    }
  }
  setOverhead(k: number) {
    void ((this.overhead = clamp01(k)), skyUniforms.skyOffice.value.copy(SKY_COLORS.officeNight).multiplyScalar(NIGHT.office * this.overhead));
  }
  setRoof(on: boolean, drop = 0) {
    void ((this.roof = on), (this.roofStreet = -drop), (skyUniforms.skyInside.value = skyUniforms.skyClearRooms.value = on ? 0 : 1));
  }
  setScreens(glows: readonly ScreenGlow[], count: number, eye: THREE.Vector3) {
    const n = Math.min(count, glows.length);
    _screenOrder.length = n;
    for (let i = 0; i < n; i++) void ((_screenOrder[i] = i), (_screenDist[i] = glows[i].pos.distanceToSquared(eye)));
    if (n > 1) _screenOrder.sort((a, b) => _screenDist[a] - _screenDist[b]);
    const shown = Math.min(n, MAX_SCREENS);
    const lo = skyUniforms.skyScreenMin.value.set(Infinity, Infinity, Infinity);
    const hi = skyUniforms.skyScreenMax.value.set(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i < shown; i++) {
      const g = glows[_screenOrder[i]];
      void (screenSlots.set(i, g.pos.x, g.pos.y, g.pos.z, SCREEN_REACH), screenDirSlots.set(i, g.dir.x, g.dir.y, g.dir.z), screenColorSlots.setColor(i, SKY_COLORS.screen, SCREEN_POWER * g.power));
      void ((lo.x = Math.min(lo.x, g.pos.x - SCREEN_REACH)), (lo.y = Math.min(lo.y, g.pos.y - SCREEN_REACH)), (lo.z = Math.min(lo.z, g.pos.z - SCREEN_REACH)), (hi.x = Math.max(hi.x, g.pos.x + SCREEN_REACH)));
      void ((hi.y = Math.max(hi.y, g.pos.y + SCREEN_REACH)), (hi.z = Math.max(hi.z, g.pos.z + SCREEN_REACH)));
    }
    skyUniforms.skyScreenCount.value = this.roof ? 0 : shown;
  }
  private sheltered(x: number, z: number): boolean {
    return !this.roof && shelteredBounds(x, z);
  }
  shading(on: boolean) {
    skyUniforms.skyOn.value = on ? 1 : 0;
  }
  lightAt(p: THREE.Vector3): number {
    const inside = !this.roof && ((p.x > FLOOR.minX && p.x < FLOOR.maxX && p.z > FLOOR.minZ && p.z < FLOOR.maxZ) || (shelteredBounds(p.x, p.z) && p.y < 0));
    if (inside) return INDOOR_HANDS;
    let lamp = 0;
    if (!this.roof) {
      const drop = STREET_Y - this.street;
      for (const l of this.night.lamps) lamp = Math.max(lamp, 1 - Math.hypot(l.x - p.x, (l.ground ? l.y - drop : l.y) - p.y, l.z - p.z) / l.reach);
    }
    return Math.min(1, Math.max(this.level, lamp * this.lampsOn));
  }
  update(dt: number, t: number, camera: THREE.Camera) {
    if (this.night.street !== this.street) this.placeLamps();
    const s = this.state;
    const weather = this.preview.weather ?? s.weather;
    const k = this.preview.intensity ?? (this.preview.weather ? 0.8 : s.intensity);
    const snap = this.snap;
    this.snap = false;
    const step = (x: number, to: number, secs: number) => (snap ? to : ease(x, to, dt, secs));
    const wantCover = weather === 'clear' ? 0 : weather === 'cloudy' ? k : weather === 'rain' ? 0.8 + 0.2 * k : weather === 'storm' ? 1 : weather === 'snow' ? 0.85 : 0.5;
    const wantRain = weather === 'rain' ? k : weather === 'storm' ? Math.max(0.8, k) : 0;
    const wantSnow = weather === 'snow' ? k : 0;
    const wantFog = weather === 'fog' ? k : weather === 'rain' ? 0.12 * k : weather === 'snow' ? 0.3 * k : 0;
    const wantStorm = weather === 'storm' ? 1 : 0;
    void ((this.cover = step(this.cover, wantCover, 20)), (this.rain = step(this.rain, wantRain, 12)), (this.snow = step(this.snow, wantSnow, 12)), (this.fog = step(this.fog, wantFog, 20)));
    void ((this.storm = step(this.storm, wantStorm, 10)), (this.wet = snap ? (this.rain > 0.05 ? 1 : 0) : ease(this.wet, this.rain > 0.05 ? 1 : 0, dt, this.rain > 0.05 ? 30 : 400)));
    void ((this.lying = snap ? (this.snow > 0.05 ? 1 : 0) : ease(this.lying, this.snow > 0.05 ? 1 : 0, dt, this.snow > 0.05 ? 120 : 900)), (skyUniforms.skyWet.value = this.wet * (1 - this.lying)));
    void ((skyUniforms.skySnow.value = this.lying * 0.9), stepLightning(this.stormState, t, dt, this.storm, this.onThunder));
    const flash = this.stormState.flash;
    const moonI = NIGHT.moon * (1 - 0.75 * this.cover);
    const hemiI = NIGHT.hemi * (1 - 0.3 * this.storm);
    const ambI = NIGHT.ambient;
    const { sun, hemi, ambient } = this.lights;
    void ((hemi.intensity = hemiI + flash * 3), hemi.color.copy(SKY_COLORS.hemiSkyNight), hemi.groundColor.copy(SKY_COLORS.hemiGroundNight), (ambient.intensity = ambI + flash), ambient.color.copy(SKY_COLORS.ambientNight));
    const lightEl = 50 * DEG;
    void (this.dir.set(Math.cos(lightEl) * Math.sin(MOON_AT.az), Math.sin(lightEl), -Math.cos(lightEl) * Math.cos(MOON_AT.az)), sun.position.copy(sun.target.position).addScaledVector(this.dir, 45), (sun.intensity = moonI));
    void (sun.color.copy(SKY_COLORS.moon), (this.level = clamp01((hemiI + ambI + 0.6 * moonI) / FULL_DAY)), this.applyLampLighting());
    const sky = (this.scene.background as THREE.Color).copy(SKY_COLORS.night);
    void (sky.lerp(SKY_COLORS.greyNight, this.cover * 0.85), sky.lerp(SKY_COLORS.fogNight, this.fog), sky.lerp(SKY_COLORS.flash, flash * 0.5));
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(sky);
    const precip = Math.max(this.rain, this.snow);
    void ((fog.near = lerp(40, 3, this.fog) * (1 - 0.4 * precip)), (fog.far = lerp(90, 28, this.fog) * (1 - 0.3 * precip)), (skyUniforms.skyStreet.value = this.roof ? this.roofStreet : this.night.street));
    void (this.night.clouds.color.copy(SKY_COLORS.white).lerp(SKY_COLORS.cloudGrey, this.cover), (this.night.clouds.visible = this.fog < 0.6), camera.getWorldPosition(this.camPos), this.dome.position.copy(this.camPos));
    const clear = (1 - this.cover) * (1 - this.fog);
    void ((this.stars.material.opacity = clear), (this.stars.visible = this.stars.material.opacity > 0.01), skyward(MOON_AT.el, MOON_AT.az, this.dir), this.moonDisc.position.copy(this.dir).normalize().multiplyScalar(160));
    void (this.moonDisc.scale.setScalar(1), this.moonDisc.material.color.copy(SKY_COLORS.white), (this.moonDisc.material.opacity = clear), (this.moonDisc.visible = this.moonDisc.material.opacity > 0.01));
    const lit = 0.3 + 0.7 * Math.max(this.level, this.lampsOn * 0.5);
    void (this.precip.rainLines.material.color.set('#bcd0e6').multiplyScalar(lit), this.precip.flakes.material.color.setScalar(lit));
    stepPrecipitation(this.precip, dt, t, this.camPos, this.street, this.storm, this.rain, this.snow, (x, z) => this.sheltered(x, z));
  }
  private applyLampLighting() {
    if (
      _appliedLampsOwner === this &&
      _appliedLampsSeq === this.lampsSeq &&
      _appliedLampsOn === this.lampsOn &&
      _appliedOverhead === this.overhead &&
      _appliedRoof === this.roof &&
      _appliedBulbs === this.night.bulbs.length &&
      _appliedWindows === this.night.windows.length &&
      _appliedHalos === this.halos.length
    )
      return;
    void ((_appliedLampsOwner = this), (_appliedLampsSeq = this.lampsSeq), (_appliedLampsOn = this.lampsOn), (_appliedOverhead = this.overhead), (_appliedRoof = this.roof), (_appliedBulbs = this.night.bulbs.length));
    void ((_appliedWindows = this.night.windows.length), (_appliedHalos = this.halos.length));
    const lamps = this.outdoorLamps.length;
    skyUniforms.skyLampCount.value = this.roof ? 0 : lamps;
    for (let i = 0; i < lamps; i++) {
      const l = this.outdoorLamps[i];
      lampColorSlots.setColor(i, _lampColor.set(l.color), l.power * this.lampsOn);
    }
    skyUniforms.skyIndoorLampCount.value = this.roof ? 0 : this.indoorLamps.length;
    for (let i = 0; i < this.indoorLamps.length; i++) {
      const l = this.indoorLamps[i];
      indoorLampColorSlots.setColor(i, _lampColor.set(l.color), l.power * this.lampsOn);
    }
    for (let i = 0; i < this.night.bulbs.length; i++) {
      const b = this.night.bulbs[i];
      b.mat.emissiveIntensity = lerp(b.day, 1, this.lampsOn) * (b.overhead ? this.overhead : 1);
    }
    for (let i = 0; i < this.night.windows.length; i++) this.night.windows[i].emissiveIntensity = this.lampsOn * 1.1;
    for (let i = 0; i < this.halos.length; i++) {
      const h = this.halos[i];
      void ((h.material.opacity = this.lampsOn * 0.85), (h.visible = !this.roof));
    }
  }
}
