export type Attrs = Record<string, string | number | boolean | EventListener | undefined | null>;
export type Child = Node | string | number | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K | `${K}.${string}`, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name) as HTMLElementTagNameMap[K];
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = `${el.className} ${v}`.trim();
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
export function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}
export type ModalSize = 'sm' | 'lg' | 'xl' | 'full';
export type Modal = { el: HTMLElement; backdrop: HTMLElement; doing?: string; reading?: boolean; close(): void };
const stack: Modal[] = [];
const escapeClaims: { owner: HTMLElement; claim: () => boolean }[] = [];
const listeners = new Set<(open: boolean) => void>();
export const onModalChange = (fn: (open: boolean) => void) => void listeners.add(fn);
export const topModal = (): Modal | undefined => stack.at(-1);
export const modalOpen = (): boolean => stack.length > 0;
export const readingNow = (): boolean => stack.some((m) => m.reading);
export const lightboxOpen = (): boolean => stack.some((m) => m.backdrop.classList.contains('wt-lightbox-backdrop'));
export const setDoing = (modal: Modal, doing: string | undefined) => void (modal.doing = doing);
export const openModalList = (): { label: string; doing?: string }[] =>
  stack.map((m) => {
    const label = m.el.getAttribute('aria-label') || m.el.querySelector('h2')?.textContent || m.el.className;
    return m.doing ? { label, doing: m.doing } : { label };
  });
export function claimEscape(owner: HTMLElement, claim: () => boolean): () => void {
  const entry = { owner, claim };
  return (
    escapeClaims.push(entry),
    () => {
      const i = escapeClaims.indexOf(entry);
      if (i >= 0) escapeClaims.splice(i, 1);
    }
  );
}
export function escapeClaimed(modal: HTMLElement): boolean {
  for (let i = escapeClaims.length - 1; i >= 0; i--) if (modal.contains(escapeClaims[i].owner) && escapeClaims[i].claim()) return true;
  return false;
}
export function openModal(
  content: HTMLElement,
  opts: { escCloses?: boolean | ((e: KeyboardEvent) => boolean); onClose?: () => void; backdropCloses?: boolean; closeButton?: boolean; doing?: string; reading?: boolean; size?: ModalSize } = {},
): Modal {
  if (opts.size) content.classList.add(opts.size);
  const backdrop = h('div.backdrop', {}, content);
  document.getElementById('modal-root')!.append(backdrop);
  let closed = false;
  const onKey = (e: KeyboardEvent) => {
    if (topModal() !== modal) return;
    if (e.key === 'Escape' && escapeClaimed(content)) return e.preventDefault(), e.stopPropagation();
    if (e.key === 'Escape' && (typeof opts.escCloses === 'function' ? opts.escCloses(e) : opts.escCloses !== false)) void (e.preventDefault(), e.stopPropagation(), modal.close());
  };
  const modal: Modal = {
    el: content,
    backdrop,
    doing: opts.doing,
    reading: opts.reading,
    close() {
      if (closed) return;
      void ((closed = true), backdrop.remove(), window.removeEventListener('keydown', onKey, true));
      const i = stack.indexOf(modal);
      if (i >= 0) stack.splice(i, 1);
      // Uncover the parent before onClose chooses a more specific focus target.
      listeners.forEach((fn) => fn(stack.length > 0));
      opts.onClose?.();
    },
  };
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop && opts.backdropCloses !== false) void (e.preventDefault(), modal.close());
  });
  if ((opts.closeButton ?? opts.escCloses !== false) && !content.querySelector('.close')) {
    const x = h('button.btn.close', { type: 'button', 'aria-label': 'Close', title: 'Close (Esc)', onclick: () => modal.close() }, '✕');
    const header = content.querySelector(':scope > header');
    if (header) header.append(x);
    else void (x.classList.add('corner'), content.append(x));
  }
  return window.addEventListener('keydown', onKey, true), stack.push(modal), listeners.forEach((fn) => fn(true)), modal;
}
export const closeAllModals = () => {
  while (stack.length) stack[stack.length - 1].close();
};
export function closeTopModal(): boolean {
  const top = topModal();
  return !top ? false : (top.close(), true);
}
export function toast(text: string, level: 'info' | 'warn' | 'error' = 'info'): HTMLElement {
  const el = h('div.toast', { class: level }, text);
  const root = document.getElementById('toasts')!;
  if (root.hasAttribute('data-single')) void ((el.title = text), root.replaceChildren(el));
  else root.append(el);
  return setTimeout(() => void ((el.style.transition = 'opacity .3s'), (el.style.opacity = '0'), setTimeout(() => el.remove(), 300)), 3500), el;
}
export const hintToast = (text: string, level: 'info' | 'warn' | 'error' = 'info'): void => void toast(text, level);
export function timeAgo(iso: string | number): string {
  const s = Math.max(0, (Date.now() - (typeof iso === 'number' ? iso : Date.parse(iso))) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
}
export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
export const STATUS_LABEL: Record<string, string> = { starting: 'starting', idle: 'ready', working: 'working', needs_input: 'needs input', done: 'done', exited: 'exited', offline: 'asleep' };
