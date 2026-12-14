import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { mesh, toon, toonUnique } from './toon';
const PAGE_W = 0.2;
const PAGE_H = 0.27;
const TIP = 0.28;
const TURN_TIME = 0.75;
const GAP: [number, number] = [1.6, 3.6];
const STRIPS = 8;
const COVERS = ['#1c1c1c', '#2a2a2a', '#ee6018', '#3a3a3a', '#101010', '#8c8c8c'];
let pages: { print: THREE.MeshToonMaterial; leaf: THREE.MeshToonMaterial } | null = null;
function pageMaterials(): { print: THREE.MeshToonMaterial; leaf: THREE.MeshToonMaterial } {
  if (pages) return pages;
  const W = 128;
  const H = 172;
  const canvas = document.createElement('canvas');
  void ((canvas.width = W), (canvas.height = H));
  const g = canvas.getContext('2d')!;
  void ((g.fillStyle = '#121212'), g.fillRect(0, 0, W, H));
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  void ((g.fillStyle = '#ee6018'), g.fillRect(14, 14, 8, 7), (g.fillStyle = '#d8d8d8'), g.fillRect(26, 14, 50, 7), (g.fillStyle = '#5a5a5a'));
  for (let y = 32; y < H - 12; y += 9) {
    const end = rand() < 0.18 ? 30 + rand() * 50 : W - 14;
    for (let x = 14; x < end; ) {
      const w = 6 + rand() * 16;
      void (g.fillRect(x, y, Math.min(w, end - x), 3), (x += w + 4));
    }
    if (end < W - 14) y += 5;
  }
  const tex = new THREE.CanvasTexture(canvas);
  void ((tex.colorSpace = THREE.SRGBColorSpace), (tex.anisotropy = ANISOTROPY));
  const print = toonUnique('#ffffff');
  print.map = tex;
  const leaf = toonUnique('#ffffff');
  return (leaf.map = tex), (leaf.side = THREE.DoubleSide), (pages = { print, leaf }), pages;
}
export class OpenBook {
  readonly group = new THREE.Group();
  private leaf: THREE.Mesh;
  private pos: THREE.BufferAttribute;
  private turnT = -1;
  private wait: number;
  private queued = false;
  constructor(cover = COVERS[Math.floor(Math.random() * COVERS.length)]) {
    const coverMat = toon(cover);
    const { print, leaf } = pageMaterials();
    const edge = toon('#2a2a2a');
    for (const side of [-1, 1]) {
      const half = new THREE.Group();
      void ((half.rotation.y = -side * TIP), half.add(mesh(new THREE.BoxGeometry(PAGE_W + 0.016, PAGE_H + 0.022, 0.01), coverMat, side * (PAGE_W / 2 + 0.006), 0, -0.017)));
      const block = new THREE.Mesh(new THREE.BoxGeometry(PAGE_W, PAGE_H, 0.024), [edge, edge, edge, edge, print, edge]);
      void ((block.position.x = side * (PAGE_W / 2 + 0.002)), half.add(block), this.group.add(half));
    }
    this.group.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, PAGE_H + 0.022, 8), coverMat, 0, 0, -0.02));
    const n = STRIPS + 1;
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3);
    const uv = new Float32Array(n * 2 * 2);
    const index: number[] = [];
    for (let i = 0; i < n; i++) {
      uv.set([i / STRIPS, 1, i / STRIPS, 0], i * 4);
      if (i < STRIPS) {
        const a = i * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    void (geo.setAttribute('position', this.pos), geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)), geo.setIndex(index), (this.leaf = new THREE.Mesh(geo, leaf)), (this.leaf.position.z = 0.014));
    void ((this.leaf.visible = false), this.group.add(this.leaf), (this.wait = 0.4 + Math.random() * 1.2));
  }
  turn() {
    if (this.turnT >= 0) this.queued = true;
    else this.start();
  }
  private start() {
    void ((this.turnT = 0), (this.leaf.visible = true));
  }
  update(dt: number) {
    if (this.turnT < 0) {
      this.wait -= dt;
      if (this.wait <= 0) this.start();
      return;
    }
    this.turnT += dt;
    const p = Math.min(1, this.turnT / TURN_TIME);
    if (p >= 1) {
      void ((this.turnT = -1), (this.leaf.visible = false), (this.wait = this.queued ? 0.05 : GAP[0] + Math.random() * (GAP[1] - GAP[0])), (this.queued = false));
      return;
    }
    this.bend(p);
  }
  private bend(p: number) {
    const e = p * p * (3 - 2 * p);
    const root = -TIP - e * (Math.PI - 2 * TIP);
    const curl = Math.sin(p * Math.PI) * 0.9;
    const step = PAGE_W / STRIPS;
    let x = 0;
    let z = 0;
    const a = this.pos.array as Float32Array;
    for (let i = 0; i <= STRIPS; i++) {
      a.set([x, PAGE_H / 2, z, x, -PAGE_H / 2, z], i * 6);
      const ang = root + curl * ((i + 0.5) / STRIPS) ** 1.6;
      void ((x += Math.cos(ang) * step), (z -= Math.sin(ang) * step));
    }
    void ((this.pos.needsUpdate = true), this.leaf.geometry.computeVertexNormals(), this.leaf.geometry.computeBoundingSphere());
  }
  dispose() {
    this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
  }
}
