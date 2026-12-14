import { UPLOAD_MAX_BYTES } from '../../shared/decor';
import { store } from '../state';
import { withToken } from '../token';
export const PICTURE_ACCEPT = 'image/*,.heic,.heif,.tif,.tiff,.psd,.pdf,.dng,.cr2,.cr3,.nef,.arw,.raf,.orf,.rw2,.svg,.jxl,.jp2,.tga,.exr';
const KEEP = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const KEEP_BYTES = 12 * 1024 * 1024;
const MAX_SIDE = 4096;
const VECTOR_SIDE = 2048;
const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
function decode(file: Blob): Promise<HTMLImageElement | null> {
  const src = URL.createObjectURL(file);
  const img = new Image();
  return (
    (img.src = src),
    img
      .decode()
      .then(
        () => img,
        () => null,
      )
      .finally(() => URL.revokeObjectURL(src))
  );
}
async function viewBox(file: Blob): Promise<{ w: number; h: number }> {
  const text = await file.text().catch(() => '');
  const m = /<svg[^>]*\sviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(text);
  const w = Number(m?.[1]);
  const h = Number(m?.[2]);
  return w > 0 && h > 0 ? { w, h } : { w: 0, h: 0 };
}
const encode = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
async function preparePicture(file: File): Promise<Blob> {
  const vector = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  const img = await decode(file);
  if (!img) return file;
  let iw = img.naturalWidth;
  let ih = img.naturalHeight;
  if (vector && !(iw && ih)) ({ w: iw, h: ih } = await viewBox(file));
  if (!vector && iw && ih && KEEP.has(file.type) && file.size <= KEEP_BYTES && Math.max(iw, ih) <= MAX_SIDE) return file;
  const w0 = iw || VECTOR_SIDE;
  const h0 = ih || VECTOR_SIDE;
  const k = vector ? VECTOR_SIDE / Math.max(w0, h0) : Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  void ((canvas.width = Math.max(1, Math.round(w0 * k))), (canvas.height = Math.max(1, Math.round(h0 * k))));
  const g = canvas.getContext('2d');
  if (!g) return file;
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  let out = await encode(canvas, 'image/webp', 0.92);
  if (out && out.size > KEEP_BYTES) out = await encode(canvas, 'image/jpeg', 0.88);
  return out ?? file;
}
export async function uploadPicture(file: File): Promise<string> {
  const body = await preparePicture(file);
  if (body.size > UPLOAD_MAX_BYTES) throw new Error(`“${file.name}” is ${mb(body.size)}; pictures from your computer can be up to ${mb(UPLOAD_MAX_BYTES)}.`);
  const q = new URLSearchParams({ floor: store.floor ?? '', name: file.name });
  let res: Response;
  try {
    res = await fetch(withToken(`/api/decor/picture?${q}`), { method: 'POST', headers: { 'content-type': body.type || 'application/octet-stream' }, body });
  } catch {
    throw new Error("Couldn't reach the office to keep that picture. Check it's still running and try again.");
  }
  const r = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !r.url) throw new Error(r.error ?? `The office couldn't keep that picture (${res.status})`);
  return r.url;
}
const isPictureFile = (f: File): boolean => f.type.startsWith('image/') || PICTURE_ACCEPT.split(',').some((a) => a.startsWith('.') && f.name.toLowerCase().endsWith(a));
export const pictureFile = (data: DataTransfer | null): File | undefined => (data ? [...data.files].find(isPictureFile) : undefined);
export function droppedLink(data: DataTransfer | null): string | undefined {
  const list = data?.getData('text/uri-list') ?? '';
  const first = list.split(/\r?\n/).find((l) => l && !l.startsWith('#'));
  return first?.trim() || undefined;
}
