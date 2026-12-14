import * as THREE from 'three';
export type RaycastChunk = { box: THREE.Box3; start: number; count: number };
type TriangleBounds = RaycastChunk & { left?: TriangleBounds; right?: TriangleBounds };
type CachedBounds = { position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute; index: THREE.BufferAttribute | null; positionVersion: number; indexVersion: number; tree: TriangleBounds };
const triangleBounds = new WeakMap<THREE.BufferGeometry, CachedBounds>();
const LEAF_VERTICES = 32 * 3;
function positionVersion(position: CachedBounds['position']): number {
  return position instanceof THREE.InterleavedBufferAttribute ? position.data.version : position.version;
}
function boundsFor(object: THREE.Object3D): TriangleBounds | null {
  if (!(object as THREE.Mesh).isMesh || object.raycast !== THREE.Mesh.prototype.raycast || (object as THREE.Mesh).getVertexPosition !== THREE.Mesh.prototype.getVertexPosition || Array.isArray((object as THREE.Mesh).material)) return null;
  const geometry = (object as THREE.Mesh).geometry;
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const count = index?.count ?? position?.count ?? 0;
  if (!position || geometry.morphAttributes.position?.length || count < LEAF_VERTICES * 4 || count % 3 !== 0) return null;
  const version = positionVersion(position);
  const cached = triangleBounds.get(geometry);
  if (cached && cached.position === position && cached.index === index && cached.positionVersion === version && cached.indexVersion === (index?.version ?? 0)) return cached.tree;
  const point = new THREE.Vector3();
  const build = (start: number, count: number): TriangleBounds => {
    const box = new THREE.Box3();
    if (count <= LEAF_VERTICES) {
      for (let i = start; i < start + count; i++) box.expandByPoint(point.fromBufferAttribute(position, index ? index.getX(i) : i));
      return { box, start, count };
    }
    const half = Math.floor(count / 6) * 3;
    const left = build(start, half);
    const right = build(start + half, count - half);
    return { box: box.copy(left.box).union(right.box), start, count, left, right };
  };
  const tree = build(0, count);
  return triangleBounds.set(geometry, { position, index, positionVersion: version, indexVersion: index?.version ?? 0, tree }), tree;
}
export const preparePicking = (root: THREE.Object3D): void => void root.traverse(boundsFor);
function boundedIntersections(mesh: THREE.Mesh, tree: TriangleBounds, ray: THREE.Raycaster, hits: THREE.Intersection[], local: THREE.Ray, inverse: THREE.Matrix4, sphere: THREE.Sphere, sphereHit: THREE.Vector3): void {
  const geometry = mesh.geometry;
  const { start, count } = geometry.drawRange;
  if (start % 3 !== 0 || (Number.isFinite(count) && count % 3 !== 0)) {
    mesh.raycast(ray, hits);
    return;
  }
  if (geometry.boundingSphere !== null) {
    void (sphere.copy(geometry.boundingSphere).applyMatrix4(mesh.matrixWorld), local.copy(ray.ray).recast(ray.near));
    if (!sphere.containsPoint(local.origin)) {
      if (local.intersectSphere(sphere, sphereHit) === null) return;
      if (local.origin.distanceToSquared(sphereHit) > (ray.far - ray.near) ** 2) return;
    }
  }
  local.copy(ray.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
  const visit = (node: TriangleBounds) => {
    if (node.start >= start + count || node.start + node.count <= start || !local.intersectsBox(node.box)) return;
    if (node.left && node.right) void (visit(node.left), visit(node.right));
    else {
      const first = Math.max(start, node.start);
      void (geometry.setDrawRange(first, Math.min(start + count, node.start + node.count) - first), mesh.raycast(ray, hits));
    }
  };
  try {
    visit(tree);
  } finally {
    geometry.setDrawRange(start, count);
  }
}
export function boundStaticRaycast(mesh: THREE.Mesh, chunks: readonly RaycastChunk[]): void {
  if (chunks.length < 2) return;
  const geometry = mesh.geometry;
  const raycast = mesh.raycast;
  const inverse = new THREE.Matrix4();
  const local = new THREE.Ray();
  mesh.raycast = function (ray, hits) {
    if (this.geometry !== geometry) return raycast.call(this, ray, hits);
    local.copy(ray.ray).applyMatrix4(inverse.copy(this.matrixWorld).invert());
    const { start, count } = geometry.drawRange;
    try {
      for (const chunk of chunks) {
        if (!local.intersectsBox(chunk.box)) continue;
        const first = Math.max(start, chunk.start);
        const end = Math.min(start + count, chunk.start + chunk.count);
        if (end <= first) continue;
        void (geometry.setDrawRange(first, end - first), raycast.call(this, ray, hits));
      }
    } finally {
      geometry.setDrawRange(start, count);
    }
  };
}
export const visibleIntersections = (ray: THREE.Raycaster, roots: readonly THREE.Object3D[]): THREE.Intersection[] => intersections(ray, roots, false);
export const firstVisibleIntersection = (ray: THREE.Raycaster, roots: readonly THREE.Object3D[]): THREE.Intersection | null => intersections(ray, roots, true)[0] ?? null;
const _local = new THREE.Ray();
const _inverse = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _sphereHit = new THREE.Vector3();
let scratchBusy = false;
function intersections(ray: THREE.Raycaster, roots: readonly THREE.Object3D[], firstOnly: boolean): THREE.Intersection[] {
  const hits: THREE.Intersection[] = [];
  const pooled = !scratchBusy;
  if (pooled) scratchBusy = true;
  const local = pooled ? _local : new THREE.Ray();
  const inverse = pooled ? _inverse : new THREE.Matrix4();
  const sphere = pooled ? _sphere : new THREE.Sphere();
  const sphereHit = pooled ? _sphereHit : new THREE.Vector3();
  const far = ray.far;
  let checked = 0;
  const visit = (object: THREE.Object3D) => {
    if (!object.visible) return;
    if (object.raycast !== THREE.Object3D.prototype.raycast && object.layers.test(ray.layers)) {
      const tree = boundsFor(object);
      let propagate: unknown;
      if (tree) boundedIntersections(object as THREE.Mesh, tree, ray, hits, local, inverse, sphere, sphereHit);
      else propagate = object.raycast(ray, hits);
      if (firstOnly)
        for (; checked < hits.length; checked++) {
          const distance = hits[checked].distance;
          ray.far = Math.min(ray.far, distance + Math.max(1, distance) * 1e-10);
        }
      if (propagate === false) return;
    }
    const children = object.children;
    for (let i = 0; i < children.length; i++) visit(children[i]);
  };
  try {
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (firstOnly) {
        let shown = true;
        for (let parent = root.parent; parent; parent = parent.parent) if (!parent.visible) shown = false;
        if (!shown) continue;
      }
      visit(root);
    }
    return hits.length > 1 ? hits.sort((a, b) => a.distance - b.distance) : hits;
  } finally {
    if (firstOnly) ray.far = far;
    if (pooled) scratchBusy = false;
  }
}
