import * as THREE from 'three';
export type RaycastChunk = { box: THREE.Box3; start: number; count: number };
type BvhNode = {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  start: number;
  count: number;
  left?: BvhNode;
  right?: BvhNode;
};
type TriangleBvh = {
  root: BvhNode;
  order: Uint32Array;
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  index: THREE.BufferAttribute | null;
  positionVersion: number;
  indexVersion: number;
};
type CachedWorldTransform = { geometry: THREE.BufferGeometry; localSphere: THREE.Sphere; elements: Float64Array; worldSphere: THREE.Sphere; inverse: THREE.Matrix4; inverseReady: boolean };
const triangleBounds = new WeakMap<THREE.BufferGeometry, TriangleBvh>();
const worldTransforms = new WeakMap<THREE.Object3D, CachedWorldTransform>();
const LEAF_TRIS = 16;
const MIN_BVH_TRIS = 64;
function positionVersion(position: TriangleBvh['position']): number {
  return position instanceof THREE.InterleavedBufferAttribute ? position.data.version : position.version;
}
function buildGeometryBvh(geometry: THREE.BufferGeometry): TriangleBvh | null {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const vertCount = index?.count ?? position?.count ?? 0;
  const triCount = vertCount / 3;
  if (!position || geometry.morphAttributes.position?.length || vertCount % 3 !== 0 || triCount < MIN_BVH_TRIS) return null;
  const version = positionVersion(position);
  const indexVersion = index?.version ?? 0;
  const cached = triangleBounds.get(geometry);
  if (cached && cached.position === position && cached.index === index && cached.positionVersion === version && cached.indexVersion === indexVersion) return cached;
  // Precompute per-triangle bounds and centroids once so spatial splits are O(N log N) without mutating geometry.index.
  const order = new Uint32Array(triCount);
  const bounds = new Float32Array(triCount * 6);
  const centroids = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    order[t] = t;
    const base = t * 3;
    const i0 = index ? index.getX(base) : base;
    const i1 = index ? index.getX(base + 1) : base + 1;
    const i2 = index ? index.getX(base + 2) : base + 2;
    const x0 = position.getX(i0),
      y0 = position.getY(i0),
      z0 = position.getZ(i0);
    const x1 = position.getX(i1),
      y1 = position.getY(i1),
      z1 = position.getZ(i1);
    const x2 = position.getX(i2),
      y2 = position.getY(i2),
      z2 = position.getZ(i2);
    const b = t * 6;
    bounds[b] = Math.min(x0, x1, x2);
    bounds[b + 1] = Math.min(y0, y1, y2);
    bounds[b + 2] = Math.min(z0, z1, z2);
    bounds[b + 3] = Math.max(x0, x1, x2);
    bounds[b + 4] = Math.max(y0, y1, y2);
    bounds[b + 5] = Math.max(z0, z1, z2);
    const c = t * 3;
    centroids[c] = (x0 + x1 + x2) / 3;
    centroids[c + 1] = (y0 + y1 + y2) / 3;
    centroids[c + 2] = (z0 + z1 + z2) / 3;
  }
  const build = (start: number, count: number): BvhNode => {
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    let cMinX = Infinity,
      cMinY = Infinity,
      cMinZ = Infinity;
    let cMaxX = -Infinity,
      cMaxY = -Infinity,
      cMaxZ = -Infinity;
    const end = start + count;
    for (let i = start; i < end; i++) {
      const t = order[i];
      const b = t * 6;
      if (bounds[b] < minX) minX = bounds[b];
      if (bounds[b + 1] < minY) minY = bounds[b + 1];
      if (bounds[b + 2] < minZ) minZ = bounds[b + 2];
      if (bounds[b + 3] > maxX) maxX = bounds[b + 3];
      if (bounds[b + 4] > maxY) maxY = bounds[b + 4];
      if (bounds[b + 5] > maxZ) maxZ = bounds[b + 5];
      const c = t * 3;
      const cx = centroids[c],
        cy = centroids[c + 1],
        cz = centroids[c + 2];
      if (cx < cMinX) cMinX = cx;
      if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cz > cMaxZ) cMaxZ = cz;
    }
    if (count <= LEAF_TRIS) return { minX, minY, minZ, maxX, maxY, maxZ, start, count };
    const extX = cMaxX - cMinX;
    const extY = cMaxY - cMinY;
    const extZ = cMaxZ - cMinZ;
    let axis = 0;
    let maxExt = extX;
    if (extY > maxExt) {
      axis = 1;
      maxExt = extY;
    }
    if (extZ > maxExt) {
      axis = 2;
      maxExt = extZ;
    }
    if (maxExt <= 1e-6) return { minX, minY, minZ, maxX, maxY, maxZ, start, count };
    const split = (axis === 0 ? cMinX + cMaxX : axis === 1 ? cMinY + cMaxY : cMinZ + cMaxZ) * 0.5;
    let mid = start;
    for (let i = start; i < end; i++) {
      if (centroids[order[i] * 3 + axis] < split) {
        const tmp = order[i];
        order[i] = order[mid];
        order[mid] = tmp;
        mid++;
      }
    }
    if (mid === start || mid === end) mid = start + (count >> 1);
    return {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      start,
      count,
      left: build(start, mid - start),
      right: build(mid, end - mid),
    };
  };
  const bvh: TriangleBvh = { root: build(0, triCount), order, position, index, positionVersion: version, indexVersion };
  triangleBounds.set(geometry, bvh);
  return bvh;
}
function boundsFor(object: THREE.Object3D): TriangleBvh | null {
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh || object.raycast !== THREE.Mesh.prototype.raycast || mesh.getVertexPosition !== THREE.Mesh.prototype.getVertexPosition || Array.isArray(mesh.material)) return null;
  return buildGeometryBvh(mesh.geometry);
}
function sameMatrix(a: Float64Array, b: readonly number[]): boolean {
  if (a[12] !== b[12] || a[13] !== b[13] || a[14] !== b[14] || a[0] !== b[0] || a[5] !== b[5] || a[10] !== b[10]) return false;
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
}
function cachedWorldTransform(mesh: THREE.Mesh, localSphere: THREE.Sphere): CachedWorldTransform {
  const e = mesh.matrixWorld.elements;
  let cached = worldTransforms.get(mesh);
  if (cached && cached.geometry === mesh.geometry && cached.localSphere.equals(localSphere) && sameMatrix(cached.elements, e)) return cached;
  if (!cached) {
    cached = { geometry: mesh.geometry, localSphere: new THREE.Sphere(), elements: new Float64Array(16), worldSphere: new THREE.Sphere(), inverse: new THREE.Matrix4(), inverseReady: false };
    worldTransforms.set(mesh, cached);
  }
  cached.geometry = mesh.geometry;
  cached.localSphere.copy(localSphere);
  cached.elements.set(e);
  cached.worldSphere.copy(localSphere).applyMatrix4(mesh.matrixWorld);
  cached.inverseReady = false;
  return cached;
}
function rayHitsSphere(ray: THREE.Raycaster, worldSphere: THREE.Sphere, local: THREE.Ray, sphereHit: THREE.Vector3): boolean {
  local.copy(ray.ray).recast(ray.near);
  if (worldSphere.containsPoint(local.origin)) return true;
  if (local.intersectSphere(worldSphere, sphereHit) === null) return false;
  return local.origin.distanceToSquared(sphereHit) <= (ray.far - ray.near) ** 2;
}
function rayHitsNode(ox: number, oy: number, oz: number, invX: number, invY: number, invZ: number, node: BvhNode): boolean {
  const tx1 = (node.minX - ox) * invX;
  const tx2 = (node.maxX - ox) * invX;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 > tx2 ? tx1 : tx2;
  const ty1 = (node.minY - oy) * invY;
  const ty2 = (node.maxY - oy) * invY;
  const tyMin = ty1 < ty2 ? ty1 : ty2;
  const tyMax = ty1 > ty2 ? ty1 : ty2;
  if (tyMin > tmin) tmin = tyMin;
  if (tyMax < tmax) tmax = tyMax;
  const tz1 = (node.minZ - oz) * invZ;
  const tz2 = (node.maxZ - oz) * invZ;
  const tzMin = tz1 < tz2 ? tz1 : tz2;
  const tzMax = tz1 > tz2 ? tz1 : tz2;
  if (tzMin > tmin) tmin = tzMin;
  if (tzMax < tmax) tmax = tzMax;
  return tmax >= Math.max(tmin, 0);
}
export const preparePicking = (root: THREE.Object3D): void =>
  void root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (mesh.geometry.boundingSphere === null) mesh.geometry.computeBoundingSphere();
    if ((mesh as THREE.InstancedMesh).isInstancedMesh && mesh.raycast === THREE.InstancedMesh.prototype.raycast && !Array.isArray(mesh.material)) buildGeometryBvh(mesh.geometry);
    else boundsFor(mesh);
  });
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _uvA = new THREE.Vector2();
const _uvB = new THREE.Vector2();
const _uvC = new THREE.Vector2();
const _triHit = new THREE.Vector3();
const _worldHit = new THREE.Vector3();
const _triNormal = new THREE.Vector3();
const _bvhStack: BvhNode[] = [];
function boundedIntersections(mesh: THREE.Mesh, bvh: TriangleBvh, ray: THREE.Raycaster, hits: THREE.Intersection[], local: THREE.Ray, inverse: THREE.Matrix4, cached?: CachedWorldTransform): void {
  const material = mesh.material as THREE.Material;
  if (!material) return;
  const geometry = mesh.geometry;
  const { start, count } = geometry.drawRange;
  const triStart = Math.max(0, Math.floor(start / 3));
  const triEnd = Number.isFinite(count) ? Math.floor((start + count) / 3) : bvh.order.length;
  let inv: THREE.Matrix4;
  if (cached) {
    if (!cached.inverseReady) {
      cached.inverse.copy(mesh.matrixWorld).invert();
      cached.inverseReady = true;
    }
    inv = cached.inverse;
  } else {
    inv = inverse.copy(mesh.matrixWorld).invert();
  }
  local.copy(ray.ray).applyMatrix4(inv);
  const ox = local.origin.x,
    oy = local.origin.y,
    oz = local.origin.z;
  const invX = 1 / local.direction.x,
    invY = 1 / local.direction.y,
    invZ = 1 / local.direction.z;
  const side = material.side;
  const { order, position, index } = bvh;
  const uvAttr = geometry.getAttribute('uv');
  const matrixWorld = mesh.matrixWorld;
  const rayOrigin = ray.ray.origin;
  const near = ray.near;
  const far = ray.far;
  let sp = 0;
  _bvhStack[sp++] = bvh.root;
  while (sp > 0) {
    const node = _bvhStack[--sp];
    if (!rayHitsNode(ox, oy, oz, invX, invY, invZ, node)) continue;
    if (node.left && node.right) {
      _bvhStack[sp++] = node.right;
      _bvhStack[sp++] = node.left;
      continue;
    }
    const end = node.start + node.count;
    for (let i = node.start; i < end; i++) {
      const t = order[i];
      if (t < triStart || t >= triEnd) continue;
      const base = t * 3;
      const a = index ? index.getX(base) : base;
      const b = index ? index.getX(base + 1) : base + 1;
      const c = index ? index.getX(base + 2) : base + 2;
      _vA.fromBufferAttribute(position, a);
      _vB.fromBufferAttribute(position, b);
      _vC.fromBufferAttribute(position, c);
      let hit: THREE.Vector3 | null;
      if (side === THREE.BackSide) hit = local.intersectTriangle(_vC, _vB, _vA, true, _triHit);
      else hit = local.intersectTriangle(_vA, _vB, _vC, side === THREE.FrontSide, _triHit);
      if (hit === null) continue;
      _worldHit.copy(hit).applyMatrix4(matrixWorld);
      const distance = rayOrigin.distanceTo(_worldHit);
      if (distance < near || distance > far) continue;
      THREE.Triangle.getNormal(_vA, _vB, _vC, _triNormal);
      let uv: THREE.Vector2 | undefined;
      if (uvAttr) {
        _uvA.set(uvAttr.getX(a), uvAttr.getY(a));
        _uvB.set(uvAttr.getX(b), uvAttr.getY(b));
        _uvC.set(uvAttr.getX(c), uvAttr.getY(c));
        uv = THREE.Triangle.getInterpolation(_triHit, _vA, _vB, _vC, _uvA, _uvB, _uvC, new THREE.Vector2()) ?? undefined;
      }
      hits.push({
        distance,
        point: _worldHit.clone(),
        object: mesh,
        uv,
        face: { a, b, c, normal: _triNormal.clone(), materialIndex: 0 },
        faceIndex: t,
      });
    }
  }
}
const _instLocal = new THREE.Matrix4();
const _instProxy = new THREE.Mesh();
function boundedInstancedIntersections(inst: THREE.InstancedMesh, ray: THREE.Raycaster, hits: THREE.Intersection[], local: THREE.Ray, inverse: THREE.Matrix4, sphere: THREE.Sphere, sphereHit: THREE.Vector3): void {
  if (inst.material === undefined || inst.count <= 0) return;
  if (inst.boundingSphere === null) inst.computeBoundingSphere();
  if (inst.boundingSphere !== null) {
    const world = cachedWorldTransform(inst, inst.boundingSphere);
    if (!rayHitsSphere(ray, world.worldSphere, local, sphereHit)) return;
  }
  const geometry = inst.geometry;
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  const geoSphere = geometry.boundingSphere;
  const bvh = Array.isArray(inst.material) ? null : buildGeometryBvh(geometry);
  _instProxy.geometry = geometry;
  _instProxy.material = inst.material;
  for (let i = 0; i < inst.count; i++) {
    inst.getMatrixAt(i, _instLocal);
    _instProxy.matrixWorld.multiplyMatrices(inst.matrixWorld, _instLocal);
    if (geoSphere !== null) {
      sphere.copy(geoSphere).applyMatrix4(_instProxy.matrixWorld);
      if (!rayHitsSphere(ray, sphere, local, sphereHit)) continue;
    }
    const before = hits.length;
    if (bvh) boundedIntersections(_instProxy, bvh, ray, hits, local, inverse);
    else _instProxy.raycast(ray, hits);
    for (let h = before; h < hits.length; h++) {
      hits[h].instanceId = i;
      hits[h].object = inst;
    }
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
      let propagate: unknown;
      const inst = object as THREE.InstancedMesh;
      if (inst.isInstancedMesh && object.raycast === THREE.InstancedMesh.prototype.raycast) {
        boundedInstancedIntersections(inst, ray, hits, local, inverse, sphere, sphereHit);
      } else {
        const mesh = object as THREE.Mesh;
        const canCull = mesh.isMesh && !(mesh as THREE.SkinnedMesh).isSkinnedMesh && !mesh.morphTargetInfluences?.length && mesh.geometry?.boundingSphere !== null && mesh.geometry?.boundingSphere !== undefined;
        let cached: CachedWorldTransform | undefined;
        let culled = false;
        if (canCull) {
          cached = cachedWorldTransform(mesh, mesh.geometry.boundingSphere!);
          if (!rayHitsSphere(ray, cached.worldSphere, local, sphereHit)) culled = true;
        }
        if (!culled) {
          const bvh = boundsFor(object);
          if (bvh) boundedIntersections(mesh, bvh, ray, hits, local, inverse, cached);
          else propagate = object.raycast(ray, hits);
        }
      }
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
