import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadFonts, MONO, SANS } from '../fonts';
import { ANISOTROPY, fitScale } from './texture-quality';
import { SCREEN_BLACK } from './screen';
export const INK = '#0a0a0a';
export const LIGHT = '#eeeeee';
export const MUTED = '#8c8c8c';
export const HAIR = '#2e2e2e';
export const ORANGE = '#ee6018';
export const ORANGE_BRIGHT = '#ef6f2e';
export const GREEN = '#3ccf91';
export const mono = (px: number, weight = 500) => `${weight} ${px}px ${MONO}`;
export const sans = (px: number, weight = 600) => `${weight} ${px}px ${SANS}`;
const repaints: (() => void)[] = [];
let fontsHooked = false;
function onFonts(repaint: () => void) {
  repaints.push(repaint);
  if (fontsHooked) return;
  fontsHooked = true;
  if (typeof document === 'undefined' || typeof document.fonts?.load !== 'function') return;
  void loadFonts().then(() => {
    for (const r of repaints) r();
  });
}
export function tracked(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, track: number, align: 'left' | 'center' | 'right' = 'left'): number {
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width);
  const width = widths.reduce((a, b) => a + b, 0) + track * Math.max(0, chars.length - 1);
  let at = align === 'left' ? x : align === 'center' ? x - width / 2 : x - width;
  const was = ctx.textAlign;
  return (ctx.textAlign = 'left'), chars.forEach((c, i) => void (ctx.fillText(c, at, y), (at += widths[i] + track))), (ctx.textAlign = was), width;
}
function trackedWidth(ctx: CanvasRenderingContext2D, text: string, track: number): number {
  const chars = [...text];
  return chars.reduce((w, c) => w + ctx.measureText(c).width, 0) + track * Math.max(0, chars.length - 1);
}
export const plateFace = (ctx: CanvasRenderingContext2D, w: number, h: number, inset = 5, line = 1.5) =>
  void void ((ctx.fillStyle = INK), ctx.fillRect(-4, -4, w + 8, h + 8), (ctx.strokeStyle = HAIR), (ctx.lineWidth = line), ctx.strokeRect(inset, inset, w - 2 * inset, h - 2 * inset));
