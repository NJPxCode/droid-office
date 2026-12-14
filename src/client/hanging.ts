import * as THREE from 'three';
import { PICTURE_MAX, PICTURE_MIN, clampToWall, frameRect, overlaps, pictureSize, type WallId } from '../shared/decor';
import type { Net } from './net';
import type { PlayerController } from './player';
import { store } from './state';
import { openHangDialog, openPicture, type HangChoice } from './ui/decor';
import { hintToast, toast } from './ui/dom';
import { Ghost, aimAtWall, brokenTexture, holdPicture, loadPicture, type Gallery } from './world/gallery';
import type { Office } from './world/office';
type Hanging = { url: string; title: string; frame: number; texture: THREE.Texture; aspect: number; shape: number; size: number; moving?: string; release(): void };
export type Spot = { wall: WallId; u: number; y: number; w: number; h: number; ok: boolean };
const CENTER = new THREE.Vector2(0, 0);
const SIZE_KEY = 'droid-office.picture-size';
function lastSize(): number {
  try {
    const n = Number(localStorage.getItem(SIZE_KEY));
    return n >= PICTURE_MIN && n <= PICTURE_MAX ? n : 1.2;
  } catch {
    return 1.2;
  }
}
export class Hanger {
  readonly ghost = new Ghost();
  onChange: () => void = () => {};
  private cur: Hanging | null = null;
  private at: Spot | null = null;
  private raycaster = new THREE.Raycaster();
  private revealTimer = 0;
  constructor(
    private net: Net,
    private camera: THREE.PerspectiveCamera,
    canvas: HTMLElement,
    private player: PlayerController,
    private office: Office,
    private gallery: Gallery,
  ) {
    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.cur || e.target !== canvas) return;
        void (e.preventDefault(), e.stopPropagation(), this.resize(e.deltaY < 0 ? 1 : -1));
      },
      { capture: true, passive: false },
    );
    document.addEventListener('pointerlockchange', () => {
      if (this.cur && !this.player.locked) this.cancel();
    });
    store.on('decor', () => {
      const moving = this.cur?.moving;
      if (moving && !store.decor.some((d) => d.id === moving)) void (toast('Someone took that picture down', 'warn'), this.cancel());
      if (this.revealTimer) this.reveal();
    });
  }
  get active(): boolean {
    return !!this.cur;
  }
  get moving(): boolean {
    return !!this.cur?.moving;
  }
  get spot(): Spot | null {
    return this.at;
  }
  start() {
    openHangDialog({ size: lastSize(), onDone: (c) => this.begin(c) });
  }
  view(id: string) {
    const d = store.decor.find((x) => x.id === id);
    if (!d) return;
    openPicture(d, { move: () => this.move(id), edit: () => this.edit(id), remove: () => this.net.send({ t: 'decor.remove', id }) });
  }
  move(id: string) {
    const d = store.decor.find((x) => x.id === id);
    if (!d) return;
    const release = holdPicture(d.url);
    const go = (texture: THREE.Texture, aspect: number) => {
      if (!store.decor.some((x) => x.id === id)) return release();
      void (this.stop(), (this.cur = { url: d.url, title: d.title ?? '', frame: d.frame, texture, aspect, shape: d.w / d.h, size: Math.max(d.w, d.h), moving: id, release }), this.gallery.hide(id), this.onChange());
    };
    loadPicture(d.url).then(
      (pic) => go(pic.texture, pic.aspect),
      () => go(brokenTexture(), 4 / 3),
    );
  }
  edit(id: string) {
    const d = store.decor.find((x) => x.id === id);
    if (!d) return;
    openHangDialog({
      initial: d,
      onDone: (c) => {
        const now = store.decor.find((x) => x.id === id);
        if (!now) return;
        const { w, h } = pictureSize(c.size, c.shape);
        const look = { url: c.picture.url, title: c.title, frame: c.frame };
        const on = clampToWall(now.wall, now.u, now.y, w, h);
        const rect = on && frameRect({ wall: now.wall, u: on.u, y: on.y, w, h });
        if (rect && ![...this.office.fixtures(), ...this.gallery.rects(id)].some((r) => overlaps(rect, r))) {
          this.net.send({ t: 'decor.update', id, decor: { ...look, w, h } });
          return;
        }
        void (this.net.send({ t: 'decor.update', id, decor: look }), hintToast("At that size it doesn't fit there. Aim at a free spot and click to hang it"), this.stop());
        void ((this.cur = { ...look, texture: c.picture.texture, aspect: c.picture.aspect, shape: c.shape, size: c.size, moving: id, release: holdPicture(c.picture.url) }), this.gallery.hide(id), this.onChange());
      },
    });
  }
  resize(dir: number) {
    if (!this.cur) return;
    const { w, h } = pictureSize(this.cur.size * (dir > 0 ? 1.1 : 1 / 1.1), this.cur.shape);
    this.cur.size = Math.max(w, h);
  }
  place() {
    const cur = this.cur;
    if (!cur) return;
    this.update();
    const at = this.at;
    if (!at) return hintToast('Aim at a wall to hang it there');
    if (!at.ok) return toast("Something's already on the wall there", 'warn');
    const spot = { wall: at.wall, u: at.u, y: at.y, w: at.w, h: at.h };
    if (cur.moving) void (this.net.send({ t: 'decor.update', id: cur.moving, decor: spot }), (this.revealTimer = window.setTimeout(() => this.reveal(), 1500)));
    else this.net.send({ t: 'decor.add', decor: { url: cur.url, title: cur.title || undefined, frame: cur.frame, ...spot } });
    try {
      localStorage.setItem(SIZE_KEY, String(cur.size));
    } catch {
      // storage blocked
    }
    this.stop(!!cur.moving);
  }
  cancel() {
    if (!this.cur) return;
    this.stop();
  }
  update() {
    const cur = this.cur;
    if (!cur) return;
    this.raycaster.setFromCamera(CENTER, this.camera);
    const hit = aimAtWall(this.raycaster.ray);
    const { w, h } = pictureSize(cur.size, cur.shape);
    const on = hit && clampToWall(hit.wall, hit.u, hit.y, w, h);
    if (!hit || !on) {
      void ((this.at = null), this.ghost.hide());
      return;
    }
    const rect = frameRect({ wall: hit.wall, u: on.u, y: on.y, w, h });
    const ok = ![...this.office.fixtures(), ...this.gallery.rects(cur.moving)].some((r) => overlaps(rect, r));
    void ((this.at = { wall: hit.wall, u: on.u, y: on.y, w, h, ok }), this.ghost.show(this.at, cur.frame, cur.texture, cur.aspect));
  }
  private begin(c: HangChoice) {
    void (this.stop(), (this.cur = { url: c.picture.url, title: c.title, frame: c.frame, texture: c.picture.texture, aspect: c.picture.aspect, shape: c.shape, size: c.size, release: holdPicture(c.picture.url) }));
    this.onChange();
  }
  private stop(keepHidden = false) {
    const cur = this.cur;
    if (!cur) return;
    void ((this.cur = null), (this.at = null), this.ghost.clear(), cur.release());
    if (cur.moving && !keepHidden) this.gallery.hide(null);
    this.onChange();
  }
  private reveal() {
    void (clearTimeout(this.revealTimer), (this.revealTimer = 0));
    if (!this.cur?.moving) this.gallery.hide(null);
  }
}
