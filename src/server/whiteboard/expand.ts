import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { DesignTheme } from '../../shared/whiteboard-design.js';
import type { ArtifactAction } from '../../shared/whiteboard-markdown.js';
import { findCard, type Author, type Board, type CardContent, type CardLink, type LinkRender, type Op } from '../../shared/whiteboard.js';
import { LoadError, loadImageCard, loadLinkedFile, loadMarkdownFile, loadMarkdownText, loadPackage, loadPage, loadPicture, loadVideoCard, pageFromText, type Loaded } from '../whiteboard-assets.js';
import { settledSignature, signatureFor, watchedFiles, type InitialLinkState } from './links.js';
import type { ApplyOutcome } from './storage.js';

/** A source for a card's content in an agent's batch (`content: { load }`), read by the office from this machine. */
export type LoadSpec = { html: string } | { file: string } | { dir: string; entry?: string } | { image: string; title?: string };

export class ExpandError extends Error {
  constructor(
    readonly index: number,
    readonly op: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export function invalidOutcome(index: number, op: string | undefined, reason: string): ApplyOutcome {
  const message = index < 0 ? reason : `Operation ${index}${op ? ` (${op})` : ''} failed: ${reason}. Nothing was changed.`;
  return { kind: 'rejected', reason: 'invalid', error: { index, ...(op ? { op } : {}), reason, message } };
}

export interface ExpandedBatch {
  ops: Op[];
  blobs: Map<string, Buffer>;
  from: number[];
  linked: Map<string, InitialLinkState>;
}

/**
 * An agent's batch, with `{ load }` contents and pictures read from files and its link operations
 * (`card.linkTo`, `card.unlink`) made into the office's own: the content the link has now, and the
 * link itself. Every file read goes into the batch's blobs.
 */
export function expandAgentOps(board: Board, raw: unknown[], actor: Author): ExpandedBatch {
  const blobs = new Map<string, Buffer>();
  const ops: Op[] = [];
  const from: number[] = [];
  const linked = new Map<string, InitialLinkState>();
  const take = (l: Loaded) => {
    for (const [h, b] of l.blobs) blobs.set(h, b);
    return l.content;
  };
  raw.forEach((value, i) => {
    const before = ops.length;
    expandOne(board, value, i, actor, ops, blobs, linked, take);
    for (let k = before; k < ops.length; k++) from.push(i);
  });
  return { ops, blobs, from, linked };
}

function expandOne(board: Board, value: unknown, i: number, actor: Author, ops: Op[], blobs: Map<string, Buffer>, linked: Map<string, InitialLinkState>, take: (l: Loaded) => CardContent) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    ops.push(value as Op);
    return;
  }
  const o = { ...(value as Record<string, any>) };
  const name = typeof o.op === 'string' ? o.op : undefined;
  try {
    // A new card linked from the start: `content: { load: { path, entry?, caption?, poster?, theme? } }`.
    if (o.op === 'card.create' && o.content?.load && typeof o.content.load === 'object' && 'path' in o.content.load) {
      const load = o.content.load as Record<string, unknown>;
      const { content, link, files, sig } = loadLinkedTarget(load.path, load.entry, actor, take, load.dir === true, typeof o.title === 'string' ? o.title : undefined, renderOf(load));
      if (typeof o.card === 'string') linked.set(o.card, { files, sig });
      ops.push({ ...(o as Op & { op: 'card.create' }), content }, { op: 'card.link', card: o.card, link });
      return;
    }
    if ((o.op === 'card.create' || o.op === 'card.content') && o.content && typeof o.content === 'object' && 'load' in o.content) {
      const existingTitle = o.op === 'card.content' && typeof o.card === 'string' ? findCard(board, o.card)?.title : undefined;
      o.content = take(loadSpec(o.content.load, typeof o.title === 'string' ? o.title : (existingTitle ?? 'Artifact')));
    }
    if ((o.op === 'picture.add' || o.op === 'picture.file') && o.file && typeof o.file === 'object' && 'load' in o.file) {
      if (typeof o.file.load !== 'string') throw new LoadError('file.load must be the path of a picture');
      const pic = loadPicture(o.file.load);
      blobs.set(pic.ref.hash, pic.bytes);
      o.file = pic.ref;
      if (o.op === 'picture.add') o.box = pictureBox(o.box, pic.size);
    }
    if (o.op === 'card.linkTo') {
      const existingTitle = typeof o.card === 'string' ? findCard(board, o.card)?.title : undefined;
      const { content, link, files, sig } = loadLinkedTarget(o.path, o.entry, actor, take, o.dir === true, existingTitle, renderOf(o));
      if (typeof o.card === 'string') linked.set(o.card, { files, sig });
      ops.push({ op: 'card.content', card: o.card, content, viaLink: true }, { op: 'card.link', card: o.card, link });
      return;
    }
    if (o.op === 'card.unlink') {
      ops.push({ op: 'card.link', card: o.card, link: null });
      return;
    }
  } catch (e) {
    if (e instanceof LoadError) throw new ExpandError(i, name, e.message);
    throw e;
  }
  ops.push(o as Op);
}

