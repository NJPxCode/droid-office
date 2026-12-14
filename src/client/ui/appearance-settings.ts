import { COMPANION_THEMES, DEFAULT_THEME_ID, OG_THEME_ID, companionTheme, companionThemeVars, themePreview, type CompanionTheme, type GlassLevel } from '../../shared/companion-themes';
import { appearancePrefs, backdropPicture, customWallpaperSrc, isDefaultAppearancePrefs, onAppearancePrefs, onCustomWallpaperSrc, resetAppearancePrefs, setAppearancePrefs, type AppearancePrefs } from './companion-theme';
import { h } from './dom';
import { checkGlyph, pictureGlyph } from './svg/dom';
import { clearWallpaper, loadWallpaper, onWallpaper, saveWallpaperFile, saveWallpaperUrl, wallpaperUrlError, type CustomWallpaper } from './wallpaper-store';
export type AppearanceSectionParts = { desc: Node; control?: Node; below?: Node[] };
export type ThemeFamilyGroup<T extends Pick<CompanionTheme, 'family'> = CompanionTheme> = { family: CompanionTheme['family']; label: string; note: string; themes: T[] };
export const THEME_FAMILY_META: readonly { family: CompanionTheme['family']; label: string; note: string }[] = [
  { family: 'classic', label: 'Classic', note: 'Original flat black and Factory orange' },
  { family: 'artwork', label: 'Artwork', note: '4K scenes with moving ambient light' },
];
export function groupThemesByFamily<T extends Pick<CompanionTheme, 'family'>>(themes: readonly T[] = COMPANION_THEMES as unknown as readonly T[]): ThemeFamilyGroup<T>[] {
  const groups: ThemeFamilyGroup<T>[] = [];
  for (const meta of THEME_FAMILY_META) {
    const items = themes.filter((t) => t.family === meta.family);
    if (items.length) groups.push({ ...meta, themes: items });
  }
  return groups;
}
export function galleryIndexRows(groupSizes: readonly number[], columns: number | readonly number[]): number[][] {
  const rows: number[][] = [];
  let cursor = 0;
  for (const [group, size] of groupSizes.entries()) {
    const cols = Math.max(1, Math.floor(typeof columns === 'number' ? columns : (columns[group] ?? 1)) || 1);
    for (let i = 0; i < size; i += cols) rows.push(Array.from({ length: Math.min(cols, size - i) }, (_, k) => cursor + i + k));
    cursor += size;
  }
  return rows;
}
export function galleryNextIndex(current: number, key: string, groupSizes: readonly number[], columns: number | readonly number[] = 1): number | null {
  const total = groupSizes.reduce((sum, n) => sum + n, 0);
  if (total <= 0 || current < 0 || current >= total) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  if (key === 'ArrowRight') return (current + 1) % total;
  if (key === 'ArrowLeft') return (current - 1 + total) % total;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  const rows = galleryIndexRows(groupSizes, columns);
  const r = rows.findIndex((row) => row.includes(current));
  if (r < 0) return null;
  const c = rows[r].indexOf(current);
  const targetRow = rows[(r + (key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
  return targetRow[Math.min(c, targetRow.length - 1)];
}
export function formatWallpaperBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}
export function describeCustomWallpaper(w: CustomWallpaper): { name: string; detail: string; full: string } {
  if (w.kind === 'file') {
    const name = w.name.trim() || 'Custom picture';
    return { name, detail: `${formatWallpaperBytes(w.blob.size)} · Original file, never re-encoded`, full: name };
  }
  if (/^data:image\//i.test(w.url)) return { name: 'Inline image', detail: 'Data URL · Original quality', full: 'Inline image data URL' };
  try {
    const u = new URL(w.url);
    const tail = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    const name = tail && /\.[a-z0-9]{2,5}$/i.test(tail) ? tail : u.host || w.url;
    return { name, detail: u.host ? `Linked from ${u.host}` : 'Linked image', full: w.url };
  } catch {
    return { name: w.url, detail: 'Linked image', full: w.url };
  }
}
export const themeDescription = (theme: CompanionTheme): string => (theme.id === OG_THEME_ID ? 'The original companion: flat black, hairlines and Factory orange.' : `${theme.name}: ${theme.blurb}`);
export function wallpaperDescription(theme: CompanionTheme, wallpaper: AppearancePrefs['wallpaper'], hasCustom: boolean): string {
  if (theme.id === OG_THEME_ID) return 'OG has no backdrop. Pick another theme to show a picture behind the glass.';
  if (wallpaper === 'none') return 'No picture: the theme’s gradient and motion show behind the glass.';
  if (wallpaper === 'custom') return hasCustom ? 'Your picture, kept exactly as you chose it. Bright areas get just enough shade to keep text readable.' : 'Drop a picture or paste a link. Until then the theme’s own backdrop shows.';
  return 'The theme’s full-resolution artwork.';
}
export function glassDescription(theme: CompanionTheme, glass: GlassLevel): string {
  if (theme.id === OG_THEME_ID) return 'OG’s panels are always opaque.';
  if (glass === 'crystal') return 'Ultra-clear glass with no blur. Shows the sharp backdrop right through the header, sidebar and panes.';
  if (glass === 'clear') return 'Light, airy glass with a soft hint of frost so the backdrop stays clearly visible.';
  if (glass === 'tinted') return 'Balanced translucent tint with gentle blur over the backdrop.';
  return glass === 'smoked' ? 'Deep, heavily diffused glass that turns bright backdrops into a quiet glow.' : glass === 'solid' ? 'Opaque panels, no blur.' : 'Blurred, tinted glass over the backdrop.';
}
export function motionDescription(theme: CompanionTheme, motion: AppearancePrefs['motion'], systemReducedMotion = false): string {
  if (theme.id === OG_THEME_ID) return 'OG has no backdrop to animate.';
  if (systemReducedMotion) return 'Held still because your system’s Reduce motion setting is on.';
  return motion === 'still' ? 'The backdrop holds one still frame.' : 'The backdrop moves at your display’s full frame rate.';
}
const WALLPAPER_LABELS: readonly (readonly [AppearancePrefs['wallpaper'], string])[] = [
  ['theme', 'Theme artwork'],
  ['custom', 'Your picture'],
  ['none', 'None'],
];
const DIM_LABELS: readonly (readonly [AppearancePrefs['dim'], string])[] = [
  ['none', 'None'],
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
];
const BLUR_LABELS: readonly (readonly [AppearancePrefs['blur'], string])[] = [
  ['none', 'None'],
  ['soft', 'Soft'],
  ['strong', 'Strong'],
];
export const GLASS_PRESETS: readonly { level: GlassLevel; label: string; hint: string }[] = [
  { level: 'crystal', label: 'Crystal', hint: 'No blur' },
  { level: 'clear', label: 'Clear', hint: 'Light frost' },
  { level: 'tinted', label: 'Tinted', hint: 'Balanced' },
  { level: 'frosted', label: 'Frosted', hint: 'Classic' },
  { level: 'smoked', label: 'Smoked', hint: 'Deep frost' },
  { level: 'solid', label: 'Solid', hint: 'Opaque' },
];
const MOTION_LABELS: readonly (readonly [AppearancePrefs['motion'], string])[] = [
  ['live', 'Live'],
  ['still', 'Still'],
];
let fieldSeq = 0;
function seg<K extends keyof AppearancePrefs>(key: K, label: string, options: readonly (readonly [AppearancePrefs[K], string])[]) {
  const row = h('div.seg', { role: 'radiogroup', 'aria-label': label });
  const buttons = options.map(([value, text]) =>
    h(
      'button.btn',
      {
        type: 'button',
        role: 'radio',
        'aria-checked': 'false',
        onclick: () => {
          if (appearancePrefs()[key] !== value) setAppearancePrefs({ [key]: value } as Partial<AppearancePrefs>);
        },
      },
      text,
    ),
  );
  row.append(...buttons);
  const paint = (prefs: AppearancePrefs) => {
    const at = prefs[key];
    options.forEach(([value], i) => {
      const on = at === value;
      void (buttons[i].classList.toggle('on', on), buttons[i].setAttribute('aria-checked', String(on)));
    });
  };
  return { row, paint };
}
function applyTileVars(el: HTMLElement, theme: CompanionTheme, glass: GlassLevel) {
  const level: GlassLevel = theme.id === OG_THEME_ID ? 'solid' : glass;
  for (const [k, v] of Object.entries(companionThemeVars(theme, level))) el.style.setProperty(k, v);
  void ((el.dataset.glass = level), el.style.setProperty('--th-tile-backdrop', theme.backdrop.gradient), el.style.setProperty('--th-tile-veil', theme.backdrop.veil ?? 'none'));
  el.style.setProperty('--th-tile-pos', theme.backdrop.position ?? '50% 50%');
}
function buildThemeTile(theme: CompanionTheme, onPick: () => void): HTMLButtonElement {
  const previewSrc = themePreview(theme);
  const og = theme.id === OG_THEME_ID;
  const art = previewSrc ? h('img.theme-preview-art', { src: previewSrc, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }) : null;
  const mock = h(
    'span.theme-mock',
    { 'aria-hidden': 'true', class: og ? 'flat' : '' },
    h('span.theme-mock-top', {}, h('span.theme-mock-brand'), h('span.theme-mock-title'), h('span.theme-mock-end', {}, h('span.theme-mock-pill'), h('span.theme-mock-pill'))),
    h(
      'span.theme-mock-body',
      {},
      h(
        'span.theme-mock-side',
        {},
        h('span.theme-mock-item.active', {}, h('span.theme-mock-dot.accent'), h('span.theme-mock-bar')),
        h('span.theme-mock-item', {}, h('span.theme-mock-dot.alt'), h('span.theme-mock-bar.short')),
        h('span.theme-mock-item', {}, h('span.theme-mock-dot'), h('span.theme-mock-bar.mid')),
      ),
      h(
        'span.theme-mock-pane',
        {},
        h('span.theme-mock-head', {}, h('span.theme-mock-chip', {}, h('span.theme-mock-chip-ink')), h('span.theme-mock-subpill')),
        h('span.theme-mock-lines', {}, h('span.theme-mock-line.long'), h('span.theme-mock-line.mid'), h('span.theme-mock-line-row', {}, h('span.theme-mock-line.short'), h('span.theme-mock-cursor'))),
      ),
    ),
  );
  const preview = h('span.theme-preview', { 'aria-hidden': 'true' }, h('span.theme-preview-bg'), art, h('span.theme-preview-veil'), mock);
  const isDefault = theme.id === DEFAULT_THEME_ID;
  const check = h('span.theme-check', { 'aria-hidden': 'true' }, checkGlyph());
  const badges = h('span.theme-badges', {}, isDefault ? h('span.theme-badge', {}, 'Default') : null, check);
  const meta = h('span.theme-meta', {}, h('span.theme-title-row', {}, h('span.theme-name', {}, theme.name), badges), h('span.theme-blurb', {}, theme.blurb));
  return h(
    'button.theme-tile',
    {
      type: 'button',
      role: 'radio',
      'aria-checked': 'false',
      'aria-label': isDefault ? `${theme.name} (Default): ${theme.blurb}` : `${theme.name}: ${theme.blurb}`,
      'data-theme-id': theme.id,
      title: `${theme.name}: ${theme.blurb}`,
      onclick: onPick,
    },
    preview,
    meta,
  );
}
function buildGlassCard(preset: (typeof GLASS_PRESETS)[number], onPick: () => void) {
  const art = h('img.theme-glass-art', { alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }) as HTMLImageElement;
  const pane = h('span.theme-glass-pane', {}, h('span.theme-glass-lines', {}, h('span.theme-glass-line'), h('span.theme-glass-line.short')));
  const swatch = h('span.theme-glass-swatch', { 'aria-hidden': 'true' }, h('span.theme-glass-bg'), art, h('span.theme-glass-veil'), pane);
  const meta = h('span.theme-glass-meta', {}, h('span.theme-glass-head', {}, h('span.theme-glass-name', {}, preset.label), h('span.theme-check', { 'aria-hidden': 'true' }, checkGlyph())), h('span.theme-glass-hint', {}, preset.hint));
  const button = h(
    'button.theme-glass-card',
    { type: 'button', role: 'radio', 'aria-checked': 'false', 'aria-label': `${preset.label}: ${preset.hint}`, 'data-glass-level': preset.level, onclick: onPick },
    swatch,
    meta,
  ) as HTMLButtonElement;
  return { button, swatch, art };
}
function measuredColumns(grid: HTMLElement | undefined): number {
  if (!grid || typeof getComputedStyle !== 'function') return 3;
  const cols = getComputedStyle(grid).gridTemplateColumns.trim();
  return !cols || cols === 'none' ? 1 : Math.max(1, cols.split(/\s+/).length);
}
function droppedUri(data: DataTransfer | null): string | undefined {
  const list = data?.getData('text/uri-list') ?? '';
  const first = list.split(/\r?\n/).find((line) => line && !line.startsWith('#'));
  return first?.trim() || undefined;
}
export function appearanceSettings(): { theme: AppearanceSectionParts; wallpaper: AppearanceSectionParts; glass: AppearanceSectionParts; motion: AppearanceSectionParts; restore: AppearanceSectionParts; dispose: () => void } {
  const groups = groupThemesByFamily(COMPANION_THEMES);
  const groupSizes = groups.map((g) => g.themes.length);
  const orderedThemes = groups.flatMap((g) => g.themes);
  const tiles: HTMLButtonElement[] = [];
  const grids: HTMLElement[] = [];
  let rovingIndex = Math.max(
    0,
    orderedThemes.findIndex((t) => t.id === appearancePrefs().theme),
  );
  const setRoving = (next: number) => void ((rovingIndex = next), tiles.forEach((tile, i) => void (tile.tabIndex = i === rovingIndex ? 0 : -1)));
  const selectTheme = (index: number) => {
    const picked = orderedThemes[index];
    if (!picked) return;
    setRoving(index);
    if (appearancePrefs().theme !== picked.id) setAppearancePrefs({ theme: picked.id });
  };
  const gallery = h(
    'div.theme-gallery',
    { role: 'radiogroup', 'aria-label': 'Theme' },
    ...groups.map((g) => {
      const single = g.themes.length === 1;
      const grid = h(
        'div.theme-grid',
        { class: single ? 'single' : '' },
        ...g.themes.map((theme) => {
          const index = tiles.length;
          const tile = buildThemeTile(theme, () => selectTheme(index));
          if (single) tile.classList.add('wide');
          return tiles.push(tile), tile;
        }),
      );
      return grids.push(grid), h('div.theme-family', { 'data-family': g.family }, h('div.theme-family-head', {}, h('span.eyebrow', {}, g.label), h('span.theme-family-note', {}, g.note)), grid);
    }),
  );
  gallery.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      const focused = tiles.indexOf(e.target as HTMLButtonElement);
      if (focused >= 0) void (e.preventDefault(), selectTheme(focused));
      return;
    }
    const active = tiles.indexOf(e.target as HTMLButtonElement);
    const from = active >= 0 ? active : rovingIndex;
    const next = galleryNextIndex(
      from,
      e.key,
      groupSizes,
      grids.map((grid) => measuredColumns(grid)),
    );
    if (next === null) return;
    void (e.preventDefault(), setRoving(next), tiles[next]?.focus());
  });
  const wallpaper = seg('wallpaper', 'Wallpaper', WALLPAPER_LABELS);
  const dim = seg('dim', 'Dim', DIM_LABELS);
  const blur = seg('blur', 'Blur', BLUR_LABELS);
  const motion = seg('motion', 'Motion', MOTION_LABELS);
  let glassRoving = Math.max(
    0,
    GLASS_PRESETS.findIndex((p) => p.level === appearancePrefs().glass),
  );
  const setGlassRoving = (next: number) => void ((glassRoving = next), glassCards.forEach((c, i) => void (c.button.tabIndex = i === glassRoving ? 0 : -1)));
  const selectGlass = (index: number) => {
    const picked = GLASS_PRESETS[index];
    if (!picked) return;
    setGlassRoving(index);
    if (appearancePrefs().glass !== picked.level) setAppearancePrefs({ glass: picked.level });
  };
  const glassCards = GLASS_PRESETS.map((preset, index) => buildGlassCard(preset, () => selectGlass(index)));
  const glassGrid = h('div.theme-glass-grid', { role: 'radiogroup', 'aria-label': 'Glass' }, ...glassCards.map((c) => c.button));
  glassGrid.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      const focused = glassCards.findIndex((c) => c.button === e.target);
      if (focused >= 0) void (e.preventDefault(), selectGlass(focused));
      return;
    }
    const active = glassCards.findIndex((c) => c.button === e.target);
    const from = active >= 0 ? active : glassRoving;
    const next = galleryNextIndex(from, e.key, [GLASS_PRESETS.length], measuredColumns(glassGrid));
    if (next === null) return;
    void (e.preventDefault(), selectGlass(next), glassCards[next]?.button.focus());
  });
  const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-hidden': 'true', tabindex: -1 }) as HTMLInputElement;
  const linkId = `appearance-wallpaper-url-${++fieldSeq}`;
  const linkInput = h('input.input', { id: linkId, type: 'url', placeholder: 'https://example.com/wallpaper.jpg', 'aria-label': 'Paste a link', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const useLinkBtn = h('button.btn', { type: 'button' }, 'Use') as HTMLButtonElement;
  const wallError = h('p.field-error.hidden', { role: 'alert' });
  const wallSlot = h('div.wallpaper-slot');
  let storedWallpaper: CustomWallpaper | null = null;
  let fallbackBlobUrl: string | null = null;
  let wallTicket = 0;
  let wallLoadTicket = 0;
  let wallBusy = false;
  let errorText = '';
  let disposed = false;
  const revokeFallbackUrl = () => {
    if (fallbackBlobUrl) void (URL.revokeObjectURL(fallbackBlobUrl), (fallbackBlobUrl = null));
  };
  const setError = (msg: string, fromLink = false) => {
    void ((errorText = msg), (wallError.textContent = msg), wallError.classList.toggle('hidden', !msg));
    if (msg && fromLink) linkInput.setAttribute('aria-invalid', 'true');
    else linkInput.removeAttribute('aria-invalid');
  };
  const previewUrl = (): string | null => {
    const live = customWallpaperSrc();
    if (live) return live;
    if (!storedWallpaper) return null;
    if (storedWallpaper.kind === 'url') return storedWallpaper.url;
    if (!fallbackBlobUrl) fallbackBlobUrl = URL.createObjectURL(storedWallpaper.blob);
    return fallbackBlobUrl;
  };
  const paintBusy = () => void ((useLinkBtn.disabled = wallBusy), (useLinkBtn.textContent = wallBusy ? 'Loading…' : 'Use'), (linkInput.disabled = wallBusy));
  const useFile = async (file: File) => {
    const my = ++wallTicket;
    void (setError(''), (wallBusy = true), paintBusy());
    try {
      await saveWallpaperFile(file);
      if (disposed || my !== wallTicket) return;
      linkInput.value = '';
      if (appearancePrefs().wallpaper !== 'custom') setAppearancePrefs({ wallpaper: 'custom' });
    } catch (err) {
      if (disposed || my !== wallTicket) return;
      setError(err instanceof Error ? err.message : 'Could not load that picture.');
    } finally {
      if (!disposed && my === wallTicket) void ((wallBusy = false), paintBusy());
    }
  };
  const useUrl = async (raw = linkInput.value) => {
    const check = wallpaperUrlError(raw);
    if (check) {
      void (setError(check, true), linkInput.focus());
      return;
    }
    const my = ++wallTicket;
    void (setError(''), (wallBusy = true), paintBusy());
    try {
      await saveWallpaperUrl(raw);
      if (disposed || my !== wallTicket) return;
      if (appearancePrefs().wallpaper !== 'custom') setAppearancePrefs({ wallpaper: 'custom' });
    } catch (err) {
      if (disposed || my !== wallTicket) return;
      setError(err instanceof Error ? err.message : 'That link didn’t load as a picture.', true);
    } finally {
      if (!disposed && my === wallTicket) void ((wallBusy = false), paintBusy());
    }
  };
  const removeCustom = async () => {
    const my = ++wallTicket;
    void (setError(''), (wallBusy = false), paintBusy());
    try {
      await clearWallpaper();
      if (disposed || my !== wallTicket) return;
      linkInput.value = '';
    } catch (err) {
      if (disposed || my !== wallTicket) return;
      setError(err instanceof Error ? err.message : 'Could not remove the picture.');
    }
  };
  void (fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void useFile(file);
  }),
  useLinkBtn.addEventListener('click', () => void useUrl()));
  void (linkInput.addEventListener('input', () => {
    if (errorText) setError('');
  }),
  linkInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) void (e.preventDefault(), void useUrl());
  }));
  const wireDropZone = (zone: HTMLElement) => {
    const accepts = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].some((t) => t === 'Files' || t === 'text/uri-list');
    zone.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      zone.classList.add('dropping');
    });
    zone.addEventListener('dragleave', (e) => {
      if (!e.relatedTarget || !zone.contains(e.relatedTarget as Node)) zone.classList.remove('dropping');
    });
    zone.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      void (e.preventDefault(), zone.classList.remove('dropping'));
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void useFile(file);
        return;
      }
      const uri = droppedUri(e.dataTransfer);
      if (uri) void ((linkInput.value = uri), void useUrl(uri));
    });
  };
  const paintWallSlot = () => {
    if (!storedWallpaper) {
      const chooseBtn = h('button.btn.sm.primary', { type: 'button', onclick: () => fileInput.click() }, 'Choose picture…');
      const drop = h(
        'div.wallpaper-drop',
        {
          role: 'group',
          'aria-label': 'Drop a picture here, or choose from your computer',
          onclick: (e: Event) => {
            if ((e.target as HTMLElement | null)?.closest('button')) return;
            fileInput.click();
          },
        },
        h('span.wallpaper-drop-icon', { 'aria-hidden': 'true' }, pictureGlyph()),
        h('b.wallpaper-drop-title', {}, 'Drop a picture here, or click to choose'),
        h('small.wallpaper-drop-hint', {}, 'PNG, JPEG, WebP, AVIF, GIF or SVG, kept byte for byte at full quality.'),
        chooseBtn,
      );
      void (wireDropZone(drop), wallSlot.replaceChildren(drop));
      return;
    }
    const info = describeCustomWallpaper(storedWallpaper);
    const src = previewUrl();
    const thumb = src ? h('img.wallpaper-thumb', { src, alt: '', decoding: 'async', draggable: 'false' }) : h('span.wallpaper-thumb-empty', { 'aria-hidden': 'true' }, pictureGlyph());
    const current = h(
      'div.wallpaper-current',
      {},
      thumb,
      h('div.wallpaper-info', {}, h('b.wallpaper-name', { title: info.full }, info.name), h('small.wallpaper-sub', {}, `${info.detail} · Drop a picture here to replace`)),
      h('div.wallpaper-actions', {}, h('button.btn.sm', { type: 'button', onclick: () => fileInput.click() }, 'Replace…'), h('button.btn.sm.danger', { type: 'button', onclick: () => void removeCustom() }, 'Remove')),
    );
    void (wireDropZone(current), wallSlot.replaceChildren(current));
  };
  const linkField = h('div.field.wallpaper-link', {}, h('label', { for: linkId }, 'Paste a link'), h('div.input-group', {}, linkInput, useLinkBtn), wallError);
  const customPanel = h('div.wallpaper-panel', {}, fileInput, wallSlot, linkField);
  const tuning = h(
    'div.wallpaper-tuning',
    {},
    h('div.wallpaper-subrow', {}, h('div.wallpaper-sublabel', {}, h('b', {}, 'Dim'), h('small', {}, 'Darkens the picture behind the glass.')), dim.row),
    h('div.wallpaper-subrow', {}, h('div.wallpaper-sublabel', {}, h('b', {}, 'Blur'), h('small', {}, 'Softens the picture behind the glass.')), blur.row),
  );
  const themeDesc = h('small');
  const wallDesc = h('small');
  const glassDesc = h('small');
  const motionDesc = h('small');
  const restore = h('button.btn', { type: 'button', onclick: () => void (setError(''), resetAppearancePrefs()) }, 'Restore defaults') as HTMLButtonElement;
  const reduceMotion = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
  const paint = () => {
    const prefs = appearancePrefs();
    const activeTheme = companionTheme(prefs.theme);
    const og = activeTheme.id === OG_THEME_ID;
    const focusInsideGallery = typeof document !== 'undefined' && gallery.contains(document.activeElement);
    const focusInsideGlass = typeof document !== 'undefined' && glassGrid.contains(document.activeElement);
    orderedThemes.forEach((t, i) => {
      const tile = tiles[i];
      const on = t.id === prefs.theme;
      void (applyTileVars(tile, t, prefs.glass), tile.classList.toggle('on', on), tile.setAttribute('aria-checked', String(on)));
      if (on && !focusInsideGallery) rovingIndex = i;
    });
    setRoving(rovingIndex);
    const swatchPic = og ? null : prefs.wallpaper === 'custom' && customWallpaperSrc() ? customWallpaperSrc() : backdropPicture(prefs, activeTheme, null) ? (themePreview(activeTheme) ?? activeTheme.backdrop.image ?? null) : null;
    glassCards.forEach((card, i) => {
      const preset = GLASS_PRESETS[i];
      const on = preset.level === prefs.glass;
      void (applyTileVars(card.button, activeTheme, preset.level), card.button.classList.toggle('on', on), card.button.setAttribute('aria-checked', String(on)), card.swatch.classList.toggle('flat', og));
      if (swatchPic) {
        card.art.hidden = false;
        if (card.art.getAttribute('src') !== swatchPic) card.art.src = swatchPic;
      } else void ((card.art.hidden = true), card.art.removeAttribute('src'));
      if (on && !focusInsideGlass) glassRoving = i;
    });
    setGlassRoving(glassRoving);
    for (const s of [wallpaper, dim, blur, motion]) s.paint(prefs);
    customPanel.classList.toggle('hidden', prefs.wallpaper !== 'custom');
    const showTuning = prefs.wallpaper === 'custom' ? Boolean(storedWallpaper) : prefs.wallpaper === 'theme' && !og && Boolean(activeTheme.backdrop.image);
    void (tuning.classList.toggle('hidden', !showTuning), (themeDesc.textContent = themeDescription(activeTheme)), (wallDesc.textContent = wallpaperDescription(activeTheme, prefs.wallpaper, Boolean(storedWallpaper))));
    void ((glassDesc.textContent = glassDescription(activeTheme, prefs.glass)), (motionDesc.textContent = motionDescription(activeTheme, prefs.motion, Boolean(reduceMotion?.matches))));
    restore.disabled = isDefaultAppearancePrefs(prefs);
  };
  const refreshStoredWallpaper = async () => {
    const my = ++wallLoadTicket;
    const loaded = await loadWallpaper();
    if (disposed || my !== wallLoadTicket) return;
    void (revokeFallbackUrl(), (storedWallpaper = loaded));
    if (loaded?.kind === 'url' && !linkInput.value) linkInput.value = loaded.url;
    void (paintWallSlot(), paint());
  };
  void (paintWallSlot(), paint(), void refreshStoredWallpaper());
  const onMotionMedia = () => paint();
  reduceMotion?.addEventListener('change', onMotionMedia);
  const offs = [
    onAppearancePrefs(() => {
      if (errorText && appearancePrefs().wallpaper !== 'custom') setError('');
      paint();
    }),
    onWallpaper(() => void refreshStoredWallpaper()),
    onCustomWallpaperSrc(() => {
      if (storedWallpaper) paintWallSlot();
      paint();
    }),
  ];
  return {
    theme: { desc: themeDesc, below: [gallery] },
    wallpaper: { desc: wallDesc, control: wallpaper.row, below: [customPanel, tuning] },
    glass: { desc: glassDesc, below: [glassGrid] },
    motion: { desc: motionDesc, control: motion.row },
    restore: { desc: h('small', {}, 'Put every Appearance setting back to how it came.'), control: restore },
    dispose: () => {
      void ((disposed = true), wallTicket++, revokeFallbackUrl(), reduceMotion?.removeEventListener('change', onMotionMedia));
      for (const off of offs) off();
    },
  };
}
