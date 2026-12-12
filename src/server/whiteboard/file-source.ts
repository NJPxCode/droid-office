// The one shape an agent's card source takes (docs/whiteboard.md, "Card files"): a file or folder it
// wrote, by path, with the render options its kind takes. Shared by whiteboard_card, whiteboard_apply's
// `card.create` / `card.linkTo`, and checkout, so all of them refuse the same mistakes the same way.

import { statSync } from 'node:fs';
import path from 'node:path';
import { linkedFileKind } from '../whiteboard-assets.js';

/** What a card made from a file is: Markdown, an HTML page, an image, a video, or a folder package. */
export type FileSourceKind = 'markdown' | 'html' | 'image' | 'video' | 'package';

export interface FileSource {
  path: string;
  entry?: string;
  caption?: string;
  poster?: string;
  theme?: 'dark' | 'light';
}

/** A checked source: its kind, its absolute path, and only the options its kind takes. */
export interface CheckedSource extends FileSource {
  kind: FileSourceKind;
}

const OPTIONS = ['entry', 'caption', 'poster', 'theme'] as const;
const KINDS_TAKING: Record<(typeof OPTIONS)[number], readonly FileSourceKind[]> = {
  entry: ['package'],
  caption: ['image', 'video'],
  poster: ['video'],
  theme: ['image', 'video'],
};
const WHERE: Record<(typeof OPTIONS)[number], string> = {
  entry: 'a folder',
  caption: 'an image or video',
  poster: 'a video',
  theme: 'an image or video (Markdown sets theme: in its frontmatter)',
};

/** The kind a path makes: a folder is a package; a file goes by its extension. */
export function fileSourceKind(abs: string): FileSourceKind | undefined {
  try {
    if (statSync(abs).isDirectory()) return 'package';
  } catch {
    // not there (yet): its extension still says what it would be, and loading says it's missing
  }
  return linkedFileKind(abs);
}

/**
 * Checks a source's fields (`path` and the options) against the kind its path makes, resolving paths
 * against `cwd`. `extra` names other keys the caller allows on the same object (an op's `op`, `card`).
 */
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

/** A checked source as a card's `content.load` (or a `card.linkTo`'s fields): a folder says it is one. */
export function sourceFields(s: CheckedSource): Record<string, unknown> {
  return {
    path: s.path,
    ...(s.kind === 'package' ? { dir: true } : {}),
    ...(s.entry !== undefined ? { entry: s.entry } : {}),
    ...(s.caption !== undefined ? { caption: s.caption } : {}),
    ...(s.poster !== undefined ? { poster: s.poster } : {}),
    ...(s.theme !== undefined ? { theme: s.theme } : {}),
  };
}

/** What an agent is told when it sends a card's content inline instead of in a file. */
export function inlineRefusal(folder: string): string {
  return `Write the content to a file in your card folder (${folder}; git ignores it) and pass source: {path}.`;
}
