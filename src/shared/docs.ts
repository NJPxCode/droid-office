export type DocFile = { path: string; title?: string; size: number; mtime: number; git?: DocGitStatus };
export type DocGitStatus = 'M' | 'A' | 'U' | 'R' | 'C';
export type DocList = { files: DocFile[]; more: boolean };
export type DocText = { path: string; text: string; mtime: number };
export type DocSaveRequest = { path: string; text: string; baseMtime?: number };
export type DocSaveResult = { path: string; size: number; mtime: number; title?: string };
export type DocSearchMatch = { line: number; text: string };
export type DocSearchHit = { path: string; title?: string; matches: DocSearchMatch[] };
export type DocSearchResults = { query: string; hits: DocSearchHit[]; more: boolean };
const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'tiff',
  'tif',
  'avif',
  'heic',
  'icns',
  'mp3',
  'wav',
  'ogg',
  'flac',
  'aac',
  'm4a',
  'mp4',
  'webm',
  'mov',
  'avi',
  'mkv',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'dmg',
  'pkg',
  'iso',
  'jar',
  'war',
  'apk',
  'aab',
  'exe',
  'dll',
  'so',
  'dylib',
  'a',
  'o',
  'obj',
  'class',
  'pyc',
  'pyo',
  'wasm',
  'node',
  'glb',
  'bin',
  'dat',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'sqlite',
  'sqlite3',
  'db',
  'ds_store',
]);
export const isSafeProjectPath = (p: string): boolean => (!p || p.startsWith('/') || p.includes('\\') || p.includes('\0') ? false : /(^|\/)\.\.?(\/|$)/.test(p) ? false : /(^|\/)\.(git|droid-office)(\/|$)/.test(p) ? false : true);
export const isDocPath = (p: string): boolean => /\.(md|markdown)$/i.test(p) && isSafeProjectPath(p);
export function isEditablePath(p: string): boolean {
  if (!isSafeProjectPath(p)) return false;
  const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  if (!base || base === '.ds_store') return false;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return true;
  const ext = base.slice(dot + 1);
  return !BINARY_EXTENSIONS.has(ext);
}
export function isBinaryBuffer(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i++) if (bytes[i] === 0) return true;
  return false;
}
export type DocTreeDir = { name: string; path: string; dirs: DocTreeDir[]; files: DocFile[]; count: number; changed: number };
export type DocTreeRow = { kind: 'dir'; dir: DocTreeDir; depth: number; expanded: boolean } | { kind: 'file'; file: DocFile; depth: number };
export const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export function buildDocTree(files: DocFile[]): DocTreeDir {
  const root: DocTreeDir = { name: '', path: '', dirs: [], files: [], count: 0, changed: 0 };
  const byPath = new Map<string, DocTreeDir>([['', root]]);
  for (const f of files) {
    const parts = f.path.split('/');
    let d = root;
    for (const part of parts.slice(0, -1)) {
      const p = d.path ? `${d.path}/${part}` : part;
      let next = byPath.get(p);
      if (!next) void ((next = { name: part, path: p, dirs: [], files: [], count: 0, changed: 0 }), byPath.set(p, next), d.dirs.push(next));
      d = next;
    }
    d.files.push(f);
  }
  const squash = (d: DocTreeDir): DocTreeDir => {
    d.dirs = d.dirs.map(squash);
    while (d.dirs.length === 1 && !d.files.length && d.path) {
      const only = d.dirs[0];
      d = { ...only, name: `${d.name}/${only.name}` };
    }
    void (d.dirs.sort((a, b) => compareNames(a.name, b.name)), d.files.sort((a, b) => compareNames(baseName(a.path), baseName(b.path))), (d.count = d.files.length + d.dirs.reduce((sum, sub) => sum + sub.count, 0)));
    return (d.changed = d.files.filter((f) => f.git).length + d.dirs.reduce((sum, sub) => sum + sub.changed, 0)), d;
  };
  return squash(root);
}
export function docTreeRows(tree: DocTreeDir, expanded: ReadonlySet<string>): DocTreeRow[] {
  const rows: DocTreeRow[] = [];
  const walk = (d: DocTreeDir, depth: number) => {
    for (const sub of d.dirs) {
      const open = expanded.has(sub.path);
      rows.push({ kind: 'dir', dir: sub, depth, expanded: open });
      if (open) walk(sub, depth + 1);
    }
    for (const file of d.files) rows.push({ kind: 'file', file, depth });
  };
  return walk(tree, 0), rows;
}
export function docTreeAncestors(tree: DocTreeDir, path: string): string[] {
  const out: string[] = [];
  let d: DocTreeDir | undefined = tree;
  while (d) {
    const next: DocTreeDir | undefined = d.dirs.find((sub) => path === sub.path || path.startsWith(`${sub.path}/`));
    if (!next || next.path === path) break;
    void (out.push(next.path), (d = next));
  }
  return out;
}
export function docTreeDirPaths(dir: DocTreeDir): string[] {
  const out: string[] = dir.path ? [dir.path] : [];
  for (const sub of dir.dirs) out.push(...docTreeDirPaths(sub));
  return out;
}
export function resolveDocLink(from: string, href: string): { path: string; hash: string } | undefined {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return undefined;
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt + 1) : '';
  let rel = (hashAt >= 0 ? href.slice(0, hashAt) : href).replace(/\?.*$/, '');
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return undefined;
  }
  if (!rel) return { path: from, hash };
  const parts = rel.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? { path: parts.join('/'), hash } : undefined;
}