/** A link's render options from an op or a load (`caption`, `poster`, `theme`), with the poster's path absolute. */
function renderOf(o: Record<string, unknown>): LinkRender | undefined {
  const render: LinkRender = {};
  if (typeof o.caption === 'string') render.caption = o.caption;
  if (typeof o.poster === 'string' && o.poster) render.poster = path.resolve(o.poster);
  if (o.theme === 'dark' || o.theme === 'light') render.theme = o.theme;
  return Object.keys(render).length ? render : undefined;
}

/** A link's first content and the link itself: a file (HTML, Markdown, video or image) and its assets, or a whole folder. */
function loadLinkedTarget(target: unknown, entry: unknown, actor: Author, take: (l: Loaded) => CardContent, dir = false, title?: string, render?: LinkRender): { content: CardContent; link: CardLink; files: string[]; sig: string } {
  if (typeof target !== 'string' || !target) throw new LoadError('A link needs the path of the file or folder to link');
  const abs = path.resolve(target);
  const isDir = dir || (existsSync(abs) && statSync(abs).isDirectory());
  const fallbackTitle = title?.trim() || path.basename(abs, path.extname(abs)) || 'Linked artifact';
  const link: CardLink = { path: abs, status: 'ok', author: actor, ...(isDir ? { dir: true } : {}), ...(render && !isDir ? { render } : {}) };
  const before = signatureFor(link, [abs]);
  // A folder's page is the content's entry from then on, which the watcher reads it by.
  const loaded = isDir ? loadPackage(abs, typeof entry === 'string' ? entry : undefined) : loadLinkedFile(abs, fallbackTitle, render);
  const files = watchedFiles(loaded);
  return { content: take(loaded), link, files, sig: settledSignature(link, [abs], before, files) };
}

function loadSpec(spec: unknown, title: string): Loaded {
  if (!spec || typeof spec !== 'object') throw new LoadError('content.load must say where the content comes from: { html }, { markdown }, { markdownFile }, { file }, { dir }, { video } or { image }');
  const s = spec as Record<string, unknown>;
  const theme: DesignTheme | undefined = s.theme === 'light' ? 'light' : s.theme === 'dark' ? 'dark' : undefined;
  const caption = typeof s.caption === 'string' ? s.caption : undefined;
  const actions: ArtifactAction[] | undefined = Array.isArray(s.actions)
    ? s.actions.flatMap((x) => {
        if (!x || typeof x !== 'object') return [];
        const o = x as Record<string, unknown>;
        if (typeof o.action !== 'string' || typeof o.label !== 'string') return [];
        return [{ action: o.action, label: o.label, ...(typeof o.ping === 'string' ? { ping: o.ping } : {}), ...(o.primary === true ? { primary: true } : {}) }];
      })
    : undefined;
  const resolvedTitle = typeof s.title === 'string' ? s.title : title;
  if (typeof s.html === 'string') return pageFromText(s.html);
  if (typeof s.markdown === 'string') return loadMarkdownText(s.markdown, resolvedTitle, { theme, actions });
  if (typeof s.markdownFile === 'string') return loadMarkdownFile(s.markdownFile, resolvedTitle, { theme, actions });
  if (typeof s.file === 'string') return loadPage(s.file);
  if (typeof s.dir === 'string') return loadPackage(s.dir, typeof s.entry === 'string' ? s.entry : undefined);
  if (typeof s.video === 'string') return loadVideoCard(s.video, resolvedTitle, { poster: typeof s.poster === 'string' ? s.poster : undefined, caption, theme });
  if (typeof s.image === 'string') return loadImageCard(s.image, resolvedTitle, { caption, theme });
  throw new LoadError('content.load must be { html }, { markdown }, { markdownFile }, { file }, { dir }, { video } or { image }');
}

/** A picture's box when the agent left its size out: the image's own size, at most 480 px wide. */
function pictureBox(box: unknown, size?: { w: number; h: number }): unknown {
  const b = box && typeof box === 'object' ? (box as Record<string, unknown>) : {};
  if (b.w !== undefined && b.h !== undefined) return box;
  const w0 = size?.w || 320;
  const h0 = size?.h || 240;
  const scale = Math.min(1, 480 / w0);
  const w = Math.max(16, Math.round(w0 * scale));
  const h = Math.max(16, Math.round(h0 * scale));
  return { ...b, w: b.w ?? w, h: b.h ?? (b.w !== undefined ? Math.max(16, Math.round((h0 / w0) * Number(b.w))) : h) };
}
