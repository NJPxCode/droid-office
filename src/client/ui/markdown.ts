import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { h } from './dom';
const md = new Marked({ gfm: true, breaks: true });
const mdFile = new Marked({ gfm: true });
const purify = DOMPurify(window);
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') void (node.setAttribute('target', '_blank'), node.setAttribute('rel', 'noopener noreferrer'));
  else if (node.tagName === 'IMG') void (node.setAttribute('loading', 'lazy'), node.setAttribute('referrerpolicy', 'no-referrer'));
  else if (node.tagName === 'INPUT') node.setAttribute('disabled', '');
});
const ALERTS: Record<string, string> = { NOTE: 'ℹ️ Note', TIP: '💡 Tip', IMPORTANT: '❗ Important', WARNING: '⚠️ Warning', CAUTION: '🛑 Caution' };
function alerts(root: HTMLElement) {
  for (const q of root.querySelectorAll('blockquote')) {
    const p = q.firstElementChild;
    const m = p?.tagName === 'P' ? /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(p.textContent ?? '') : null;
    if (!p || !m) continue;
    const kind = m[1].toUpperCase();
    const first = p.firstChild;
    if (first?.nodeType === Node.TEXT_NODE) first.textContent = (first.textContent ?? '').replace(/^\s*\[![A-Za-z]+\]\s*/, '');
    if (p.firstChild?.nodeName === 'BR') p.firstChild.remove();
    if (!p.textContent?.trim() && !p.querySelector('img')) p.remove();
    void (q.classList.add('alert', kind.toLowerCase()), q.prepend(h('div.alert-title', {}, ALERTS[kind])));
  }
}
const REF_RE = /(^|[^\w/&#!`])(#(\d+)|!(\d+)|@([A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,254}[A-Za-z0-9_-])?))\b/g;
function onGitlab(repoUrl: string | undefined): boolean {
  return !!repoUrl && !/^https:\/\/github\.com\//i.test(repoUrl);
}
function linkify(root: HTMLElement, repoUrl?: string) {
  const gitlab = onGitlab(repoUrl);
  const site = gitlab && repoUrl ? new URL(repoUrl).origin : 'https://github.com';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('a, code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const t of texts) {
    const s = t.data;
    REF_RE.lastIndex = 0;
    if (!REF_RE.test(s)) continue;
    REF_RE.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (let m = REF_RE.exec(s); m; m = REF_RE.exec(s)) {
      const start = m.index + m[1].length;
      const href = m[3] ? (repoUrl ? `${repoUrl}${gitlab ? '/-' : ''}/issues/${m[3]}` : '') : m[4] ? (gitlab && repoUrl ? `${repoUrl}/-/merge_requests/${m[4]}` : '') : `${site}/${m[5]}`;
      if (!href) continue;
      void (frag.append(s.slice(at, start), h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: m[5] ? 'mention' : 'ref' }, m[2])), (at = start + m[2].length));
    }
    void (frag.append(s.slice(at)), t.replaceWith(frag));
  }
}
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
function absolutize(root: HTMLElement, itemUrl: string, repoUrl: string) {
  const gitlab = onGitlab(repoUrl);
  const site = gitlab ? new URL(repoUrl).origin : 'https://github.com';
  const fix = (v: string, anchors: boolean) => {
    if (!v || SCHEME_RE.test(v) || v.startsWith('//')) return v;
    if (v.startsWith('#')) return anchors ? `${itemUrl.split('#')[0]}${v}` : v;
    if (gitlab && v.startsWith('/uploads/')) return `${repoUrl}${v}`;
    if (v.startsWith('/')) return `${site}${v}`;
    return `${repoUrl}${gitlab ? '/-' : ''}/blob/HEAD/${v.replace(/^\.\//, '')}`;
  };
  for (const a of root.querySelectorAll('a[href]')) a.setAttribute('href', fix(a.getAttribute('href') ?? '', true));
  for (const img of root.querySelectorAll('img[src]')) img.setAttribute('src', fix(img.getAttribute('src') ?? '', false));
}
const sanitized = (html: string): DocumentFragment => purify.sanitize(html, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'button', 'select', 'textarea'], FORBID_ATTR: ['style'] }) ?? document.createDocumentFragment();
export function markdown(src: string, itemUrl?: string): HTMLElement {
  const el = h('div.md');
  if (!src.trim()) return el.append(h('p.none', {}, 'No description provided.')), el;
  el.append(sanitized(md.parse(src, { async: false }) as string));
  const repoUrl = itemUrl ? repoUrlOf(itemUrl) : undefined;
  if (itemUrl && repoUrl) absolutize(el, itemUrl, repoUrl);
  return alerts(el), linkify(el, repoUrl), el;
}
export function markdownFile(src: string): HTMLElement {
  const el = h('div.md');
  return el.append(sanitized(mdFile.parse(src, { async: false }) as string)), alerts(el), el;
}
export function repoUrlOf(itemUrl: string): string {
  return itemUrl.replace(/\/-\/(?:merge_requests|issues|work_items)\/\d+.*$/, '').replace(/\/(pull|issues)\/\d+.*$/, '');
}
