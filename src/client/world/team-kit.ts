import * as THREE from 'three';
import type { TeamBadge, TeamEmblem } from '../../shared/protocol';
import { toonUnique } from './toon';
type Piece = 'crown' | 'comms' | 'shoulders';
const NODES: Record<string, Piece> = { TeamCrown: 'crown', TeamComms: 'comms', TeamShoulders: 'shoulders' };
type Part = { geo: THREE.BufferGeometry; slot: 'accent' | 'emblem' | THREE.Material; head: boolean };
let pieces: Record<Piece, Part[]> | null = null;
let neckOrigin = new THREE.Vector3(0, 0.98, 0.005);
const shared = new WeakSet<THREE.BufferGeometry>();
const kits = new Set<TeamKit>();
export const isTeamKitGeometry = (geo: THREE.BufferGeometry): boolean => shared.has(geo);
export function setTeamKitModel(scene: THREE.Object3D, structural: Record<string, THREE.Material>, headPivot?: THREE.Vector3) {
  if (headPivot) neckOrigin = headPivot.clone();
  const next: Record<Piece, Part[]> = { crown: [], comms: [], shoulders: [] };
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const piece = NODES[m.name] ?? NODES[m.parent?.name ?? ''];
    if (!piece) return;
    const name = (m.material as THREE.Material)?.name ?? '';
    const head = piece === 'crown' || piece === 'comms';
    const geo = m.geometry.clone().applyMatrix4(m.matrixWorld);
    if (head) geo.translate(-neckOrigin.x, -neckOrigin.y, -neckOrigin.z);
    void (shared.add(geo), next[piece].push({ geo, slot: name === 'TeamAccent' ? 'accent' : name === 'TeamEmblem' ? 'emblem' : (structural[name] ?? structural.DroidGraphite), head }));
  });
  if (!next.crown.length || !next.comms.length || !next.shoulders.length) return;
  pieces = next;
  for (const k of kits) k.refit();
}
type LookMats = { accent: THREE.MeshToonMaterial; emblem: THREE.MeshToonMaterial };
const looks = new Map<string, LookMats>();
let focused: LookMats | null = null;
function emblemMaterial(map: THREE.Texture | null): THREE.MeshToonMaterial {
  const m = toonUnique('#ffffff');
  if (map) m.map = map;
  return (m.userData.outlineParameters = { visible: false }), m;
}
function lookMats(badge: TeamBadge): LookMats {
  const key = `${badge.accent}|${badge.emblem}`;
  let mats = looks.get(key);
  if (!mats) void ((mats = { accent: toonUnique(badge.accent), emblem: emblemMaterial(emblemTexture(badge.accent, badge.emblem)) }), looks.set(key, mats));
  return mats;
}
export function focusTeamKit(badge: TeamBadge | undefined) {
  const next = badge ? lookMats(badge) : null;
  if (next === focused) return;
  if (focused) void (focused.accent.emissive.set(0x000000), focused.emblem.emissive.set(0x000000));
  focused = next;
  if (next && badge) void (next.accent.emissive.set(badge.accent).multiplyScalar(0.45), next.emblem.emissive.set(0xffffff).multiplyScalar(0.22));
}
export function teamKitStandIn(map: THREE.Texture): THREE.Group {
  const g = new THREE.Group();
  g.name = 'shader-warmup-team-kit';
  const plate = new THREE.PlaneGeometry(0.1, 0.1);
  return g.add(new THREE.Mesh(plate, toonUnique('#2f7dff')), new THREE.Mesh(plate, emblemMaterial(map))), g;
}
export class TeamKit {
  readonly group = new THREE.Group();
  private badge: TeamBadge | undefined;
  constructor() {
    void ((this.group.name = 'team-kit'), kits.add(this));
  }
  set(badge: TeamBadge | undefined) {
    const same = badge?.role === this.badge?.role && badge?.accent === this.badge?.accent && badge?.emblem === this.badge?.emblem;
    this.badge = badge;
    if (!same) this.refit();
  }
  get role(): TeamBadge['role'] | undefined {
    return pieces && this.badge ? this.badge.role : undefined;
  }
  refit() {
    this.group.clear();
    if (!this.badge || !pieces) return;
    const mats = lookMats(this.badge);
    for (const p of [...pieces.shoulders, ...(this.badge.role === 'lead' ? pieces.crown : pieces.comms)]) {
      const m = new THREE.Mesh(p.geo, p.slot === 'accent' ? mats.accent : p.slot === 'emblem' ? mats.emblem : p.slot);
      void ((m.castShadow = true), (m.name = `team-${p.slot === 'accent' || p.slot === 'emblem' ? p.slot : 'frame'}`));
      if (p.head) void (m.position.copy(neckOrigin), (m.userData.headPiece = true));
      this.group.add(m);
    }
  }
  syncHead(head: THREE.Object3D) {
    for (const child of this.group.children) if (child.userData.headPiece) void (child.position.copy(head.position), child.quaternion.copy(head.quaternion), child.scale.copy(head.scale));
  }
  dispose() {
    void (kits.delete(this), this.group.clear());
  }
}
const SIZE = 128;
function emblemTexture(accent: string, emblem: TeamEmblem): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  void ((c.width = SIZE), (c.height = SIZE));
  const g = c.getContext('2d');
  if (!g) return null;
  void ((g.fillStyle = '#1b1c20'), g.fillRect(0, 0, SIZE, SIZE), (g.fillStyle = accent), g.beginPath(), g.roundRect(12, 12, SIZE - 24, SIZE - 24, 14), g.fill(), g.beginPath(), emblemPath(g, emblem, SIZE / 2, SIZE / 2, 38));
  void ((g.lineJoin = 'round'), (g.lineWidth = 7), (g.strokeStyle = '#111215'), g.stroke(), (g.fillStyle = '#f6f7f8'), g.fill('evenodd'));
  const t = new THREE.CanvasTexture(c);
  return (t.colorSpace = THREE.SRGBColorSpace), (t.anisotropy = 4), t;
}
function emblemPath(g: Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'closePath' | 'arc'>, emblem: TeamEmblem, cx: number, cy: number, r: number) {
  const poly = (pts: readonly (readonly [number, number])[]) => void (pts.forEach(([x, y], i) => (i ? g.lineTo(cx + x * r, cy + y * r) : g.moveTo(cx + x * r, cy + y * r))), g.closePath());
  const around = (n: number, at: (i: number) => number, start = -Math.PI / 2) => poly(Array.from({ length: n }, (_, i) => [Math.cos(start + (i * 2 * Math.PI) / n) * at(i), Math.sin(start + (i * 2 * Math.PI) / n) * at(i)] as const));
  switch (emblem) {
    case 'chevron':
      poly([
        [-0.95, 0.05],
        [0, -0.85],
        [0.95, 0.05],
        [0.95, 0.5],
        [0, -0.38],
        [-0.95, 0.5],
      ]);
      poly([
        [-0.95, 0.55],
        [0, -0.3],
        [0.95, 0.55],
        [0.95, 0.95],
        [0, 0.12],
        [-0.95, 0.95],
      ]);
      break;
    case 'star':
      around(10, (i) => (i % 2 ? 0.42 : 1));
      break;
    case 'diamond':
      poly([
        [0, -1],
        [0.72, 0],
        [0, 1],
        [-0.72, 0],
      ]);
      break;
    case 'bolt':
      poly([
        [0.2, -1],
        [-0.62, 0.12],
        [-0.05, 0.12],
        [-0.25, 1],
        [0.62, -0.18],
        [0.05, -0.18],
      ]);
      break;
    case 'ring':
      g.moveTo(cx + r * 0.95, cy);
      g.arc(cx, cy, r * 0.95, 0, Math.PI * 2);
      g.moveTo(cx + r * 0.5, cy);
      g.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
      break;
    case 'cross':
      poly([
        [-0.3, -0.95],
        [0.3, -0.95],
        [0.3, -0.3],
        [0.95, -0.3],
        [0.95, 0.3],
        [0.3, 0.3],
        [0.3, 0.95],
        [-0.3, 0.95],
        [-0.3, 0.3],
        [-0.95, 0.3],
        [-0.95, -0.3],
        [-0.3, -0.3],
      ]);
      break;
    case 'hex':
      around(6, () => 0.98, 0);
      break;
    case 'triangle':
      poly([
        [0, -0.95],
        [0.95, 0.8],
        [-0.95, 0.8],
      ]);
      break;
  }
}
