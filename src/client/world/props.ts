import type * as THREE from 'three';
import { LoaderUtils } from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
type PropInfo = { url: string; triangles: number; bytes: number; materials: number; tags: string[]; width: number; height: number; depth: number };
type PropManifest = Record<string, PropInfo>;
type PropPlace = { x?: number; y?: number; z?: number; rotY?: number; rotX?: number; rotZ?: number; scale?: number | THREE.Vector3 };
type Entry = { info: PropInfo; gltf: THREE.Group };
const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<Entry>>();
let manifest: PropManifest | null = null;
let manifestPromise: Promise<PropManifest> | null = null;
let loader: GLTFLoader | null = null;
const gltfLoader = () => (loader ??= new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('/props/draco/').preload()));
export const propManifest = (): PropManifest => manifest ?? {};
export async function loadPropManifest(): Promise<PropManifest> {
  if (manifest) return manifest;
  if (manifestPromise) return manifestPromise;
  manifestPromise = fetch('/props/manifest.json', { cache: 'no-cache' })
    .then(async (res) => {
      if (!res.ok) throw new Error(`props manifest: ${res.status} ${res.statusText}`);
      return (manifest = (await res.json()) as PropManifest);
    })
    .finally(() => (manifestPromise = null));
  return manifestPromise;
}
async function load(name: string): Promise<Entry> {
  const hit = cache.get(name) ?? inFlight.get(name);
  if (hit) return hit;
  const info = propManifest()[name];
  if (!info) throw new Error(`unknown prop "${name}" - run tools/props/generate.py`);
  const job = (async () => {
    try {
      const l = gltfLoader();
      const res = await fetch(info.url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`prop "${name}": ${res.status} ${res.statusText}`);
      const gltf = await l.parseAsync(await res.arrayBuffer(), LoaderUtils.extractUrlBase(info.url));
      const entry: Entry = { info, gltf: gltf.scene };
      return cache.set(name, entry), entry;
    } finally {
      inFlight.delete(name);
    }
  })();
  return inFlight.set(name, job), job;
}
export const preloadProps = async (names: readonly string[]): Promise<void> => void (await Promise.allSettled(names.map(load)));
export const propReady = (name: string): boolean => cache.has(name);
export const propScene = (name: string): THREE.Group | null => cache.get(name)?.gltf ?? null;
export function prop(name: string, place: PropPlace = {}): THREE.Object3D | null {
  const entry = cache.get(name);
  if (!entry) return null;
  const obj = entry.gltf.clone(true);
  void (obj.position.set(place.x ?? 0, place.y ?? 0, place.z ?? 0), obj.rotation.set(place.rotX ?? 0, place.rotY ?? 0, place.rotZ ?? 0));
  const s = place.scale ?? 1;
  return obj.scale.set(typeof s === 'number' ? s : s.x, typeof s === 'number' ? s : s.y, typeof s === 'number' ? s : s.z), obj;
}
export function useProp(node: THREE.Object3D, name: string): boolean {
  const entry = cache.get(name);
  if (!entry) return false;
  const model = entry.gltf.clone(true);
  return model.position.set(0, 0, 0), model.rotation.set(0, 0, 0), model.scale.set(1, 1, 1), node.clear(), node.add(model), true;
}
