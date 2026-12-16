import * as THREE from 'three';
import type { Hands } from '../world/hands';
import { cacheSlotUniforms } from '../world/sky/shaders';
export function createScenePresentation(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  cacheSlotUniforms(renderer.getContext() as WebGL2RenderingContext);
  void (renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)), (renderer.outputColorSpace = THREE.SRGBColorSpace));
  renderer.info.autoReset = false;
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
  return { renderer, skipHiddenMatrixWorld, mountViewport };
}
