export type CustomWallpaper = { kind: 'file'; blob: Blob; name: string } | { kind: 'url'; url: string };
const DB_NAME = 'droid-office-companion';
const STORE = 'wallpaper';
let key = 'custom';
let channelName = 'droid-office.companion-wallpaper';
export const useSharedWallpaper = (): void => void void ((key = 'shared-custom'), (channelName = 'droid-office.shared-wallpaper'));
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null | undefined;
let latest = 0;
let writes: Promise<void> = Promise.resolve();
function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = writes.then(write);
  return (
    (writes = result.then(
      () => undefined,
      () => undefined,
    )),
    result
  );
}
function bus(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    void ((channel = new BroadcastChannel(channelName)),
    (channel.onmessage = () => {
      for (const fn of listeners) fn();
    }));
  } catch {
    channel = null;
  }
  return channel;
}
function announce() {
  for (const fn of listeners) fn();
  bus()?.postMessage('changed');
}
const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    void ((req.onupgradeneeded = () => req.result.createObjectStore(STORE)),
    (req.onsuccess = () => {
      if (blocked) req.result.close();
      else resolve(req.result);
    }));
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
    req.onblocked = () => void ((blocked = true), reject(new Error('The wallpaper store is blocked by another tab. Close it and try again.')));
  });
async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      void ((tx.oncomplete = () => resolve(req.result)), (tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'))), (tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'))));
    });
  } finally {
    db.close();
  }
}
export function wallpaperUrlError(url: string): string | null {
  const value = url.trim();
  if (!value) return 'Paste a link to a picture.';
  if (/^data:image\//i.test(value)) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:' ? null : 'Use an http or https link to a picture.';
  } catch {
    return 'That isn’t a link. Paste the picture’s full address, starting with https://.';
  }
}
export async function loadWallpaper(): Promise<CustomWallpaper | null> {
  try {
    const value = await run<unknown>('readonly', (s) => s.get(key));
    if (!value || typeof value !== 'object') return null;
    const w = value as Partial<{ kind: string; blob: unknown; name: unknown; url: unknown }>;
    if (w.kind === 'file' && w.blob instanceof Blob) return { kind: 'file', blob: w.blob, name: typeof w.name === 'string' ? w.name : 'Wallpaper' };
    if (w.kind === 'url' && typeof w.url === 'string' && !wallpaperUrlError(w.url)) return { kind: 'url', url: w.url };
  } catch {
    // storage blocked
  }
  return null;
}
async function drawable(src: string): Promise<boolean> {
  const img = new Image();
  return (
    (img.src = src),
    img.decode().then(
      () => img.naturalWidth > 0 && img.naturalHeight > 0,
      () => false,
    )
  );
}
export async function saveWallpaperFile(file: File): Promise<void> {
  const mine = ++latest;
  const src = URL.createObjectURL(file);
  try {
    if (!(await drawable(src))) throw new Error(`This browser can’t show “${file.name}”. Try a JPEG, PNG, WebP or AVIF.`);
  } finally {
    URL.revokeObjectURL(src);
  }
  await enqueueWrite(async () => {
    if (mine !== latest) return;
    await run('readwrite', (s) => s.put({ kind: 'file', blob: file, name: file.name }, key));
  });
  if (mine !== latest) return;
  announce();
}
export async function saveWallpaperUrl(url: string): Promise<void> {
  const error = wallpaperUrlError(url);
  if (error) throw new Error(error);
  const value = url.trim();
  const mine = ++latest;
  if (!(await drawable(value))) throw new Error('That link didn’t load as a picture. Check it opens in a new tab.');
  await enqueueWrite(async () => {
    if (mine !== latest) return;
    await run('readwrite', (s) => s.put({ kind: 'url', url: value }, key));
  });
  if (mine !== latest) return;
  announce();
}
export const clearWallpaper = async (): Promise<void> => void void (latest++, await enqueueWrite(() => run('readwrite', (s) => s.delete(key))), announce());
export const onWallpaper = (fn: () => void): (() => void) => (bus(), listeners.add(fn), () => void listeners.delete(fn));
