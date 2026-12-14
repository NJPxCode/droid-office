import DOMPurify from 'dompurify';
import katex from 'katex';
import { Marked } from 'marked';
import { CODE_PATH_LINE_RE, codePathRef, type WorkspacePathRef } from '../../shared/path-links';
import { localImagePath } from '../../shared/worker-thread';
import { highlightCodeBlock } from './code-highlight';
import { renderThreadMermaid } from './diagram';
import { claimEscape, h, openModal } from './dom';
import { extractJsonRenderBlocks, renderJsonWidget, scanMarkdownOutsideCode, uniquePrefix } from './json-render';
import { windowHeader } from './kit';
import { type MdIconName, mdIcon, wireIconCopy } from './thread-md-icons';
import { openImageLightbox } from './thread-md-lightbox';
export { codePathRef, parseWorkspacePathRefs, type WorkspacePathMatch, type WorkspacePathRef } from '../../shared/path-links';
export { type LightboxImage, openImageLightbox } from './thread-md-lightbox';
export const CODE_COLLAPSE_LINES = 10;
export const QUOTABLE_ATTR = 'data-response-message-id';
const md = new Marked({ gfm: true, breaks: true });
const FORBIDDEN_TAGS = ['style', 'form', 'button', 'select', 'textarea', 'script', 'iframe', 'object', 'embed'];
const FORBIDDEN_ATTR = ['style'];
let purify: ReturnType<typeof DOMPurify> | undefined;
function getPurify() {
  if (!purify) {
    purify = DOMPurify(window);
    purify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        if (!(node.getAttribute('href') ?? '').toLowerCase().startsWith('mailto:')) node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else if (node.tagName === 'IMG') void (node.setAttribute('loading', 'lazy'), node.setAttribute('referrerpolicy', 'no-referrer'));
      else if (node.tagName === 'INPUT') node.setAttribute('disabled', '');
    });
  }
  return purify;
}
const sanitize = (html: string, mathMl = false): DocumentFragment =>
  getPurify().sanitize(html, { RETURN_DOM_FRAGMENT: true, ...(mathMl ? { USE_PROFILES: { html: true, mathMl: true } } : {}), FORBID_TAGS: FORBIDDEN_TAGS, FORBID_ATTR: FORBIDDEN_ATTR }) ?? document.createDocumentFragment();
