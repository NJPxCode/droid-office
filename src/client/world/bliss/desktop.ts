import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MONO, SANS } from '../../fonts';
import { tint } from '../character/crew-kit';
import { beveledBox, toonUnique } from '../toon';
import { envelope, ramp } from './score';

const { cos, sin, PI } = Math;
const { lerp } = THREE.MathUtils;
const ink = '#171239';
const ice = '#76faff';
const candy = '#ff2364';
const snow = '#f6ffff';
const gold = '#ffda40';

// One draw per moving part, including multicolour pixel art.
function part(pieces: THREE.BufferGeometry[], luminous = false) {
  const geometry = mergeGeometries(pieces)!;
  for (const piece of pieces) piece.dispose();
  const material = luminous ? new THREE.MeshBasicMaterial() : toonUnique(snow, 'enamel');
  material.vertexColors = true;
  return new THREE.Mesh(geometry, material);
}

function pixels(rows: string[], pitch: number) {
  const palette: Record<string, string> = { X: ink, W: snow, C: ice, B: '#738eff', P: candy, R: '#ab155e' };
  const strips: THREE.BufferGeometry[] = [];
  for (const [y, row] of rows.entries()) {
    for (const run of row.matchAll(/([A-Z])\1*/g)) {
      const x = (run.index + run[0].length / 2) * pitch;
      const slab = new THREE.BoxGeometry(run[0].length * pitch, pitch, pitch * 1.6);
      // Extruded cyan edge and stepped blue shadow. The tip is the pivot.
      strips.push(tint(slab.translate(x, -y * pitch, 0), ice), tint(new THREE.BoxGeometry(run[0].length * pitch, pitch, pitch * 0.4).translate(x, -y * pitch, pitch), palette[run[1]]));
    }
  }
  return part(strips, true);
}

function cursor() {
  return pixels(['X', 'XX', 'XWX', 'XWWX', 'XWWWX', 'XCWWWX', 'XCCWWWX', 'XCCWWWWX', 'XCWWWWWWX', 'XWWWWWWWWX', 'XWWWBBXXXXX', 'XWWXBWX', 'XWX XWWX', 'XX  XBWX', 'X    XWWX', '     XBBX', '      XX'], 0.083);
}

