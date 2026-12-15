import * as THREE from 'three';
import { WALL_HEIGHT } from '../../../shared/layout';
import { ANISOTROPY } from '../texture-quality';
import { toonUnique } from '../toon';

function canvas(width: number, height = width) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c.getContext('2d')!;
}

function randomStream() {
  let seed = 371;
  return () => ((seed = (seed * 16807) % 2147483647), seed / 2147483647);
}

function grain(ctx: CanvasRenderingContext2D, width: number, height: number, opacity: number) {
  const g = canvas(width, height);
  const pixels = g.createImageData(width, height);
  const random = randomStream();
  for (let i = 0; i < pixels.data.length; i += 4) {
    const v = random() * 255;
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = v;
    pixels.data[i + 3] = 255;
  }
  g.putImageData(pixels, 0, 0);
  ctx.save();
  ctx.resetTransform();
  ctx.globalAlpha = opacity;
  ctx.drawImage(g.canvas, 0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

export function aggregate(ctx: CanvasRenderingContext2D) {
  grain(ctx, 16, 16, 0.08);
  grain(ctx, 128, 128, 0.065);
  grain(ctx, 1024, 1024, 0.13);
  const random = randomStream();
  for (const pigment of ['#1723316b', '#eadac075', '#f4ede654', '#11232b52']) {
    ctx.fillStyle = pigment;
    ctx.beginPath();
    for (let i = 0; i < 1600; i++) {
      const x = random() * 512;
      const y = random() * 512;
      const s = 0.26 + random() ** 3 * 1.1;
      ctx.moveTo(x - s, y);
      ctx.lineTo(x - random() * s, y - s);
      ctx.lineTo(x + s, y - random() * s);
      ctx.lineTo(x + random() * s, y + s);
      ctx.closePath();
    }
    ctx.fill();
  }
}

function repeat(image: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(image);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = ANISOTROPY;
  return t;
}

function dataMap(data: Uint8ClampedArray, size: number, format: THREE.PixelFormat) {
  const t = new THREE.DataTexture(new Uint8Array(data.buffer), size, size, format);
  t.flipY = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

// Height is separate from pigment: a polished stone chip shouldn't reflect like a pit.
// The RG map packs ambient visibility and relative roughness into one texture.
function relief(size: number, height: Uint8ClampedArray, finish: Uint8ClampedArray) {
  const normals = new Uint8ClampedArray(size * size * 4);
  const sample = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i += 4) {
      normals[i] = 128 + sample(x - 1, y) - sample(x + 1, y);
      normals[i + 1] = 128 + sample(x, y + 1) - sample(x, y - 1);
      normals[i + 2] = normals[i + 3] = 255;
    }
  }
  return { normal: dataMap(normals, size, THREE.RGBAFormat), ao: dataMap(finish, size, THREE.RGFormat) };
}

function coat(m: THREE.MeshToonMaterial, maps: ReturnType<typeof relief>, strength: number) {
  m.normalMap = maps.normal;
  m.aoMap = maps.ao;
  m.normalScale.setScalar(strength);
  m.defines = { ...m.defines, OFFICE_ORM: 1 };
  return m;
}

const SIZE = 1024;
function mineral(source: HTMLCanvasElement, polished: boolean) {
  const g = canvas(SIZE);
  g.drawImage(source, 0, 0, SIZE, SIZE);
  const pixels = g.getImageData(0, 0, SIZE, SIZE).data;
  const heights = new Uint8ClampedArray(SIZE * SIZE);
  const finish = new Uint8ClampedArray(heights.length * 2);
  const random = randomStream();
  for (let y = 0, i = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++, i++) {
      const luma = pixels[i * 4 + 1];
      const grit = random() - 0.5;
      const pitch = polished ? 256 : 512;
      const joint = Math.min(x % pitch, y % pitch) < 3;
      const pore = !polished && luma < 130;
      const cut = joint || pore;
      heights[i] = cut ? 38 : 116 + grit * 12 + (polished ? 0.055 : 0.38) * luma;
      finish[2 * i] = cut ? 112 : 248 + 14 * grit;
      finish[2 * i + 1] = cut ? 255 : 124 + grit * 85 + ((polished ? 134 : 215) - luma) * 1.7;
    }
  }
  return relief(SIZE, heights, finish);
}

