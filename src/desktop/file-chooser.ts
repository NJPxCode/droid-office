export type ChooserFilter = { name: string; extensions: string[] };
export type ChooserRequest = { backendNodeId: number; frameId: string; multiple: boolean };
export type ChooserOptions = { multiple: boolean; directory: boolean; filters: ChooserFilter[] };
export function parseChooserOpened(params: Record<string, unknown>): ChooserRequest | undefined {
  const { backendNodeId, frameId, mode } = params;
  if (typeof backendNodeId !== 'number' || !Number.isInteger(backendNodeId) || backendNodeId <= 0) return undefined;
  if (typeof frameId !== 'string' || !frameId || frameId.length > 128) return undefined;
  return mode !== 'selectSingle' && mode !== 'selectMultiple' ? undefined : { backendNodeId, frameId, multiple: mode === 'selectMultiple' };
}
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'svg', 'ico', 'psd', 'jxl', 'jp2', 'tga', 'exr', 'dng', 'cr2', 'cr3', 'nef', 'arw', 'raf', 'orf', 'rw2'];
const MIME_EXTENSIONS: Record<string, string[]> = {
  'image/*': IMAGE_EXTENSIONS,
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/avif': ['avif'],
  'image/heic': ['heic'],
  'image/heif': ['heif'],
  'image/tiff': ['tif', 'tiff'],
  'image/svg+xml': ['svg'],
  'text/html': ['html', 'htm'],
  'application/pdf': ['pdf'],
};
export function chooserFilters(accept: unknown): ChooserFilter[] {
  if (typeof accept !== 'string' || !accept.trim() || accept.length > 2048) return [];
  const extensions = new Set<string>();
  for (const raw of accept.split(',')) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token.startsWith('.')) {
      const ext = token.slice(1);
      if (!/^[a-z0-9]{1,10}$/.test(ext)) return [];
      extensions.add(ext);
      continue;
    }
    const known = Object.hasOwn(MIME_EXTENSIONS, token) ? MIME_EXTENSIONS[token] : undefined;
    if (!known) return [];
    for (const ext of known) extensions.add(ext);
  }
  if (!extensions.size || extensions.size > 100) return [];
  const list = [...extensions];
  return [
    { name: list.every((ext) => IMAGE_EXTENSIONS.includes(ext) || ext === 'pdf') ? 'Pictures' : 'Supported files', extensions: list },
    { name: 'All files', extensions: ['*'] },
  ];
}