function texture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.canvas.width = width;
  ctx.canvas.height = height;
  draw(ctx);
  const map = new THREE.CanvasTexture(ctx.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

function editor(grok: boolean) {
  const map = texture(960, 440, (ctx) => {
    const accent = grok ? '#ffb468' : ice;
    ctx.fillStyle = '#101224';
    ctx.fillRect(0, 0, 960, 440);
    ctx.fillStyle = '#24243c';
    ctx.fillRect(0, 0, 960, 76);
    for (const [i, color] of ['#ff5b66', '#ffca48', '#58e885'].entries()) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(42 + i * 40, 38, 13, 0, PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#bebfd9';
    ctx.font = `500 36px ${MONO}`;
    ctx.fillText(grok ? 'cursor.ts' : 'pair.ts', 390, 50);
    ctx.fillStyle = snow;
    ctx.font = `700 104px ${SANS}`;
    ctx.fillText(grok ? 'Grok Build' : 'Cursor', 200, 212);
    if (grok) {
      ctx.beginPath();
      ctx.arc(113, 174, 48, -0.57, PI * 1.42);
      ctx.lineWidth = 12;
      ctx.strokeStyle = snow;
      ctx.stroke();
      ctx.fill(new Path2D('M50 242 L118 155 L182 102 L110 194 Z'));
    } else {
      ctx.fill(new Path2D('M111 102 L171 137 V207 L111 242 L51 207 V137 Z'));
      ctx.fillStyle = '#101224';
      ctx.fill(new Path2D('M57 140 L165 140 L111 234 L111 173 Z'));
      ctx.fillStyle = '#9699ad';
      ctx.fill(new Path2D('M111 234 L165 140 V204 Z'));
    }
    ctx.font = `500 44px ${MONO}`;
    ctx.fillStyle = '#777b9d';
    ctx.fillText('1', 54, 366);
    ctx.fillStyle = candy;
    ctx.fillText('const', 116, 366);
    ctx.fillStyle = snow;
    ctx.fillText(grok ? 'cursor =' : 'duo = [you, me]', 274, 366);
    ctx.fillStyle = accent;
    if (grok) ctx.fillText('"pointer"', 518, 366);
    const carets: [number, string, string][] = grok
      ? [[748, 'BUILD', accent]]
      : [
          [540, 'YOU', candy],
          [649, 'CURSOR', ice],
        ];
    for (const [x, label, color] of carets) {
      ctx.fillStyle = color;
      ctx.fillRect(x, 328, 6, 53);
      ctx.fillRect(x, 282, 23 + label.length * 20, 46);
      ctx.fillStyle = ink;
      ctx.font = `700 32px ${MONO}`;
      ctx.fillText(label, x + 10, 317);
    }
    ctx.fillStyle = accent;
    ctx.fillRect(0, 426, 960, 14);
  });
  const frame = new THREE.Mesh(beveledBox(3.54, 1.66, 0.16, 0.07), toonUnique('#626582', 'metal'));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(3.43, 1.57), new THREE.MeshBasicMaterial({ map }));
  screen.position.z = 0.081;
  return new THREE.Group().add(frame, screen);
}

function rocket() {
  const tube = (front: number, back: number, length: number, x: number, color: string) => tint(new THREE.CylinderGeometry(front, back, length, 32).rotateZ(-PI / 2).translate(x, 0, 0), color);
  const wing = new THREE.Shape().moveTo(-0.91, 0.24).lineTo(-1.8, 0.43).lineTo(-1.89, 0.43).lineTo(-1.82, 0.22).closePath();
  const fin = new THREE.ExtrudeGeometry(wing, { depth: 0.06, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 1 }).translate(0, 0, -0.03);
  const hull = part([
    tube(0.27, 0.27, 2.18, -0.69, snow),
    tube(0.273, 0.273, 0.34, 0.57, ink),
    tube(0.27, 0.27, 0.42, 0.95, snow),
    tube(0.34, 0.27, 0.12, 1.22, snow),
    tube(0.34, 0.34, 0.42, 1.49, snow),
    tube(0.24, 0.34, 0.26, 1.83, snow),
    tube(0.06, 0.24, 0.2, 2.06, snow),
    tube(0.272, 0.272, 0.14, -1.85, ink),
    tint(fin.clone().rotateX(PI), ink),
    tint(fin, ink),
    tube(0.052, 0.083, 0.16, -2, ink),
    ...Array.from({ length: 8 }, (_, i) => tube(0.051, 0.079, 0.16, -2, '#47465d').translate(0, 0.2 * sin((PI * i) / 4), 0.2 * cos((PI * i) / 4))),
  ]);
  const map = texture(768, 144, (ctx) => {
    const paint = ctx.createLinearGradient(0, 0, 0, 144);
    paint.addColorStop(0, '#d6edff');
    paint.addColorStop(0.44, snow);
    paint.addColorStop(1, '#c8d4ee');
    ctx.fillStyle = paint;
    ctx.fillRect(0, 0, 768, 144);
    ctx.fillStyle = '#06234b';
    ctx.font = `600 106px ${SANS}`;
    ctx.scale(1.68, 1);
    ctx.fillText('SPACE', 0, 119, 326);
    ctx.fill(new Path2D('M334 42 H358 L441 119 H412 Z'));
    ctx.fill(new Path2D('M322 119 Q370 51 457 10 Q390 53 349 119 Z'));
  });
  // Wrap the lettering around the first stage so it follows the hull on liftoff.
  const wrap = new THREE.CylinderGeometry(0.273, 0.273, 1.88, 24, 1, true, -0.73, 1.46).rotateZ(-PI / 2);
  const uv = wrap.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), 1 - uv.getX(i));
  const decal = new THREE.Mesh(wrap, new THREE.MeshBasicMaterial({ map }));
  decal.position.x = -0.65;
  const flame = part(
    [
      tube(0.24, 0, 1.74, -0.87, '#ff461d'),
      tube(0.17, 0, 1.21, -0.62, gold).translate(0, 0, 0.12),
      tube(0.09, 0, 0.77, -0.39, snow).translate(0, 0, 0.22),
      ...[-1, 1].map((side) =>
        tube(0.046, 0, 0.94, -0.65, gold)
          .rotateZ(side * 0.1)
          .translate(-0.27, -side * 0.16, 0),
      ),
    ],
    true,
  );
  flame.position.x = -2.075;
  return { group: new THREE.Group().add(hull, decal, flame), flame };
}

