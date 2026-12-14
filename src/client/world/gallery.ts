import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { FRAMES, FRAME_BORDER, WALLS, frameRect, uploadName, wallPose, wallTop, type Decoration, type WallId, type WallRect } from '../../shared/decor';
import { FLOOR, LOFT } from '../../shared/layout';
import type { Interactable } from './office';
import { toon } from './toon';
import { SANS } from '../fonts';
import { store } from '../state';
import { withToken } from '../token';
export type Picture = { url: string; texture: THREE.CanvasTexture; aspect: number; width: number; height: number; src: string };
const MAX_TEXTURE = 4096;
const pictures = new Map<string, Promise<Picture>>();
const holds = new Map<string, number>();
export function imageUrl(url: string, floor = store.floor ?? ''): string {
  const name = uploadName(url);
  return name ? withToken(`/api/decor/picture?${new URLSearchParams({ floor, name })}`) : withToken(`/api/image?url=${encodeURIComponent(url)}`);
}
async function fetchPicture(url: string): Promise<Picture> {
  let res: Response;
  try {
    res = await fetch(imageUrl(url));
  } catch {
    throw new Error("Couldn't reach the office to load that image");
  }
  if (!res.ok) {
    let error = `The office couldn't load that image (${res.status})`;
    try {
      error = (await res.json()).error ?? error;
    } catch {
      // not JSON
    }
    throw new Error(error);
  }
  const src = URL.createObjectURL(await res.blob());
  try {
    const img = new Image();
    void ((img.src = src), await img.decode());
    const iw = img.naturalWidth || MAX_TEXTURE;
    const ih = img.naturalHeight || MAX_TEXTURE;
    const k = Math.min(1, MAX_TEXTURE / Math.max(iw, ih));
    const canvas = document.createElement('canvas');
    void ((canvas.width = Math.max(1, Math.round(iw * k))), (canvas.height = Math.max(1, Math.round(ih * k))), canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height));
    const texture = new THREE.CanvasTexture(canvas);
    return (texture.colorSpace = THREE.SRGBColorSpace), (texture.anisotropy = ANISOTROPY), { url, texture, aspect: iw / ih, width: iw, height: ih, src };
  } catch {
    URL.revokeObjectURL(src);
    throw new Error("Your browser can't show that image");
  }
}
export function loadPicture(url: string): Promise<Picture> {
  let p = pictures.get(url);
  if (!p) {
    const fresh = fetchPicture(url);
    void (fresh.catch(() => {
      if (pictures.get(url) === fresh) pictures.delete(url);
    }),
    pictures.set(url, fresh),
    (p = fresh));
  }
  return p;
}
export function holdPicture(url: string): () => void {
  holds.set(url, (holds.get(url) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const n = (holds.get(url) ?? 1) - 1;
    if (n > 0) holds.set(url, n);
    else holds.delete(url);
  };
}
function prunePictures(onWalls: Set<string>) {
  for (const [url, p] of pictures) {
    if (onWalls.has(url) || holds.has(url)) continue;
    void (pictures.delete(url),
    p.then(
      (pic) => void (pic.texture.dispose(), URL.revokeObjectURL(pic.src)),
      () => {},
    ));
  }
}
function notice(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  void ((c.width = 512), (c.height = 384));
  const g = c.getContext('2d')!;
  void ((g.fillStyle = bg), g.fillRect(0, 0, c.width, c.height), (g.fillStyle = fg), (g.textAlign = 'center'), (g.textBaseline = 'middle'), (g.font = `800 44px ${SANS}`), g.fillText(text, c.width / 2, c.height / 2));
  const t = new THREE.CanvasTexture(c);
  return (t.colorSpace = THREE.SRGBColorSpace), t;
}
let loadingTex: THREE.CanvasTexture | null = null;
let brokenTex: THREE.CanvasTexture | null = null;
const loadingTexture = () => (loadingTex ??= notice('🖼️ Loading…', '#0a0a0a', '#8c8c8c'));
export const brokenTexture = () => (brokenTex ??= notice('⚠️ Image unavailable', '#0a0a0a', '#ef4444'));
const FRAME_DEPTH = 0.06;
type PictureMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
function flat(params: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial(params);
  return (m.userData.outlineParameters = { visible: false }), m;
}
function frameGeometry(w: number, h: number): THREE.ExtrudeGeometry {
  const ow = w / 2 + FRAME_BORDER;
  const oh = h / 2 + FRAME_BORDER;
  const shape = new THREE.Shape().moveTo(-ow, -oh).lineTo(ow, -oh).lineTo(ow, oh).lineTo(-ow, oh).lineTo(-ow, -oh);
  const iw = w / 2;
  const ih = h / 2;
  return shape.holes.push(new THREE.Path().moveTo(-iw, -ih).lineTo(-iw, ih).lineTo(iw, ih).lineTo(iw, -ih).lineTo(-iw, -ih)), new THREE.ExtrudeGeometry(shape, { depth: FRAME_DEPTH, bevelEnabled: false });
}
function buildFrame(w: number, h: number, frame: number): { group: THREE.Group; picture: PictureMesh } {
  const group = new THREE.Group();
  const border = new THREE.Mesh(frameGeometry(w, h), toon((FRAMES[frame] ?? FRAMES[0]).color));
  group.add(border);
  const picture: PictureMesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), flat({ map: loadingTexture() }));
  return (picture.position.z = FRAME_DEPTH * 0.35), group.add(picture), { group, picture };
}
function showTexture(picture: PictureMesh, texture: THREE.Texture, aspect: number) {
  const { width, height } = picture.geometry.parameters;
  const shape = width / height;
  const fx = aspect > shape ? shape / aspect : 1;
  const fy = aspect > shape ? 1 : aspect / shape;
  const uv = picture.geometry.attributes.uv;
  void ([
    [0, 1],
    [1, 1],
    [0, 0],
    [1, 0],
  ].forEach(([u, v], i) => uv.setXY(i, 0.5 + (u - 0.5) * fx, 0.5 + (v - 0.5) * fy)),
  (uv.needsUpdate = true),
  (picture.material.map = texture),
  (picture.material.needsUpdate = true));
}
const disposeFrame = (group: THREE.Group) =>
  void group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    if (m.material instanceof THREE.MeshBasicMaterial) m.material.dispose();
  });
