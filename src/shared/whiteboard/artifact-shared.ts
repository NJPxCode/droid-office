import type { DesignTheme } from '../whiteboard-design.js';
export type ArtifactAction = { action: string; label: string; ping?: string; primary?: boolean };
export type MarkdownArtifactOptions = { title: string; theme?: DesignTheme; actions?: readonly ArtifactAction[] };
export type VideoArtifactOptions = { title: string; videoSrc: string; videoMime: string; posterSrc?: string; caption?: string; sizeBytes?: number; theme?: DesignTheme };
export type ImageArtifactOptions = { title: string; imageSrc: string; imageMime: string; width?: number; height?: number; sizeBytes?: number; caption?: string; theme?: DesignTheme };
export type TimecodePart = { kind: 'text' | 'timecode'; text: string; seconds?: number };
export const ALERT_LABELS: Record<string, { tag: string; cls: string }> = {
  NOTE: { tag: 'NOTE', cls: 'note' },
  TIP: { tag: 'TIP', cls: 'tip' },
  IMPORTANT: { tag: 'IMPORTANT', cls: 'important' },
  WARNING: { tag: 'WARN', cls: 'warning' },
  CAUTION: { tag: 'ERR', cls: 'caution' },
};
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
export function safeDownloadName(title: string, fallback: string, ext: string): string {
  const clean = title
    .replace(/[/\\:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
  const base = clean || fallback;
  const suffix = `.${ext.replace(/^\.+/, '')}`;
  return base.toLowerCase().endsWith(suffix.toLowerCase()) ? base : `${base}${suffix}`;
}
export function safeHref(raw: string, allowDataImage = false): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const controlFree = trimmed.replace(/[\u0000-\u001f\u007f]+/g, '');
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(controlFree);
  if (!scheme) return controlFree;
  const proto = scheme[1].toLowerCase();
  if (proto === 'http' || proto === 'https' || proto === 'mailto') return controlFree;
  return allowDataImage && proto === 'data' && /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(controlFree) ? controlFree : undefined;
}
export function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/`[^`]*`/g, (m) => m.slice(1, -1))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'section';
}
export const humanBytes = (n?: number): string => (n === undefined || !(n >= 0) ? '' : n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${n} B`);
export function renderActionButtons(actions: readonly ArtifactAction[], idPrefix: string): string {
  if (!actions.length) return '';
  const btns = actions
    .map((a, idx) => {
      const cls = a.primary || (idx === 0 && !actions.some((x) => x.primary)) ? 'wb-btn primary' : 'wb-btn';
      const label = a.primary && !a.label.endsWith('→') ? `${a.label} →` : a.label;
      const ping = a.ping ? ` data-wb-ping="${escapeHtml(a.ping)}"` : '';
      return `<button type="button" class="${cls}" data-wb-id="${escapeHtml(`${idPrefix}-${slugify(a.action)}`)}" data-wb-action="${escapeHtml(a.action)}"${ping}>${escapeHtml(label)}</button>`;
    })
    .join('\n      ');
  return `<div class="md-actions" data-wb-id="${escapeHtml(idPrefix)}">\n      <div class="wb-eyebrow"><span class="wb-idx">ACT</span> DECISION</div>\n      <div class="md-actions-row">\n      ${btns}\n      </div>\n    </div>`;
}