function recycleBin() {
  const can = part([
    tint(new THREE.CylinderGeometry(0.59, 0.43, 1.09, 24), '#b6ddff'),
    tint(new THREE.CylinderGeometry(0.64, 0.64, 0.115, 24).translate(0, 0.51, 0), '#6d88e3'),
    tint(new THREE.CylinderGeometry(0.47, 0.47, 0.11, 24).translate(0, -0.51, 0), '#6d88e3'),
    tint(new THREE.CircleGeometry(0.58, 24).rotateX(-PI / 2).translate(0, 0.573, 0), ink),
  ]);
  const arrow = new THREE.Shape().moveTo(-0.17, -0.06).lineTo(0.06, -0.06).lineTo(0.06, -0.14).lineTo(0.22, 0).lineTo(0.06, 0.14).lineTo(0.06, 0.06).lineTo(-0.17, 0.06).closePath();
  const logo = part([tint(new THREE.CircleGeometry(0.416, 32).translate(0, 0, 0.57), '#093d4a'), ...[0, 1, 2].map((i) => tint(new THREE.ShapeGeometry(arrow).translate(0, -0.215, 0.575).rotateZ((i * PI * 2) / 3), '#8bff42'))], true);
  const lid = part([tint(new THREE.CylinderGeometry(0.56, 0.66, 0.14, 24).translate(0, 0.07, 0.53), '#56ec89'), tint(new THREE.BoxGeometry(0.35, 0.12, 0.1).translate(0, 0.18, 0.53), ice)]);
  lid.position.set(0, 0.59, -0.53);
  return { group: new THREE.Group().add(can, logo, lid), lid };
}

function bumper() {
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.115 : 0.25;
    const x = sin((i * PI) / 5) * r;
    const y = cos((i * PI) / 5) * r;
    if (i) star.lineTo(x, y);
    else star.moveTo(x, y);
  }
  return part(
    [
      tint(new THREE.CylinderGeometry(0.41, 0.46, 0.2, 32).rotateX(PI / 2), ink),
      tint(new THREE.TorusGeometry(0.405, 0.044, 8, 32).translate(0, 0, 0.1), ice),
      tint(new THREE.CircleGeometry(0.325, 32).translate(0, 0, 0.11), candy),
      tint(new THREE.ShapeGeometry(star).translate(0, 0, 0.12), gold),
    ],
    true,
  );
}

function chromeBall() {
  // Paint the curved reflection of the stage horizon under the live key light.
  const geo = new THREE.SphereGeometry(0.26, 32, 32);
  const normal = geo.getAttribute('normal');
  const colors = new Float32Array(normal.count * 3);
  const color = new THREE.Color();
  for (let i = 0; i < normal.count; i++) {
    const y = normal.getY(i);
    color.set(y > 0.68 ? ice : y > 0.5 ? snow : y > 0.06 ? '#91c5fd' : y > -0.2 ? ink : y > -0.57 ? '#6974b7' : '#ff9add');
    color.toArray(colors, 3 * i);
  }
  const material = toonUnique(snow, 'metal');
  material.vertexColors = true;
  material.emissive.set('#191a3a');
  const ball = new THREE.Mesh(geo.setAttribute('color', new THREE.BufferAttribute(colors, 3)), material);
  ball.add(new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 8).translate(-0.1, 0.12, 0.192), new THREE.MeshBasicMaterial({ color: snow })));
  return ball;
}

