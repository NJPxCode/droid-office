import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
type FacadeBay = { style: number; columns: number; rows: number; lightsAcross: number; lightsDown: number; tint?: string };
const installed = new WeakSet<THREE.Material>();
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