const slabs = new WeakMap<HTMLCanvasElement, ReturnType<typeof relief>>();
export function terrazzo(map: THREE.CanvasTexture) {
  const m = toonUnique('#ffffff', 'terrazzo');
  let slab = slabs.get(map.image);
  if (!slab) {
    slab = mineral(map.image, true);
    slabs.set(map.image, slab);
  }
  const normal = slab.normal.clone();
  const ao = slab.ao.clone();
  normal.repeat.copy(map.repeat);
  ao.repeat.copy(map.repeat);
  m.map = map;
  return coat(m, { normal, ao }, 0.38);
}

export function cladding(wall: THREE.MeshToonMaterial) {
  const g = canvas(2048);
  g.scale(2, 2);
  g.fillStyle = '#f4f1e9';
  g.fillRect(0, 0, 1024, 1024);
  grain(g, 12, 24, 0.21);
  grain(g, 78, 46, 0.09);
  grain(g, 512, 12, 0.12);
  grain(g, 2048, 2048, 0.19);
  const random = randomStream();
  g.fillStyle = '#52473c70';
  for (let i = 0; i < 8000; i++) {
    const s = 0.25 + random() ** 4 * 1.7;
    g.fillRect(random() * 1024, random() * 1024, s, s * 0.8);
  }
  for (let x = 0; x < 1024; x += 512) {
    for (let y = 0; y < 1024; y += 512) {
      g.fillStyle = '#2d343a';
      g.fillRect(x, y, 512, 3);
      g.fillRect(x, y, 3, 512);
      g.fillStyle = '#fff8e9';
      g.fillRect(x + 3, y + 3, 509, 2);
      g.fillRect(x + 3, y + 3, 2, 509);
    }
  }
  const m = toonUnique('#ffffff', 'concrete');
  m.color = wall.color;
  m.userData.wallContact = true;
  m.map = repeat(g.canvas);
  return coat(m, mineral(g.canvas, false), 0.5);
}

export function carpet() {
  const yarn = new Uint8ClampedArray(SIZE * SIZE * 4);
  const height = new Uint8ClampedArray(SIZE * SIZE);
  const finish = new Uint8ClampedArray(height.length * 2);
  const random = randomStream();
  const threads = Float32Array.from({ length: SIZE }, () => random() - 0.5);
  for (let y = 0, i = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++, i++) {
      const cross = x < 512 !== y < 512;
      const u = cross ? y : x;
      const v = cross ? x : y;
      const loop = (u + (v & 4)) % 8 < 4;
      const fiber = threads[u] * 26 + (random() - 0.5) * 72;
      const tone = (cross ? 8 : 0) + (loop ? 14 : -14) + fiber;
      yarn[4 * i] = 29 + tone;
      yarn[4 * i + 1] = 78 + tone;
      yarn[4 * i + 2] = 86 + tone;
      yarn[4 * i + 3] = 255;
      height[i] = (loop ? 160 : 102) + fiber;
      finish[2 * i] = loop ? 255 : 188;
      finish[2 * i + 1] = 128 - fiber;
    }
  }
  const m = toonUnique('#ffffff', 'fabric');
  m.map = dataMap(yarn, SIZE, THREE.RGBAFormat);
  m.map.colorSpace = THREE.SRGBColorSpace;
  m.userData.outlineParameters = { visible: false };
  m.userData.floorContact = true;
  return coat(m, relief(SIZE, height, finish), 0.4);
}