// Ball centres at contact, one segment per beat. Drop away from the top
// bumper and rebound off the two wings above the dancers' heads.
const contacts = [
  [0, 2.67],
  [-2.42, 3.08],
  [0, 3.72],
  [2.42, 3.08],
  [-2.42, 3.08],
  [0, 3.72],
  [2.42, 3.08],
  [-2.42, 3.08],
  [0, 4.9],
];
function bounce(position: THREE.Vector3, b: number) {
  const i = Math.min(7, Math.floor(b));
  const u = b - i;
  const [x, y] = contacts[i];
  const [toX, toY] = contacts[i + 1];
  position.set(lerp(x, toX, u), lerp(y, toY, u) + 0.83 * u * (1 - u), 0.42 + 0.16 * sin(PI * b));
}

export const dragOffset = (seconds: number) => 0.87 * envelope(seconds, 23.45, 25.8, 26.25, 26.93);

export class DesktopAct {
  readonly group = new THREE.Group();
  private readonly arrow = cursor();
  private readonly heart = pixels([' RR   RR ', 'RWWR RWWR', 'RWPPPPWPR', 'RPPPPPPPR', ' RPPPPPR', '  RPPPR', '   RPR', '    R'], 0.08);
  private readonly ship = rocket();
  private readonly initial = editor(false);
  private readonly replacement = editor(true);
  private readonly bin = recycleBin();
  private readonly tether = new THREE.Mesh(new THREE.BoxGeometry(1, 0.028, 0.028), new THREE.MeshBasicMaterial({ color: ice }));
  private readonly desktop = new THREE.Group().add(this.arrow, this.heart, this.ship.group, this.initial, this.replacement, this.bin.group, this.tether);
  private readonly ball = chromeBall();
  private readonly bumpers = [bumper()];
  private readonly arcade = new THREE.Group();

  constructor() {
    const first = this.bumpers[0];
    this.bumpers.push(first.clone(), first.clone());
    this.bumpers[0].position.set(-3.12, 3, 0.36);
    this.bumpers[1].position.set(0, 4.43, 0.36);
    this.bumpers[2].position.set(3.12, 3, 0.36);
    this.arcade.add(this.ball, ...this.bumpers);
    this.group.add(this.desktop, this.arcade);
    this.update(0, -1, false);
  }

  update(seconds: number, beat: number, soft: boolean): void {
    this.desktop.visible = seconds >= 10.7 && seconds < 29.8;
    this.arcade.visible = beat >= 152 && beat < 160;
    this.group.visible = this.desktop.visible || this.arcade.visible;
    const motion = soft ? 0.18 : 1;
    if (this.arcade.visible) {
      const b = beat - 152;
      const pop = envelope(b, 0, 0.4, 7.44, 8);
      for (const [i, bumper] of this.bumpers.entries()) {
        const hit = Math.exp(-7 * ((b + 2 - i) % 3));
        bumper.scale.setScalar(pop * (1 + 0.19 * hit * motion));
        bumper.rotation.z = 0.35 * sin(PI * b) * motion;
      }
      bounce(this.ball.position, b);
      this.ball.scale.setScalar(pop);
      this.ball.rotation.z = cos(PI * b) * 0.19 * motion;
    }
    if (this.desktop.visible) this.animateCursor(seconds, beat, motion);
  }

