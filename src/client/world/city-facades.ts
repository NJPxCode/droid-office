import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
type FacadeBay = { style: number; columns: number; rows: number; lightsAcross: number; lightsDown: number; tint?: string };
const installed = new WeakSet<THREE.Material>();
export function windowLights(g: CanvasRenderingContext2D, columns: number, rows: number, wide: number, tall: number, sill: number, seed: number) {
  let state = seed;
  const random = () => ((state = (state * 16807) % 2147483647), state / 2147483647);
  const warm = ['#ffd6a0', '#ffc67e', '#f2a871', '#ffe6c1'];
  const cool = ['#92caff', '#82c4dc', '#b7c9ff', '#dae7ff'];
  const x = (1 - wide) / 2;
  g.fillStyle = '#000';
  g.fillRect(0, 0, columns, rows);
  for (let row = 0; row < rows; row++) {
    const occupied = 0.2 + 0.62 * random();
    const colors = random() < 0.42 ? cool : warm;
    for (let i = 0; i < columns; i++) {
      if (random() > occupied) continue;
      const u = i + x;
      const v = row + sill;
      g.globalAlpha = 0.36 + 0.64 * random();
      g.fillStyle = colors[Math.floor(random() * colors.length)];
      g.fillRect(u, v, wide, tall);
      g.fillStyle = 'rgba(22,26,42,0.56)';
      g.fillRect(u, v + tall * 0.74, wide, tall * 0.26);
      if (random() < 0.38) g.fillRect(u, v, wide, tall * random() * 0.6);
      g.fillRect(u + wide * 0.46, v, wide * 0.08, tall);
    }
  }
  g.globalAlpha = 1;
}

export function installCityFacades(source: THREE.Object3D, ...roots: THREE.Object3D[]): number {
  const kit = new Map<string, THREE.MeshStandardMaterial>();
  source.traverse((o) => {
    if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m instanceof THREE.MeshStandardMaterial) kit.set(m.name, m);
  });
  if (Array.from({ length: 10 }, (_, i) => kit.get(`CityFacade${i}`)).some((m) => !m?.map || !m.normalMap || !m.emissiveMap)) return 0;
  const targets = new Set<THREE.MeshToonMaterial>();
  for (const r of roots)
    r.traverse((o) => {
      if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m instanceof THREE.MeshToonMaterial && m.userData.facade && !installed.has(m)) targets.add(m);
    });
  const obsolete = new Set<THREE.Texture>();
  let count = 0;
  for (const t of targets) {
    const bay = t.userData.facade as FacadeBay;
    const donor = kit.get(`CityFacade${bay.style}`);
    const lights = t.emissiveMap;
    const canvas = lights?.image as HTMLCanvasElement | undefined;
    const ctx = canvas?.getContext?.('2d');
    if (!donor || !(lights instanceof THREE.CanvasTexture) || !ctx) continue;
    void (ctx.save(), ctx.setTransform(1, 0, 0, 1, 0, 0), (ctx.globalCompositeOperation = 'multiply'));
    const [w, h] = [canvas!.width / bay.lightsAcross, canvas!.height / bay.lightsDown];
    for (let y = 0; y < bay.lightsDown; y++) for (let x = 0; x < bay.lightsAcross; x++) ctx.drawImage(donor.emissiveMap!.image as CanvasImageSource, x * w, y * h, w, h);
    void (ctx.restore(), (lights.needsUpdate = true));
    const repeat = (tex: THREE.Texture) => {
      const c = tex.clone();
      return (c.wrapS = c.wrapT = THREE.RepeatWrapping), c.repeat.set(bay.columns, -bay.rows), c.offset.set(0, 1), (c.anisotropy = ANISOTROPY), (c.needsUpdate = true), c;
    };
    for (const tex of [t.map, t.normalMap]) if (tex) obsolete.add(tex);
    void ((t.map = repeat(donor.map!)), (t.normalMap = repeat(donor.normalMap!)), t.normalScale.copy(donor.normalScale));
    if (bay.tint) t.color.set(bay.tint).lerp(new THREE.Color('#ffffff'), 0.75);
    void ((t.needsUpdate = true), installed.add(t), count++);
  }
  for (const tex of obsolete) tex.dispose();
  return count;
}