export const codeBlockLabel = (lang: string | undefined) => {
  const l = (lang ?? '').trim();
  return l && l.toLowerCase() !== 'plaintext' ? l : 'code';
};
export const codeBlockCollapses = (code: string) => code.split('\n').length > CODE_COLLAPSE_LINES;
export function renderMdCodeBlock(code: string, lang?: string): HTMLElement {
  const label = codeBlockLabel(lang);
  const copy = h('button.wt-md-code-copy', { type: 'button' });
  wireIconCopy(copy, () => code, { idle: 'Copy code', done: 'Code copied' });
  const body = h('div.wt-md-code-body', { 'data-testid': 'code-block-content' }, h('pre.wt-md-code-pre', {}, highlightCodeBlock(code, label === 'code' ? undefined : label)));
  const block = h('div.wt-md-code', { 'data-testid': 'code-block' }, h('div.wt-md-code-head', { 'data-testid': 'code-block-header' }, h('span.wt-md-code-lang', {}, label), copy), body);
  if (codeBlockCollapses(code)) {
    body.classList.add('collapsed');
    const toggle = h('button.wt-md-code-more', { type: 'button', 'aria-expanded': 'false' }, 'Show more');
    toggle.onclick = () => {
      const open = body.classList.contains('collapsed');
      void (body.classList.toggle('collapsed', !open), body.classList.toggle('expanded', open), (toggle.textContent = open ? 'Show less' : 'Show more'), toggle.setAttribute('aria-expanded', String(open)));
    };
    block.append(h('div.wt-md-code-foot', { 'data-testid': 'code-block-footer' }, toggle));
  }
  return block;
}
export function quoteAsMarkdown(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.length ? `${lines.map((l) => (l ? `> ${l}` : '>')).join('\n')}\n\n` : '';
}
export function quotePillPosition(rect: { top: number; bottom: number; left: number; width: number }, halfWidth: number, viewport: { width: number; height: number }) {
  const above = rect.top - 34 >= 8;
  const min = 8 + halfWidth;
  return { top: above ? rect.top - 8 : Math.min(rect.bottom + 8, viewport.height - 34), left: Math.min(Math.max(rect.left + rect.width / 2, min), viewport.width - min), above };
}
function selectedQuote(container: HTMLElement): { text: string; rect: DOMRect } | undefined {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount !== 1) return;
  const range = sel.getRangeAt(0);
  const el = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (!el || !container.contains(el)) return;
  if (el.closest(`[${QUOTABLE_ATTR}]`)) {
    const text = sel.toString().trim();
    return text ? { text, rect: range.getBoundingClientRect() } : undefined;
  }
  const parts: string[] = [];
  for (const root of [...container.querySelectorAll(`[${QUOTABLE_ATTR}]`)].filter((r) => range.intersectsNode(r))) {
    const part = document.createRange();
    part.selectNodeContents(root);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    const t = part.toString().trim();
    if (t) parts.push(t);
  }
  return parts.length ? { text: parts.join('\n\n'), rect: range.getBoundingClientRect() } : undefined;
}
export function attachQuoteReply(container: HTMLElement, onQuote: (quote: string, text: string) => void, enabled: () => boolean = () => true): () => void {
  const button = h('button.wt-quote-btn', { type: 'button' }, mdIcon('textQuote', 14), h('span', {}, 'Add to chat'));
  const pill = h('div.wt-quote-pill', { role: 'toolbar', 'aria-label': 'Selection actions' }, button);
  let current: string | undefined;
  let dragging = false;
  let releaseEsc: (() => void) | undefined;
  const hide = () => void ((current = undefined), pill.remove(), releaseEsc?.(), (releaseEsc = undefined));
  const place = () => {
    if (!enabled()) return hide();
    const hit = selectedQuote(container);
    if (!hit || (!hit.rect.width && !hit.rect.height)) return hide();
    current = hit.text;
    if (!pill.isConnected) document.body.append(pill);
    releaseEsc ??= claimEscape(container, () => (pill.isConnected ? (hide(), true) : false));
    const pos = quotePillPosition(hit.rect, (pill.offsetWidth || 112) / 2, { width: innerWidth, height: innerHeight });
    void (Object.assign(pill.style, { top: `${pos.top}px`, left: `${pos.left}px` }), pill.classList.toggle('above', pos.above));
  };
  void ((pill.onmousedown = (e) => e.preventDefault()),
  (button.onclick = () => {
    const text = current;
    void (hide(), window.getSelection()?.removeAllRanges());
    if (text) onQuote(quoteAsMarkdown(text), text);
  }));
  const onDown = (e: PointerEvent) => {
    if (!pill.contains(e.target as Node)) dragging = e.button === 0;
  };
  const onUp = () => {
    if (dragging) void ((dragging = false), place());
  };
  const onSelection = () => {
    if (dragging || pill.contains(document.activeElement)) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) hide();
    else if (current !== undefined) place();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && pill.isConnected) hide();
    else if (e.shiftKey && !dragging) requestAnimationFrame(place);
  };
  const onMove = () => {
    if (current !== undefined) place();
  };
  const docEvs: [string, EventListener, boolean?][] = [
    ['pointerdown', onDown as EventListener, true],
    ['pointerup', onUp, true],
    ['pointercancel', onUp, true],
    ['selectionchange', onSelection],
    ['keyup', onKey as EventListener, true],
    ['scroll', onMove, true],
  ];
  for (const [ev, fn, cap] of docEvs) document.addEventListener(ev, fn, cap);
  return (
    window.addEventListener('resize', onMove),
    () => {
      hide();
      for (const [ev, fn, cap] of docEvs) document.removeEventListener(ev, fn, cap);
      window.removeEventListener('resize', onMove);
    }
  );
}
export type MathSegment = { placeholder: string; tex: string; raw: string; display: boolean };
const PLAIN_NUM_RE = /^[+-]?\d+(?:[.,]\d+)*(?:[kKmMbB%])?$/;
const ALNUM_RE = /[A-Za-z0-9]/;
const URL_START_RE = /^(?:https?:\/\/|mailto:)[^\s<>()]+/i;
const HTML_TAG_RE = /^<(?:[A-Za-z][A-Za-z0-9:-]*(?:\s[^>\n]*)?|\/[A-Za-z][A-Za-z0-9:-]*\s*|!--[\s\S]*?--)>/;
function findMathClose(src: string, from: number, end: number, dbl: boolean): number {
  for (let i = from; i < (dbl ? end - 1 : end); i++)
    if (src[i] === '\\') i++;
    else if (!dbl && src[i] === '`') return -1;
    else if (src[i] === '$' && (!dbl || src[i + 1] === '$')) return i;
  return -1;
}
export function extractMathSegments(src: string): { textWithPlaceholders: string; segments: MathSegment[] } {
  if (!src.includes('$')) return { textWithPlaceholders: src, segments: [] };
  const prefix = uniquePrefix(src, 'WTMATHSEG');
  const segments: MathSegment[] = [];
  const n = src.length;
  const textWithPlaceholders = scanMarkdownOutsideCode(src, (i) => {
    const ch = src[i];
    if (ch === '\\' && i + 1 < n) return { next: i + 2, emit: src.slice(i, i + 2) };
    if (ch === '<') {
      const m = HTML_TAG_RE.exec(src.slice(i));
      if (m) return { next: i + m[0].length, emit: m[0] };
    }
    if ((ch === 'h' || ch === 'H' || ch === 'm' || ch === 'M') && (i === 0 || !ALNUM_RE.test(src[i - 1]))) {
      const m = URL_START_RE.exec(src.slice(i));
      if (m) return { next: i + m[0].length, emit: m[0] };
    }
    if (ch !== '$') return null;
    const prev = i > 0 ? src[i - 1] : '';
    if (src[i + 1] === '$') {
      if (src[i + 2] === '$') {
        let run = 0;
        while (src[i + run] === '$') run++;
        return { next: i + run, emit: src.slice(i, i + run) };
      }
      const closeIdx = findMathClose(src, i + 2, n, true);
      const inner = closeIdx !== -1 ? src.slice(i + 2, closeIdx).trim() : '';
      if (!inner) return { next: i + 2, emit: '$$' };
      const placeholder = `${prefix}${segments.length}END`;
      segments.push({ placeholder, tex: inner, raw: src.slice(i, closeIdx + 2), display: true });
      const standalone = (i === 0 || src[i - 1] === '\n') && (closeIdx + 2 >= n || src[closeIdx + 2] === '\n' || src[closeIdx + 2] === '\r');
      return { next: closeIdx + 2, emit: standalone ? `\n\n${placeholder}\n\n` : placeholder };
    }
    const next = src[i + 1] ?? '';
    if (prev !== '\\' && prev !== '$' && (!prev || !ALNUM_RE.test(prev)) && next && !/\s/.test(next) && next !== '$') {
      const nl = src.indexOf('\n', i + 1);
      const cr = src.indexOf('\r', i + 1);
      const closeIdx = findMathClose(src, i + 1, Math.min(nl === -1 ? n : nl, cr === -1 ? n : cr), false);
      const after = src[closeIdx + 1] ?? '';
      const inner = closeIdx >= i + 2 ? src.slice(i + 1, closeIdx) : '';
      if (inner && !/\s/.test(src[closeIdx - 1]) && after !== '$' && (!after || !ALNUM_RE.test(after)) && !PLAIN_NUM_RE.test(inner)) {
        const placeholder = `${prefix}${segments.length}END`;
        return segments.push({ placeholder, tex: inner, raw: src.slice(i, closeIdx + 1), display: false }), { next: closeIdx + 1, emit: placeholder };
      }
    }
    return null;
  });
  return { textWithPlaceholders, segments };
}
export function renderMathToMathMl(tex: string, displayMode: boolean): string | null {
  if (!tex.trim()) return null;
  try {
    const html = katex.renderToString(tex, { displayMode, throwOnError: false, trust: false, strict: 'ignore', output: 'mathml' });
    return html.includes('<math') && !html.includes('katex-error') ? html.replace(/<annotation(?:-xml)?\b[^>]*>[\s\S]*?<\/annotation(?:-xml)?>/gi, '').replace(/<\/?semantics\b[^>]*>/gi, '') : null;
  } catch {
    return null;
  }
}
const FILE_HREF = '#wt-file=';
const ALERTS: Record<string, [string, MdIconName]> = { NOTE: ['Note', 'info'], TIP: ['Tip', 'sparkles'], IMPORTANT: ['Important', 'messageSquare'], WARNING: ['Warning', 'triangleAlert'], CAUTION: ['Caution', 'circleAlert'] };
function wireFileLink(el: HTMLElement, label: string, ref: WorkspacePathRef, onOpenPath: (ref: WorkspacePathRef) => void): void {
  const link = el.closest('a');
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  el.classList.add('wt-file-link');
  Object.entries({ role: 'link', tabindex: '0', 'aria-label': label, title: link && el !== link ? `Click to open preview, ${mac ? '⌘' : 'Ctrl'}-click to open link` : 'Click to open preview' }).forEach(([k, v]) => el.setAttribute(k, v));
  el.dataset.path = ref.path;
  if (ref.line !== undefined) el.dataset.line = String(ref.line);
  if (ref.endLine !== undefined) el.dataset.endLine = String(ref.endLine);
  const open = (e: Event) => (e.preventDefault(), e.stopPropagation(), onOpenPath({ ...ref }));
  void ((el.onclick = (e) => {
    if (!(link && el !== link && (mac ? e.metaKey : e.ctrlKey))) open(e);
  }),
  (el.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') open(e);
  }));
}
function fileLinkHref(href: string): string | null {
  if (/^file:\/\//i.test(href))
    try {
      const u = new URL(href);
      return !u.hostname || u.hostname === 'localhost' ? `${FILE_HREF}${encodeURIComponent(decodeURIComponent(u.pathname))}` : null;
    } catch {
      return null;
    }
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//') || !codePathRef(href) ? null : `${FILE_HREF}${encodeURIComponent(href)}`;
}
export function tableToMarkdown(table: HTMLTableElement): string {
  const rows = [...table.rows].map((r) => [...r.cells].map((c) => (c.textContent ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()));
  if (!rows.length) return '';
  const w = Math.max(...rows.map((r) => r.length));
  const line = (cells: string[]) => `| ${Array.from({ length: w }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  return [line(rows[0]), `| ${Array.from({ length: w }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}
export function fenceClosed(raw: string): boolean {
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
  if (!open) return true;
  const lines = raw.replace(/\n+$/, '').split('\n');
  const last = lines.length >= 2 ? lines[lines.length - 1].trim() : '';
  return last.length >= open[1].length && [...last].every((c) => c === open[1][0]);
}
function hydratePlaceholders<T extends { placeholder: string }>(
  root: HTMLElement,
  items: readonly T[],
  rejectSel: string,
  render: (item: T) => Node | string | null,
  unwrapSoloP: (node: Node | string | null, item: T, p: HTMLElement) => boolean,
): void {
  if (!items.length) return;
  const byToken = new Map(items.map((x) => [x.placeholder, x]));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest(rejectSel) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const t = walker.currentNode as Text;
    if (items.some((x) => t.data.includes(x.placeholder))) nodes.push(t);
  }
  for (const t of nodes) {
    const parent = t.parentElement;
    const solo = parent?.tagName === 'P' && parent.childNodes.length === 1 ? byToken.get(t.data.trim()) : undefined;
    if (solo && parent && unwrapSoloP(render(solo), solo, parent)) continue;
    let rem = t.data;
    const frag = document.createDocumentFragment();
    let changed = false;
    while (rem) {
      let bestIdx = -1;
      let best: T | undefined;
      for (const x of items) {
        const idx = rem.indexOf(x.placeholder);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) void ((bestIdx = idx), (best = x));
      }
      if (bestIdx === -1 || !best) {
        frag.append(rem);
        break;
      }
      if (bestIdx > 0) frag.append(rem.slice(0, bestIdx));
      const node = render(best);
      if (node !== null) frag.append(node);
      void ((rem = rem.slice(bestIdx + best.placeholder.length)), (changed = true));
    }
    if (changed) t.replaceWith(frag);
  }
}
function postProcess(root: HTMLElement, lexed: { tables: string[]; fences: boolean[] }, richBlocks: boolean, streaming: boolean, onOpenPath?: (ref: WorkspacePathRef) => void): void {
  const pres = [...root.querySelectorAll('pre')].filter((p) => !p.closest('.wt-md-code, .jr-root, .wt-mermaid-host'));
  pres.forEach((pre, i) => {
    const complete = lexed.fences.length === pres.length ? lexed.fences[i] : true;
    const codeEl = pre.querySelector('code');
    const raw = (codeEl?.textContent ?? pre.textContent ?? '').replace(/\n$/, '');
    const lang = ([...(codeEl?.classList ?? [])].find((c) => c.startsWith('language-'))?.slice(9) ?? '').trim();
    if (richBlocks && lang.toLowerCase() === 'mermaid') return pre.replaceWith(renderThreadMermaid(raw, { complete: !streaming || complete }));
    if (richBlocks && lang.toLowerCase() === 'math' && complete) {
      const mml = renderMathToMathMl(raw, true);
      if (mml) {
        const block = h('div.wt-math.wt-math-block');
        block.append(sanitize(mml, true));
        if (block.querySelector('math')) return pre.replaceWith(block);
      }
    }
    pre.replaceWith(renderMdCodeBlock(raw, lang));
  });
  for (const q of root.querySelectorAll('blockquote')) {
    if (q.closest('.jr-root')) continue;
    const p = q.firstElementChild;
    const m = p?.tagName === 'P' ? /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.exec(p.textContent ?? '') : null;
    if (!p || !m) continue;
    const kind = m[1].toUpperCase();
    let title = '';
    const first = p.firstChild;
    if (first?.nodeType === Node.TEXT_NODE) {
      const rest = (first.textContent ?? '').replace(/^\s*\[![A-Za-z]+\][ \t]*/, '');
      if (rest.trim() && (!first.nextSibling || first.nextSibling.nodeName === 'BR')) void ((title = rest.trim()), first.remove());
      else first.textContent = rest;
    }
    if (p.firstChild?.nodeName === 'BR') p.firstChild.remove();
    if (!p.textContent?.trim() && !p.querySelector('img')) p.remove();
    const [label, icon] = ALERTS[kind];
    void (q.classList.add('wt-md-alert', `wt-md-alert-${kind.toLowerCase()}`), (q.dataset.markdownAlert = kind.toLowerCase()), q.prepend(h('div.wt-md-alert-title', {}, mdIcon(icon, 16), h('span', {}, title || label))));
  }
  const tables = [...root.querySelectorAll('table')].filter((t) => !t.closest('.jr-root, .wt-md-table'));
  tables.forEach((table, i) => {
    const src = lexed.tables.length === tables.length ? lexed.tables[i] : undefined;
    const scroll = h('div.wt-md-table-scroll');
    const expand = h(
      'button.wt-md-table-btn',
      {
        type: 'button',
        'aria-label': 'Expand Markdown table',
        title: 'Expand Markdown table',
        onclick: () =>
          openModal(h('div.modal.wt-md-table-modal', { 'aria-label': 'Table' }, windowHeader('Table'), h('div.body.flush.wt-md-table-viewer', {}, h('div.md.wt-md', {}, table.cloneNode(true) as HTMLElement))), {
            size: 'full',
            backdropCloses: true,
            reading: true,
            doing: 'reading a table',
          }),
      },
      mdIcon('maximize', 14),
    );
    const copy = h('button.wt-md-table-btn', { type: 'button' });
    wireIconCopy(copy, () => src ?? tableToMarkdown(table), { idle: 'Copy Markdown table', done: 'Markdown table copied' }, { size: 14 });
    table.replaceWith(h('div.wt-md-table', { 'data-markdown-table-scroll': 'true' }, scroll, h('div.wt-md-table-actions', { 'data-copy-exclude': 'true', 'data-testid': 'markdown-table-actions' }, expand, copy)));
    scroll.append(table);
  });
  for (const img of [...root.querySelectorAll('img')]) {
    if (img.closest('.jr-root')) continue;
    img.addEventListener(
      'error',
      () => {
        const src = img.getAttribute('src') ?? '';
        const alt = img.getAttribute('alt') ?? '';
        const parts = [mdIcon('image', 14), h('span', {}, 'Preview unavailable'), alt ? h('span.wt-md-media-alt', {}, alt) : null];
        img.replaceWith(/^https?:/i.test(src) ? h('a.wt-md-media-fallback', { href: src, target: '_blank', rel: 'noopener noreferrer', title: src }, ...parts) : h('span.wt-md-media-fallback', { title: alt }, ...parts));
      },
      { once: true },
    );
    if (img.closest('a')) continue;
    void (img.classList.add('wt-md-img'), Object.entries({ tabindex: '0', role: 'button', title: 'Full size preview' }).forEach(([k, v]) => img.setAttribute(k, v)));
    const open = () => {
      const all = [...root.querySelectorAll<HTMLImageElement>('img.wt-md-img')];
      openImageLightbox(
        all.map((x) => ({ src: x.currentSrc || x.src, alt: x.alt })),
        Math.max(all.indexOf(img), 0),
      );
    };
    void ((img.onclick = open),
    (img.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') return void (e.preventDefault(), open());
    }));
  }
  for (const a of [...root.querySelectorAll<HTMLAnchorElement>('a[href]')]) {
    const href = a.getAttribute('href') ?? '';
    if (!href.startsWith(FILE_HREF)) continue;
    const target = decodeURIComponent(href.slice(FILE_HREF.length));
    const m = CODE_PATH_LINE_RE.exec(target);
    const ref: WorkspacePathRef = { path: m ? target.slice(0, m.index) : target, ...(m ? { line: Number(m[1]) } : {}), ...(m?.[3] !== undefined && Number(m[3]) >= Number(m[1]) ? { endLine: Number(m[3]) } : {}) };
    if (!onOpenPath) {
      a.replaceWith(h('span', {}, ...a.childNodes));
      continue;
    }
    void (a.removeAttribute('target'), a.setAttribute('href', '#'), wireFileLink(a, a.textContent?.trim() || ref.path, ref, onOpenPath), a.classList.add('wt-file-anchor'));
  }
  if (onOpenPath)
    for (const code of [...root.querySelectorAll('code')]) {
      if (code.closest('pre, .wt-md-code, .jr-root') || code.childElementCount > 0) continue;
      const ref = codePathRef(code.textContent ?? '');
      if (ref) wireFileLink(code, (code.textContent ?? '').trim(), ref, onOpenPath);
    }
}
export type ThreadMarkdownOptions = { onOpenPath?: (ref: WorkspacePathRef) => void; streaming?: boolean; imageUrl?: (path: string) => string; key?: string };
function lex(src: string, imageUrl?: (path: string) => string) {
  const tokens = md.lexer(src);
  const tables: string[] = [];
  const fences: boolean[] = [];
  md.walkTokens(tokens, (tok) => {
    if (tok.type === 'image') {
      const local = imageUrl ? localImagePath(tok.href) : null;
      if (local && imageUrl) tok.href = imageUrl(local);
    } else if (tok.type === 'link') {
      const marked = fileLinkHref(tok.href);
      if (marked) tok.href = marked;
    } else if (tok.type === 'table') tables.push(tok.raw.replace(/\n+$/, ''));
    else if (tok.type === 'code') fences.push(fenceClosed(tok.raw));
  });
  return { html: md.parser(tokens), tables, fences };
}
const cellCount = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').length;
export function trimProvisionalTable(src: string): string {
  if (src.endsWith('\n')) return src;
  const lines = src.split('\n');
  const last = lines[lines.length - 1];
  if (!/^\s*\|/.test(last)) return src;
  let start = lines.length - 1;
  while (start > 0 && /^\s*\|/.test(lines[start - 1])) start--;
  return lines.length - 1 - start < 2 || (/\|\s*$/.test(last) && cellCount(last) === cellCount(lines[start])) ? src : lines.slice(0, -1).join('\n');
}
const renderedBlocks = new Map<string, number>();
export function revealReplyBlocks(body: HTMLElement, onReveal: () => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const pending = [...body.children].slice(1);
  const batch = Math.ceil(pending.length / 3);
  for (let i = 0; i < pending.length; i += batch) {
    const group = pending.slice(i, i + batch);
    group.forEach((b) => b.setAttribute('data-waiting-block', ''));
    window.setTimeout(
      () => {
        group.forEach((b) => (b.removeAttribute('data-waiting-block'), b.setAttribute('data-entering', '')));
        if (body.isConnected) onReveal();
      },
      400 * (1 + i / batch),
    );
  }
}
export function threadMarkdown(src: string, opts?: ThreadMarkdownOptions): HTMLElement {
  const root = h('div.md.wt-md', opts?.key ? { [QUOTABLE_ATTR]: opts.key } : {});
  if (!src.trim()) return root;
  const streaming = Boolean(opts?.streaming);
  const { textWithPlaceholders: noWidgets, blocks: jsonBlocks } = extractJsonRenderBlocks(streaming ? trimProvisionalTable(src) : src);
  const { textWithPlaceholders: prepared, segments: mathSegments } = extractMathSegments(noWidgets);
  const lexed = lex(prepared, opts?.imageUrl);
  root.append(sanitize(lexed.html));
  hydratePlaceholders(
    root,
    jsonBlocks,
    'pre, code',
    (b) => renderJsonWidget(b.rawJson, !b.complete || streaming),
    (node, _, p) => (node ? p.replaceWith(node) : p.remove(), true),
  );
  hydratePlaceholders(
    root,
    mathSegments,
    'pre, code, .jr-root',
    (seg) => {
      const mml = renderMathToMathMl(seg.tex, seg.display);
      if (!mml) return seg.raw;
      const wrap = h(seg.display ? 'span.wt-math.wt-math-display' : 'span.wt-math.wt-math-inline');
      return wrap.append(sanitize(mml, true)), wrap.querySelector('math') ? wrap : seg.raw;
    },
    (node, _, p) => {
      if (!(node instanceof Element) || !node.classList.contains('wt-math-display')) return false;
      const block = h('div.wt-math.wt-math-block');
      return block.append(...node.childNodes), p.replaceWith(block), true;
    },
  );
  lexed.tables = lexed.tables.map((t) => mathSegments.reduce((s, seg) => (s.includes(seg.placeholder) ? s.split(seg.placeholder).join(seg.raw) : s), t));
  postProcess(root, lexed, true, streaming, opts?.onOpenPath);
  if (opts?.key)
    if (!opts.streaming) renderedBlocks.delete(opts.key);
    else {
      const before = renderedBlocks.get(opts.key);
      if (before !== undefined) for (let i = before; i < root.children.length; i++) root.children[i].setAttribute('data-entering', '');
      void (renderedBlocks.delete(opts.key), renderedBlocks.set(opts.key, Math.max(before ?? 0, root.children.length)));
      if (renderedBlocks.size > 64) {
        const oldest = renderedBlocks.keys().next().value;
        if (oldest !== undefined) renderedBlocks.delete(oldest);
      }
    }
  return root;
}
export function threadUserMarkdown(src: string): HTMLElement {
  const root = h('div.md.wt-md.wt-user-md');
  if (!src.trim()) return root;
  const lexed = lex(src);
  return root.append(sanitize(lexed.html)), postProcess(root, lexed, false, false), root;
}
