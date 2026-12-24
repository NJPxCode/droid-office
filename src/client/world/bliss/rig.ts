import * as THREE from 'three';
import { prop } from '../props';
import { restyle, toonUnique } from '../toon';
import { seed } from './landscape';
import { envelope, ramp, type Score } from './score';

const { sin, cos, PI } = Math;
const TAU = 2 * PI;
// Fan lights have a soft cone, a hot filament and distance falloff. They're
// transparent, depth-tested geometry, so the performers can eclipse the lights.
function fan(color: THREE.Color) {
  const material = new THREE.ShaderMaterial({
    uniforms: { color: { value: color }, gain: { value: 1 } },
    transparent: true,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `varying vec2 v;
    void main(){
      v=uv;
      vec3 p=position;
      p.x*=.04+uv.y;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
    }`,
    fragmentShader: `varying vec2 v;
    uniform vec3 color;
    uniform float gain;
    void main(){
      float a=abs(v.x-.5)*2.;
      float i=.26*pow(max(0.,1.-a*a),3.)+.78*exp(-a*63.);
      gl_FragColor=vec4(color*gain*i*(1.-v.y)*(1.-v.y)/(.19+v.y),1.);
    }`,
  });
  return material;
}

function pulseMaterial() {
  return new THREE.MeshBasicMaterial({ color: 0xffffff });
}

