import * as THREE from 'three';
import type { WorkerStatus } from '../../shared/protocol';
import { h } from './dom';
export type Bearing = { id: string; name: string; status: WorkerStatus; at: THREE.Vector3 };
const MARGIN = 46;
const SPACING = { side: 56, across: 110 };
type Edge = 'left' | 'right' | 'top' | 'bottom';
type Mark = { el: HTMLElement; arrow: HTMLElement; dial: HTMLElement; who: HTMLElement; status: string; x: number; y: number; rot: string };
export class Compass {
  private readonly marks = new Map<string, Mark>();
  private box = { top: 0, right: 0, bottom: 0, left: 0 };
  private measured = -Infinity;
  private readonly cam = new THREE.Vector3();
  private readonly ndc = new THREE.Vector3();
  constructor(private readonly root: HTMLElement) {}
  update(camera: THREE.Camera, bearings: readonly Bearing[], now: number) {
    if (bearings.length === 0 && this.marks.size === 0) return;
    if (now - this.measured > 1000) this.measure(now);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const { top, right, bottom, left } = this.box;
    const placed: { b: Bearing; x: number; y: number; angle: number; edge: Edge }[] = [];
    for (const b of bearings) {
      const cam = this.cam.copy(b.at).applyMatrix4(camera.matrixWorldInverse);
      let dx: number;
      let dy: number;
      if (cam.z < -0.01) {
        const ndc = this.ndc.copy(b.at).project(camera);
        if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) continue;
        void ((dx = ndc.x * cx), (dy = -ndc.y * cy));
      } else void ((dx = cam.x), (dy = Math.abs(cam.x) < 0.05 && Math.abs(cam.y) < 0.05 ? 1 : -cam.y));
      let s = Infinity;
      if (dx > 0) s = (right - cx) / dx;
      else if (dx < 0) s = (left - cx) / dx;
      if (dy > 0) s = Math.min(s, (bottom - cy) / dy);
      else if (dy < 0) s = Math.min(s, (top - cy) / dy);
      if (!Number.isFinite(s)) continue;
      const x = cx + dx * s;
      const y = cy + dy * s;
      const edge = x <= left + 1 ? 'left' : x >= right - 1 ? 'right' : y <= top + 1 ? 'top' : 'bottom';
      placed.push({ b, x, y, angle: Math.atan2(dy, dx), edge });
    }
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      const side = edge === 'left' || edge === 'right';
      const axis = side ? 'y' : 'x';
      const gap = side ? SPACING.side : SPACING.across;
      const row = placed.filter((p) => p.edge === edge).sort((a, b) => a[axis] - b[axis]);
      for (let i = 1; i < row.length; i++) row[i][axis] = Math.max(row[i][axis], row[i - 1][axis] + gap);
      const over = row.length ? row[row.length - 1][axis] - (side ? bottom : right) : 0;
      if (over > 0) for (const p of row) p[axis] = Math.max(side ? top : left, p[axis] - over);
    }
    const seen = new Set<string>();
    for (const p of placed) {
      seen.add(p.b.id);
      const m = this.mark(p.b);
      const rx = Math.round(p.x);
      const ry = Math.round(p.y);
      if (rx !== m.x || ry !== m.y) void ((m.x = rx), (m.y = ry), (m.el.style.transform = `translate(${rx}px, ${ry}px)`));
      const rot = (p.angle - (3 * Math.PI) / 4).toFixed(3);
      if (rot !== m.rot) void ((m.rot = rot), (m.arrow.style.transform = `rotate(${rot}rad)`));
    }
    for (const [id, m] of this.marks) {
      if (seen.has(id)) continue;
      void (m.el.remove(), this.marks.delete(id));
    }
  }
  private mark(b: Bearing): Mark {
    let m = this.marks.get(b.id);
    if (!m) {
      const arrow = h('span.compass-arrow');
      const dial = h('span.compass-dial');
      const who = h('span.compass-who');
      const el = h('div.compass-mark', {}, arrow, dial, who);
      void (this.root.append(el), (m = { el, arrow, dial, who, status: '', x: Number.NaN, y: Number.NaN, rot: '' }), this.marks.set(b.id, m));
    }
    if (m.status !== b.status) void ((m.status = b.status), (m.el.className = `compass-mark ${b.status}`), (m.dial.textContent = b.status === 'needs_input' ? '🙋' : '✅'));
    if (m.who.textContent !== b.name) m.who.textContent = b.name;
    return m;
  }
  private measure(now: number) {
    this.measured = now;
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    const bar = document.querySelector('.topbar')?.getBoundingClientRect();
    const side = document.querySelector('.side')?.getBoundingClientRect();
    this.box = { top: Math.min(Math.max(MARGIN, (bar?.bottom ?? 0) + MARGIN), hgt / 2 - 60), right: Math.max(side?.width ? side.left - MARGIN : w - MARGIN, w / 2 + 60), bottom: Math.max(hgt - 130, hgt / 2 + 60), left: MARGIN };
  }
}
