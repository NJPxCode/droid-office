import type * as THREE from 'three';
import type { OutlineEffect } from '../outline-effect';
import type { Upscaler } from '../world/upscaler';
import { Remaster } from '../world/remaster';
import { bakeBudget, bakeKey, loadRemaster, type RemasterSettings, resolveRemaster, saveRemaster } from '../remaster-settings';
import { bakeCache } from '../gi-cache';
import { SCENE_HASH } from '../scene-hash';
import { reportHdr } from '../native-bridge';
import type { Settings } from '../state';
export type RemasterPipelineHost = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
  effect: OutlineEffect;
  upscaler: Upscaler;
  settings: Settings;
  readonly upTop: boolean;
  readonly hasWelcome: boolean;
  refreshMs(): number;
  hideWhileBaking(): THREE.Object3D[];
  renderWake(): void;
  sceneChanged(): void;
};
export function createRemasterPipeline(host: RemasterPipelineHost) {
  const { renderer, scene, camera, sun, hemi, ambient, effect, upscaler, settings, renderWake, sceneChanged } = host;
  let outlineKey = '1.8|1';
  let remasterSettings: RemasterSettings = loadRemaster();
  let remasterParams = resolveRemaster(remasterSettings);
  const remaster = new Remaster(renderer, scene, { sun, hemi, ambient }, remasterParams, () => void (reportHdr(remaster.hdr.active), window.dispatchEvent(new Event('office:hdr')), renderWake()), bakeCache);
  remaster.gi.hideWhileBaking = host.hideWhileBaking;
  let remasterSavedAt = 0;
  let remasterSaveTimer = 0;
  function applyRemaster() {
    const s = (remasterParams = resolveRemaster(remasterSettings));
    remaster.configure(s);
    const key = s.enabled ? `${s.outlineThickness}|${s.outlineOpacity}` : '1.8|1';
    if (key !== outlineKey) void ((outlineKey = key), effect.setDefaults((s.enabled ? s.outlineThickness : 1.8) / 1000, s.enabled ? s.outlineOpacity : 1));
    effect.enabled = !s.enabled || s.outlines;
    if (s.enabled) upscaler.reset();
    sceneChanged();
  }
  function changeRemaster(s: RemasterSettings) {
    void ((remasterSettings = s), applyRemaster(), window.clearTimeout(remasterSaveTimer));
    const now = performance.now();
    if (now - remasterSavedAt > 400) void ((remasterSavedAt = now), saveRemaster(s));
    else remasterSaveTimer = window.setTimeout(() => saveRemaster(remasterSettings), 400);
  }
  let lastBakeParams: typeof remasterParams | null = null;
  let lastBakeOverhead = Number.NaN;
  let lastBakeHash = '\0';
  let cachedBakeKey = '';
  function drawScene() {
    if (remaster.active) {
      void ((remaster.gi.paused = host.upTop), (remaster.gi.overhead = settings.graphics.overhead), (remaster.gi.budgetMs = bakeBudget(settings.graphics.fpsCap, host.refreshMs())));
      const bakedHash = host.hasWelcome ? SCENE_HASH : '';
      if (remasterParams !== lastBakeParams || settings.graphics.overhead !== lastBakeOverhead || bakedHash !== lastBakeHash)
        void ((lastBakeParams = remasterParams), (lastBakeOverhead = settings.graphics.overhead), (lastBakeHash = bakedHash), (cachedBakeKey = bakeKey(remasterParams, settings.graphics.overhead, bakedHash)));
      void (remaster.gi.setKey(cachedBakeKey), remaster.draw(() => effect.render(scene, camera)));
    } else upscaler.draw(camera, () => effect.render(scene, camera));
  }
  const rendererSettings = {
    remastered: () => remasterSettings.enabled,
    set: (on: boolean) => changeRemaster({ ...remasterSettings, enabled: on }),
    hdr: () => remasterSettings.hdr,
    setHdr: (on: boolean) => changeRemaster({ ...remasterSettings, hdr: on }),
    hdrNote: () => {
      if (!remasterSettings.enabled || !remasterSettings.hdr) return '';
      const h = remaster.hdr;
      return h.state === 'starting' ? 'Starting HDR output…' : h.state === 'unsupported' ? `HDR is off: ${h.reason}.` : h.reason ? `HDR is on, but ${h.reason}.` : '';
    },
  };
  return {
    remaster,
    rendererSettings,
    applyRemaster,
    drawScene,
    get resolution() {
      return remasterParams.resolution;
    },
    get baking() {
      return remaster.active && remaster.gi.baking && !remaster.gi.paused;
    },
  };
}