export class LightRig {
  readonly group = new THREE.Group();
  readonly cyan = new THREE.Color();
  readonly pink = new THREE.Color();
  readonly lamps = [new THREE.PointLight(0xffffff, 10, 12, 1.4), new THREE.PointLight(0xffffff, 10, 12, 1.4)];
  private readonly fans = [fan(this.cyan), fan(this.pink)];
  private readonly beams: THREE.Mesh[] = [];
  private readonly halo: THREE.Mesh[] = [];
  private readonly rails = [pulseMaterial(), pulseMaterial()];
  private readonly meters = new THREE.InstancedMesh(new THREE.BoxGeometry(0.27, 1, 0.27).translate(0, 0.5, 0), pulseMaterial(), 96);
  private readonly tmp = new THREE.Object3D();
  private readonly color = new THREE.Color();
  private readonly fireflies: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  constructor() {
    this.group.add(this.meters);
    this.meters.frustumCulled = false;
    const shaft = new THREE.PlaneGeometry(1.65, 15).translate(0, 7.5, 0);
    for (let i = 0; i < 28; i++) {
      const m = new THREE.Mesh(shaft, this.fans[i % 2]);
      m.frustumCulled = false;
      this.beams.push(m);
      this.group.add(m);
    }
    const ring = new THREE.TorusGeometry(1, 0.008, 6, 128);
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(ring, this.rails[i % 2]);
      this.halo.push(m);
      this.group.add(m);
    }
    const sparks = new THREE.BufferGeometry();
    const points = [];
    for (let i = 0; i < 3900; i++) points.push(seed(i), seed(i + 4000), seed(i + 8000));
    sparks.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    this.fireflies = new THREE.Points(
      sparks,
      new THREE.ShaderMaterial({
        uniforms: { beat: { value: 0 }, strength: { value: 0 }, spring: { value: 0 }, big: { value: 0 }, cyan: { value: this.cyan }, pink: { value: this.pink } },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        vertexShader: `uniform float beat,strength,spring,big;
      uniform vec3 cyan,pink;
      varying vec3 tint;
      void main(){
        float a=6.283*position.x;
        float z=position.z;
        vec3 p;
        float f=fract(position.y+beat*.028);
        float size=.8+z*2.;
        if(spring>.1){
          // Mist jets rise from the mineral pool, then drift downwind.
          f=fract(position.y+beat*.095);
          p=vec3((z<.5?-1.:1.)*5.6+cos(a)*f*z*3.,(5.+z*5.)*f+.8,-6.+sin(a)*2.);
          size=13.+112.*f*z;
          tint=vec3(.026,.051,.055)*sin(3.14159*f);
        }else if(big>.1 && z>.32){
          float cycle=floor(position.x*6.);
          f=fract((beat+cycle*1.5)*.125);
          float r=10.*(1.-exp(-f*3.))*z;
          p=vec3((cycle-2.5)*6.+sin(a*6.)*r,5.+mod(cycle,2.)*4.+cos(a*6.)*r-8.*f*f,-11.+position.y*4.);
          size*=1.9;
          tint=mix(cyan,pink,fract(z*11.))*3.*(1.-f);
        }else{
          p=vec3(cos(a+beat*.016),0.,sin(a+beat*.016))*(2.3+z*16.);
          p.y=13.*f-.7;
          size*=1.5;
          tint=mix(cyan,pink,z)*sin(3.14159*f)*(.2+strength);
        }
        vec4 mv=modelViewMatrix*vec4(p,1.);
        gl_PointSize=clamp(size*11./max(.1,-mv.z),1.,128.);
        gl_Position=projectionMatrix*mv;
      }`,
        fragmentShader: `varying vec3 tint;
      void main(){vec2 p=gl_PointCoord-.5;gl_FragColor=vec4(tint*pow(max(0.,1.-dot(p,p)*4.),3.),1.);}`,
      }),
    );
    this.fireflies.frustumCulled = false;
    this.group.add(this.fireflies);
  }
  update(s: Score, inOffice: boolean) {
    const { b, daylight: day, kick, clap, energy, finale, soft, geyser } = s;
    const t = soft ? b * 0.15 : b;
    const hot = 0.57 * envelope(b, 38, 40, 43, 47) + envelope(b, 118, 128, 142, 150) + envelope(b, 165, 175, 188, 192) + envelope(b, 284, 288, 300, 305);
    this.cyan.setHSL(0.52 + hot * 0.31 + 0.03 * cos(t * 0.16), 0.94, 0.56);
    this.pink.setHSL(0.83 + 0.12 * sin(t * 0.12) + hot * 0.17, 1, 0.6);
    const power = (1 - day * 0.88 + day * finale * 0.54) * (soft ? 0.23 : 1);
    for (let i = 0; i < 2; i++) {
      const bulb = this.lamps[i];
      const side = i ? -1 : 1;
      const color = i ? this.pink : this.cyan;
      bulb.color.copy(color);
      // Fade the lamps to black at shutdown, keeping the shader light count fixed.
      bulb.intensity = (inOffice ? 32 : 15) * (0.42 + energy * 0.54 + (i ? clap : kick) * 0.79) * (1 - ramp(b, 365, 368));
      bulb.position.set(side * (3 + sin(t * 0.79)), 2.7 + cos(t * 0.33), 0.4 + 1.9 * sin(t * 0.41 + side));
      this.fans[i].uniforms.gain.value = power * (0.28 + energy * 0.53 + kick * 1.24 + clap * 0.34);
      this.rails[i].color.copy(color).multiplyScalar(1.25 + kick * 2.8 + day);
    }
    for (let i = 0; i < this.beams.length; i++) {
      const m = this.beams[i];
      const side = i % 2 ? 1 : -1;
      const j = i >> 1;
      const far = j >= 7;
      m.visible = geyser < 0.3 && (day < 0.8 || finale > 0.3) && (!soft || j < 3);
      m.position.set(side * (far ? 5.2 : 3.7), 0.09, far ? -6.2 : -2.95);
      m.rotation.set(far ? -0.42 : -0.09, side * 0.28 * sin(t * 0.47), side * (0.92 - 0.21 * (j % 7) + 0.38 * sin(t * 0.43 + Math.floor(j / 7) * PI)));
      m.scale.x = far ? 0.28 : 1;
    }
    for (let i = 0; i < this.halo.length; i++) {
      const m = this.halo[i];
      const floor = i < 4;
      m.visible = geyser < 0.38 && (day < 0.8 || finale > 0.4);
      const r = floor ? 1.5 + i * 1.44 : 5.6 + 0.63 * (i - 4) + s.giant * 1.75;
      m.position.set(0, floor ? 0.03 + i * 0.008 : 2.65, floor ? 0 : -6 - (i - 4) * 1.41);
      m.scale.setScalar(r + 0.074 * kick);
      m.rotation.set(floor ? -PI / 2 : 0.39 * sin(0.17 * t + i), floor ? 0 : 0.3 * cos(t * 0.23 + i * 0.72), 0);
    }
    this.meters.visible = day < 0.8 || finale > 0.4;
    if (this.meters.visible) {
      for (let i = 0; i < this.meters.count; i++) {
        const a = (i / 95 - 0.5) * PI * 1.35;
        const pulse = 0.5 + 0.5 * sin(a * 11 + t * 1.55) * cos(t * 0.41 + a * 15);
        const h = (0.55 + energy * 4 * pulse + kick * (i % 3 === 1 ? 1.5 : 0.52)) * (1 - day * 0.52);
        this.tmp.position.set(sin(a) * 9, 0, -cos(a) * 9 - 2);
        this.tmp.scale.y = h;
        this.tmp.rotation.y = -a;
        this.tmp.updateMatrix();
        this.meters.setMatrixAt(i, this.tmp.matrix);
        this.meters.setColorAt(
          i,
          this.color
            .copy(this.cyan)
            .lerp(this.pink, 0.5 + 0.5 * sin(a * 5 + t * 0.32))
            .multiplyScalar(0.075 + pulse * 0.36 + kick * 0.57),
        );
      }
      this.meters.instanceMatrix.needsUpdate = true;
      this.meters.instanceColor!.needsUpdate = true;
    }
    const u = this.fireflies.material.uniforms;
    u.beat.value = t;
    u.strength.value = energy + kick;
    u.spring.value = geyser;
    u.big.value = soft ? 0 : finale;
  }
}

