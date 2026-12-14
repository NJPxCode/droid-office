import {
  COMPANION_THEME_IDS,
  DEFAULT_THEME_ID,
  GLASS_LEVELS,
  GLASS_SPECS,
  OG_THEME_ID,
  brightGray,
  companionTerminalColors,
  companionTheme,
  companionThemeVars,
  type CompanionTheme,
  type CompanionThemeId,
  type GlassLevel,
  immersiveEntries,
  pictureShade,
} from '../../shared/companion-themes';
import { setTermThemeColors } from '../term-theme';
import { savedPrefs, type PrefOptions } from './saved-prefs';
import { renderSideCardFx } from './svg/side-cards';
import { createThemeStage, stageCssBlend, type ThemeStage } from './theme-stage';
import { loadWallpaper, onWallpaper, useSharedWallpaper } from './wallpaper-store';
export const APPEARANCE_MOTION = ['live', 'still'] as const;
export const WALLPAPER_SOURCES = ['theme', 'custom', 'none'] as const;
export const WALLPAPER_DIMS = ['none', 'low', 'medium', 'high'] as const;
export const WALLPAPER_BLURS = ['none', 'soft', 'strong'] as const;
export type AppearancePrefs = {
  theme: CompanionThemeId;
  motion: (typeof APPEARANCE_MOTION)[number];
  glass: GlassLevel;
  wallpaper: (typeof WALLPAPER_SOURCES)[number];
  dim: (typeof WALLPAPER_DIMS)[number];
  blur: (typeof WALLPAPER_BLURS)[number];
};
export const APPEARANCE_DEFAULTS: Readonly<AppearancePrefs> = Object.freeze({ theme: DEFAULT_THEME_ID, motion: 'live', glass: 'frosted', wallpaper: 'theme', dim: 'none', blur: 'none' });
const OPTIONS: PrefOptions<AppearancePrefs> = { theme: COMPANION_THEME_IDS, motion: APPEARANCE_MOTION, glass: GLASS_LEVELS, wallpaper: WALLPAPER_SOURCES, dim: WALLPAPER_DIMS, blur: WALLPAPER_BLURS };
const prefs = savedPrefs('droid-office.companion-appearance', APPEARANCE_DEFAULTS, OPTIONS);
const sharedPrefs = savedPrefs('droid-office.shared-appearance', { ...APPEARANCE_DEFAULTS, theme: OG_THEME_ID }, OPTIONS);
let activePrefs = prefs;
export const normalizeAppearancePrefs = prefs.normalize;
export const isDefaultAppearancePrefs = (value: AppearancePrefs) => activePrefs.isDefault(value);
export const appearancePrefs = () => activePrefs.get();
export const setAppearancePrefs = (patch: Partial<AppearancePrefs>) => activePrefs.set(patch);
export const resetAppearancePrefs = () => activePrefs.reset();
export const onAppearancePrefs = (fn: (value: AppearancePrefs) => void) => activePrefs.on(fn);
export const DIM_ALPHA: Record<AppearancePrefs['dim'], number> = { none: 0, low: 0.2, medium: 0.4, high: 0.6 };
export const BLUR_PX: Record<AppearancePrefs['blur'], number> = { none: 0, soft: 12, strong: 32 };
const OG_THEME_COLOR = '#020202';
export function staticBackdropFilter(prefs: Pick<AppearancePrefs, 'glass' | 'blur'>, covered: boolean): { filter: string; blurred: boolean } {
  const wallBlur = BLUR_PX[prefs.blur];
  const glass = GLASS_SPECS[prefs.glass];
  const glassBlur = covered ? glass.blur : 0;
  const totalBlur = wallBlur && glassBlur ? Math.round(Math.hypot(wallBlur, glassBlur) * 10) / 10 : wallBlur + glassBlur;
  const saturate = covered || prefs.glass === 'crystal' ? glass.paneSaturate : 1;
  const parts: string[] = [];
  if (totalBlur > 0) parts.push(`blur(${totalBlur}px)`);
  if (saturate !== 1) parts.push(`saturate(${saturate})`);
  return { filter: parts.join(' '), blurred: totalBlur > 0 };
}
export const backdropPicture = (p: Pick<AppearancePrefs, 'wallpaper'>, theme: Pick<CompanionTheme, 'backdrop'>, custom: string | null): string | null =>
  p.wallpaper === 'none' ? null : p.wallpaper === 'custom' && custom ? custom : (theme.backdrop.image ?? null);