export function oak() {
  const color = new Uint8ClampedArray(SIZE * SIZE * 4);
  const height = new Uint8ClampedArray(SIZE * SIZE);
  const finish = new Uint8ClampedArray(height.length * 2);
  const random = randomStream();
  const pores = Float32Array.from({ length: SIZE }, () => random() - 0.5);
  const boards = Float32Array.from({ length: 16 }, () => random() - 0.5);
  for (let y = 0, i = 0; y < SIZE; y++) {
    const t = (y * 2 * Math.PI) / SIZE;
    for (let x = 0; x < SIZE; x++, i++) {
      const board = Math.floor(x / 64);
      const local = x % 64;
      const phase = t + boards[board] * 8;
      const bend = Math.sin(phase) * Math.sin((local / 64) * Math.PI) * 7 + Math.sin(phase * 4);
      const fiber = pores[(x + Math.round(bend) + SIZE) % SIZE] * 23 + (random() - 0.5) * 18;
      const ring = Math.sin(((x + bend) * Math.PI) / 8);
      const tint = fiber + boards[board] * 46 - 27 * Math.max(0, ring) ** 4;
      color[4 * i] = 221 + tint;
      color[4 * i + 1] = 152 + tint;
      color[4 * i + 2] = 87 + tint * 0.7;
      color[4 * i + 3] = 255;
      height[i] = 180 + fiber * 0.65 + ring * 6;
      finish[2 * i] = local < 1 ? 186 : 255;
      finish[2 * i + 1] = 124 - tint * 1.7;
    }
  }
  const m = toonUnique('#ffffff', 'wood');
  m.map = dataMap(color, SIZE, THREE.RGBAFormat);
  m.map.colorSpace = THREE.SRGBColorSpace;
  m.userData.wallContact = true;
  return coat(m, relief(SIZE, height, finish), 0.5);
}

function brushedTile() {
  const size = 512;
  const color = new Uint8ClampedArray(size * size * 4);
  const height = new Uint8ClampedArray(size * size);
  const finish = new Uint8ClampedArray(height.length * 2);
  const random = randomStream();
  for (let y = 0, i = 0; y < size; y++) {
    const line = (random() - 0.5) * 34;
    for (let x = 0; x < size; x++, i++) {
      const grain = line + (random() - 0.5) * 15;
      color[4 * i] = color[4 * i + 1] = color[4 * i + 2] = 230 + grain;
      color[4 * i + 3] = 255;
      height[i] = 128 + grain;
      finish[2 * i] = 255;
      finish[2 * i + 1] = 128 - 3 * grain;
    }
  }
  const map = dataMap(color, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, ...relief(size, height, finish) };
}

let brushed: ReturnType<typeof brushedTile> | undefined;
export function satin(color: THREE.ColorRepresentation) {
  brushed ??= brushedTile();
  const m = toonUnique(color, 'satin');
  m.map = brushed.map;
  return coat(m, brushed, 0.45);
}

// mergeByMaterial welds by position/normal and strips UVs. Project after batching
// so that panel joints continue across the separately cut window and door spans.
export function projectPanels(group: THREE.Group, material: THREE.Material, width: number, height = WALL_HEIGHT / 2) {
  for (const part of group.children) {
    if (!(part instanceof THREE.Mesh) || part.material !== material) continue;
    const p = part.geometry.getAttribute('position');
    const n = part.geometry.getAttribute('normal');
    const uv = new THREE.BufferAttribute(new Float32Array(p.count * 2), 2);
    for (let i = 0; i < p.count; i++) {
      const u = Math.abs(n.getX(i)) > 0.5 ? p.getZ(i) : p.getX(i);
      const v = Math.abs(n.getY(i)) > 0.5 ? -p.getZ(i) : p.getY(i);
      uv.setXY(i, u / width, v / height);
    }
    part.geometry.setAttribute('uv', uv);
  }
  return group;
}
