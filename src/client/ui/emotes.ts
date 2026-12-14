import { h } from './dom';
const DEAD_ZONE = 26;
const RADIUS = 104;
const TAP_MS = 250;
export type WheelItem = { emoji: string; label: string };
export type WheelMenu = { title: string; items: readonly WheelItem[] };
export class EmoteWheel {
  readonly el: HTMLElement;
  private ring: HTMLElement;
  private items: HTMLElement[] = [];
  private caption: HTMLElement;
  private shown: WheelMenu;
  private at = -1;
  private aim = { x: 0, y: 0 };
  private heldAt = 0;
  isOpen = false;
  constructor(
    private onPick: (i: number) => void,
    private onToggle: (open: boolean) => void,
    private menu: () => WheelMenu,
  ) {
    void ((this.caption = h('div.middle')), (this.ring = h('div.ring', {}, this.caption)), (this.el = h('div.emote-wheel.hidden', { role: 'menu', 'aria-label': 'Emotes' }, this.ring)), (this.shown = menu()), this.build());
    this.el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const i = this.items.findIndex((b) => b.contains(e.target as Node));
      this.pick(i >= 0 ? i : this.at);
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.isOpen) return;
      if (document.pointerLockElement) {
        void ((this.aim.x += e.movementX), (this.aim.y += e.movementY));
        const d = Math.hypot(this.aim.x, this.aim.y);
        if (d > RADIUS) void ((this.aim.x *= RADIUS / d), (this.aim.y *= RADIUS / d));
        this.aimAt(this.aim.x, this.aim.y);
      } else if (!this.items.some((b) => b.contains(e.target as Node))) this.aimAt(e.clientX - window.innerWidth / 2, e.clientY - window.innerHeight / 2);
    });
    void (window.addEventListener('blur', () => this.close()), this.render());
  }
  press() {
    if (this.isOpen) return this.close();
    const menu = this.menu();
    if (menu.items !== this.shown.items) void ((this.shown = menu), this.build());
    void ((this.isOpen = true), (this.heldAt = performance.now()), (this.aim = { x: 0, y: 0 }), (this.at = -1), this.el.classList.remove('hidden'), this.render(), this.onToggle(true));
  }
  release() {
    if (!this.isOpen || !this.heldAt) return;
    if (this.at >= 0) this.pick(this.at);
    else if (performance.now() - this.heldAt < TAP_MS) void ((this.heldAt = 0), this.render());
    else this.close();
  }
  click() {
    this.pick(this.at);
  }
  close() {
    if (!this.isOpen) return;
    void ((this.isOpen = false), (this.heldAt = 0), this.el.classList.add('hidden'), this.onToggle(false));
  }
  private build() {
    for (const b of this.items) b.remove();
    const all = this.shown.items;
    const slice = (Math.PI * 2) / all.length;
    this.items = all.map((e, i) => {
      const a = i * slice - Math.PI / 2;
      return h(
        'button.emote',
        { type: 'button', title: `${e.label} (${i + 1})`, 'aria-label': e.label, style: `--x:${Math.cos(a) * RADIUS}px;--y:${Math.sin(a) * RADIUS}px`, onpointermove: () => this.point(i) },
        e.emoji,
        h('span.num', {}, i + 1),
      );
    });
    void (this.ring.prepend(...this.items), this.el.setAttribute('aria-label', `${this.shown.title}s`));
  }
  private pick(i: number) {
    this.close();
    if (this.shown.items[i]) this.onPick(i);
  }
  private aimAt(x: number, y: number) {
    if (Math.hypot(x, y) < DEAD_ZONE) return this.point(-1);
    const n = this.shown.items.length;
    const a = Math.atan2(y, x) + Math.PI / 2;
    this.point(((Math.round(a / ((Math.PI * 2) / n)) % n) + n) % n);
  }
  private point(i: number) {
    if (i === this.at) return;
    void ((this.at = i), this.render());
  }
  private render() {
    this.items.forEach((b, i) => b.classList.toggle('on', i === this.at));
    const e = this.shown.items[this.at];
    const n = this.shown.items.length;
    const how = !e ? `Point at one, or 1–${n}` : this.heldAt ? 'Let go of G' : 'Click';
    this.caption.replaceChildren(h('b', {}, e?.label ?? this.shown.title), h('small', {}, how));
  }
}
