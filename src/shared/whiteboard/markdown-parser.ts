import { ALERT_LABELS, type ArtifactAction, escapeHtml, renderActionButtons, safeHref, slugify } from './artifact-shared.js';
export function extractMarkdownTitle(markdown: string): string | undefined {
  const withoutFrontmatter = stripFrontmatter(markdown).body;
  for (const line of withoutFrontmatter.split(/\r?\n/)) {
    const m = /^\s*#\s+(.+?)\s*#*\s*$/.exec(line);
    if (m)
      return m[1]
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_~`]+/g, '')
        .trim()
        .slice(0, 120);
  }
  return undefined;
}
export function markdownReferences(markdown: string): string[] {
  const out: string[] = [];
  const { body } = stripFrontmatter(markdown);
  const lines = body.split(/\r?\n/);
  let fence: string | null = null;
  const defs = new Map<string, string>();
  const stripped: string[] = [];
  for (const line of lines) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const def = /^\s*\[([^\]]+)\]:\s*<?([^\s>]+)>?/.exec(line);
    if (def) defs.set(def[1].trim().toLowerCase(), def[2].trim());
    stripped.push(line);
  }
  const prose = stripped.join('\n').replace(/`[^`\n]+`/g, '');
  for (const m of prose.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+["'][^"'\n]*["'])?\s*\)/g)) {
    const ref = (m[1] ?? m[2] ?? '').trim();
    if (ref) out.push(ref);
  }
  for (const m of prose.matchAll(/!\[[^\]]*\]\[([^\]]+)\]/g)) {
    const target = defs.get(m[1].trim().toLowerCase());
    if (target) out.push(target);
  }
  return out;
}
export function stripFrontmatter(src: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return { meta: {}, body: src };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
    if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: src.slice(m[0].length) };
}
function parseInline(raw: string, defs: ReadonlyMap<string, { url: string; title?: string }>, nextImgId: () => string): string {
  const codes: string[] = [];
  const withCodeTokens = raw.replace(/(`+)([\s\S]*?)\1/g, (_all, _ticks: string, code: string) => {
    const idx = codes.push(`<code>${escapeHtml(code.replace(/^ (.*) $/, '$1'))}</code>`) - 1;
    return `\u0000C${idx}\u0000`;
  });
  const media: string[] = [];
  const stash = (html: string) => `\u0000M${media.push(html) - 1}\u0000`;
  let s = withCodeTokens.replace(/!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+"([^"\n]*)"|\s+'([^'\n]*)')?\s*\)/g, (_all, alt: string, u1?: string, u2?: string, t1?: string, t2?: string) => {
    const url = safeHref(u1 ?? u2 ?? '', true);
    if (!url) return escapeHtml(alt);
    const title = t1 ?? t2;
    return stash(`<img data-wb-id="${nextImgId()}" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${title ? ` title="${escapeHtml(title)}"` : ''} loading="lazy">`);
  });
  s = s.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (_all, alt: string, key: string) => {
    const def = defs.get(key.trim().toLowerCase());
    const url = def ? safeHref(def.url, true) : undefined;
    return !url ? escapeHtml(_all) : stash(`<img data-wb-id="${nextImgId()}" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${def?.title ? ` title="${escapeHtml(def.title)}"` : ''} loading="lazy">`);
  });
  s = s.replace(/\[([^\]]+)\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+"([^"\n]*)"|\s+'([^'\n]*)')?\s*\)/g, (_all, label: string, u1?: string, u2?: string, t1?: string, t2?: string) => {
    const url = safeHref(u1 ?? u2 ?? '');
    const inner = formatEmphasis(escapeHtml(label));
    if (!url) return inner;
    const ext = /^https?:\/\//i.test(url);
    const title = t1 ?? t2;
    return stash(`<a href="${escapeHtml(url)}"${title ? ` title="${escapeHtml(title)}"` : ''}${ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>${inner}</a>`);
  });
  s = s.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (_all, label: string, key: string) => {
    const def = defs.get(key.trim().toLowerCase());
    const url = def ? safeHref(def.url) : undefined;
    if (!url) return escapeHtml(_all);
    const ext = /^https?:\/\//i.test(url);
    return stash(`<a href="${escapeHtml(url)}"${def?.title ? ` title="${escapeHtml(def.title)}"` : ''}${ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>${formatEmphasis(escapeHtml(label))}</a>`);
  });
  s = s.replace(/<(https?:\/\/[^\s<>]+)>/gi, (_all, url: string) => {
    const safe = safeHref(url);
    return safe ? stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safe)}</a>`) : escapeHtml(_all);
  });
  s = s.replace(/(^|[\s([{"'])(https?:\/\/[^\s<>"'\u0000]+)/gi, (_all, pre: string, rawUrl: string) => {
    let url = rawUrl;
    let trail = '';
    while (url.length > 0) {
      const last = url[url.length - 1];
      if (/[.,;:!?]/.test(last)) void ((trail = last + trail), (url = url.slice(0, -1)));
      else if (last === ')' && (url.match(/\)/g)?.length ?? 0) > (url.match(/\(/g)?.length ?? 0)) void ((trail = last + trail), (url = url.slice(0, -1)));
      else if (last === ']' && (url.match(/\]/g)?.length ?? 0) > (url.match(/\[/g)?.length ?? 0)) void ((trail = last + trail), (url = url.slice(0, -1)));
      else break;
    }
    const safe = safeHref(url);
    return safe ? `${pre}${stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safe)}</a>`)}${trail}` : _all;
  });
  void ((s = s.replace(/<br\s*\/?>/gi, () => stash('<br>'))), (s = formatEmphasis(escapeHtml(s))), (s = s.replace(/\u0000M(\d+)\u0000/g, (_all, idx: string) => media[Number(idx)] ?? '')));
  return (s = s.replace(/\u0000C(\d+)\u0000/g, (_all, idx: string) => codes[Number(idx)] ?? '')), s;
}
function formatEmphasis(escaped: string): string {
  return escaped
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s([{"'])_(?=\S)([^_\n]*?\S)_(?=$|[\s.,!?:;)\]}"'])/g, '$1<em>$2</em>')
    .replace(/(^|[^*])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>');
}
function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++)
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') void ((cur += '|'), i++);
    else if (trimmed[i] === '|') void (cells.push(cur.trim()), (cur = ''));
    else cur += trimmed[i];
  return cells.push(cur.trim()), cells;
}
function isTableRule(line: string, cols: number): ('left' | 'center' | 'right' | null)[] | null {
  if (!line.includes('|') && cols < 2) return null;
  const cells = splitTableCells(line);
  if (cells.length !== cols) return null;
  const aligns: ('left' | 'center' | 'right' | null)[] = [];
  for (const c of cells) {
    if (!/^:?-{3,}:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else if (c.startsWith(':')) aligns.push('left');
    else aligns.push(null);
  }
  return aligns;
}
function parseWbActionsFence(text: string): ArtifactAction[] {
  try {
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : [];
    return items.flatMap((x) => {
      if (!x || typeof x !== 'object') return [];
      const o = x as Record<string, unknown>;
      const action = typeof o.action === 'string' ? o.action.trim() : '';
      const label = typeof o.label === 'string' ? o.label.trim() : '';
      return !action || !label ? [] : [{ action, label, ...(typeof o.ping === 'string' && o.ping.trim() ? { ping: o.ping.trim() } : {}), ...(o.primary === true ? { primary: true } : {}) }];
    });
  } catch {
    return [];
  }
}
export function renderMarkdownBlocks(body: string) {
  const rawLines = body.replace(/\r\n/g, '\n').split('\n');
  const defs = new Map<string, { url: string; title?: string }>();
  const lines: string[] = [];
  let inFence: string | null = null;
  for (const line of rawLines) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!inFence) inFence = f[1][0];
      else if (f[1][0] === inFence) inFence = null;
      lines.push(line);
      continue;
    }
    if (!inFence) {
      const def = /^\s*\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+["']([^"'\n]*)["'])?\s*$/.exec(line);
      if (def) {
        defs.set(def[1].trim().toLowerCase(), { url: def[2].trim(), ...(def[3] ? { title: def[3] } : {}) });
        continue;
      }
    }
    lines.push(line);
  }
  const usedIds = new Map<string, number>();
  const uniqueId = (prefix: string, raw: string) => {
    const base = `${prefix}-${slugify(raw)}`;
    const count = (usedIds.get(base) ?? 0) + 1;
    return usedIds.set(base, count), count === 1 ? base : `${base}-${count}`;
  };
  let imgSeq = 0;
  let codeSeq = 0;
  let tableSeq = 0;
  let taskSeq = 0;
  let taskChecked = 0;
  let pSeq = 0;
  let h2Seq = 0;
  let actionSeq = 0;
  const nextImgId = () => `img-${++imgSeq}`;
  const inline = (s: string) => parseInline(s, defs, nextImgId);
  const toc: { id: string; num: string; label: string }[] = [];
  const parseBlocks = (srcLines: string[], nested = false): string => {
    const out: string[] = [];
    let i = 0;
    while (i < srcLines.length) {
      const line = srcLines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const fenceMatch = /^(\s*)(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[2];
        const info = fenceMatch[3].trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        const buf: string[] = [];
        i++;
        while (i < srcLines.length && !new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`).test(srcLines[i])) void (buf.push(srcLines[i]), i++);
        if (i < srcLines.length) i++;
        if (info === 'wb-actions') {
          const parsed = parseWbActionsFence(buf.join('\n'));
          if (parsed.length) out.push(renderActionButtons(parsed, `actions-${++actionSeq}`));
          continue;
        }
        const cid = `code-${++codeSeq}`;
        const lang = info ? escapeHtml(info) : 'CODE';
        out.push(
          `<div class="md-code" data-wb-id="${cid}">` +
            `<div class="md-code-bar"><span class="md-code-lang">${lang}</span><button type="button" class="wb-btn sm md-copy" data-wb-ignore>COPY</button></div>` +
            `<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>` +
            `</div>`,
        );
        continue;
      }
      if (/^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/.test(line)) {
        void (out.push('<hr class="wb-rule">'), i++);
        continue;
      }
      const heading = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        const rawText = heading[2].trim();
        const plain = rawText
          .replace(/[*_~`]+/g, '')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .trim();
        const id = uniqueId('sec', plain);
        if (level === 2 && !nested) {
          h2Seq++;
          const num = String(h2Seq).padStart(2, '0');
          const clean = rawText.replace(/^\d+[.)]\s+/, '');
          toc.push({ id, num, label: plain.replace(/^\d+[.)]\s+/, '') });
          out.push(`<div class="md-h2-block" id="${escapeHtml(id)}" data-wb-id="${escapeHtml(id)}"><div class="wb-eyebrow"><span class="wb-idx">${num}</span> SECTION</div><h2>${inline(clean)}</h2></div>`);
        } else out.push(`<h${level} id="${escapeHtml(id)}" data-wb-id="${escapeHtml(id)}">${inline(rawText)}</h${level}>`);
        i++;
        continue;
      }
      if (i + 1 < srcLines.length && line.includes('|')) {
        const headers = splitTableCells(line);
        const aligns = headers.length >= 1 ? isTableRule(srcLines[i + 1], headers.length) : null;
        if (aligns) {
          const tid = `table-${++tableSeq}`;
          i += 2;
          const rows: string[][] = [];
          while (i < srcLines.length && srcLines[i].trim() && srcLines[i].includes('|') && !/^\s*(?:#|>|`{3,}|~{3,})/.test(srcLines[i])) {
            const cells = splitTableCells(srcLines[i]);
            while (cells.length < headers.length) cells.push('');
            void (rows.push(cells.slice(0, headers.length)), i++);
          }
          const alignAttr = (col: number) => (aligns[col] ? ` style="text-align:${aligns[col]}"` : '');
          const ths = headers.map((h, c) => `<th${alignAttr(c)}>${inline(h)}</th>`).join('');
          const trs = rows.map((r, rIdx) => `<tr data-wb-id="${tid}-r${rIdx + 1}">${r.map((cell, c) => `<td${alignAttr(c)}>${inline(cell)}</td>`).join('')}</tr>`).join('');
          out.push(`<div class="md-table-wrap" data-wb-id="${tid}"><table class="wb-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
          continue;
        }
      }
      if (/^\s*>\s?/.test(line)) {
        const qLines: string[] = [];
        while (i < srcLines.length && (/^\s*>\s?/.test(srcLines[i]) || (srcLines[i].trim() && qLines.length > 0 && !/^\s*(?:#|`{3,}|~{3,}|[-*+]\s|\d+\.\s|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$)/.test(srcLines[i]))))
          void (qLines.push(srcLines[i].replace(/^\s*>\s?/, '')), i++);
        const alertMatch = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(qLines[0] ?? '') ?? /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s+(.*)$/i.exec(qLines[0] ?? '');
        if (alertMatch) {
          const kind = alertMatch[1].toUpperCase();
          const spec = ALERT_LABELS[kind] ?? ALERT_LABELS.NOTE;
          const rest = alertMatch[2] ? [alertMatch[2], ...qLines.slice(1)] : qLines.slice(1);
          const qid = uniqueId('callout', `${spec.cls}-${rest[0] ?? kind}`);
          out.push(`<aside class="wb-callout ${spec.cls}" data-wb-id="${escapeHtml(qid)}"><div class="wb-callout-tag">${spec.tag}</div><div class="md-callout-body">${parseBlocks(rest, true)}</div></aside>`);
        } else {
          const qid = uniqueId('quote', qLines[0] ?? 'quote');
          out.push(`<blockquote class="md-quote" data-wb-id="${escapeHtml(qid)}">${parseBlocks(qLines, true)}</blockquote>`);
        }
        continue;
      }
      const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (listMatch) {
        const baseIndent = listMatch[1].length;
        const ordered = /\d/.test(listMatch[2][0]);
        const startNum = ordered ? Number.parseInt(listMatch[2], 10) : 1;
        const items: { content: string[]; sub: string[] }[] = [];
        let afterBlank = false;
        while (i < srcLines.length) {
          const cur = srcLines[i];
          if (!cur.trim()) {
            if (i + 1 < srcLines.length && (/^(\s*)([-*+]|\d+[.)])\s+/.test(srcLines[i + 1]) || /^\s{2,}\S/.test(srcLines[i + 1]))) {
              void ((afterBlank = true), i++);
              continue;
            }
            break;
          }
          const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(cur);
          if (m && m[1].length === baseIndent && /\d/.test(m[2][0]) === ordered) void (items.push({ content: [m[3]], sub: [] }), (afterBlank = false), i++);
          else if (m && m[1].length > baseIndent && items.length) void (items.at(-1)!.sub.push(cur.slice(Math.min(cur.length, baseIndent + 2))), (afterBlank = false), i++);
          else if (/^\s{2,}/.test(cur) && items.length) {
            const last = items.at(-1)!;
            const dedented = cur.slice(Math.min(cur.length, baseIndent + 2));
            if (!afterBlank && last.sub.length === 0 && !/^\s*(?:#|`{3,}|~{3,}|>)/.test(dedented)) last.content.push(dedented.trim());
            else last.sub.push(dedented);
            void ((afterBlank = false), i++);
          } else break;
        }
        const lis = items
          .map((item) => {
            const first = item.content[0] ?? '';
            const task = /^\[([ xX])\]\s+(.*)$/.exec(first);
            const subHtml = item.sub.length ? parseBlocks(item.sub, true) : '';
            if (task) {
              const n = ++taskSeq;
              const isChecked = task[1].toLowerCase() === 'x';
              if (isChecked) taskChecked++;
              const checked = isChecked ? ' checked' : '';
              const tid = `task-${n}`;
              const labelText = [task[2], ...item.content.slice(1)].join(' ');
              return `<li class="md-task-item" data-wb-id="${tid}"><label class="md-task-label"><input type="checkbox" name="${tid}"${checked}><span>${inline(labelText)}</span></label>${subHtml}</li>`;
            }
            return `<li>${inline(item.content.join(' '))}${subHtml}</li>`;
          })
          .join('');
        const tag = ordered ? 'ol' : 'ul';
        const startAttr = ordered && startNum !== 1 ? ` start="${startNum}"` : '';
        const cls = items.some((x) => /^\[[ xX]\]\s+/.test(x.content[0] ?? '')) ? ' class="md-task-list"' : '';
        out.push(`<${tag}${startAttr}${cls}>${lis}</${tag}>`);
        continue;
      }
      const para: string[] = [];
      while (
        i < srcLines.length &&
        srcLines[i].trim() &&
        !/^\s*(?:#{1,6}\s|>|`{3,}|~{3,}|[-*+]\s|\d+[.)]\s|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$)/.test(srcLines[i]) &&
        !(i + 1 < srcLines.length && srcLines[i].includes('|') && isTableRule(srcLines[i + 1], splitTableCells(srcLines[i]).length))
      )
        void (para.push(srcLines[i].trim()), i++);
      if (!para.length) void (para.push(srcLines[i].trim()), i++);
      const pid = nested ? '' : ` data-wb-id="p-${++pSeq}"`;
      out.push(`<p${pid}>${inline(para.join(' '))}</p>`);
    }
    return out.join('\n');
  };
  const html = parseBlocks(lines);
  return { html, toc, taskSeq, taskChecked };
}
