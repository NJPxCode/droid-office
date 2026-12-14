import * as THREE from 'three';
import { OutlineEffect } from '../outline-effect';
import type { Hands } from '../world/hands';
export function createScenePresentation(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  void (renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)), (renderer.outputColorSpace = THREE.SRGBColorSpace));
  const outlineEffect = (thickness = 1.8, alpha = 1) => new OutlineEffect(renderer, { defaultThickness: thickness / 1000, defaultColor: [0.035, 0.035, 0.035], defaultAlpha: alpha });
  const effect = outlineEffect();
  renderer.info.autoReset = false;
  const NO_OUTLINE = { visible: false };
  const noOutline = (obj: THREE.Object3D) =>
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const geo = m.geometry;
      const flat = geo instanceof THREE.PlaneGeometry || geo instanceof THREE.CircleGeometry;
      if (Array.isArray(m.material))
        for (let i = 0; i < m.material.length; i++) {
          const mat = m.material[i];
          if (flat || mat instanceof THREE.MeshBasicMaterial) mat.userData.outlineParameters = NO_OUTLINE;
        }
      else {
        const mat = m.material;
        if (flat || mat instanceof THREE.MeshBasicMaterial) mat.userData.outlineParameters = NO_OUTLINE;
      }
    });
  const hiddenMatrixHooked = new WeakSet<THREE.Object3D>();
  function skipHiddenMatrixWorld(root: THREE.Object3D) {
    if (hiddenMatrixHooked.has(root)) return;
    void (hiddenMatrixHooked.add(root), root.updateMatrixWorld(true));
    let wasHidden = !root.visible;
    root.updateMatrixWorld = function (force?: boolean) {
      if (!this.visible) {
        wasHidden = true;
        return;
      }
      void (THREE.Object3D.prototype.updateMatrixWorld.call(this, force || wasHidden), (wasHidden = false));
    };
  }
  function mountViewport(camera: THREE.PerspectiveCamera, hands: Hands, resized: () => void, renderWake: () => void) {
    function resize() {
      const w = window.innerWidth;
      const hgt = window.innerHeight;
      void (renderer.setSize(w, hgt, false), (camera.aspect = w / hgt), camera.updateProjectionMatrix(), hands.setAspect(w / hgt), resized());
    }
    void (window.addEventListener('resize', () => void (resize(), renderWake())), resize());
  }
  return { renderer, effect, noOutline, skipHiddenMatrixWorld, mountViewport };
}