export function eyebrow(ctx: CanvasRenderingContext2D, index: string, label: string, x: number, y: number, px: number, color = MUTED, weight = 500): number {
  void ((ctx.font = mono(px, weight)), (ctx.textBaseline = 'middle'));
  const track = px * 0.12;
  let w = 0;
  if (index) void ((ctx.fillStyle = ORANGE_BRIGHT), (w = tracked(ctx, index, x, y, track) + px * 0.9));
  return (ctx.fillStyle = color), w + tracked(ctx, label, x + w, y, track);
}
export function paintedTexture(w: number, h: number, scale: number, paint: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const k = fitScale(w, h, scale);
  void ((canvas.width = Math.round(w * k)), (canvas.height = Math.round(h * k)));
  const ctx = canvas.getContext('2d')!;
  const tex = new THREE.CanvasTexture(canvas);
  void ((tex.colorSpace = THREE.SRGBColorSpace), (tex.anisotropy = ANISOTROPY));
  const draw = () => void (ctx.setTransform(k, 0, 0, k, 0, 0), ctx.clearRect(0, 0, w, h), paint(ctx), (tex.needsUpdate = true));
  return draw(), onFonts(draw), tex;
}
export type AtlasRegion = { width: number; height: number; x: number; y: number; w: number; h: number; paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void };
export class SignAtlas {
  private regions: AtlasRegion[] = [];
  private W = 0;
  private H = 0;
  texture: THREE.CanvasTexture | null = null;
  constructor(
    private readonly pxPerM: number,
    private readonly scale: number,
    private readonly maxWidth = 1024,
  ) {}
  add(width: number, height: number, paint: AtlasRegion['paint']): AtlasRegion {
    const r: AtlasRegion = { width, height, x: 0, y: 0, w: Math.round(width * this.pxPerM), h: Math.round(height * this.pxPerM), paint };
    return this.regions.push(r), r;
  }
  finish(): THREE.CanvasTexture {
    const gutter = 6;
    const sorted = [...this.regions].sort((a, b) => b.h - a.h);
    let x = gutter;
    let y = gutter;
    let shelf = 0;
    let W = 0;
    for (const r of sorted) {
      if (x + r.w + gutter > this.maxWidth && x > gutter) void ((x = gutter), (y += shelf + gutter), (shelf = 0));
      void ((r.x = x), (r.y = y), (x += r.w + gutter), (W = Math.max(W, x)), (shelf = Math.max(shelf, r.h)));
    }
    void ((this.W = W), (this.H = y + shelf + gutter));
    this.texture = paintedTexture(this.W, this.H, this.scale, (ctx) => {
      for (const r of this.regions) void (ctx.save(), ctx.translate(r.x, r.y), ctx.beginPath(), ctx.rect(-3, -3, r.w + 6, r.h + 6), ctx.clip(), r.paint(ctx, r.w, r.h), ctx.restore());
    });
    return this.texture;
  }
  plane(r: AtlasRegion): THREE.PlaneGeometry {
    const geo = new THREE.PlaneGeometry(r.width, r.height);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      uv.setXY(i, (r.x + u * r.w) / this.W, 1 - (r.y + (1 - v) * r.h) / this.H);
    }
    return geo;
  }
}
export function mergeFaces(parts: { geo: THREE.BufferGeometry; at: THREE.Matrix4 }[]): THREE.BufferGeometry {
  const geos = parts.map(({ geo, at }) => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    return g.applyMatrix4(at), geo.dispose(), g;
  });
  const merged = mergeGeometries(geos)!;
  for (const g of geos) g.dispose();
  return merged;
}
export const LED_ROWS = 16;
const MAX_TICKER_PX = 4096;
export function tickerTexture(segments: { text: string; color: string }[]): { tex: THREE.CanvasTexture; columns: number } {
  const lo = document.createElement('canvas');
  const lctx = lo.getContext('2d')!;
  const px = 13;
  lctx.font = mono(px, 600);
  const columns = Math.max(64, Math.ceil(segments.reduce((w, s) => w + trackedWidth(lctx, s.text, 1), 0)));
  void ((lo.width = columns), (lo.height = LED_ROWS));
  const ledPx = Math.max(2, Math.min(4, Math.floor(MAX_TICKER_PX / columns)));
  const hi = document.createElement('canvas');
  void ((hi.width = columns * ledPx), (hi.height = LED_ROWS * ledPx));
  const hctx = hi.getContext('2d')!;
  const tex = new THREE.CanvasTexture(hi);
  void ((tex.colorSpace = THREE.SRGBColorSpace), (tex.anisotropy = ANISOTROPY), (tex.wrapS = THREE.RepeatWrapping));
  const dots = (on: string | null, bg: string) => {
    const c = document.createElement('canvas');
    void ((c.width = ledPx), (c.height = ledPx));
    const g = c.getContext('2d')!;
    void ((g.fillStyle = bg), g.fillRect(0, 0, ledPx, ledPx));
    if (on) void ((g.fillStyle = on), g.beginPath(), g.arc(ledPx / 2, ledPx / 2, ledPx * 0.36, 0, Math.PI * 2), g.fill());
    return c;
  };
  const lit = dots('#000', 'rgba(0,0,0,0)');
  const unlit = dots(null, SCREEN_BLACK);
  const draw = () => {
    void (lctx.setTransform(1, 0, 0, 1, 0, 0), lctx.clearRect(0, 0, columns, LED_ROWS), (lctx.font = mono(px, 600)), (lctx.textBaseline = 'alphabetic'));
    const now = segments.map((s) => trackedWidth(lctx, s.text, 1));
    const total = now.reduce((a, b) => a + b, 0);
    if (total > 0) lctx.setTransform(columns / total, 0, 0, 1, 0, 0);
    let x = 0;
    segments.forEach((s, i) => void ((lctx.fillStyle = s.color), tracked(lctx, s.text, x, 12.5, 1), (x += now[i])));
    try {
      const img = lctx.getImageData(0, 0, columns, LED_ROWS);
      const d = img.data;
      for (let i = 3; i < d.length; i += 4) d[i] = d[i] > 110 ? 255 : 0;
      lctx.putImageData(img, 0, 0);
    } catch {
      // A canvas that can't be read back keeps its soft edges.
    }
    void (hctx.setTransform(1, 0, 0, 1, 0, 0), (hctx.globalCompositeOperation = 'source-over'), hctx.clearRect(0, 0, hi.width, hi.height), (hctx.imageSmoothingEnabled = false), hctx.drawImage(lo, 0, 0, hi.width, hi.height));
    hctx.globalCompositeOperation = 'destination-in';
    const litPattern = hctx.createPattern(lit, 'repeat');
    if (litPattern) void ((hctx.fillStyle = litPattern), hctx.fillRect(0, 0, hi.width, hi.height));
    hctx.globalCompositeOperation = 'destination-over';
    const unlitPattern = hctx.createPattern(unlit, 'repeat');
    void ((hctx.fillStyle = unlitPattern ?? SCREEN_BLACK), hctx.fillRect(0, 0, hi.width, hi.height), (hctx.globalCompositeOperation = 'source-over'), (tex.needsUpdate = true));
  };
  return draw(), onFonts(draw), { tex, columns };
}