// Hardware from the office escapes its desk grid on the instrumental breaks.
export class Orbit {
  readonly group = new THREE.Group();
  constructor() {
    for (let i = 0; i < 12; i++) {
      const obj = prop(['task-chair', 'workbench', 'jukebox'][i % 3]);
      if (obj) this.group.add(restyle(obj, (m) => toonUnique(m.color, m.metalness > 0.5 ? 'metal' : 'paint')));
    }
  }
  update({ b, soft, kick }: Score) {
    const height = envelope(b, 101, 112, 125, 128) + envelope(b, 271, 275, 299, 305) + envelope(b, 314, 323, 336, 344);
    this.group.visible = height > 0;
    if (!this.group.visible) return;
    this.group.children.forEach((item, i) => {
      const a = (i / 12) * TAU + b * (soft ? 0.011 : 0.077);
      item.position.set(sin(a) * 9, 5.46 + sin(a * 3) * 1.86 + kick * 0.22, cos(a) * 4.2 - 3.8);
      item.scale.setScalar(height * 1.25);
      item.rotation.set(soft ? 0.16 : sin(a) * 1.3, a * 2, soft ? 0.14 : a);
    });
  }
}

// The keyboard becomes a bank of independent stage lifts on the undo cue.
// Keeping the feet and the keycap on one height track avoids sliding landings.
export class Keycaps {
  readonly group = new THREE.Group();
  constructor() {
    const base = new THREE.BoxGeometry(1.83, 1, 1.52).translate(0, -0.5, 0);
    const keytop = new THREE.BoxGeometry(1.88, 0.11, 1.58).translate(0, -0.055, 0);
    const face = new THREE.PlaneGeometry(1.68, 0.46);
    const rubber = toonUnique('#212651', 'rubber');
    for (const label of ['Z', 'Ctrl', 'Shift', 'Esc', 'Alt']) {
      const key = new THREE.Group();
      const canvas = document.createElement('canvas');
      canvas.width = 384;
      canvas.height = 104;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#182345';
      ctx.fillRect(0, 0, 384, 104);
      ctx.font = '600 76px monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#edfcff';
      ctx.fillText(label, 192, 81);
      const map = new THREE.CanvasTexture(canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      const text = new THREE.Mesh(face, new THREE.MeshBasicMaterial({ map }));
      text.position.set(0, -0.36, 0.766);
      key.add(new THREE.Mesh(base, rubber), new THREE.Mesh(keytop, new THREE.MeshBasicMaterial({ color: label === 'Ctrl' || label === 'Z' ? 0x66ffec : 0x9656ff })), text);
      this.group.add(key);
    }
  }
  update(s: Score, platforms: THREE.Object3D[]) {
    const { b, soft } = s;
    const appear = envelope(s.time, 25.47, 26.36, 28.2, 29.7) + envelope(b, 114, 118, 124, 128) + envelope(b, 279, 285, 300, 304);
    this.group.visible = appear > 0;
    if (!this.group.visible) return;
    this.group.children.forEach((key, i) => {
      const p = platforms[i].position;
      const depress = b < 64 && i < 2 ? envelope(s.time, 26.4, 26.6, 26.69, 26.99) : 0;
      const y = appear * (0.78 + (soft ? 0.04 : 0.24) * sin(PI * (b * 0.5 + p.x * 0.23)) - 0.42 * depress);
      p.y = y;
      key.position.set(p.x, p.y, p.z);
    });
  }
}
