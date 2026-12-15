import type * as THREE from 'three';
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
  settings: Settings;
  readonly upTop: boolean;
  readonly hasWelcome: boolean;
  refreshMs(): number;
  hideWhileBaking(): THREE.Object3D[];
  renderWake(): void;
  sceneChanged(): void;
};
export function createRemasterPipeline(host: RemasterPipelineHost) {
  const { renderer, scene, camera, sun, hemi, ambient, settings, renderWake, sceneChanged } = host;
  let remasterSettings: RemasterSettings = loadRemaster();
  let remasterParams = resolveRemaster(remasterSettings);
  const remaster = new Remaster(renderer, scene, { sun, hemi, ambient }, remasterParams, () => void (reportHdr(remaster.hdr.active), window.dispatchEvent(new Event('office:hdr')), renderWake()), bakeCache);
  remaster.gi.hideWhileBaking = host.hideWhileBaking;
  function applyRemaster() {
    const s = (remasterParams = resolveRemaster(remasterSettings));
    remaster.configure(s);
    sceneChanged();
  }
  function changeHdr(hdr: boolean) {
    remasterSettings = { hdr };
    applyRemaster();
    saveRemaster(remasterSettings);
  }
  let lastBakeParams: typeof remasterParams | null = null;
  let lastBakeOverhead = Number.NaN;
  let lastBakeHash = '\0';
  let cachedBakeKey = '';
  function drawScene() {
    void ((remaster.gi.paused = host.upTop), (remaster.gi.overhead = settings.graphics.overhead), (remaster.gi.budgetMs = bakeBudget(settings.graphics.fpsCap, host.refreshMs())));
    const bakedHash = host.hasWelcome ? SCENE_HASH : '';
    if (remasterParams !== lastBakeParams || settings.graphics.overhead !== lastBakeOverhead || bakedHash !== lastBakeHash)
      void ((lastBakeParams = remasterParams), (lastBakeOverhead = settings.graphics.overhead), (lastBakeHash = bakedHash), (cachedBakeKey = bakeKey(remasterParams, settings.graphics.overhead, bakedHash)));
    void (remaster.gi.setKey(cachedBakeKey), remaster.draw(() => renderer.render(scene, camera)));
  }
  const rendererSettings = {
    hdr: () => remasterSettings.hdr,
    setHdr: changeHdr,
    hdrNote: () => {
      if (!remasterSettings.hdr) return '';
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
      return remaster.gi.baking && !remaster.gi.paused;
    },
  };
}
