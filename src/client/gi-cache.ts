import type { BakeStore, SavedBake } from './world/remaster';
const DB = 'droid-office-gi';
const STORE = 'bakes';
const LEGACY_RECORD = 'last';
const INDEX = 'index';
export const KEEP_BAKES = 2;
export function touch(order: readonly string[], key: string, keep = KEEP_BAKES): { order: string[]; drop: string[] } {
  const next = [key, ...order.filter((k) => k !== key)];
  return { order: next.slice(0, keep), drop: next.slice(keep) };
}
let db: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    void ((req.onupgradeneeded = () => req.result.createObjectStore(STORE)), (req.onsuccess = () => resolve(req.result)), (req.onerror = () => reject(req.error)));
  });
  return db.catch(() => void (db = null)), db;
}
const request = <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
  open().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const req = run(d.transaction(STORE, mode).objectStore(STORE));
        void ((req.onsuccess = () => resolve(req.result)), (req.onerror = () => reject(req.error)));
      }),
  );
const remember = (key: string, bake: SavedBake | null): Promise<void> =>
  open().then(
    (d) =>
      new Promise<void>((resolve, reject) => {
        const tx = d.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const read = store.get(INDEX);
        read.onsuccess = () => {
          const order = Array.isArray(read.result) ? read.result.filter((k): k is string => typeof k === 'string') : [];
          const next = touch(order, key);
          if (bake) store.put(bake, key);
          store.put(next.order, INDEX);
          for (const k of next.drop) store.delete(k);
          store.delete(LEGACY_RECORD);
        };
        void ((tx.oncomplete = () => resolve()), (tx.onerror = tx.onabort = () => reject(tx.error)));
      }),
  );
function isBake(v: unknown): v is SavedBake {
  if (!v || typeof v !== 'object') return false;
  const b = v as Record<string, unknown>;
  return typeof b.key === 'string' && typeof b.width === 'number' && typeof b.height === 'number' && typeof b.depth === 'number' && b.data instanceof Float32Array;
}
export const bakeCache: BakeStore | null =
  typeof indexedDB === 'undefined'
    ? null
    : {
        async load(key) {
          const saved: unknown = await request('readonly', (s) => s.get(key));
          if (isBake(saved) && saved.key === key) return void remember(key, null).catch(() => {}), saved;
          const legacy: unknown = await request('readonly', (s) => s.get(LEGACY_RECORD));
          return !isBake(legacy) || legacy.key !== key ? null : (void remember(key, legacy).catch(() => {}), legacy);
        },
        async save(bake) {
          await remember(bake.key, bake);
        },
      };
