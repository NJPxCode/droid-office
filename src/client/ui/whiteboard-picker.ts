import { forgeWords, type ForgeWords } from '../../shared/floors';
import type { WorkerInfo } from '../../shared/protocol';
import { pingEligibility, type PingHow } from '../../shared/whiteboard-ping';
export type PingRow = { id: string; name: string; color: string; task?: string; where?: string; status: string; statusClass: string; ok: boolean; how?: PingHow; note: string; busy?: boolean; author?: boolean };
const HOW_NOTE: Record<PingHow, string> = { type: 'Types the line into its terminal now', resume: 'Wakes it up with the line', queue: 'Queues the line behind its current turn' };
const TASK_CHARS = 80;
export function pingTask(w: WorkerInfo): string | undefined {
  const name = w.task?.name.trim();
  if (name) return name;
  const line = w.prompt
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return !line ? undefined : line.length > TASK_CHARS ? `${line.slice(0, TASK_CHARS - 1).trimEnd()}…` : line;
}
export function pingWhere(w: WorkerInfo, words: ForgeWords = forgeWords(undefined)): string | undefined {
  const branch = w.worktree?.made ?? w.worktree?.branch;
  const parts = [branch, w.pr && `${words.pr} ${words.ref(w.pr.number)}`].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
export function pingRows(workers: Iterable<WorkerInfo>, statusLabel: Record<string, string>, words: ForgeWords = forgeWords(undefined), author?: string): PingRow[] {
  const rows = [...workers].map((w): PingRow => {
    const e = pingEligibility(w);
    const status = statusLabel[w.status] ?? w.status;
    const task = pingTask(w);
    const where = pingWhere(w, words);
    const base = { id: w.id, name: w.name, color: w.color, ...(task ? { task } : {}), ...(where ? { where } : {}), status, statusClass: w.status, ...(author && w.id === author ? { author: true } : {}) };
    return e.ok ? { ...base, ok: true, how: e.how, note: HOW_NOTE[e.how] } : { ...base, ok: false, note: e.reason, ...(e.busy ? { busy: true } : {}) };
  });
  const rank = (r: PingRow) => (r.author ? -1 : r.ok ? 0 : r.busy ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
export const pingedText = (name: string, how: PingHow | undefined): string => (how === 'queue' ? `Queued for ${name} after its turn` : how === 'resume' ? `Woke ${name} up with it` : `Typed it into ${name}'s terminal`);
const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  json: 'application/json',
  map: 'application/json',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  xml: 'application/xml',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  ogv: 'video/ogg',
  pdf: 'application/pdf',
};
export function droppedCardKind(name: string, browserType = ''): 'markdown' | 'video' | 'image' | 'html' | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  const type = browserType.toLowerCase();
  if (ext === 'md' || ext === 'markdown' || type === 'text/markdown') return 'markdown';
  if (ext === 'mp4' || ext === 'm4v' || ext === 'webm' || ext === 'mov' || ext === 'ogv' || type.startsWith('video/')) return 'video';
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif' || ext === 'svg' || /^image\/(?:png|jpeg|webp|gif|svg\+xml)$/.test(type)) return 'image';
  return ext === 'html' || ext === 'htm' || type === 'text/html' ? 'html' : undefined;
}
export function mimeFor(name: string, browserType = ''): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || browserType || 'application/octet-stream';
}
export function folderFiles<T extends { path: string }>(files: T[]): { files: { rel: string; file: T }[]; entry?: string; skipped: number } {
  const out: { rel: string; file: T }[] = [];
  let skipped = 0;
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean);
    const rel = (parts.length > 1 ? parts.slice(1) : parts).join('/');
    if (!rel || rel.split('/').some((p) => p.startsWith('.') || p === 'node_modules')) {
      skipped++;
      continue;
    }
    out.push({ rel, file: f });
  }
  const pages = out.map((f) => f.rel).filter((r) => /\.html?$/i.test(r));
  const entry = pages.find((r) => /^index\.html?$/i.test(r)) ?? pages.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0];
  return { files: out, entry, skipped };
}
