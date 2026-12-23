import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MONO, SANS } from '../fonts';
import { FACTORY_GLYPH_PATH, FACTORY_GLYPH_VIEWBOX, fillGlyphText, measureGlyphText as measure, withGlyph } from './glyph';
import { boundStaticRaycast, type RaycastChunk } from './picking';
import { type SurfaceFinish, withFinish } from './surface';
import { ANISOTROPY, LABEL_SCALE } from './texture-quality';
let gradient: THREE.DataTexture | null = null;
function gradientMap(): THREE.DataTexture {
  if (gradient) return gradient;
  const levels = Array.from({ length: 64 }, (_, i) => Math.round(55 + (200 * i) / 63));
  const data = new Uint8Array(levels.flatMap((v) => [v, v, v, 255]));
  gradient = new THREE.DataTexture(data, levels.length, 1, THREE.RGBAFormat);
  gradient.minFilter = gradient.magFilter = THREE.LinearFilter;
  return (gradient.needsUpdate = true), gradient;
}
const cache = new Map<string, THREE.MeshToonMaterial>();
export function toon(color: THREE.ColorRepresentation, opts: { emissive?: THREE.ColorRepresentation; transparent?: boolean; opacity?: number; finish?: SurfaceFinish } = {}): THREE.MeshToonMaterial {
  const key = `${new THREE.Color(color).getHexString()}|${opts.emissive ?? ''}|${opts.opacity ?? 1}|${opts.transparent ?? false}|${opts.finish ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const m = new THREE.MeshToonMaterial({ color, gradientMap: gradientMap() });
  if (opts.finish) withFinish(m, opts.finish);
  if (opts.emissive !== undefined) m.emissive = new THREE.Color(opts.emissive);
  if (opts.transparent || (opts.opacity ?? 1) < 1) void ((m.transparent = true), (m.opacity = opts.opacity ?? 1));
  return cache.set(key, m), m;
}
export function toonUnique(color: THREE.ColorRepresentation, finish?: SurfaceFinish): THREE.MeshToonMaterial {
  const m = new THREE.MeshToonMaterial({ color, gradientMap: gradientMap() });
  return finish ? withFinish(m, finish) : m;
}
export const beveledBox = (w: number, h: number, d: number, radius = 0.012): THREE.BufferGeometry => new RoundedBoxGeometry(w, h, d, 1, radius);
export function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  return m.position.set(x, y, z), m;
}
export const box = (w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0) => mesh(new THREE.BoxGeometry(w, h, d), mat, x, y, z);
export const cyl = (rt: number, rb: number, h: number, seg: number, mat: THREE.Material, x = 0, y = 0, z = 0) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat, x, y, z);
export const metalOnly = (m: THREE.MeshStandardMaterial) => toon(m.color, m.metalness > 0.5 ? { finish: 'metal' } : {});
export const metalOrPaint = (m: THREE.MeshStandardMaterial, ...plain: string[]) => toon(m.color, plain.includes(m.name) ? {} : { finish: m.metalness > 0.5 ? 'metal' : 'paint' });
export function restyle(root: THREE.Object3D, map: (m: THREE.MeshStandardMaterial) => THREE.Material, mats = new Map<THREE.Material, THREE.Material>()): THREE.Object3D {
  const convert = (m: THREE.MeshStandardMaterial) => {
    let hit = mats.get(m);
    if (!hit) mats.set(m, (hit = map(m)));
    return hit;
  };
  return (
    root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
    }),
    root
  );
}
export function installProp(source: THREE.Object3D, office: THREE.Object3D, mountName: string, partName: string, map: (m: THREE.MeshStandardMaterial) => THREE.Material, pos?: readonly [number, number, number]): boolean {
  const mount = office.getObjectByName(mountName);
  const part = source.getObjectByName(partName);
  if (!mount || !part) return false;
  const model = restyle(part.clone(true), map);
  if (pos) model.position.set(pos[0], pos[1], pos[2]);
  return mount.clear(), mount.add(model), true;
}
export function installPropMounts(source: THREE.Object3D, office: THREE.Object3D, mountName: string, partName: string, map: (m: THREE.MeshStandardMaterial) => THREE.Material): number {
  const part = source.getObjectByName(partName);
  if (!part) return 0;
  const mounts: THREE.Object3D[] = [];
  office.traverse((o) => {
    if (o.name === mountName) mounts.push(o);
  });
  if (!mounts.length) return 0;
  const model = restyle(part.clone(true), map);
  if (mounts.every((m) => m.userData.instanceFixture && m.parent === mounts[0].parent)) {
    // Keep each light anchor in place for the lighting field; only the casings are batched.
    for (const m of mounts) {
      m.clear();
      m.updateMatrix();
    }
    const inverse = mounts[0].matrix.clone().invert();
    model.updateMatrixWorld(true);
    model.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const batch = new THREE.InstancedMesh(node.geometry, node.material, mounts.length);
      const transform = new THREE.Matrix4();
      for (const [i, m] of mounts.entries()) batch.setMatrixAt(i, transform.multiplyMatrices(inverse, m.matrix).multiply(node.matrixWorld));
      batch.computeBoundingSphere();
      mounts[0].add(batch);
    });
    return mounts.length;
  }
  for (const m of mounts) void (m.clear(), m.add(model.clone(true)));
  return mounts.length;
}
export function roundedBox(w: number, h: number, d: number, r = 0.06): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const x = -w / 2;
  const y = -d / 2;
  void ((r = Math.min(r, w / 2, d / 2)), shape.moveTo(x + r, y), shape.lineTo(x + w - r, y), shape.quadraticCurveTo(x + w, y, x + w, y + r), shape.lineTo(x + w, y + d - r));
  void (shape.quadraticCurveTo(x + w, y + d, x + w - r, y + d), shape.lineTo(x + r, y + d), shape.quadraticCurveTo(x, y + d, x, y + d - r), shape.lineTo(x, y + r), shape.quadraticCurveTo(x, y, x + r, y));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments: 4 });
  return geo.rotateX(-Math.PI / 2), geo.translate(0, -h / 2, 0), geo.computeVertexNormals(), geo;
}
type TextOpts = { color?: string; bg?: string; size?: number; border?: string; index?: string; kicker?: string; keepCase?: boolean };
const TEXT_SCALE = 0.0055;
const SIGNAL = '#ee6018';
const SECONDARY = '#8c8c8c';
const HAIRLINE = 'rgba(255, 255, 255, .18)';
export const plainLabel = (label: string): string =>
  label
    .replace(/\u2B06\uFE0F?/gu, '\u2191')
    .replace(/\u2B07\uFE0F?/gu, '\u2193')
    .replace(/\p{Extended_Pictographic}|\u{FE0F}|\u{200D}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
const textLabels = new Set<() => void>();
export function redrawText(): void {
  for (const redraw of textLabels) redraw();
}
export function track(ctx: CanvasRenderingContext2D, px: number) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`;
}
const measureTracked = (ctx: CanvasRenderingContext2D, text: string, px: number) => (text ? Math.max(0, ctx.measureText(text).width - ('letterSpacing' in ctx ? px : 0)) : 0);
function textTexture(text: string, opts: TextOpts, sign = false) {
  const size = opts.size ?? 48;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const plate = !!opts.bg;
  const split = plate && sign && opts.index === undefined ? /^(0[1-9])\s+(\S.*)$/su.exec(text) : null;
  const index = plate && sign ? (opts.index ?? split?.[1] ?? '') : '';
  const kicker = plate && sign ? (opts.kicker ?? '') : '';
  let words = split ? split[2] : text;
  if (plate && sign && !opts.keepCase) words = words.toUpperCase();
  const typePx = plate ? Math.round(size * (sign ? 0.74 : 0.86)) : size;
  const trackPx = plate ? typePx * (sign ? 0.14 : 0.02) : 0;
  const font = plate ? `${sign ? 500 : 600} ${typePx}px ${MONO}` : `700 ${size}px ${SANS}`;
  const gap = typePx * 0.6;
  void ((ctx.font = font), track(ctx, trackPx));
  const indexW = measureTracked(ctx, index, trackPx);
  const kickerW = measureTracked(ctx, kicker, trackPx);
  const wordsW = plate ? measureTracked(ctx, words, trackPx) : ctx.measureText(words).width;
  const lead = (index ? indexW + gap : 0) + (kicker ? kickerW + gap : 0);
  const w = Math.ceil(lead + wordsW) + (plate && sign ? Math.round(size * 1.1) : size);
  const h = Math.ceil(size * 1.6);
  void ((canvas.width = w * LABEL_SCALE), (canvas.height = h * LABEL_SCALE));
  const tex = new THREE.CanvasTexture(canvas);
  void ((tex.colorSpace = THREE.SRGBColorSpace), (tex.anisotropy = ANISOTROPY));
  const draw = () => {
    void (ctx.setTransform(LABEL_SCALE, 0, 0, LABEL_SCALE, 0, 0), ctx.clearRect(0, 0, w, h), (ctx.font = font), track(ctx, trackPx));
    if (opts.bg) {
      void ((ctx.fillStyle = opts.bg), ctx.beginPath(), ctx.roundRect(0, 0, w, h, 0), ctx.fill());
      const line = Math.max(1.5, size / 32);
      void ((ctx.lineWidth = line), (ctx.strokeStyle = opts.border ?? HAIRLINE), ctx.beginPath(), ctx.roundRect(line / 2, line / 2, w - line, h - line, 0), ctx.stroke());
    }
    ctx.textBaseline = 'middle';
    const y = h / 2 + size * (plate ? 0.03 : 0.05);
    if (index || kicker) {
      ctx.textAlign = 'left';
      let x = (w - lead - wordsW) / 2;
      if (index) void ((ctx.fillStyle = SIGNAL), ctx.fillText(index, x, y), (x += indexW + gap));
      if (kicker) void ((ctx.fillStyle = SECONDARY), ctx.fillText(kicker, x, y), (x += kickerW + gap));
      void ((ctx.fillStyle = opts.color ?? '#2b2d42'), ctx.fillText(words, x, y));
    } else void ((ctx.fillStyle = opts.color ?? '#2b2d42'), (ctx.textAlign = 'center'), ctx.fillText(words, w / 2 + ('letterSpacing' in ctx ? trackPx / 2 : 0), y));
    tex.needsUpdate = true;
  };
  return draw(), textLabels.add(draw), tex.addEventListener('dispose', () => textLabels.delete(draw)), { tex, w, h };
}
export function textSprite(text: string, opts: TextOpts = {}): THREE.Sprite {
  const { tex, w, h } = textTexture(text, opts);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  return s.scale.set(w * TEXT_SCALE, h * TEXT_SCALE, 1), (s.renderOrder = 10), s;
}
export function textPlane(text: string, opts: TextOpts = {}): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const { tex, w, h } = textTexture(text, opts, true);
  return new THREE.Mesh(new THREE.PlaneGeometry(w * TEXT_SCALE, h * TEXT_SCALE), new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.05 }));
}
type CardOpts = {
  chip?: { text: string; bg: string; color: string };
  title: string;
  body?: string;
  bg: string;
  border?: string;
  color?: string;
  muted?: string;
  maxWidth?: number;
  bodyLines?: number;
  progress?: { label: string; fraction: number; color: string };
};
const INK = '#2b2d42';
export function cardSprite(o: CardOpts): THREE.Sprite {
  const R = LABEL_SCALE;
  const maxW = (o.maxWidth ?? 400) * R;
  const pad = 16 * R;
  const lw = 3 * R;
  const tail = 12 * R;
  const [chipFont, chipH, titlePx, titleLH, bodyPx, bodyLH, progressPx, progressLH, barH] = [`600 ${18 * R}px ${MONO}`, 30 * R, 30 * R, 36 * R, 23 * R, 29 * R, 19 * R, 25 * R, 5 * R];
  const [titleFont, bodyFont, progressFont] = [`700 ${titlePx}px ${SANS}`, `500 ${bodyPx}px ${SANS}`, `500 ${progressPx}px ${MONO}`];
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = titleFont;
  const title = wrapText(ctx, withGlyph(o.title), maxW, 2, titlePx);
  const titleW = Math.max(0, ...title.map((l) => measure(ctx, l, titlePx)));
  ctx.font = bodyFont;
  const body = o.body ? wrapText(ctx, withGlyph(o.body), maxW, o.bodyLines ?? 3, bodyPx) : [];
  const bodyW = body.length ? Math.max(...body.map((l) => measure(ctx, l, bodyPx))) : 0;
  ctx.font = chipFont;
  const chipW = o.chip ? ctx.measureText(o.chip.text).width + 24 * R : 0;
  ctx.font = progressFont;
  const progressLine = o.progress ? wrapText(ctx, withGlyph(o.progress.label), maxW, 1, progressPx) : [];
  const progressW = progressLine.length ? measure(ctx, progressLine[0], progressPx) : 0;
  const w = Math.ceil(Math.max(titleW, bodyW, progressW, chipW + 2 * pad) + 2 * pad);
  const top = o.chip ? chipH / 2 : lw;
  const titleY = top + (o.chip ? chipH / 2 + 6 * R : pad);
  const bodyY = titleY + title.length * titleLH + 4 * R;
  const progressY = bodyY + body.length * bodyLH + 6 * R;
  const bottom = (o.progress ? progressY + progressLH + barH + 4 * R : bodyY + body.length * bodyLH) + pad * 0.7;
  const h = Math.ceil(bottom + tail + lw);
  const canvas = ctx.canvas;
  void ((canvas.width = w), (canvas.height = h));
  const [x0, x1, cx, r] = [lw / 2, w - lw / 2, w / 2, 3 * R];
  void (ctx.beginPath(), ctx.moveTo(x0 + r, top), ctx.arcTo(x1, top, x1, bottom, r), ctx.arcTo(x1, bottom, x0, bottom, r), ctx.lineTo(cx + tail, bottom), ctx.lineTo(cx, bottom + tail), ctx.lineTo(cx - tail, bottom));
  void (ctx.arcTo(x0, bottom, x0, top, r), ctx.arcTo(x0, top, x1, top, r), ctx.closePath(), (ctx.fillStyle = o.bg), ctx.fill(), (ctx.lineWidth = lw), (ctx.lineJoin = 'miter'), (ctx.strokeStyle = o.border ?? INK), ctx.stroke());
  void ((ctx.textAlign = 'center'), (ctx.textBaseline = 'middle'));
  if (o.chip) {
    void (ctx.beginPath(), ctx.roundRect(cx - chipW / 2, lw / 2, chipW, chipH, 2 * R), (ctx.fillStyle = o.chip.bg), ctx.fill(), (ctx.lineWidth = 2 * R), ctx.stroke(), (ctx.font = chipFont), (ctx.fillStyle = o.chip.color));
    ctx.fillText(o.chip.text, cx, lw / 2 + chipH / 2 + R);
  }
  void ((ctx.font = titleFont), (ctx.fillStyle = o.color ?? INK), title.forEach((l, i) => fillGlyphText(ctx, l, cx, titleY + (i + 0.5) * titleLH, titlePx)), (ctx.font = bodyFont), (ctx.fillStyle = o.muted ?? '#5c5f77'));
  body.forEach((l, i) => fillGlyphText(ctx, l, cx, bodyY + (i + 0.5) * bodyLH, bodyPx));
  if (o.progress) {
    void ((ctx.font = progressFont), progressLine.forEach((l) => fillGlyphText(ctx, l, cx, progressY + progressLH / 2, progressPx)));
    const barY = progressY + progressLH + 2 * R;
    const barW = w - 2 * pad;
    void (ctx.beginPath(), ctx.roundRect(pad, barY, barW, barH, barH / 2), (ctx.fillStyle = '#2f2f2f'), ctx.fill());
    const filled = barW * Math.min(1, Math.max(0, o.progress.fraction));
    if (filled > 0) void (ctx.beginPath(), ctx.roundRect(pad, barY, Math.max(filled, barH), barH, barH / 2), (ctx.fillStyle = o.progress.color), ctx.fill());
  }
  const tex = new THREE.CanvasTexture(canvas);
  void ((tex.colorSpace = THREE.SRGBColorSpace), (tex.anisotropy = ANISOTROPY));
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  return sprite.scale.set((w / R) * TEXT_SCALE, (h / R) * TEXT_SCALE, 1), sprite.center.set(0.5, 0), (sprite.renderOrder = 10), sprite;
}
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number, px: number): string[] {
  const fits = (s: string) => measure(ctx, s, px) <= maxW;
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (!fits(word)) {
      let n = word.length - 1;
      while (n > 1 && !fits(word.slice(0, n))) n--;
      if (line) lines.push(line);
      void (lines.push(word.slice(0, n)), (line = ''), (word = word.slice(n)));
    }
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) line = next;
    else void (lines.push(line), (line = word));
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last && !fits(`${last}…`)) last = last.slice(0, -1).trimEnd();
  return (kept[maxLines - 1] = `${last.replace(/[\s,.;:—-]+$/, '')}…`), kept;
}
let pinwheel: Path2D | null = null;
export function paintGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
  if (typeof Path2D === 'undefined') return;
  pinwheel ??= new Path2D(FACTORY_GLYPH_PATH);
  const [vx, vy, vw, vh] = FACTORY_GLYPH_VIEWBOX;
  const k = size / Math.max(vw, vh);
  void (ctx.save(), ctx.translate(cx - (vw * k) / 2, cy - (vh * k) / 2), ctx.scale(k, k), ctx.translate(-vx, -vy), ctx.fill(pinwheel, 'evenodd'), ctx.restore());
}
export const disposeSprite = (s: THREE.Sprite) => void void (s.material.map?.dispose(), s.material.dispose());
function indexSolid(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  if (!(position.array instanceof Float32Array) || !(normal?.array instanceof Float32Array)) return;
  const positions = new Uint32Array(position.array.buffer, position.array.byteOffset, position.array.length);
  const normals = new Uint32Array(normal.array.buffer, normal.array.byteOffset, normal.array.length);
  // Compact the newly merged buffers in place. Slots hold index + 1 (zero
  // means empty); compare all six float bit patterns, including hard edges.
  const slots = new Uint32Array(THREE.MathUtils.ceilPowerOfTwo(position.count * 2));
  const mask = slots.length - 1;
  const indices = new Uint32Array(position.count);
  let count = 0;
  for (let i = 0; i < position.count; i++) {
    const o = i * 3;
    let hash = 0x811c9dc5;
    for (let k = o; k < o + 3; k++) hash = Math.imul(Math.imul(hash ^ positions[k], 0x01000193) ^ normals[k], 0x01000193);
    let slot = (hash ^ (hash >>> 16)) & mask;
    while (slots[slot]) {
      const p = (slots[slot] - 1) * 3;
      if (positions[p] === positions[o] && positions[p + 1] === positions[o + 1] && positions[p + 2] === positions[o + 2] && normals[p] === normals[o] && normals[p + 1] === normals[o + 1] && normals[p + 2] === normals[o + 2]) break;
      slot = (slot + 1) & mask;
    }
    if (!slots[slot]) {
      if (count !== i) {
        positions.copyWithin(count * 3, o, o + 3);
        normals.copyWithin(count * 3, o, o + 3);
      }
      slots[slot] = ++count;
    }
    indices[i] = slots[slot] - 1;
  }
  if (count === position.count) return;
  geometry.setAttribute('position', new THREE.BufferAttribute(position.array.slice(0, count * 3), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal.array.slice(0, count * 3), 3));
  geometry.setIndex(new THREE.BufferAttribute(count <= 65535 ? new Uint16Array(indices) : indices, 1));
}
export function mergeByMaterial(root: THREE.Object3D): THREE.Group {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const add = (mat: THREE.Material, geo: THREE.BufferGeometry) => {
    const list = byMat.get(mat);
    if (list) list.push(geo);
    else byMat.set(mat, [geo]);
  };
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    if (Array.isArray(m.material)) {
      for (const group of geo.groups) {
        const mat = m.material[group.materialIndex ?? 0];
        if (!mat) continue;
        const part = new THREE.BufferGeometry();
        for (const name of Object.keys(geo.attributes)) {
          const attribute = geo.getAttribute(name);
          const values: number[] = [];
          for (let i = group.start; i < group.start + group.count; i++) values.push(attribute.getX(i), attribute.getY(i), attribute.getZ(i));
          part.setAttribute(name, new THREE.Float32BufferAttribute(values, 3));
        }
        add(mat, part);
      }
      geo.dispose();
    } else add(m.material, geo);
  });
  const out = new THREE.Group();
  for (const [mat, geos] of byMat) {
    const merged = mergeGeometries(geos)!;
    indexSolid(merged);
    let start = 0;
    const chunks: RaycastChunk[] = geos.map((geo) => {
      geo.computeBoundingBox();
      const count = geo.getAttribute('position').count;
      const chunk = { box: geo.boundingBox!, start, count };
      return (start += count), chunk;
    });
    merged.computeBoundingBox();
    const solid = mesh(merged, mat);
    void (solid.updateMatrix(), (solid.matrixAutoUpdate = false), boundStaticRaycast(solid, chunks), out.add(solid));
    for (const geo of geos) geo.dispose();
  }
  return out;
}
