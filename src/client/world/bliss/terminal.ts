import * as THREE from 'three';
import { MONO, SANS } from '../../fonts';
import { prop } from '../props';
import { restyle, toonUnique } from '../toon';
import { envelope, ramp, type Score } from './score';

// All display graphics are local. Texture uploads occur only on a cue change.
const cues = [
  [0, 'Welcome back'],
  [3.4, 'bliss'],
  [7.78, 'desktop'],
  [11.44, 'Hands off'],
  [15.24, 'pair.ts'],
  [18.36, 'LAUNCH'],
  [20.65, 'ACQUIRED'],
  [22.1, 'pointer.sys'],
  [25.78, 'Ctrl + Z'],
  [27.4, 'Restored'],
  [30, 'Go outside?'],
  [35, 'Would you like help?'],
  [37.38, 'Close all'],
  [47.34, 'bliss'],
  [52.15, 'bliss.exe'],
  [59.54, 'DANCE'],
  [66.24, 'Review changes'],
  [68.4, 'Yes to all'],
  [70.14, 'PINBALL'],
  [74, 'Macrohard'],
  [77.42, 'Night shift'],
  [81.02, 'Connected'],
  [83.48, 'GLOW'],
  [86.94, 'GO'],
  [89, 'Be happy?'],
  [94, 'Would you like help?'],
  [96.46, 'Close all'],
  [106.36, 'bliss'],
  [111.23, 'my first mouse'],
  [116.38, 'Yellowstone'],
  [120.26, 'I can’t'],
  [123.38, 'You can'],
  [126, 'OUTSIDE'],
  [133.38, 'bliss.exe'],
  [139.76, 'Close all'],
  [150.38, 'bliss'],
  [154.54, 'Close all'],
  [165.38, 'bliss'],
  [170.3, 'shutdown'],
  [176.5, 'off'],
] as const;
export function cueAt(t: number) {
  for (let i = cues.length - 1; i > 0; i--) if (t >= cues[i][0]) return cues[i][1];
  return cues[0][1];
}
type Cue = ReturnType<typeof cueAt>;
function paint(ctx: CanvasRenderingContext2D, cue: Cue) {
  const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  };
  const label = (text: string, y: number, size: number, color = '#fff', x = 512, style = '700', family = SANS) => {
    ctx.font = `${style} ${size}px ${family}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y, 920);
  };
  const backdrop = (from: string, to: string) => {
    const g = ctx.createLinearGradient(0, 0, 0, 768);
    g.addColorStop(0, from);
    g.addColorStop(1, to);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1024, 768);
  };
  rect(0, 0, 1024, 768, '#02030b');
  if (cue === 'shutdown' || cue === 'off') {
    if (cue === 'off') return;
    label('It’s now safe to turn off', 345, 62, '#ff9649');
    label('your computer.', 422, 62, '#ff9649');
    return;
  }
  if (cue === 'Welcome back' || cue === 'bliss' || cue === 'desktop') {
    backdrop('#0a4ad4', '#92e6ff');
    for (const [x, y, r, c] of [
      [248, 1250, 760, '#7ac324'],
      [885, 1480, 904, '#439927'],
    ] as const) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = c;
      ctx.fill();
    }
    label(cue === 'Welcome back' ? cue : 'bliss', 342, cue === 'Welcome back' ? 104 : 245, '#1548b6', 507, 'italic 800');
    label(cue === 'Welcome back' ? cue : 'bliss', 332, cue === 'Welcome back' ? 104 : 245, '#fff', 512, 'italic 800');
    if (cue !== 'Welcome back') {
      label('✳', 247, 90, '#ff782e', 859);
      label('anabology   /   WINDOWS XP', 411, 37, '#fff', 512, '600', MONO);
    }
    rect(0, 714, 1024, 54, '#124adb');
    rect(0, 714, 172, 54, '#3bad35', 12);
    label('start', 753, 38, 'white', 86, 'italic 800');
    label('DROID OFFICE', 751, 26, 'white', 865, '600', MONO);
    return;
  }
  const dialog = ['Go outside?', 'Be happy?', 'Would you like help?', 'Review changes', 'Yes to all', 'Close all'].includes(cue);
  if (dialog) {
    backdrop('#284df9', '#7dc7ff');
    rect(60, 112, 904, 416, '#113399', 23);
    rect(60, 100, 904, 416, '#164ef0', 23);
    rect(70, 165, 884, 341, '#fff8e7', 4);
    label('Droid Office', 145, 33, '#fff', 189);
    rect(898, 110, 46, 46, '#e9481d', 8);
    label('×', 148, 45, '#fff', 921);
    label(cue, 303, cue.length > 14 ? 71 : 94, '#11205f');
    rect(318, 366, 388, 93, '#1754c3', 13);
    rect(324, 372, 376, 81, '#e4faff', 10);
    label(cue === 'Review changes' ? 'Review' : cue === 'Close all' ? 'Close' : 'Yes', 433, 51, '#152e75');
    return;
  }
  const coding = cue === 'pair.ts' || cue === 'pointer.sys' || cue === 'LAUNCH' || cue === 'ACQUIRED';
  backdrop(coding ? '#070b20' : '#161044', coding ? '#172749' : '#311674');
  for (let i = 0; i < 1024; i += 64) rect(i, 0, 1, 768, '#8a9dd533');
  for (let i = 0; i < 768; i += 64) rect(0, i, 1024, 1, '#8a9dd533');
  if (!coding) label('DROID OFFICE   ✳   AFTER HOURS', 85, 29, '#7cecff', 512, '600', MONO);
  if (coding) {
    const cmd = cue === 'pair.ts' ? '02   •   ONLINE' : cue === 'LAUNCH' ? 'SPACEX   /   PAYLOAD  01' : cue === 'ACQUIRED' ? 'ACQUISITION COMPLETE' : 'pointer.sys';
    label(cmd, 80, 37, '#fff', 512, '600', MONO);
    for (let i = 0; i < 15; i++) {
      const x = 42 + (i % 4) * 24;
      rect(x, 233 + 29 * i, 88 + (i % 3) * 22, 10, i % 2 ? '#446083' : '#225888', 3);
      rect(x + 162, 233 + 29 * i, 40 + (i % 5) * 33, 10, '#785887', 3);
    }
    return;
  }
  const accent = cue === 'I can’t' || cue === 'my first mouse' ? '#89bcff' : cue === 'Macrohard' ? '#ff785d' : '#9bff56';
  label(cue, cue === 'Hands off' ? 472 : 319, 143, accent, 512, '800');
  if (cue !== 'Hands off')
    label(
      cue === 'Macrohard' ? 'SLEEP MODE   /   z z z' : cue === 'Night shift' ? '02 : 00   •   ONLINE' : cue === 'Connected' ? 'AGENT  01    ⇄    AGENT  02' : cue === 'Yellowstone' ? '44° N    110° W' : '◆    ◆    ◆',
      420,
      42,
      '#fff',
      512,
      '600',
      MONO,
    );
}

export class Terminal {
  readonly group = new THREE.Group();
  readonly tube = new THREE.Group();
  private readonly picture = document.createElement('canvas');
  private readonly texture = new THREE.CanvasTexture(this.picture);
  private readonly windows: THREE.Mesh[] = [];
  private current?: Cue;
  constructor() {
    this.picture.width = 1024;
    this.picture.height = 768;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    const crt = prop('bliss-crt');
    if (!crt) throw new Error('Missing concert terminal');
    restyle(crt, (m) => (m.name === 'BlissLED' ? new THREE.MeshBasicMaterial({ color: 0x62ffd7 }) : toonUnique(m.color, m.metalness > 0.5 ? 'metal' : 'enamel')));
    crt.position.y = -2.4;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(4, 3), new THREE.MeshBasicMaterial({ map: this.texture }));
    screen.position.z = 0.722;
    this.tube.add(crt, screen);
    this.group.add(this.tube);
    const pane = new THREE.PlaneGeometry(3, 2.25);
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(pane, screen.material);
      this.windows.push(m);
      this.group.add(m);
    }
  }
  update(s: Score) {
    const { b, time, daylight, soft, geyser } = s;
    const cue = cueAt(time);
    if (cue !== this.current) {
      paint(this.picture.getContext('2d')!, cue);
      this.current = cue;
      this.texture.needsUpdate = true;
    }
    const late = ramp(b, 364, 368);
    const intro = 1 - ramp(b, 9, 16);
    const consoleUp = envelope(b, 63, 66, 79, 84) + envelope(b, 191, 194, 207, 211);
    const vanish = Math.max(daylight, geyser, envelope(b, 269, 272, 297, 304), envelope(b, 332, 338, 365, 368));
    this.tube.position.set(0, 3.25 + intro * 1.1 + consoleUp * 0.55 + vanish * 7 - late * 0.65, -5.4);
    this.tube.rotation.y = soft ? 0 : Math.sin(s.time * 0.69) * 0.09 * (1 - late) + vanish * 1.75;
    this.tube.scale.setScalar((1.63 + intro * 0.28 + consoleUp * 0.24 + 0.05 * s.kick) * (1 - vanish * 0.99));
    this.tube.visible = vanish < 0.97;
    // A cascade of dialogs closes outward on each refrain. The second half
    // of each refrain leaves the horizon clear for the landscape reveal.
    let scatter = 0;
    for (const at of [80, 96, 208, 224, 304, 320, 336, 352]) scatter += envelope(b, at - 3, at, at + 2, at + 6);
    const wall = Math.max(scatter, envelope(b, 106, 115, 138, 144), envelope(b, 268, 272, 300, 305), envelope(b, 6, 12, 18, 23));
    for (let i = 0; i < this.windows.length; i++) {
      const m = this.windows[i];
      m.visible = wall > 0.002 && (!soft || i < 6);
      if (!m.visible) continue;
      const a = i * 2.4 + b * (soft ? 0.013 : 0.089);
      const side = i % 2 ? 1 : -1;
      const fly = scatter * ((i % 5) + 1) * 0.33 * (soft ? 0.2 : 1);
      m.position.set(side * (5.6 + Math.sin(a) * 1.6 + (i % 4) * 1.22 + fly * 2.6), 3.1 + Math.cos(a) * 2.4 + (i % 4) * 1.7, -10 + (i % 7) * 1.32 + fly * 1.95);
      m.rotation.set(0.14 * Math.sin(a), -side * 0.56 + 0.21 * Math.cos(a), 0.28 * Math.sin(a) + side * fly * 0.4);
      m.scale.setScalar((0.7 + (i % 3) * 0.31) * wall);
    }
  }
}
