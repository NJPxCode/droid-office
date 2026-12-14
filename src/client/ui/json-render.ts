import { h } from './dom';
import { sparklineSvg } from './svg/dom';
export const MAX_JSON_RENDER_DEPTH = 32;
const MAX_JSON_RENDER_NODES = 512;
const OPEN_TAG = '<json-render>';
const CLOSE_TAG = '</json-render>';
const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\(\s*[\d.,%\s/]+\))$/;
const SAFE_WIDTH_RE = /^\d+(?:\.\d+)?(?:px|%|ch|rem|em)$/;
export type JsonRenderSegment = { placeholder: string; rawJson: string; complete: boolean };
export type JsonRenderElementSpec = { type: string; props: Record<string, unknown>; children: string[] };
export type JsonRenderTree = { root: string; elements: Record<string, JsonRenderElementSpec> };
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const scalar = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'boolean' ? String(v) : null);
const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString());
const strLower = (v: unknown, fb = '') => (typeof v === 'string' ? v.trim().toLowerCase() : fb);
export function uniquePrefix(src: string, base: string): string {
  let prefix = base;
  for (let salt = 0; src.includes(prefix); ) prefix = `${base}${++salt}X`;
  return prefix;
}
function skipFenceIndent(src: string, i: number, end: number): number {
  while (i < end) {
    let sp = 0;
    while (i < end && src[i] === ' ' && sp < 3) void (i++, sp++);
    if (i < end && src[i] === '>') {
      i++;
      if (i < end && src[i] === ' ') i++;
      continue;
    }
    break;
  }
  return i;
}
function matchFence(src: string, start: number, end: number, active: { ch: '`' | '~'; len: number } | null): { ch: '`' | '~'; len: number } | null | 'close' {
  let i = skipFenceIndent(src, start, end);
  if (i >= end) return null;
  const ch = src[i];
  if (active) {
    let count = 0;
    while (i < end && src[i] === active.ch) void (count++, i++);
    if (count < active.len) return null;
    while (i < end && (src[i] === ' ' || src[i] === '\t' || src[i] === '\r')) i++;
    return i === end ? 'close' : null;
  }
  if (ch !== '`' && ch !== '~') return null;
  let len = 0;
  while (i < end && src[i] === ch) void (len++, i++);
  return len < 3 || (ch === '`' && src.slice(i, end).includes('`')) ? null : { ch, len };
}
export function scanMarkdownOutsideCode(src: string, onChar: (i: number) => { next: number; emit: string; atLineStart?: boolean } | null): string {
  let out = '';
  let i = 0;
  const n = src.length;
  let atLineStart = true;
  let fence: { ch: '`' | '~'; len: number } | null = null;
  while (i < n) {
    if (atLineStart) {
      const nl = src.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      const nextLine = nl === -1 ? n : nl + 1;
      const m = matchFence(src, i, end, fence);
      if (fence) {
        if (m === 'close') fence = null;
        void ((out += src.slice(i, nextLine)), (i = nextLine));
        continue;
      }
      if (m && m !== 'close') {
        void ((fence = m), (out += src.slice(i, nextLine)), (i = nextLine));
        continue;
      }
      atLineStart = false;
    }
    const ch = src[i];
    if (ch === '\n') {
      void ((out += '\n'), i++, (atLineStart = true));
      continue;
    }
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < n && src[i + ticks] === '`') ticks++;
      let s = i + ticks;
      let end = -1;
      while (s < n) {
        const hit = src.indexOf('`', s);
        if (hit === -1) break;
        let run = 0;
        while (hit + run < n && src[hit + run] === '`') run++;
        if (run === ticks) {
          end = hit + run;
          break;
        }
        s = hit + run;
      }
      const next = end !== -1 ? end : i + ticks;
      const span = src.slice(i, next);
      out += span;
      if (end !== -1) atLineStart = span.endsWith('\n');
      i = next;
      continue;
    }
    const consumed = onChar(i);
    if (consumed) {
      out += consumed.emit;
      if (consumed.atLineStart !== undefined) atLineStart = consumed.atLineStart;
      i = consumed.next;
      continue;
    }
    void ((out += ch), i++);
  }
  return out;
}
export function extractJsonRenderBlocks(markdownText: string): { textWithPlaceholders: string; blocks: JsonRenderSegment[] } {
  if (!markdownText.includes(OPEN_TAG)) return { textWithPlaceholders: markdownText, blocks: [] };
  const prefix = uniquePrefix(markdownText, 'WTJSONRENDERBLOCK');
  const blocks: JsonRenderSegment[] = [];
  const textWithPlaceholders = scanMarkdownOutsideCode(markdownText, (i) => {
    if (markdownText[i] !== '<' || !markdownText.startsWith(OPEN_TAG, i)) return null;
    const start = i + OPEN_TAG.length;
    const closeIdx = markdownText.indexOf(CLOSE_TAG, start);
    const placeholder = `${prefix}${blocks.length}END`;
    const complete = closeIdx !== -1;
    blocks.push({ placeholder, rawJson: complete ? markdownText.slice(start, closeIdx) : markdownText.slice(start), complete });
    return { next: complete ? closeIdx + CLOSE_TAG.length : markdownText.length, emit: `\n\n${placeholder}\n\n`, atLineStart: false };
  });
  return { textWithPlaceholders, blocks };
}
export function parseJsonRenderSpec(rawJson: string): JsonRenderTree | null {
  let body = rawJson.trim();
  if (body.startsWith(OPEN_TAG)) {
    if (!body.endsWith(CLOSE_TAG)) return null;
    body = body.slice(OPEN_TAG.length, -CLOSE_TAG.length).trim();
  }
  if (!body) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObj(parsed) || typeof parsed.root !== 'string' || !isObj(parsed.elements)) return null;
  const root = parsed.root.trim();
  if (!root) return null;
  const elements: Record<string, JsonRenderElementSpec> = {};
  for (const [id, val] of Object.entries(parsed.elements)) {
    if (!isObj(val) || typeof val.type !== 'string' || !val.type.trim()) continue;
    elements[id] = { type: val.type.trim(), props: isObj(val.props) ? val.props : {}, children: Array.isArray(val.children) ? val.children.filter((c): c is string => typeof c === 'string' && c.length > 0) : [] };
  }
  return elements[root] ? { root, elements } : null;
}
const mapFrom = <T>(groups: [string[], T][]): Map<string, T> => new Map(groups.flatMap(([keys, v]) => keys.map((k) => [k, v] as const)));
const TONES = mapFrom<{ cls: string; css: string }>([
  [['accent', 'orange', 'brand'], { cls: 'jr-tone-accent', css: 'var(--accent)' }],
  [['success', 'good', 'green', 'ok'], { cls: 'jr-tone-success', css: 'var(--success, #3ccf91)' }],
  [['warning', 'warn', 'yellow', 'amber'], { cls: 'jr-tone-warning', css: 'var(--warning, #f2b84b)' }],
  [['error', 'danger', 'bad', 'red'], { cls: 'jr-tone-danger', css: 'var(--danger, #ef4444)' }],
  [['info', 'blue', 'cyan'], { cls: 'jr-tone-info', css: 'var(--info, #5aa9e6)' }],
  [['muted', 'secondary', 'gray', 'grey'], { cls: 'jr-tone-muted', css: 'var(--text-secondary)' }],
  [['purple', 'violet'], { cls: 'jr-tone-purple', css: '#c084fc' }],
]);
const BADGE_VARIANTS = mapFrom([
  [['default', 'neutral'], 'default'],
  [['muted', 'secondary'], 'muted'],
  [['success', 'good', 'ok'], 'success'],
  [['warning', 'warn'], 'warning'],
  [['error', 'danger', 'bad'], 'danger'],
  [['info'], 'info'],
  [['accent', 'primary'], 'accent'],
]);
const CALLOUT_TONES = mapFrom<{ kit: string; jr: string }>([
  [['info', 'note'], { kit: 'info', jr: 'info' }],
  [['tip', 'success', 'good'], { kit: 'good', jr: 'success' }],
  [['warning', 'warn'], { kit: 'warn', jr: 'warning' }],
  [['caution', 'error', 'danger', 'bad'], { kit: 'bad', jr: 'danger' }],
]);
const BOX_DIRS = new Map([
  ['row', 'jr-row'],
  ['row-reverse', 'jr-row-reverse'],
  ['column-reverse', 'jr-col-reverse'],
]);
const TRENDS = new Map<string, [string, string, string]>([
  ['up', ['is-up', 'Trend up', '↑']],
  ['down', ['is-down', 'Trend down', '↓']],
  ['flat', ['is-flat', 'Trend flat', '→']],
  ['neutral', ['is-flat', 'Trend flat', '→']],
]);
const TL_STATUS = mapFrom<'done' | 'active' | 'error'>([
  [['completed', 'done', 'success'], 'done'],
  [['in_progress', 'active', 'working', 'current'], 'active'],
  [['error', 'failed'], 'error'],
]);
const SPACE_CLS = mapFrom([
  [['none', '0'], '0'],
  [['xs', 'sm', 'small'], 'sm'],
  [['md', 'medium'], 'md'],
  [['lg', 'large', 'xl'], 'lg'],
]);
function applyColor(el: Element, raw: unknown): void {
  if (typeof raw !== 'string' || !raw.trim()) return;
  const trimmed = raw.trim();
  const tone = TONES.get(trimmed.toLowerCase());
  if (tone) {
    el.classList.add(tone.cls, 'jr-has-color');
    if ('style' in el) (el as HTMLElement).style.setProperty('--jr-color', tone.css);
  } else if (SAFE_COLOR_RE.test(trimmed)) {
    el.classList.add('jr-has-color');
    if ('style' in el) (el as HTMLElement).style.setProperty('--jr-color', trimmed);
  }
}
function applySpace(el: HTMLElement, raw: unknown, kind: 'pad' | 'gap'): void {
  if (typeof raw === 'string') {
    const low = raw.trim().toLowerCase();
    const cls = SPACE_CLS.get(low);
    if (cls) el.classList.add(`jr-${kind}-${cls}`);
    else if (SAFE_WIDTH_RE.test(low)) void (el.classList.add(`jr-has-${kind}`), el.style.setProperty(`--jr-${kind}`, low));
  } else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0)
    if (raw === 0) el.classList.add(`jr-${kind}-0`);
    else void (el.classList.add(`jr-has-${kind}`), el.style.setProperty(`--jr-${kind}`, `${raw <= 6 ? raw * 4 : Math.min(64, Math.round(raw))}px`));
}
function applyWidth(el: HTMLElement, raw: unknown, cls: string, cssVar: string): void {
  const val = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? `${Math.round(raw)}px` : typeof raw === 'string' && SAFE_WIDTH_RE.test(raw.trim()) ? raw.trim() : '';
  if (val) void (el.classList.add(cls), el.style.setProperty(cssVar, val));
}
const loadingCard = () => h('div.jr-root.wt-json-loading', { role: 'status', 'aria-live': 'polite' }, h('span.spinner', { 'aria-hidden': 'true' }), h('span.wt-json-loading-label', {}, 'Rendering widget…'));
const RENDERERS: Record<string, (p: Record<string, unknown>, kids: HTMLElement[]) => HTMLElement | null> = {
  Box: (p, kids) => {
    const el = h(`div.jr-box.${BOX_DIRS.get(strLower(p.flexDirection, 'column')) ?? 'jr-col'}` as `div.${string}`, {}, ...kids);
    void (applySpace(el, p.padding, 'pad'), applySpace(el, p.gap, 'gap'));
    const bs = strLower(p.borderStyle);
    if (bs && bs !== 'none') el.classList.add('jr-border', bs === 'dashed' ? 'jr-border-dashed' : bs === 'dotted' ? 'jr-border-dotted' : 'jr-border-solid');
    return el;
  },
  Text: (p, kids) => {
    const txt = scalar(p.text);
    if (!txt && !kids.length) return null;
    const el = h(p.bold === true ? 'span.jr-text.jr-bold' : 'span.jr-text', {}, txt, ...kids);
    return applyColor(el, p.color), el;
  },
  Heading: (p, kids) => {
    const txt = scalar(p.text);
    if (!txt && !kids.length) return null;
    const lv = Math.min(6, Math.max(1, typeof p.level === 'number' && Number.isFinite(p.level) ? Math.trunc(p.level) : 3)) as 1 | 2 | 3 | 4 | 5 | 6;
    return h(`h${lv}.jr-heading.jr-h${lv}`, {}, txt, ...kids);
  },
  Divider: (p) => {
    const title = typeof p.title === 'string' ? p.title.trim() : '';
    return title
      ? h('div.jr-divider.has-title', { role: 'separator' }, h('span.jr-divider-line', { 'aria-hidden': 'true' }), h('span.jr-divider-title', {}, title), h('span.jr-divider-line', { 'aria-hidden': 'true' }))
      : h('hr.divider.jr-divider');
  },
  Newline: () => h('div.jr-newline', { 'aria-hidden': 'true' }),
  Spacer: () => h('div.jr-spacer', { 'aria-hidden': 'true' }),
  BarChart: (p) => {
    if (!Array.isArray(p.data)) return null;
    const items = p.data.flatMap((r) => (isObj(r) && scalar(r.label) !== null && typeof r.value === 'number' && Number.isFinite(r.value) ? [{ label: scalar(r.label)!, value: r.value, color: r.color }] : []));
    if (!items.length) return null;
    const max = Math.max(...items.map((d) => Math.max(0, d.value)), 0);
    const total = items.reduce((s, d) => s + Math.max(0, d.value), 0);
    return h(
      'div.jr-bar-chart',
      { role: 'group' },
      ...items.map((d) => {
        const clamped = Math.max(0, d.value);
        const fill = h('div.jr-bar-fill');
        void (fill.style.setProperty('--pct', `${(max > 0 ? (clamped / max) * 100 : 0).toFixed(2)}%`), applyColor(fill, d.color));
        const val =
          p.showPercentage === true ? (Math.abs(total - 100) < 0.5 || (items.length === 1 && clamped <= 100) ? `${Math.round(clamped)}%` : `${fmtNum(d.value)} (${total > 0 ? Math.round((clamped / total) * 100) : 0}%)`) : fmtNum(d.value);
        return h('div.jr-bar-row', {}, h('span.jr-bar-label', { title: d.label }, d.label), h('div.jr-bar-track', {}, fill), h('span.jr-bar-value', {}, val));
      }),
    );
  },
  Sparkline: (p) => {
    const nums = Array.isArray(p.data) ? p.data.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) : [];
    if (!nums.length) return null;
    const wrap = h('div.jr-sparkline', {}, sparklineSvg(nums, fmtNum));
    return applyColor(wrap, p.color), wrap;
  },
  Table: (p) => {
    if (!Array.isArray(p.columns) || !Array.isArray(p.rows)) return null;
    const cols = p.columns.flatMap((c) => (isObj(c) && typeof c.key === 'string' && c.key.trim() ? [{ key: c.key.trim(), header: scalar(c.header) ?? c.key.trim(), width: c.width }] : []));
    if (!cols.length) return null;
    const thead = h(
      'thead.jr-thead',
      {},
      h(
        'tr.jr-tr',
        {},
        ...cols.map((c) => {
          const th = h('th.jr-th', { scope: 'col' }, c.header);
          return applyWidth(th, c.width, 'jr-has-col-w', '--col-w'), th;
        }),
      ),
    );
    applyColor(thead, p.headerColor);
    const rows = p.rows.filter(isObj).map((r) => h('tr.jr-tr', {}, ...cols.map((c) => h('td.jr-td', {}, scalar(r[c.key]) ?? (r[c.key] == null ? '' : JSON.stringify(r[c.key]))))));
    return h('div.jr-table-wrap', {}, h('table.jr-table', {}, thead, h('tbody.jr-tbody', {}, ...rows)));
  },
  List: (p) => {
    const items = Array.isArray(p.items) ? p.items.map(scalar).filter((s): s is string => s !== null) : [];
    return items.length ? h(p.ordered === true ? 'ol.jr-list.jr-list-ordered' : 'ul.jr-list', {}, ...items.map((x) => h('li.jr-list-item', {}, x))) : null;
  },
  Card: (p, kids) => {
    const title = typeof p.title === 'string' ? p.title.trim() : '';
    if (!title && !kids.length) return null;
    const card = h('div.jr-card', {}, title ? h('div.jr-card-head', {}, h('span.jr-card-title', {}, title)) : null, h('div.jr-card-body', {}, ...kids));
    return applySpace(card, p.padding, 'pad'), card;
  },
  StatusLine: (p) => {
    const txt = scalar(p.text);
    if (!txt?.trim()) return null;
    const raw = strLower(p.status, 'info');
    const st = raw === 'success' || raw === 'error' || raw === 'warning' || raw === 'info' ? raw : 'info';
    return h(`div.jr-status-line.is-${st}` as `div.${string}`, {}, h('span.jr-status-dot', { 'aria-hidden': 'true' }), h('span.jr-status-text', {}, txt));
  },
  KeyValue: (p) => {
    const label = scalar(p.label);
    return label?.trim() ? h('div.jr-kv', {}, h('span.jr-kv-label', {}, label), h('span.jr-kv-value', {}, scalar(p.value) ?? '')) : null;
  },
  Badge: (p) => {
    const label = scalar(p.label) ?? scalar(p.text);
    return !label?.trim() ? null : h(`span.pill.jr-badge.jr-badge-${BADGE_VARIANTS.get(strLower(p.variant, 'default')) ?? 'default'}` as `span.${string}`, {}, label);
  },
  ProgressBar: (p) => {
    if (typeof p.progress !== 'number' || !Number.isFinite(p.progress)) return null;
    const pct = Math.min(1, Math.max(0, p.progress)) * 100;
    const rounded = Math.round(pct);
    const label = scalar(p.label);
    const fill = h('div.jr-progress-fill');
    fill.style.setProperty('--pct', `${pct.toFixed(2)}%`);
    const track = h('div.jr-progress-track', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': rounded, 'aria-label': label?.trim() ? label : 'Progress' }, fill);
    const head = h('div.jr-progress-head', {}, label?.trim() ? h('span.jr-progress-label', {}, label) : null, h('span.jr-progress-pct', {}, `${rounded}%`));
    const wrap = h('div.jr-progress', {}, head, track);
    return applyWidth(wrap, p.width, 'jr-has-width', '--jr-width'), wrap;
  },
  Metric: (p) => {
    const label = scalar(p.label);
    const value = scalar(p.value);
    if (!label?.trim() && !value?.trim()) return null;
    const tr = TRENDS.get(strLower(p.trend));
    return h(
      'div.jr-metric',
      {},
      label ? h('span.jr-metric-label', {}, label) : null,
      h('div.jr-metric-main', {}, value !== null ? h('span.jr-metric-value', {}, value) : null, tr ? h(`span.jr-metric-trend.${tr[0]}` as `span.${string}`, { 'aria-label': tr[1] }, tr[2]) : null),
    );
  },
  Callout: (p, kids) => {
    const title = scalar(p.title);
    const content = scalar(p.content);
    if (!title && !content && !kids.length) return null;
    const tone = CALLOUT_TONES.get(strLower(p.type, 'info')) ?? { kit: 'info', jr: 'info' };
    return h(`div.jr-callout.note.${tone.kit}.jr-callout-${tone.jr}` as `div.${string}`, {}, title ? h('b.jr-callout-title', {}, title) : null, content ? h('p.jr-callout-body', {}, content) : null, ...kids);
  },
  Timeline: (p) => {
    if (!Array.isArray(p.items)) return null;
    const rows = p.items.flatMap((r) => {
      if (!isObj(r)) return [];
      const title = scalar(r.title);
      if (!title?.trim()) return [];
      const desc = scalar(r.description);
      const st = TL_STATUS.get(strLower(r.status, 'pending')) ?? 'pending';
      return [
        h(`li.jr-timeline-item.is-${st}` as `li.${string}`, {}, h('span.jr-timeline-dot', { 'aria-hidden': 'true' }), h('div.jr-timeline-content', {}, h('b.jr-timeline-title', {}, title), desc ? h('p.jr-timeline-desc', {}, desc) : null)),
      ];
    });
    return rows.length ? h('ol.jr-timeline', {}, ...rows) : null;
  },
};
export function renderJsonWidget(rawJson: string, streaming = false): HTMLElement | null {
  const trimmed = rawJson.trim();
  if (trimmed.startsWith(OPEN_TAG) && !trimmed.endsWith(CLOSE_TAG)) return loadingCard();
  const tree = parseJsonRenderSpec(trimmed);
  if (!tree) return streaming ? loadingCard() : null;
  const visited = new Set<string>();
  let budget = MAX_JSON_RENDER_NODES;
  const renderNode = (id: string, depth: number): HTMLElement | null => {
    if (depth > MAX_JSON_RENDER_DEPTH || budget <= 0 || visited.has(id)) return null;
    const spec = tree.elements[id];
    if (!spec) return null;
    void (visited.add(id), budget--);
    const kids = spec.children.map((cid) => renderNode(cid, depth + 1)).filter((el): el is HTMLElement => el !== null);
    const fn = Object.hasOwn(RENDERERS, spec.type) ? RENDERERS[spec.type] : undefined;
    return fn ? fn(spec.props, kids) : kids.length ? h('div.jr-box.jr-col', {}, ...kids) : null;
  };
  const root = renderNode(tree.root, 0);
  return root ? h('div.jr-root', {}, root) : null;
}
