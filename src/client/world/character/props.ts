import * as THREE from 'three';
import { ANISOTROPY } from '../texture-quality';
import { beveledBox, mesh, toon, toonUnique } from '../toon';
export function coffeeMug(scale = 1): THREE.Group {
  const mug = new THREE.Group();
  const r = 0.05 * scale;
  const height = 0.1 * scale;
  const china = toon('#fffaf3');
  void (mug.add(mesh(new THREE.CylinderGeometry(r, r * 0.88, height, 16), china, 0, height / 2, 0)), mug.add(mesh(new THREE.CylinderGeometry(r * 0.8, r * 0.8, height * 0.04, 16), toon('#6f4518'), 0, height, 0)));
  return mug.add(mesh(new THREE.TorusGeometry(height * 0.28, r * 0.2, 6, 12), china, -r, height / 2, 0)), mug;
}
export function boxOfStuff(): THREE.Group {
  const g = new THREE.Group();
  const W = 0.52;
  const H = 0.26;
  const D = 0.3;
  const T = 0.02;
  const card = toon('#c8955c');
  g.add(mesh(new THREE.BoxGeometry(W, T, D), card, 0, T / 2, 0));
  for (const s of [-1, 1]) void (g.add(mesh(new THREE.BoxGeometry(W, H, T), card, 0, H / 2, (s * (D - T)) / 2)), g.add(mesh(new THREE.BoxGeometry(T, H, D - 2 * T), card, (s * (W - T)) / 2, H / 2, 0)));
  g.add(mesh(new THREE.BoxGeometry(W - 2 * T, 0.01, D - 2 * T), toon('#8b6a47'), 0, H * 0.7, 0));
  const flapMat = toon('#b5824c');
  const front = new THREE.Group();
  void (front.position.set(0, H, D / 2), (front.rotation.x = 1.2), front.add(mesh(new THREE.BoxGeometry(W, T, 0.14), flapMat, 0, 0, 0.07)), g.add(front));
  for (const s of [-1, 1]) {
    const flap = new THREE.Group();
    void (flap.position.set((s * W) / 2, H, 0), (flap.rotation.z = s * 0.95), flap.add(mesh(new THREE.BoxGeometry(0.13, T, D), flapMat, s * 0.065, 0, 0)), g.add(flap));
  }
  g.add(mesh(new THREE.CylinderGeometry(0.06, 0.045, 0.11, 10), toon('#e76f51'), -0.15, H - 0.03, -0.04));
  for (const [x, y, z, r, c] of [
    [-0.15, 0.1, -0.04, 0.07, '#5fb760'],
    [-0.2, 0.07, 0.0, 0.05, '#3f8f45'],
    [-0.11, 0.15, -0.07, 0.05, '#6fcf6a'],
  ] as const)
    g.add(mesh(new THREE.SphereGeometry(r, 10, 8), toon(c), x, H + y, z));
  for (const [x, rz] of [
    [-0.01, 0.16],
    [0.05, -0.1],
  ]) {
    const paper = mesh(new THREE.BoxGeometry(0.17, 0.22, 0.004), toon('#fffaf3'), x, H - 0.01, -0.1);
    void (paper.rotation.set(-0.1, 0, rz), g.add(paper));
  }
  const photo = new THREE.Group();
  void (photo.add(mesh(new THREE.BoxGeometry(0.16, 0.13, 0.02), toon('#2b2d42'), 0, 0, 0)), photo.add(mesh(new THREE.BoxGeometry(0.12, 0.09, 0.005), toon('#8ecae6'), 0, 0, 0.011)));
  void (photo.add(mesh(new THREE.SphereGeometry(0.018, 8, 6), toon('#ffd166'), 0.03, 0.02, 0.014)), photo.position.set(0.1, H + 0.04, -0.05), photo.rotation.set(-0.3, 0, -0.12), g.add(photo));
  const mug = coffeeMug(0.9);
  void (mug.position.set(0.0, H - 0.07, 0.07), g.add(mug));
  const duck = new THREE.Group();
  const duckBody = mesh(new THREE.SphereGeometry(0.05, 10, 8), toon('#ffd166'), 0, 0, 0);
  void ((duckBody.scale.y = 0.8), duck.add(duckBody), duck.add(mesh(new THREE.SphereGeometry(0.032, 10, 8), toon('#ffd166'), 0, 0.055, 0.02)));
  return duck.add(mesh(new THREE.ConeGeometry(0.014, 0.03, 6).rotateX(Math.PI / 2), toon('#f4a261'), 0, 0.05, 0.06)), duck.position.set(0.16, H + 0.01, 0.06), (duck.rotation.y = -0.4), g.add(duck), g;
}
let notepadMats: { board: THREE.MeshToonMaterial; edge: THREE.MeshToonMaterial; print: THREE.MeshToonMaterial; clip: THREE.MeshToonMaterial; tab: THREE.MeshToonMaterial } | null = null;
export function notepadMaterials() {
  if (notepadMats) return notepadMats;
  const W = 256;
  const H = 320;
  const canvas = document.createElement('canvas');
  void ((canvas.width = W), (canvas.height = H));
  const g = canvas.getContext('2d')!;
  void ((g.fillStyle = '#fbf7ec'), g.fillRect(0, 0, W, H), (g.fillStyle = '#efe9da'), g.fillRect(0, 0, W, 28), (g.fillStyle = '#d4ccba'), g.fillRect(0, 27, W, 2), (g.fillStyle = '#e3ddd0'));
  for (let y = 60; y < H - 14; y += 22) g.fillRect(14, y, W - 28, 2);
  void ((g.fillStyle = '#eb8c7f'), g.fillRect(40, 29, 2, H - 41), (g.fillStyle = '#ee6018'), g.fillRect(18, 41, 14, 12), (g.fillStyle = '#252830'), g.fillRect(48, 42, 114, 10));
  let seed = 19;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let row = 0, y = 73; y < H - 22; row++, y += 22) {
    if (row === 4) continue;
    const end = row === 3 || row === 8 ? 110 + rand() * 55 : W - 22 - rand() * 24;
    void ((g.fillStyle = row === 0 || row === 5 ? '#ee6018' : '#8a93a6'), g.fillRect(22, y + 1, 8, 6), (g.fillStyle = row % 3 === 0 ? '#353b48' : '#586070'));
    for (let x = 48; x < end - 8; ) {
      const w = Math.min(14 + rand() * 32, end - x);
      void (g.fillRect(x, y, w, 7), (x += w + 7));
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  void ((tex.colorSpace = THREE.SRGBColorSpace), (tex.anisotropy = ANISOTROPY));
  const print = toonUnique('#ffffff');
  void ((print.map = tex), (print.emissive = new THREE.Color('#46433c')), (print.userData.outlineParameters = { visible: false }));
  const edge = toonUnique('#e8e1d3');
  void ((edge.emissive = new THREE.Color('#2a2824')), (edge.userData.outlineParameters = { visible: false }));
  const tab = toonUnique('#d8dee6');
  return (tab.userData.outlineParameters = { visible: false }), (notepadMats = { board: toon('#b58050'), edge, print, clip: toon('#b8c0c8'), tab }), notepadMats;
}
export function papers(): { group: THREE.Group } {
  const group = new THREE.Group();
  group.name = 'worker-notepad';
  const BW = 0.22;
  const BH = 0.264;
  const { board, edge, print, clip, tab } = notepadMaterials();
  group.add(mesh(beveledBox(BW, BH, 0.006, 0.0025), board, 0, 0, 0.003));
  const pad = new THREE.Mesh(new THREE.BoxGeometry(BW - 0.022, BH - 0.022, 0.005), [edge, edge, edge, edge, edge, print]);
  void (pad.position.set(0, -0.003, -0.0025), group.add(pad), group.add(mesh(beveledBox(0.088, 0.024, 0.015, 0.0025), clip, 0, BH / 2 - 0.012, 0.0005)));
  return group.add(mesh(beveledBox(0.034, 0.013, 0.01, 0.002), tab, 0, BH / 2 + 0.003, 0.001)), { group };
}
export function globe(): { group: THREE.Group; ball: THREE.Group; ring: THREE.Mesh } {
  const group = new THREE.Group();
  const ball = new THREE.Group();
  const r = 0.26;
  ball.add(mesh(new THREE.SphereGeometry(r, 20, 14), toon('#4cc9f0'), 0, 0, 0));
  const land = toon('#6fcf6a');
  for (const [lat, lon, size] of [
    [0.5, 0.2, 0.5],
    [0.1, 0.9, 0.4],
    [-0.4, 0.5, 0.45],
    [0.3, 2.4, 0.6],
    [-0.2, 3.3, 0.4],
    [0.6, 4.4, 0.45],
    [-0.5, 5.2, 0.35],
  ]) {
    const blob = mesh(new THREE.SphereGeometry(size * r, 10, 8), land, Math.cos(lat) * Math.sin(lon) * r * 0.86, Math.sin(lat) * r * 0.86, Math.cos(lat) * Math.cos(lon) * r * 0.86);
    void (blob.scale.set(1.2, 0.8, 1.2), ball.add(blob));
  }
  void ((ball.rotation.z = 0.41), group.add(ball));
  const ring = mesh(new THREE.TorusGeometry(r * 1.35, 0.016, 6, 32), toon('#ffd166', { emissive: '#7a5b00' }), 0, 0, 0);
  return (ring.rotation.x = Math.PI / 2 - 0.2), group.add(ring), { group, ball, ring };
}
