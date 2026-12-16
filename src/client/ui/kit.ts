import { type Attrs, type Child, h } from './dom';
let ids = 0;
const nextId = (prefix: string) => `${prefix}-${++ids}`;
export type Toggle = HTMLLabelElement & { input: HTMLInputElement };
export function toggle(opts: { label: string; description?: string; checked?: boolean; onChange?: (on: boolean, e: Event) => void; id?: string; disabled?: boolean; bare?: boolean }): Toggle {
  const input = h('input', { type: 'checkbox', id: opts.id, checked: !!opts.checked, disabled: !!opts.disabled, 'aria-label': opts.bare ? opts.label : undefined, onchange: (e: Event) => opts.onChange?.(input.checked, e) });
  return Object.assign(h('label.toggle', {}, input, h('span.track', { 'aria-hidden': 'true' }), opts.bare ? null : h('span.toggle-text', {}, opts.label, opts.description ? h('small', {}, opts.description) : null)), { input });
}
export type ChoiceOption = { value: string; title: string; description?: string; icon?: string };
export type Choices = HTMLDivElement & { value(): string; select(value: string): void };
export function choices(name: string, options: ChoiceOption[], selected: string, onChange?: (value: string) => void, opts: { rows?: boolean } = {}): Choices {
  const radios = options.map((o) => h('input', { type: 'radio', name, value: o.value, checked: o.value === selected, onchange: () => onChange?.(o.value) }));
  const body = (o: ChoiceOption) => h('span.choice-body', {}, o.icon ? h('span.choice-icon', { 'aria-hidden': 'true' }, o.icon) : null, h('b', {}, o.title), o.description ? h('small', {}, o.description) : null);
  const el = h(opts.rows ? 'div.choices.rows' : 'div.choices', { role: 'radiogroup' }, ...options.map((o, i) => h('label.choice', {}, radios[i], body(o))));
  return Object.assign(el, { value: () => radios.find((r) => r.checked)?.value ?? '', select: (v: string) => radios.forEach((r) => (r.checked = r.value === v)) });
}
export function field(label: string, control: HTMLElement, hint?: Child): HTMLDivElement {
  const labelable = control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement || control instanceof HTMLButtonElement;
  if (labelable && !control.id) control.id = nextId('field');
  return h('div.field', {}, h('label', { for: labelable ? control.id : undefined }, label), control, hint ? h('p.field-hint', {}, hint) : null);
}
export const groupRow = (title: string, description: Child, control: Child): HTMLDivElement => h('div.group-row', {}, h('div.group-label', {}, h('b', {}, title), description ? h('small', {}, description) : null), control);
export type Disclosure = HTMLDetailsElement & { summary: HTMLElement; meta: HTMLElement };
export function disclosure(label: string, ...content: Child[]): Disclosure {
  const meta = h('span.disclosure-meta');
  return Object.assign(h('details.disclosure', {}, h('summary', {}, h('span.disclosure-label', {}, label), meta), h('div.disclosure-body', {}, ...content)), { summary: meta.parentElement!, meta });
}
export const emptyState = (icon: string | SVGSVGElement, title: string, text?: Child, action?: HTMLElement): HTMLDivElement =>
  h('div.empty-state', {}, h('div.empty-icon', { 'aria-hidden': 'true' }, icon), h('b', {}, title), text ? h('p', {}, text) : null, action ?? null);
export const colorDot = (color: string): HTMLSpanElement => {
  const el = h('span.dot', { 'aria-hidden': 'true' });
  return (el.style.background = color), el;
};
export function windowHeader(title: Child, sub?: Child, ...actions: Child[]): HTMLElement {
  const shown = actions.filter((a) => a !== null && a !== undefined && a !== false);
  return h('header', {}, h('div.titles', {}, h('h2', {}, title), sub ? h('p.sub', {}, sub) : null), shown.length ? h('div.actions', {}, ...shown) : null);
}
export const btn = (label: Child, onclick?: (e: MouseEvent) => void, cls = '', attrs: Attrs = {}): HTMLButtonElement =>
  h('button.btn', { type: 'button', class: cls || undefined, onclick: onclick as EventListener | undefined, ...attrs }, label);
export const extLink = (href: string, label: Child, cls = '', attrs: Attrs = {}): HTMLAnchorElement => h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls || undefined, ...attrs }, label);
export const joinDot = (...parts: (string | number | false | null | undefined)[]): string => parts.filter(Boolean).join(' · ');
export const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
export const setHidden = (els: Element[], hide: boolean) => els.forEach((e) => e.classList.toggle('hidden', hide));
export const setNote = (el: HTMLElement, text: string) => void ((el.textContent = text), el.classList.toggle('hidden', !text));
export const errMsg = (err: unknown, fallback = 'Request failed'): string => (err instanceof Error && err.message ? err.message : typeof err === 'string' && err ? err : fallback);
export function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}
export function writeStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}
export function listRow(opts: {
  tag?: 'li' | 'button' | 'label' | 'div';
  cls?: string;
  attrs?: Attrs;
  icon?: Child;
  iconAttrs?: Attrs;
  title: Child;
  titleAttrs?: Attrs;
  meta?: Child;
  metaAttrs?: Attrs;
  end?: Child[];
  onPick?: () => void;
}) {
  const pick = opts.onPick;
  const attrs: Attrs = pick
    ? {
        role: 'option',
        tabindex: 0,
        onclick: pick,
        onkeydown: (e: Event) => {
          const k = (e as KeyboardEvent).key;
          if (k === 'Enter' || k === ' ') void (e.preventDefault(), pick());
        },
        ...opts.attrs,
      }
    : (opts.attrs ?? {});
  return h(
    `${opts.tag ?? 'li'}.list-row`,
    { class: opts.cls || undefined, ...attrs },
    opts.icon !== undefined ? h('span.list-icon', opts.iconAttrs ?? {}, opts.icon) : null,
    h('span.list-main', {}, h('span.list-title', opts.titleAttrs ?? {}, opts.title), opts.meta !== undefined ? h('span.list-meta', opts.metaAttrs ?? {}, opts.meta) : null),
    opts.end?.length ? h('span.list-end', {}, ...opts.end) : null,
  );
}
export async function apiJson<T = Record<string, unknown>>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, headers, ...rest } = init ?? {};
  const r = await fetch(url, json !== undefined ? { method: 'POST', ...rest, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(json) } : { ...rest, headers });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(data.error || `${r.status} ${r.statusText}`);
  return data;
}
