import * as THREE from 'three';

// Three sizes attenuated points against the entire drawing buffer, including the UI.
export function pointSizeFactor(attenuated: boolean, renderHeight: number, surfaceHeight: number, outputHeight: number) {
  return renderHeight / (attenuated ? surfaceHeight : outputHeight);
}

function foreground(material: THREE.Material) {
  if (material instanceof THREE.SpriteMaterial) return material.map !== null && material.blending === THREE.NormalBlending;
  // A glass partition in front of a screen must tint its lettering too.
  if (material instanceof THREE.MeshBasicMaterial) return !!material.map || (material.transparent && material.userData.remasterFinish === 'glass');
  return material instanceof THREE.MeshToonMaterial && material.map instanceof THREE.CanvasTexture && material.map.wrapS === THREE.ClampToEdgeWrapping;
}

type Drawable = THREE.Mesh | THREE.Sprite | THREE.Points | THREE.Line;
type Change = { object: Drawable; original: THREE.Material | THREE.Material[]; label: boolean };

export class MetalLayers {
  // Transparent geometry still writes depth, so labels don't show through walls.
  readonly occluder = new THREE.MeshBasicMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 8 });
  private readonly hidden = new THREE.MeshBasicMaterial({ visible: false });
  readonly backing = new THREE.MeshBasicMaterial({ color: 0, side: THREE.DoubleSide });
  private readonly clear = new THREE.Color();
  private readonly changes: Change[] = [];
  private readonly points = new Map<THREE.PointsMaterial, number>();
  private count = 0;
  private attenuated = 1;
  private fixed = 1;
  constructor() {
    this.occluder.onBeforeCompile = (shader) => {
      shader.fragmentShader = 'void main(){ gl_FragColor=vec4(0.0); }';
    };
  }
  private readonly collect = (object: THREE.Object3D) => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Sprite || object instanceof THREE.Points || object instanceof THREE.Line)) return;
    const original = object.material;
    if (original instanceof THREE.PointsMaterial && !this.points.has(original)) {
      this.points.set(original, original.size);
      original.size *= original.sizeAttenuation ? this.attenuated : this.fixed;
    }
    const label = Array.isArray(original) ? original.some(foreground) : foreground(original);
    const item = (this.changes[this.count] ??= { object, original, label });
    void ((item.object = object), (item.original = original), (item.label = label), this.count++);
    if (label) object.material = Array.isArray(original) ? original.map(this.sceneMaterial) : this.sceneMaterial(original);
  };
  private readonly sceneMaterial = (m: THREE.Material) => (foreground(m) ? (!m.visible || m.transparent || m.alphaTest > 0 ? this.hidden : this.backing) : m);
  private readonly overlayMaterial = (m: THREE.Material) => (foreground(m) ? m : !m.visible || m.transparent || !m.depthWrite || m instanceof THREE.ShaderMaterial ? this.hidden : this.occluder);

  drawScene(scene: THREE.Scene, camera: THREE.Camera, r: THREE.WebGLRenderer, height: number, outputHeight: number) {
    this.attenuated = pointSizeFactor(true, height, r.domElement.height, outputHeight);
    this.fixed = pointSizeFactor(false, height, r.domElement.height, outputHeight);
    this.count = 0;
    try {
      scene.traverseVisible(this.collect);
      r.render(scene, camera);
    } finally {
      for (const [m, size] of this.points) m.size = size;
      this.points.clear();
      this.changes.length = this.count;
      for (const { object, original, label } of this.changes) if (label) object.material = original;
    }
  }
  drawLabels(scene: THREE.Scene, camera: THREE.Camera, r: THREE.WebGLRenderer, width: number, height: number) {
    const bg = scene.background;
    const ratio = r.getPixelRatio();
    const y = (r.domElement.height - height) / ratio;
    const alpha = r.getClearAlpha();
    r.getClearColor(this.clear);
    try {
      for (const { object, original } of this.changes) object.material = Array.isArray(original) ? original.map(this.overlayMaterial) : this.overlayMaterial(original);
      scene.background = null;
      r.setViewport(0, y, width / ratio, height / ratio);
      r.setScissor(0, y, width / ratio, height / ratio);
      r.setScissorTest(true);
      r.setClearColor(0, 0);
      r.render(scene, camera);
      // The hands draw next in this same viewport, in front of every sign.
      r.clearDepth();
    } finally {
      for (const { object, original } of this.changes) object.material = original;
      scene.background = bg;
      r.setClearColor(this.clear, alpha);
      r.setScissorTest(false);
    }
  }
}