function placeOnWall(group: THREE.Object3D, wall: WallId, u: number, y: number, out = 0.005) {
  const p = wallPose(wall, u, y, out);
  void (group.position.set(p.x, p.y, p.z), (group.rotation.y = p.rotY));
}
type FrameView = { d: Decoration; key: string; group: THREE.Group; picture: PictureMesh; it: Interactable };
export class Gallery {
  readonly group = new THREE.Group();
  readonly interactables: Interactable[] = [];
  private frames = new Map<string, FrameView>();
  private hidden: string | null = null;
  sync(items: Decoration[]) {
    const seen = new Set<string>();
    for (const d of items) {
      seen.add(d.id);
      const key = `${d.url}|${d.w}|${d.h}|${d.frame}`;
      let v = this.frames.get(d.id);
      if (v && v.key !== key) void (this.drop(v), (v = undefined));
      if (!v) void ((v = this.build(d, key)), this.frames.set(d.id, v));
      void ((v.d = d), placeOnWall(v.group, d.wall, d.u, d.y));
      const front = wallPose(d.wall, d.u, 0, 1.4);
      void ((v.it.x = front.x), (v.it.z = front.z));
    }
    for (const [id, v] of this.frames) {
      if (seen.has(id)) continue;
      void (this.drop(v), this.frames.delete(id));
    }
    void (this.refresh(), prunePictures(new Set(items.map((d) => d.url))));
  }
  hide(id: string | null) {
    void ((this.hidden = id), this.refresh());
  }
  rects(except?: string): WallRect[] {
    const out: WallRect[] = [];
    for (const v of this.frames.values()) if (v.d.id !== except) out.push(frameRect(v.d));
    return out;
  }
  private refresh() {
    this.interactables.length = 0;
    for (const v of this.frames.values()) {
      v.group.visible = v.d.id !== this.hidden;
      if (v.group.visible) this.interactables.push(v.it);
    }
  }
  private build(d: Decoration, key: string): FrameView {
    const { group, picture } = buildFrame(d.w, d.h, d.frame);
    const it: Interactable = { kind: 'decor', decorId: d.id, x: 0, z: 0, radius: Math.max(1.6, d.w / 2 + 0.8) };
    void ((group.userData.interact = it), this.group.add(group));
    const current = () => this.frames.get(d.id)?.picture === picture;
    return (
      loadPicture(d.url).then(
        (pic) => current() && showTexture(picture, pic.texture, pic.aspect),
        () => current() && showTexture(picture, brokenTexture(), 4 / 3),
      ),
      { d, key, group, picture, it }
    );
  }
  private drop(v: FrameView) {
    void (this.group.remove(v.group), disposeFrame(v.group));
  }
}
export class Ghost {
  readonly group = new THREE.Group();
  private halo: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private body: THREE.Group | null = null;
  private key = '';
  constructor() {
    void ((this.halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), flat({ color: '#3ccf91', transparent: true, opacity: 0.5, depthWrite: false }))), (this.halo.position.z = -0.002), this.group.add(this.halo));
    this.group.visible = false;
  }
  show(at: { wall: WallId; u: number; y: number; w: number; h: number; ok: boolean }, frame: number, texture: THREE.Texture, aspect: number) {
    const key = `${at.w}|${at.h}|${frame}|${texture.uuid}|${aspect}`;
    if (key !== this.key) {
      this.clearBody();
      const { group, picture } = buildFrame(at.w, at.h, frame);
      void (showTexture(picture, texture, aspect), (this.body = group), this.group.add(group), (this.key = key));
    }
    void (this.halo.scale.set(at.w + 2 * FRAME_BORDER + 0.16, at.h + 2 * FRAME_BORDER + 0.16, 1), this.halo.material.color.set(at.ok ? '#3ccf91' : '#ef4444'));
    void (placeOnWall(this.group, at.wall, at.u, at.y, at.ok ? 0.005 : 0.32), (this.group.visible = true));
  }
  hide() {
    this.group.visible = false;
  }
  clear() {
    void (this.hide(), this.clearBody());
  }
  private clearBody() {
    if (!this.body) return;
    void (this.group.remove(this.body), disposeFrame(this.body), (this.body = null), (this.key = ''));
  }
}
export function aimAtWall(ray: THREE.Ray, maxDist = 60): { wall: WallId; u: number; y: number } | null {
  const o = ray.origin;
  const d = ray.direction;
  if (o.x < FLOOR.minX || o.x > FLOOR.maxX || o.z < FLOOR.minZ || o.z > FLOOR.maxZ || o.y < 0) return null;
  if (d.y !== 0) {
    const t = (LOFT.y - 0.12 - o.y) / d.y;
    const x = o.x + d.x * t;
    const z = o.z + d.z * t;
    if (t > 0 && x > LOFT.minX && x < LOFT.maxX && z > LOFT.minZ && z < LOFT.maxZ) maxDist = Math.min(maxDist, t);
  }
  const hits: [WallId, number][] = [];
  if (d.z < 0) hits.push(['north', (FLOOR.minZ - o.z) / d.z]);
  if (d.z > 0) hits.push(['south', (FLOOR.maxZ - o.z) / d.z]);
  if (d.x < 0) hits.push(['west', (FLOOR.minX - o.x) / d.x]);
  if (d.x > 0) hits.push(['east', (FLOOR.maxX - o.x) / d.x]);
  let best: { wall: WallId; u: number; y: number } | null = null;
  let bestT = maxDist;
  for (const [wall, t] of hits) {
    if (!(t > 0 && t < bestT)) continue;
    const y = o.y + d.y * t;
    const u = wall === 'north' || wall === 'south' ? o.x + d.x * t : o.z + d.z * t;
    if (y < 0 || u < WALLS[wall].min || u > WALLS[wall].max || y > wallTop(wall, u)) continue;
    void ((best = { wall, u, y }), (bestT = t));
  }
  return best;
}