type Backdrop = { root: HTMLElement; base: HTMLElement; bleed: HTMLElement; art: HTMLImageElement; canvas: HTMLCanvasElement; dim: HTMLElement; veil: HTMLElement; stage: ThemeStage | null };
let started = false;
let backdrop: Backdrop | undefined;
let backdropCovered = false;
let sideCardHost: HTMLElement | null = null;
let applied: string[] = [];
let wallSrc: string | null = null;
let reduceMotion: MediaQueryList | undefined;
const pictureGrays = new Map<string, number>();
const unread = new Map<string, number>();
const wallListeners = new Set<(src: string | null) => void>();
export const customWallpaperSrc = (): string | null => wallSrc;
export const onCustomWallpaperSrc = (fn: (src: string | null) => void): (() => void) => (wallListeners.add(fn), () => void wallListeners.delete(fn));
const animating = (p: AppearancePrefs) => p.motion === 'live' && !reduceMotion?.matches;
function makeBackdrop(): Backdrop {
  const layer = (name: string) => {
    const el = document.createElement('div');
    return (el.className = `theme-backdrop-${name}`), el;
  };
  const root = document.createElement('div');
  void ((root.className = 'theme-backdrop'), root.setAttribute('aria-hidden', 'true'));
  const base = layer('base');
  const bleed = layer('bleed');
  const art = document.createElement('img');
  void ((art.className = 'theme-backdrop-art'), (art.alt = ''), (art.decoding = 'async'), (art.draggable = false));
  art.addEventListener('load', () => {
    void (art.classList.add('ready'), readAcrossSites(art.getAttribute('src')));
    if (art.getAttribute('src') === companionTheme(appearancePrefs().theme).backdrop.image) paint(appearancePrefs());
  });
  const canvas = document.createElement('canvas');
  canvas.className = 'theme-backdrop-stage';
  const dim = layer('dim');
  const veil = layer('veil');
  return root.append(base, bleed, art, canvas, dim, veil), document.body.prepend(root), { root, base, bleed, art, canvas, dim, veil, stage: createThemeStage(canvas) };
}
function showPicture(b: Backdrop, src: string | null, position: string) {
  b.art.style.objectPosition = position;
  if (!src) {
    void ((b.art.hidden = true), b.art.removeAttribute('src'), b.art.classList.remove('ready'));
    return;
  }
  b.art.hidden = false;
  if (b.art.getAttribute('src') === src) return;
  void (b.art.classList.remove('ready'), (b.art.src = src));
  if (b.art.complete && b.art.naturalWidth) b.art.classList.add('ready');
}
const cssUrl = (src: string) => `url("${src.replace(/[\\"]/g, '\\$&')}")`;
function paintTreatments(theme: CompanionTheme) {
  const treatments = immersiveEntries(theme).map(([key]) => key);
  if (treatments.length) document.body.dataset.immersive = treatments.join(' ');
  else delete document.body.dataset.immersive;
}
function paint(p: AppearancePrefs) {
  const body = document.body;
  const theme = companionTheme(p.theme);
  const og = theme.id === OG_THEME_ID;
  const liveMotion = animating(p);
  body.dataset.theme = theme.id;
  if (og) void (delete body.dataset.glass, delete body.dataset.motion, delete body.dataset.backdrop);
  else void ((body.dataset.glass = p.glass), (body.dataset.motion = liveMotion ? 'live' : 'still'), (body.dataset.backdrop = backdropCovered ? 'covered' : 'exposed'));
  const picture = og ? null : backdropPicture(p, theme, wallSrc);
  void (body.classList.toggle('themed', !og), body.classList.toggle('companion-artwork', !og && Boolean(picture)), paintTreatments(theme));
  if (sideCardHost) renderSideCardFx(sideCardHost, theme);
  for (const key of applied) body.style.removeProperty(key);
  applied = [];
  if (!og) for (const [key, value] of Object.entries(companionThemeVars(theme, p.glass))) void (body.style.setProperty(key, value), applied.push(key));
  void (document.querySelector('meta[name="theme-color"]')?.setAttribute('content', og ? OG_THEME_COLOR : theme.bg), setTermThemeColors(og ? null : companionTerminalColors(theme)));
  if (og) {
    if (backdrop) void ((backdrop.root.hidden = true), backdrop.stage?.show(null, false));
    return;
  }
  const b = (backdrop ??= makeBackdrop());
  void ((b.root.hidden = false), (b.base.style.background = theme.backdrop.gradient));
  const position = theme.backdrop.position ?? '50% 50%';
  showPicture(b, picture, position);
  const { filter, blurred } = staticBackdropFilter(p, backdropCovered);
  void ((b.art.style.filter = filter), (b.base.style.filter = picture ? '' : filter), (b.bleed.style.background = picture ? `${cssUrl(picture)} ${position} / cover no-repeat` : theme.backdrop.gradient));
  void ((b.bleed.style.filter = filter), (b.bleed.hidden = !blurred));
  const dim = Math.max(DIM_ALPHA[p.dim], picture ? pictureShade(theme, p.glass, pictureGrays.get(picture) ?? 255) : 0);
  void ((b.dim.style.background = dim ? `rgba(0, 0, 0, ${dim})` : 'transparent'), (b.veil.style.background = theme.backdrop.veil ?? 'none'));
  const occludedBySolid = p.glass === 'solid' && backdropCovered;
  const spec = b.stage && !occludedBySolid ? (theme.backdrop.stage ?? null) : null;
  b.canvas.hidden = !spec;
  if (spec) void ((b.canvas.style.opacity = String(spec.opacity)), (b.canvas.style.mixBlendMode = stageCssBlend(spec.blend)));
  b.stage?.show(spec, liveMotion, picture === theme.backdrop.image && b.art.complete && b.art.naturalWidth ? b.art : undefined);
}
const crossSite = (src: string) => /^https?:/i.test(src) && new URL(src, location.href).origin !== location.origin;
function grayOf(img: HTMLImageElement | null, quantile: number): number {
  if (!img) return 255;
  const w = 96;
  const h = Math.max(1, Math.round((w * img.naturalHeight) / Math.max(1, img.naturalWidth)));
  const canvas = document.createElement('canvas');
  void ((canvas.width = w), (canvas.height = h));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 255;
  ctx.drawImage(img, 0, 0, w, h);
  try {
    return brightGray(ctx.getImageData(0, 0, w, h).data, quantile);
  } catch {
    return 255;
  }
}
async function load(src: string, cors: boolean): Promise<HTMLImageElement | null> {
  const img = new Image();
  img.decoding = 'async';
  if (cors) img.crossOrigin = 'anonymous';
  return (
    (img.src = src),
    img.decode().then(
      () => img,
      () => null,
    )
  );
}
async function prepare(src: string | null): Promise<void> {
  if (!src) return;
  const art = backdrop?.art;
  if (pictureGrays.has(src) && art?.getAttribute('src') === src && art.complete && art.naturalWidth) return;
  const quantile = src === wallSrc ? 1 : 0.9;
  const shown = await load(src, false);
  if (pictureGrays.has(src)) return;
  if (!crossSite(src)) {
    pictureGrays.set(src, grayOf(shown, quantile));
    return;
  }
  void (pictureGrays.set(src, 255), unread.set(src, quantile));
}
function readAcrossSites(src: string | null) {
  if (!src) return;
  const quantile = unread.get(src);
  if (quantile === undefined) return;
  unread.delete(src);
  void load(src, true).then((img) => {
    const gray = grayOf(img, quantile);
    if (gray === 255 || pictureGrays.get(src) !== 255) return;
    pictureGrays.set(src, gray);
    const p = appearancePrefs();
    if (backdropPicture(p, companionTheme(p.theme), wallSrc) === src) paint(p);
  });
}
let lastTheme: string | undefined;
let pending = 0;
async function switchTo(p: AppearancePrefs) {
  const ticket = ++pending;
  const changedTheme = lastTheme !== undefined && lastTheme !== p.theme;
  lastTheme = p.theme;
  const theme = companionTheme(p.theme);
  if (theme.id !== OG_THEME_ID) await prepare(backdropPicture(p, theme, wallSrc));
  if (ticket !== pending) return;
  const transition = (document as Document & { startViewTransition?: (fn: () => void) => unknown }).startViewTransition;
  if (changedTheme && transition && !reduceMotion?.matches) transition.call(document, () => ticket === pending && paint(p));
  else paint(p);
}
let wallpaperReloads = 0;
async function reloadWallpaper() {
  const mine = ++wallpaperReloads;
  const w = await loadWallpaper();
  if (mine !== wallpaperReloads) return;
  const next = !w ? null : w.kind === 'file' ? URL.createObjectURL(w.blob) : w.url;
  const old = wallSrc;
  void ((wallSrc = next), await switchTo(appearancePrefs()));
  if (mine !== wallpaperReloads) {
    if (next && next !== wallSrc && next.startsWith('blob:')) URL.revokeObjectURL(next);
    return;
  }
  if (old && old !== wallSrc) {
    void (pictureGrays.delete(old), unread.delete(old));
    if (old.startsWith('blob:')) URL.revokeObjectURL(old);
  }
  for (const fn of wallListeners) fn(wallSrc);
}
export function setBackdropCovered(covered: boolean): void {
  if (backdropCovered === covered) return;
  backdropCovered = covered;
  if (started) paint(appearancePrefs());
}
export const mountCompanionSideCard = (host: HTMLElement): (() => void) => (
  (sideCardHost = host),
  renderSideCardFx(host, companionTheme(appearancePrefs().theme)),
  () => {
    if (sideCardHost === host) sideCardHost = null;
    host.querySelector(':scope > .dash-side-fx')?.remove();
  }
);
export function startCompanionTheme(shared = false): void {
  if (started) return;
  started = true;
  if (shared) void ((activePrefs = sharedPrefs), useSharedWallpaper());
  reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const now = appearancePrefs();
  void ((lastTheme = now.theme), paint(now), void reloadWallpaper(), onAppearancePrefs((p) => void switchTo(p)), onWallpaper(() => void reloadWallpaper()));
  reduceMotion?.addEventListener('change', () => paint(appearancePrefs()));
}
