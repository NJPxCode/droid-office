// Checking out a card (docs/whiteboard.md, "Checkout"): which of a pinned card's stored files become
// an editable export in the caller's card folder, what the new link points at, and what the stored
// page held that its files can't carry.

import path from 'node:path';
import type { Card, LinkRender } from '../../shared/whiteboard.js';
import { stripFrontmatter } from '../../shared/whiteboard/markdown-parser.js';

export interface ExportPlan {
  /** Stored files to write, by their path in the export. */
  files: { rel: string; hash: string }[];
  /** What the new link follows, relative to the export: a file, or '' for the export folder itself. */
  target: string;
  dir: boolean;
  entry?: string;
  /** Render options for the new link; `poster` relative to the export until it's placed. */
  render?: LinkRender;
  notes: string[];
}

const MEDIA = /^(?:image|video|poster)\.[a-z0-9]+$/i;

/** What checking out this card exports, or why it can't be. */
export function exportPlan(card: Card, readText: (hash: string) => string | undefined): ExportPlan | string {
  if (card.kind === 'canvas') return `Card "${card.id}" is a canvas: there is no file to check out. Add marks to it instead.`;
  const content = card.content;
  if (!content) return `Card "${card.id}" has no content to check out.`;
  const files = Object.entries(content.files);
  const format = content.format as string | undefined;
  if (format === 'markdown') {
    const doc = content.files['document.md'];
    if (!doc) return `Card "${card.id}" lost its Markdown source, so there is nothing editable to export.`;
    return {
      files: files.filter(([rel]) => rel !== 'index.html').map(([rel, ref]) => ({ rel, hash: ref.hash })),
      target: 'document.md',
      dir: false,
      notes: markdownHints(readText(content.files['index.html']?.hash ?? '') ?? '', readText(doc.hash) ?? ''),
    };
  }
  if (format === 'image' || format === 'video') {
    const media = files.filter(([rel]) => MEDIA.test(rel) && rel.startsWith(`${format}.`));
    if (!media.length) return `Card "${card.id}" lost its ${format} file, so there is nothing to export.`;
    const poster = format === 'video' ? files.find(([rel]) => /^poster\./i.test(rel)) : undefined;
    const kept = card.link?.render ?? {};
    const { poster: _old, ...rest } = kept;
    const render: LinkRender = { ...rest, ...(poster ? { poster: poster[0] } : {}) };
    return {
      files: [...media, ...(poster ? [poster] : [])].map(([rel, ref]) => ({ rel, hash: ref.hash })),
      target: media[0][0],
      dir: false,
      ...(Object.keys(render).length ? { render } : {}),
      notes: card.link ? [] : [`This ${format} card's caption and theme live only in its generated page, which can't be exported. Pass caption or theme on card.linkTo to set them again.`],
    };
  }
  return {
    files: files.map(([rel, ref]) => ({ rel, hash: ref.hash })),
    target: '',
    dir: true,
    entry: content.entry,
    notes: format === 'app' ? ["This app card's source wasn't kept: the export is its stored build, as a plain folder card."] : [],
  };
}

/** What a generated Markdown page shows that its document.md doesn't say (older cards' buttons and theme). */
function markdownHints(page: string, markdown: string): string[] {
  const notes: string[] = [];
  const card = /<div class="md-actions" data-wb-id="actions-card">([\s\S]*?)<\/div>\s*<\/div>/.exec(page)?.[1];
  if (card) {
    const actions = [...card.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].flatMap((m) => {
      const attr = (name: string) => decode(new RegExp(`\\b${name}="([^"]*)"`).exec(m[1])?.[1] ?? '');
      const action = attr('data-wb-action');
      if (!action) return [];
      const ping = attr('data-wb-ping');
      const label = decode(m[2].replace(/<[^>]*>/g, ''))
        .replace(/\s*→$/, '')
        .trim();
      return [{ action, label, ...(ping ? { ping } : {}) }];
    });
    if (actions.length) notes.push(`Not exported: the card's buttons, which only its generated page held. Add this to document.md to restore them:\n\`\`\`wb-actions\n${JSON.stringify(actions, null, 2)}\n\`\`\``);
  }
  if (/<html\b[^>]*\bdata-theme="light"/.test(page) && stripFrontmatter(markdown).meta.theme !== 'light') {
    notes.push('Not exported: the light theme, which only its generated page held. Add this frontmatter to the top of document.md to restore it:\n---\ntheme: light\n---');
  }
  return notes;
}

function decode(s: string): string {
  return s.replace(/&(amp|quot|#39|lt|gt);/g, (_all, e: string) => ({ amp: '&', quot: '"', '#39': "'", lt: '<', gt: '>' })[e] ?? '');
}

/** `<folder>/<card id>`, or `<card id>-2`, `-3`… when that's taken: an export never overwrites. */
export function exportName(taken: (name: string) => boolean, cardId: string): string {
  const base = cardId.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'card';
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

/** Whether `file` is `folder` or inside it. */
export function isInside(file: string, folder: string): boolean {
  const rel = path.relative(path.resolve(folder), path.resolve(file));
  return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
