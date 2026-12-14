import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { DECORATIONS, FLAG_BOLD, FLAG_DIM, FLAG_INVERSE, FLAG_INVISIBLE, FLAG_ITALIC, FLAG_OVERLINE, FLAG_STRIKE, FLAG_UNDERLINE, paintsBlankCell, RGB_FLAG, type Run, type ScreenPlacement } from '../../shared/protocol';
import { mesh, roundedBox, toon } from './toon';
import { propReady, useProp } from './props';
import { fontRevision, TERM_FONT } from '../fonts';
import { glyphFlat } from './glyph3d';
import { SCREEN_BLACK, screenMaterial } from './screen';
import { TERM_THEME } from '../term-theme';
export { TERM_THEME };
const BASE16 = [
  TERM_THEME.black,
  TERM_THEME.red,
  TERM_THEME.green,
  TERM_THEME.yellow,
  TERM_THEME.blue,
  TERM_THEME.magenta,
  TERM_THEME.cyan,
  TERM_THEME.white,
  TERM_THEME.brightBlack,
  TERM_THEME.brightRed,
  TERM_THEME.brightGreen,
  TERM_THEME.brightYellow,
  TERM_THEME.brightBlue,
  TERM_THEME.brightMagenta,
  TERM_THEME.brightCyan,
  TERM_THEME.brightWhite,
];
const PALETTE: string[] = (() => {
  const p = [...BASE16];
  const steps = [0, 95, 135, 175, 215, 255];
  for (let r = 0; r < 6; r++) for (let g = 0; g < 6; g++) for (let b = 0; b < 6; b++) p.push(`rgb(${steps[r]},${steps[g]},${steps[b]})`);
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10;
    p.push(`rgb(${v},${v},${v})`);
  }
  return p;
})();
function color(c: number, fallback: string): string {
  if (c < 0) return fallback;
  if (c >= RGB_FLAG) {
    const rgb = c & 0xffffff;
    return `rgb(${(rgb >> 16) & 255},${(rgb >> 8) & 255},${rgb & 255})`;
  }
  return PALETTE[c] ?? fallback;
}
export type ScreenBitmap = { source: CanvasImageSource; width: number; height: number; sig?: string };
export type ScreenState = { cols: number; rows: number; lines: Run[][]; above?: Run[][]; placements?: ScreenPlacement[]; bitmaps?: Map<number, ScreenBitmap>; cursor: [number, number]; version: number };
function codePointCount(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}
const runLen = (runs: Run[] | undefined) => {
  if (!runs) return 0;
  let n = 0;
  for (const [text, , , , cols] of runs) n += cols ?? codePointCount(text);
  return n;
};
const filled = (runs: Run[] | undefined) => !!runs?.some(([text, , bg, flags]) => text.trim() || bg !== -1 || flags & (FLAG_INVERSE | DECORATIONS));
const CHAR_WIDTH = 0.6;
const LINE_HEIGHT = 1.25;
const MIN_ZOOM_ROWS = 12;
const MIN_ZOOM_COLS = 56;
type ScreenWindow = { top: number; rows: number; cols: number; above: number };
function activeWindow(s: ScreenState, width: number, height: number, preferredRows: number): ScreenWindow {
  let last = -1;
  let cols = MIN_ZOOM_COLS;
  for (let y = 0; y < s.rows; y++) {
    const runs = s.lines[y];
    if (!filled(runs)) continue;
    void ((last = y), (cols = Math.max(cols, runLen(runs))));
  }
  if (s.placements)
    for (const p of s.placements) {
      if (p.y + p.rows <= 0 || p.y >= s.rows) continue;
      void ((last = Math.max(last, Math.min(s.rows - 1, p.y + p.rows - 1))), (cols = Math.max(cols, p.x + p.cols)));
    }
  cols = Math.min(s.cols, cols);
  const aspectRows = Math.ceil((height * CHAR_WIDTH * cols) / (width * LINE_HEIGHT));
  const wanted = Math.max(MIN_ZOOM_ROWS, preferredRows, aspectRows);
  const history = last >= 0 && wanted > s.rows ? (s.above ?? []) : [];
  const above = history.length;
  if (last >= 0) last += above;
  const total = above + s.rows;
  const rows = Math.min(total, wanted);
  const top = last < 0 ? 0 : Math.max(0, Math.min(last + 1 - rows, total - rows));
  return { top, rows, cols, above };
}
export function paintScreen(ctx: CanvasRenderingContext2D, w: number, h: number, s: ScreenState | undefined, placeholder?: string, zoomRows = 0) {
  void ((ctx.fillStyle = SCREEN_BLACK), ctx.fillRect(0, 0, w, h));
  if (!s) {
    void ((ctx.fillStyle = '#6c7086'), (ctx.font = `600 ${Math.round(h / 12)}px ${TERM_FONT}`), (ctx.textAlign = 'center'), (ctx.textBaseline = 'middle'), ctx.fillText(placeholder ?? 'booting…', w / 2, h / 2));
    ctx.textAlign = 'left';
    return;
  }
  const pad = w * 0.01;
  const win = zoomRows ? activeWindow(s, w - pad * 2, h - pad * 2, zoomRows) : { top: 0, rows: s.rows, cols: s.cols, above: 0 };
  const cellW = (w - pad * 2) / win.cols;
  const cellH = (h - pad * 2) / win.rows;
  const fontSize = Math.max(4, Math.min(cellW / CHAR_WIDTH, cellH / LINE_HEIGHT));
  const charW = fontSize * CHAR_WIDTH;
  const lineH = fontSize * LINE_HEIGHT;
  const font400 = `400 ${fontSize}px ${TERM_FONT}`;
  const font700 = `700 ${fontSize}px ${TERM_FONT}`;
  const placements = s.placements?.length ? s.placements : undefined;
  let curFont = '';
  void ((ctx.textAlign = 'left'), (ctx.textBaseline = 'top'));
  for (let y = 0; y < win.rows; y++) {
    const row = win.top + y;
    const runs = row < win.above ? s.above?.[row] : s.lines[row - win.above];
    if (!runs) continue;
    const rowPlacements = placements?.filter((p) => p.cols > 0 && p.rows > 0 && win.above + p.y <= row && row < win.above + p.y + p.rows);
    let blankFrom = Infinity;
    if (rowPlacements?.length) {
      let imgStart = Infinity;
      for (let i = 0; i < rowPlacements.length; i++) imgStart = Math.min(imgStart, Math.max(0, rowPlacements[i].x));
      let lastVisibleCol = 0;
      let col = 0;
      for (const [text, , , flags, cols] of runs) {
        const end = col + (cols ?? codePointCount(text));
        if (!(flags & FLAG_INVISIBLE)) {
          const ink = text.trimEnd();
          if (ink) lastVisibleCol = cols === undefined ? col + codePointCount(ink) : end;
        }
        col = end;
      }
      blankFrom = Math.max(imgStart, lastVisibleCol);
    }
    let x = 0;
    const py = pad + y * lineH;
    for (const [text, fgc, bgc, flags, cols, stride] of runs) {
      const len = cols ?? codePointCount(text);
      let fg = color(fgc, TERM_THEME.foreground);
      let bg = bgc < 0 ? null : color(bgc, SCREEN_BLACK);
      if (flags & FLAG_INVERSE) {
        const tmp = fg;
        void ((fg = bg ?? SCREEN_BLACK), (bg = tmp));
      }
      const px = pad + x * charW;
      if (bg) {
        ctx.fillStyle = bg;
        if (!rowPlacements?.length || flags & FLAG_INVERSE) ctx.fillRect(px, py, len * charW + 0.5, lineH + 0.5);
        else if (paintsBlankCell(bgc, flags) || text.trim() || !rowPlacements.some((p) => x < p.x + p.cols && x + len > p.x)) {
          let spanStart = -1;
          const end = paintsBlankCell(bgc, flags) ? x + len : Math.min(x + len, blankFrom);
          for (let c = x; c <= end; c++) {
            const keep = c < end && !rowPlacements.some((p) => c >= p.x && c < p.x + p.cols);
            if (keep && spanStart < 0) spanStart = c;
            else if (!keep && spanStart >= 0) void (ctx.fillRect(pad + spanStart * charW, py, (c - spanStart) * charW + 0.5, lineH + 0.5), (spanStart = -1));
          }
        }
      }
      if (!(flags & FLAG_INVISIBLE) && (text.trim() || flags & DECORATIONS)) {
        const weight = flags & FLAG_BOLD ? font700 : font400;
        const nextFont = flags & FLAG_ITALIC ? `italic ${weight}` : weight;
        if (nextFont !== curFont) void ((curFont = nextFont), (ctx.font = nextFont));
        const dim = !!(flags & FLAG_DIM);
        if (dim) ctx.globalAlpha = 0.55;
        ctx.fillStyle = fg;
        const ty = py + (lineH - fontSize) / 2;
        if (stride !== undefined) {
          let col = x;
          for (const glyph of text) void (ctx.fillText(glyph, pad + col * charW, ty, stride * charW), (col += stride));
        } else if (cols === undefined) ctx.fillText(text, px, ty);
        else ctx.fillText(text, px, ty, len * charW);
        const stroke = Math.max(1, fontSize / 16);
        if (flags & FLAG_UNDERLINE) ctx.fillRect(px, Math.min(ty + fontSize, py + lineH - stroke), len * charW, stroke);
        if (flags & FLAG_STRIKE) ctx.fillRect(px, ty + fontSize * 0.55, len * charW, stroke);
        if (flags & FLAG_OVERLINE) ctx.fillRect(px, ty, len * charW, stroke);
        if (dim) ctx.globalAlpha = 1;
      }
      x += len;
    }
  }
  if (s.placements?.length && s.bitmaps?.size)
    for (const p of s.placements) {
      const bmp = s.bitmaps.get(p.id);
      if (!bmp || bmp.width <= 0 || bmp.height <= 0) continue;
      if (p.totalCols <= 0 || p.totalRows <= 0) continue;
      const r0 = win.above + p.y;
      const vr0 = Math.max(win.top, r0);
      const vr1 = Math.min(win.top + win.rows, r0 + p.rows);
      const vc0 = Math.max(0, p.x);
      const vc1 = Math.min(win.cols, p.x + p.cols);
      if (vr1 <= vr0 || vc1 <= vc0) continue;
      const sx = ((p.srcCol + (vc0 - p.x)) / p.totalCols) * bmp.width;
      const sy = ((p.srcRow + (vr0 - r0)) / p.totalRows) * bmp.height;
      const sw = ((vc1 - vc0) / p.totalCols) * bmp.width;
      const sh = ((vr1 - vr0) / p.totalRows) * bmp.height;
      if (!(sw > 0 && sh > 0)) continue;
      const dx = pad + vc0 * charW;
      const dy = pad + (vr0 - win.top) * lineH;
      const dw = (vc1 - vc0) * charW;
      const dh = (vr1 - vr0) * lineH;
      ctx.drawImage(bmp.source, sx, sy, sw, sh, dx, dy, dw, dh);
    }
}
export const BASE_W = 0.78;
const BASE_LID_H = 0.5;
export const LID_W = 1.065;
export const LID_H = 0.635;
const LID_END_X = 0.37;
const LID_TOP_Y = 0.4;
const LID_MID_Y = 0.15;
export const SCREEN_W = 1.06;
export const SCREEN_H = 0.63;
export const SCREEN_CANVAS = { width: 2968, height: 1764 } as const;
const SCREEN_Z = 0.02;
const LID_LEAN = 0.031;
const SPACE_BLACK = '#1c1c1e';
const RETONE: Record<string, string> = { MacbookBody: SPACE_BLACK, Chrome: SPACE_BLACK, MacbookPad: '#2a2a2a', MacbookGrille: SPACE_BLACK };
const retoned = new Map<THREE.Material, THREE.Material>();
const resizedLids = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
function retone(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const swap = (src: THREE.Material): THREE.Material => {
      const color = RETONE[src.name];
      if (!color) return src;
      let out = retoned.get(src);
      if (!out) void ((out = src.clone()), (out as THREE.MeshStandardMaterial).color?.set(color), retoned.set(src, out));
      return out;
    };
    m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
  });
}
function resizeLid(root: THREE.Object3D) {
  const shiftX = (LID_W - BASE_W) / 2;
  const shiftY = LID_H - BASE_LID_H;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.name === 'Display' || m.name === 'pinwheel-decal') return;
    const src = m.geometry;
    let out = resizedLids.get(src);
    if (!out) {
      const pos = src.getAttribute('position');
      let needsShift = false;
      if (pos)
        for (let i = 0; i < pos.count; i++)
          if (Math.abs(pos.getX(i)) > LID_END_X || pos.getY(i) > LID_MID_Y) {
            needsShift = true;
            break;
          }
      if (!needsShift || !pos) out = src;
      else {
        out = src.clone();
        const dst = out.getAttribute('position');
        for (let i = 0; i < dst.count; i++) {
          const x = dst.getX(i);
          const y = dst.getY(i);
          if (Math.abs(x) > LID_END_X) dst.setX(i, x + Math.sign(x) * shiftX);
          if (y > LID_TOP_Y) dst.setY(i, y + shiftY);
          else if (y > LID_MID_Y) dst.setY(i, y + shiftY / 2);
        }
        void ((dst.needsUpdate = true), out.computeBoundingBox(), out.computeBoundingSphere());
      }
      resizedLids.set(src, out);
    }
    m.geometry = out;
  });
}
let decal: { geo: THREE.BufferGeometry; mat: THREE.MeshBasicMaterial } | null = null;
function pinwheelDecal(): THREE.Mesh {
  if (!decal) {
    const mat = new THREE.MeshBasicMaterial({ color: '#ee6018', toneMapped: false });
    void ((mat.userData.outlineParameters = { visible: false }), (decal = { geo: glyphFlat(0.11, 3).rotateY(Math.PI), mat }));
  }
  const m = mesh(decal.geo, decal.mat, 0, 0.26 + (LID_H - BASE_LID_H) / 2, -0.0135);
  return (m.name = 'pinwheel-decal'), m;
}
const laptopSphere = new THREE.Sphere();
export class Laptop {
  readonly root = new THREE.Group();
  screen: THREE.Mesh;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private screenMat: THREE.MeshBasicMaterial;
  private lid = new THREE.Group();
  private baseModel = new THREE.Group();
  private lidModel = new THREE.Group();
  private baseSwapped = false;
  private lidSwapped = false;
  private drawnVersion = -1;
  private drawnFonts = -1;
  private paintedAt = 0;
  private deferredPaint = false;
  private openT = 0;
  private glowDirty = true;
  private glowParent: THREE.Object3D | null = null;
  private glowPos = new THREE.Vector3();
  private glowDir = new THREE.Vector3();
  private placeholder = 'booting…';
  constructor(size: { width: number; height: number } = SCREEN_CANVAS) {
    void ((this.canvas.width = size.width), (this.canvas.height = size.height), (this.ctx = this.canvas.getContext('2d')!), (this.texture = new THREE.CanvasTexture(this.canvas)), (this.texture.colorSpace = THREE.SRGBColorSpace));
    void ((this.texture.anisotropy = ANISOTROPY), (this.texture.minFilter = THREE.LinearMipmapLinearFilter), (this.screenMat = screenMaterial({ map: this.texture })));
    const shell = toon(SPACE_BLACK);
    const dark = toon('#0a0a0a');
    void (this.root.add(this.baseModel), this.baseModel.add(mesh(roundedBox(BASE_W, 0.026, 0.52, 0.02), shell, 0, 0.017, 0.02)));
    void (this.baseModel.add(mesh(new THREE.BoxGeometry(0.612, 0.004, 0.243), dark, 0, 0.029, -0.0865)), this.baseModel.add(mesh(new THREE.BoxGeometry(0.356, 0.004, 0.202), toon('#2a2a2a'), 0, 0.029, 0.163)));
    void (this.lid.position.set(0, 0.03, -0.24), this.root.add(this.lid), this.lid.add(this.lidModel));
    const lidShell = mesh(roundedBox(LID_W, 0.025, LID_H, 0.04), shell, 0, LID_H / 2, 0);
    void ((lidShell.rotation.x = Math.PI / 2), this.lidModel.add(lidShell));
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), this.screenMat);
    void ((this.screen = screen), screen.position.set(0, LID_H / 2, 0.014), this.lidModel.add(screen), this.lidModel.add(pinwheelDecal()), (this.lid.rotation.x = Math.PI / 2));
    void (paintScreen(this.ctx, this.canvas.width, this.canvas.height, undefined, this.placeholder), (this.texture.needsUpdate = true));
  }
  setPlaceholder(text: string) {
    if (text === this.placeholder) return;
    void ((this.placeholder = text), (this.drawnVersion = -2));
  }
  update(dt: number, screen: ScreenState | undefined, distance = 0, visible = true) {
    this.maybeSwap();
    if (this.openT < 1) this.setLid(Math.min(1, this.openT + dt * 1.6));
    const version = screen ? screen.version : -1;
    const fonts = fontRevision();
    const dirty = version !== this.drawnVersion || fonts !== this.drawnFonts;
    if (!dirty) return;
    if (!visible) {
      this.deferredPaint = true;
      return;
    }
    const now = performance.now();
    const every = distance < 6 ? 150 : distance < 14 ? 600 : 2000;
    if (this.deferredPaint || now - this.paintedAt > every || this.drawnVersion < 0) {
      void ((this.deferredPaint = false), (this.paintedAt = now), (this.drawnVersion = version), (this.drawnFonts = fonts));
      const { width, height } = this.canvas;
      void (paintScreen(this.ctx, width, height, screen, this.placeholder, 22), (this.texture.needsUpdate = true));
    }
  }
  private ensureScreenWorld() {
    if (this.glowDirty || this.root.parent !== this.glowParent)
      void ((this.glowDirty = false), (this.glowParent = this.root.parent), this.lid.localToWorld(this.glowPos.set(0, LID_H / 2, 0.05)), this.glowDir.set(0, 0, 1).transformDirection(this.lid.matrixWorld));
  }
  screenInView(frustum: THREE.Frustum, camPos: THREE.Vector3): boolean {
    if (this.openT <= 0.05) return false;
    this.ensureScreenWorld();
    const dx = camPos.x - this.glowPos.x;
    const dy = camPos.y - this.glowPos.y;
    const dz = camPos.z - this.glowPos.z;
    return dx * this.glowDir.x + dy * this.glowDir.y + dz * this.glowDir.z <= -0.08 ? false : (laptopSphere.center.copy(this.glowPos), (laptopSphere.radius = 0.85), frustum.intersectsSphere(laptopSphere));
  }
  glow(pos: THREE.Vector3, dir: THREE.Vector3): number {
    return this.openT <= 0.6 ? 0 : (this.ensureScreenWorld(), pos.copy(this.glowPos), dir.copy(this.glowDir), (this.openT - 0.6) / 0.4);
  }
  shut(dt: number): boolean {
    return this.setLid(Math.max(0, this.openT - dt * 2)), this.openT === 0;
  }
  private maybeSwap() {
    if (!this.baseSwapped && propReady('macbook-base')) {
      this.baseSwapped = useProp(this.baseModel, 'macbook-base');
      if (this.baseSwapped) retone(this.baseModel);
    }
    if (this.lidSwapped || !propReady('macbook-lid')) return;
    if (useProp(this.lidModel, 'macbook-lid')) void ((this.lidSwapped = true), resizeLid(this.lidModel), retone(this.lidModel), this.lidModel.add(pinwheelDecal()), this.wireDisplay());
  }
  private wireDisplay() {
    const display = this.lidModel.getObjectByName('Display') as THREE.Mesh | undefined;
    if (!display?.isMesh) return;
    void ((display.material = this.screenMat), (this.screen = display));
    const sx = SCREEN_W / 0.72;
    const sy = SCREEN_H / 0.46;
    void (display.scale.set(sx, sy, 1), display.position.set(0, 0.253 * (1 - sy) + (LID_H / 2 - 0.253), SCREEN_Z - 0.013));
  }
  private setLid(open: number) {
    this.openT = open;
    const e = 1 - (1 - open) ** 3;
    void ((this.lid.rotation.x = Math.PI / 2 - e * (Math.PI / 2 + LID_LEAN)), (this.glowDirty = true));
  }
  dispose() {
    void (this.screenMat.dispose(), this.texture.dispose());
  }
}
