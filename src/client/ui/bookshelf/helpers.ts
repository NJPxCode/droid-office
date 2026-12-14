import type { DocSaveResult } from '../../../shared/docs';
import { withToken } from '../../token';
import { clip, h } from '../dom';
import { marked } from '../file-tree';
export const LAST_KEY = 'droid-office.bookshelf';
export const TREE_KEY = 'droid-office.bookshelf.tree';
export const SCOPE_KEY = 'droid-office.bookshelf.scope';
export const SIDE_KEY = 'droid-office.bookshelf.side';
export type ShelfDeps = { floor: string; project?: string; blob?: { url: string; site: string }; onTurn(): void; tab?: ShelfTab; openFactorySettings?: () => void };
export type ShelfTab = 'docs' | 'wiki';
export type DocViewMode = 'preview' | 'edit' | 'split';
export type ShelfScope = 'docs' | 'all';
export type SidebarLayout = 'files' | 'grep';
export const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export function markSubstring(text: string, needle: string): (string | HTMLElement)[] {
  const q = needle.trim().toLowerCase();
  if (!q) return [text];
  const at = new Set<number>();
  const lower = text.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(q, pos);
    if (idx < 0) break;
    for (let k = 0; k < q.length; k++) at.add(idx + k);
    pos = idx + q.length;
  }
  return marked(text, at);
}
export const slug = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
export const size = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`);
export function lastRead(floor: string): string | undefined {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}')[floor];
  } catch {
    return undefined;
  }
}
export function rememberRead(floor: string, path: string) {
  try {
    const all = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}');
    void ((all[floor] = path), localStorage.setItem(LAST_KEY, JSON.stringify(all)));
  } catch {
    // Private mode, or storage is full: it just won't reopen where you were.
  }
}
export function lastScope(floor: string): ShelfScope | undefined {
  try {
    const s = JSON.parse(localStorage.getItem(SCOPE_KEY) ?? '{}')[floor];
    return s === 'docs' || s === 'all' ? s : undefined;
  } catch {
    return undefined;
  }
}
export function rememberScope(floor: string, scope: ShelfScope) {
  try {
    const all = JSON.parse(localStorage.getItem(SCOPE_KEY) ?? '{}');
    void ((all[floor] = scope), localStorage.setItem(SCOPE_KEY, JSON.stringify(all)));
  } catch {
    // Storage is off: it opens on Docs next time.
  }
}
export function anchorHeadings(body: HTMLElement, toc: HTMLSelectElement) {
  const seen = new Map<string, number>();
  const heads: { level: number; text: string; anchor: string }[] = [];
  for (const hd of body.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    const base = slug(hd.textContent ?? '');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const anchor = n ? `${base}-${n}` : base;
    hd.dataset.anchor = anchor;
    const level = Number(hd.tagName[1]);
    if (level <= 3 && hd.textContent?.trim()) heads.push({ level, text: hd.textContent.trim(), anchor });
  }
  void (toc.replaceChildren(h('option', { value: '' }, '☰ Contents'), ...heads.map((x) => h('option', { value: x.anchor }, `${' '.repeat(x.level - 1)}${clip(x.text, 60)}`))), (toc.hidden = heads.length < 3));
}
export function jumpTo(page: HTMLElement, hash: string) {
  if (!hash) return page.scrollTo({ top: 0 });
  let id = hash;
  try {
    id = decodeURIComponent(hash);
  } catch {
    // Not encoded after all.
  }
  id = id.replace(/^user-content-/, '');
  const esc = CSS.escape(id);
  const at = page.querySelector(`[data-anchor="${esc}"]`) ?? page.querySelector(`[data-anchor="${CSS.escape(id.toLowerCase())}"]`) ?? page.querySelector(`[id="${esc}"], [name="${esc}"]`);
  at?.scrollIntoView({ block: 'start' });
}
export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(withToken(url), { credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return r.json() as Promise<T>;
}
export class SaveConflictError extends Error {
  constructor(
    message: string,
    readonly mtime?: number,
  ) {
    super(message);
  }
}
export async function putFileJson(url: string, body: { path: string; text: string; baseMtime?: number }): Promise<DocSaveResult> {
  const r = await fetch(withToken(url), { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) {
    const payload = (await r.json().catch(() => null)) as { error?: string; mtime?: number } | null;
    const msg = payload?.error ?? `HTTP ${r.status}`;
    if (r.status === 409) throw new SaveConflictError(msg, payload?.mtime);
    throw new Error(msg);
  }
  return r.json() as Promise<DocSaveResult>;
}
export function parseLineHash(hash: string): number | undefined {
  const m = /^L(\d+)/i.exec(hash.trim());
  return m ? Number(m[1]) : undefined;
}
export function wireSidebarResizer(el: HTMLElement, docsBody: HTMLElement, resizer: HTMLElement) {
  const setSide = (px: number) => {
    const w = Math.round(Math.max(200, Math.min(560, px)));
    return el.style.setProperty('--bs-side', `${w}px`), w;
  };
  try {
    const savedSide = Number(localStorage.getItem(SIDE_KEY));
    if (savedSide) setSide(savedSide);
  } catch {
    // Storage is off: the sidebar starts at its default width.
  }
  resizer.addEventListener('pointerdown', (e) => {
    void (e.preventDefault(), resizer.setPointerCapture(e.pointerId));
    const left = docsBody.getBoundingClientRect().left;
    let width = el.style.getPropertyValue('--bs-side');
    const onMove = (ev: PointerEvent) => void (width = String(setSide(ev.clientX - left)));
    const onEnd = () => {
      void (resizer.removeEventListener('pointermove', onMove), resizer.removeEventListener('pointerup', onEnd), resizer.removeEventListener('pointercancel', onEnd), resizer.removeEventListener('lostpointercapture', onEnd));
      try {
        if (width) localStorage.setItem(SIDE_KEY, String(Number.parseInt(width, 10)));
      } catch {
        // Storage is off: the width just won't be remembered.
      }
    };
    void (resizer.addEventListener('pointermove', onMove), resizer.addEventListener('pointerup', onEnd), resizer.addEventListener('pointercancel', onEnd), resizer.addEventListener('lostpointercapture', onEnd));
  });
  resizer.addEventListener('dblclick', () => {
    el.style.removeProperty('--bs-side');
    try {
      localStorage.removeItem(SIDE_KEY);
    } catch {
      // Storage is off.
    }
  });
}
