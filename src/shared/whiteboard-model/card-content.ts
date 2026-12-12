import {
  ARTIFACT_FORMATS,
  type AppLink,
  type ArtifactFormat,
  BUILD_STATES,
  type BuildState,
  type Card,
  type CardContent,
  type CardLink,
  type FileRef,
  type LinkRender,
  MAX_ASSET_BYTES,
  MAX_CARD_BYTES,
  MAX_FILES_PER_CARD,
  MAX_BUILD_LOG,
  MAX_FLOOR_BYTES,
  MAX_HTML_BYTES,
  PICTURE_MIMES,
} from './model.js';
import { bytes, copyAuthor, fail, isAuthor, isObject, text } from './validation.js';

const HASH = /^[0-9a-f]{64}$/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:\s*;.*)?$/i;

/** A path inside a card's folder: relative, `/`-separated, no `.` or `..` segments, no drive or control characters. */
export function isContentPath(p: string): boolean {
  if (p.length === 0 || p.length > 512 || p === '__proto__' || p.startsWith('/') || p.includes('\\') || /[\u0000-\u001f]/.test(p) || /^[A-Za-z]:/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

function fileOf(v: unknown, what: string): FileRef {
  if (!isObject(v)) fail(`${what} must be a file { hash, size, mime }`);
  if (typeof v.hash !== 'string' || !HASH.test(v.hash)) fail(`${what}.hash must be a lowercase sha256 hex digest`);
  if (!Number.isSafeInteger(v.size) || v.size < 0) fail(`${what}.size must be a whole number of bytes`);
  if (typeof v.mime !== 'string' || v.mime.length > 200 || !MIME.test(v.mime)) fail(`${what}.mime must be a media type like text/html`);
  return { hash: v.hash, size: v.size, mime: v.mime };
}

export function pictureFile(v: unknown): FileRef {
  const f = fileOf(v, 'file');
  if (!(PICTURE_MIMES as readonly string[]).includes(f.mime)) fail(`A picture must be ${PICTURE_MIMES.join(', ')} (got ${f.mime})`);
  if (f.size > MAX_ASSET_BYTES) fail(`The picture is ${bytes(f.size)}; the limit per file is ${bytes(MAX_ASSET_BYTES)}`);
  return f;
}

export function contentOf(v: unknown): CardContent {
  if (!isObject(v)) fail('content must be an object { entry, files }');
  if (!isObject(v.files)) fail('content.files must map relative paths to files');
  const paths = Object.keys(v.files);
  if (paths.length === 0) fail('content.files is empty');
  if (paths.length > MAX_FILES_PER_CARD) fail(`The content has ${paths.length} files; the limit per card is ${MAX_FILES_PER_CARD}`);
  const files: Record<string, FileRef> = {};
  for (const p of paths) {
    if (!isContentPath(p)) fail(`The content path "${p}" must be relative and inside the card's folder`);
    files[p] = fileOf(v.files[p], `content.files["${p}"]`);
  }
  if (typeof v.entry !== 'string' || !Object.hasOwn(files, v.entry)) fail('content.entry must be one of content.files');
  const entry = files[v.entry];
  if (!/^text\/html\b/i.test(entry.mime)) fail(`The entry page ${v.entry} must be text/html (got ${entry.mime})`);
  if (entry.size > MAX_HTML_BYTES) fail(`The HTML is ${bytes(entry.size)}; the limit per card is ${bytes(MAX_HTML_BYTES)}`);
  for (const p of paths) {
    if (p !== v.entry && files[p].size > MAX_ASSET_BYTES) fail(`The asset ${p} is ${bytes(files[p].size)}; the limit per file is ${bytes(MAX_ASSET_BYTES)}`);
  }
  const content: CardContent = { entry: v.entry, files };
  if (v.format !== undefined) {
    if (typeof v.format !== 'string' || !(ARTIFACT_FORMATS as readonly string[]).includes(v.format)) {
      fail(`content.format must be ${ARTIFACT_FORMATS.join(', ')}`);
    }
    content.format = v.format as ArtifactFormat;
  }
  if (v.missing !== undefined) {
    if (!Array.isArray(v.missing) || v.missing.length > 500) fail('content.missing must be a list of at most 500 references');
    content.missing = v.missing.map((m: unknown, i: number) => {
      if (!isObject(m)) fail(`content.missing[${i}] must be { ref, reason }`);
      return { ref: text(m.ref, `content.missing[${i}].ref`, 2000), reason: text(m.reason, `content.missing[${i}].reason`, 500) };
    });
  }
  return content;
}

export function linkOf(v: unknown): CardLink {
  if (!isObject(v)) fail('link must be an object { path, status, author }');
  if (v.status !== 'ok' && v.status !== 'broken') fail('link.status must be "ok" or "broken"');
  if (!isAuthor(v.author)) fail('link.author must be who linked it');
  const link: CardLink = { path: text(v.path, 'link.path', 4096), status: v.status, author: copyAuthor(v.author) };
  if (v.dir) link.dir = true;
  if (v.reason !== undefined) link.reason = text(v.reason, 'link.reason', 500);
  if (v.render !== undefined) {
    const render = renderOf(v.render);
    if (Object.keys(render).length) link.render = render;
  }
  if (v.app !== undefined) link.app = appOf(v.app);
  return link;
}

function appOf(v: unknown): AppLink {
  if (!isObject(v)) fail('link.app must be an object { builtSig?, build? }');
  const app: AppLink = {};
  if (v.builtSig !== undefined) app.builtSig = text(v.builtSig, 'link.app.builtSig', 200);
  if (v.build !== undefined) {
    const b = v.build;
    if (!isObject(b)) fail('link.app.build must be { state, at, log? }');
    if (typeof b.state !== 'string' || !(BUILD_STATES as readonly string[]).includes(b.state)) fail(`link.app.build.state must be ${BUILD_STATES.join(', ')}`);
    if (typeof b.at !== 'number' || !Number.isFinite(b.at)) fail('link.app.build.at must be a time in ms');
    app.build = { state: b.state as BuildState, at: b.at };
    if (b.log !== undefined) app.build.log = text(b.log, 'link.app.build.log', MAX_BUILD_LOG);
  }
  return app;
}

function renderOf(v: unknown): LinkRender {
  if (!isObject(v)) fail('link.render must be an object { caption?, poster?, theme? }');
  const render: LinkRender = {};
  if (v.caption !== undefined) render.caption = text(v.caption, 'link.render.caption', 2000);
  if (v.poster !== undefined) render.poster = text(v.poster, 'link.render.poster', 4096);
  if (v.theme !== undefined) {
    if (v.theme !== 'dark' && v.theme !== 'light') fail('link.render.theme must be "dark" or "light"');
    render.theme = v.theme;
  }
  return render;
}

/** Distinct files by hash, and their total size. */
function distinctBytes(files: Iterable<FileRef>, seen = new Map<string, number>()): number {
  for (const f of files) if (!seen.has(f.hash)) seen.set(f.hash, f.size);
  let total = 0;
  for (const n of seen.values()) total += n;
  return total;
}

function cardFiles(card: Card): FileRef[] {
  return [...Object.values(card.content?.files ?? {}), ...card.pictures.map((p) => p.file)];
}

export function checkCardBytes(card: Card, cards: readonly Card[]): void {
  const total = distinctBytes(cardFiles(card));
  if (total > MAX_CARD_BYTES) fail(`Card "${card.id}" would hold ${bytes(total)}; the limit per card is ${bytes(MAX_CARD_BYTES)}`);
  const seen = new Map<string, number>();
  for (const c of cards) distinctBytes(cardFiles(c), seen);
  const floor = distinctBytes([], seen);
  if (floor > MAX_FLOOR_BYTES) fail(`The board would hold ${bytes(floor)}; the limit per floor is ${bytes(MAX_FLOOR_BYTES)}`);
}
