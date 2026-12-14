import { statSync } from 'node:fs';
import path from 'node:path';
import { linkedFileKind } from '../whiteboard-assets.js';
export type FileSourceKind = 'markdown' | 'html' | 'image' | 'video' | 'package';
export type FileSource = { path: string; entry?: string; caption?: string; poster?: string; theme?: 'dark' | 'light' };
export type CheckedSource = FileSource & { kind: FileSourceKind };
const OPTIONS = ['entry', 'caption', 'poster', 'theme'] as const;
const KINDS_TAKING: Record<(typeof OPTIONS)[number], readonly FileSourceKind[]> = { entry: ['package'], caption: ['image', 'video'], poster: ['video'], theme: ['image', 'video'] };
const WHERE: Record<(typeof OPTIONS)[number], string> = { entry: 'a folder', caption: 'an image or video', poster: 'a video', theme: 'an image or video (Markdown sets theme: in its frontmatter)' };
export function fileSourceKind(abs: string): FileSourceKind | undefined {
  try {
    if (statSync(abs).isDirectory()) return 'package';
  } catch {
    // not there (yet): its extension still says what it would be, and loading says it's missing
  }
  return linkedFileKind(abs);
}
export function checkFileSource(value: Record<string, unknown>, cwd: string, extra: readonly string[] = []): CheckedSource | string {
  const unknown = Object.keys(value).filter((k) => value[k] !== undefined && k !== 'path' && !(OPTIONS as readonly string[]).includes(k) && !extra.includes(k));
  if (unknown.length) return `A card source takes path plus entry, caption, poster or theme, not ${unknown.join(', ')}.`;
  if (typeof value.path !== 'string' || !value.path.trim()) return 'A card source needs path: the file or folder in your card folder.';
  const abs = path.resolve(cwd, value.path);
  const kind = fileSourceKind(abs);
  if (!kind) return `${path.basename(abs)} isn't a kind of file a card can show. Use .md, .markdown, .html, .htm, an image (.png, .jpg, .jpeg, .webp, .gif, .svg), a video (.mp4, .m4v, .webm, .mov, .ogg, .ogv) or a folder.`;
  const out: CheckedSource = { kind, path: abs };
  for (const key of OPTIONS) {
    const v = value[key];
    if (v === undefined) continue;
    if (!KINDS_TAKING[key].includes(kind)) return `${key} goes with ${WHERE[key]}, not ${kindName(kind)}.`;
    if (key === 'theme') {
      if (v !== 'dark' && v !== 'light') return 'theme must be "dark" or "light".';
      out.theme = v;
    } else if (typeof v !== 'string' || !v.trim()) return `${key} must be nonempty text.`;
    else if (key === 'poster') out.poster = path.resolve(cwd, v);
    else out[key] = v;
  }
  return out;
}
function kindName(kind: FileSourceKind): string {
  return { markdown: 'a Markdown file', html: 'an HTML page', image: 'an image', video: 'a video', package: 'a folder' }[kind];
}
export const sourceFields = (s: CheckedSource): Record<string, unknown> => ({
  path: s.path,
  ...(s.kind === 'package' ? { dir: true } : {}),
  ...(s.entry !== undefined ? { entry: s.entry } : {}),
  ...(s.caption !== undefined ? { caption: s.caption } : {}),
  ...(s.poster !== undefined ? { poster: s.poster } : {}),
  ...(s.theme !== undefined ? { theme: s.theme } : {}),
});
export const inlineRefusal = (folder: string): string => `Write the content to a file in your card folder (${folder}; git ignores it) and pass source: {path}.`;