  private animateCursor(t: number, beat: number, motion: number) {
    const { arrow, heart, ship, bin, tether, initial, replacement } = this;
    const bob = sin(PI * beat) * motion;
    const court = ramp(t, 14.7, 15.9);
    const board = ramp(t, 19.28, 19.92);
    const launch = ramp(t, 20.04, 21.33);
    const drop = ramp(t, 21.64, 22.8);
    const undo = ramp(t, 26.25, 27.24);
    const pull = envelope(t, 23.35, 25.77, 26.25, 26.88);

    heart.visible = t > 15 && t < 18.55;
    heart.scale.setScalar(envelope(t, 15, 15.55, 18.1, 18.55) * (1 + 0.15 * bob));
    heart.position.set(1.01, 3.93 + 0.16 * sin((PI * beat) / 2), 0.44);

    // Lock the editor to the launch vehicle only once it has docked.
    const shipScale = envelope(t, 18.43, 18.99, 21.12, 21.39);
    ship.group.visible = shipScale > 0;
    const xShip = 1.93 + 4.4 * launch;
    const yShip = 3.11 + 4.3 * launch;
    const tilt = 0.23 + 0.57 * launch;
    ship.group.scale.setScalar(shipScale);
    ship.group.position.set(xShip, yShip, 0.13);
    ship.group.rotation.z = tilt;
    ship.flame.scale.x = (0.2 + 1.55 * ramp(t, 19.82, 20.28)) * (1 + 0.21 * bob);
    initial.visible = t > 15.22 && t < 21.1;
    initial.scale.setScalar(ramp(t, 15.22, 15.67) * (1 - 0.49 * board));
    initial.position.set(lerp(-1.61, xShip - 0.75 * sin(tilt), board), lerp(3.51 + 0.05 * bob, yShip + 0.75 * cos(tilt), board), 0.29);
    initial.rotation.set(-0.08, 0.12 * (1 - board), tilt * board);
    replacement.visible = t > 21.11 && t < 23.51;
    replacement.scale.setScalar(envelope(t, 21.11, 21.6, 23.09, 23.51));
    replacement.position.set(-1.14, 3.61 + 1.43 * (1 - ramp(t, 21.11, 21.64)), 0.34);
    replacement.rotation.y = 0.17;

    const reach = ramp(t, 22.74, 23.35);
    // Park the pointer at the far rim, leaving the recycling mark visible.
    const sweep = -2.9 + 3.65 * ramp(t, 10.7, 12.3) - 2.8 * ramp(t, 12.6, 14.65);
    const x = t < 21.64 ? lerp(sweep, 0.85, court) : -0.41 + 1.32 * drop - 0.39 * reach + 2.61 * pull - 3.4 * undo + 2.37 * ramp(t, 27.4, 29.45);
    const y = t < 21.64 ? 3.74 - 0.62 * court + 0.12 * bob : 3.26 - 0.55 * drop - 0.48 * reach + 1.61 * pull + 1.44 * undo + 0.06 * bob;
    const size = (1.18 - 0.46 * court) * envelope(t, 10.7, 11.35, 29.15, 29.8) * (1 - ramp(t, 18.36, 18.91) + drop);
    arrow.visible = size > 0;
    arrow.position.set(x, y, 0.72);
    arrow.scale.setScalar(size * (1 + 0.62 * undo));
    arrow.rotation.set(0.13 * bob, 0.43 * sin((beat * PI) / 2) * motion, 0.09 * bob + 2 * PI * undo * (motion === 1 ? 1 : 0));

    bin.group.visible = t >= 22 && t < 27.8;
    bin.group.scale.setScalar(envelope(t, 22, 22.65, 26.73, 27.8));
    bin.group.position.set(2.84, 3.02 + 0.08 * bob, 0);
    bin.group.rotation.set(0.19, -0.15, 0.07 * bob + 0.71 * undo);
    bin.lid.rotation.x = -1.51 * envelope(t, 23.45, 24.55, 26.22, 26.71);
    tether.visible = pull > 0;
    const hand = 0.48 + dragOffset(t);
    tether.scale.set(Math.hypot(x - hand, y - 2.1), pull, pull);
    tether.position.set((x + hand) / 2, (y + 2.1) / 2, 0.69);
    tether.rotation.z = Math.atan2(y - 2.1, x - hand);
  }
}
