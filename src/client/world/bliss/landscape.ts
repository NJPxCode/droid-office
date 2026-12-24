import * as THREE from 'three';
import type { Score } from './score';

const noise = /* glsl */ `
float hash(vec2 p) {
  vec3 p3 = fract(p.xyx * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 p) {
  vec2 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
float cloud(vec2 p) {
  mat2 r=mat2(1.6,1.2,-1.2,1.6);
  return .53*noise(p)+.27*noise(r*p)+.13*noise(r*r*p)+.07*noise(r*r*r*p);
}
`;
const atmosphere = /* glsl */ `
uniform float t, day, dusk, steam, beat, drive, kick;
uniform vec3 lime, berry;
varying vec3 pos;
`;
const sky = /* glsl */ `
${atmosphere}
${noise}
void main(){
  vec3 d=normalize(pos-cameraPosition);
  float h=clamp(d.y,0.,1.);
  vec2 uv=d.xz/(.09+h)*1.6;
  float n=cloud(uv+.035*t);
  vec3 low=mix(vec3(.24,.56,.93),vec3(1.1,.25,.09),dusk);
  vec3 high=mix(vec3(.001,.048,.60),vec3(.07,.025,.30),dusk);
  vec3 c=mix(low,high,1.-exp(-6.1*h));
  vec3 sun=normalize(vec3(.4,.29-dusk*.125,-1));
  float s=length(d-sun);
  c+=vec3(1.,.74,.45)*(.009/(.019+s*s)+1.8*(1.-smoothstep(.079,.082,s)));
  vec3 white=mix(vec3(.25,.44,.76),vec3(1.12,1.18,1.29),smoothstep(.51,.76,n));
  c=mix(c,white*mix(vec3(1),vec3(1,.49,.46),dusk),smoothstep(.53,.68,n)*smoothstep(.0,.19,h));
  vec3 night=vec3(.001,.001,.012)+berry*.12*exp(-h*4.);
  float aurora=sin(d.x*7.+n*1.7+h*6.+t*.18);
  night+=mix(lime,berry,.5+.5*aurora)*(.16+.14*drive)*pow(n,2.)*(.45+.55*aurora*aurora);
  vec2 st=d.xy*230./max(.42,abs(d.z));
  float star=hash(floor(st));
  night+=step(.986,star)*(1.-smoothstep(.03,.4,length(fract(st)-.5)))*(.62+.5*sin(star*1810.+t));
  gl_FragColor=vec4(mix(night,c,day),1.);
}`;
const terrain = /* glsl */ `
float heightAt(vec2 p){
  float d=length(p);
  float a=sin(.137*p.x+.047*p.y+t*.054)+.72*cos(.21*p.y-.11*p.x)+.52*sin(.34*p.y+.04*p.x);
  float ridges=smoothstep(13.,48.,d)*(.68+1.25*noise(p*.12)+.42*noise(p*.51));
  return smoothstep(5.,19.,d)*((1.44*a+.73)*day+drive*sin(d*1.8-beat*1.57)*.44*(1.-day))
      +ridges*(1.+day+steam*4.3)-.025;
}`;
const floor = /* glsl */ `
${atmosphere}
${noise}
void main(){
  vec2 p=pos.xz;
  float d=length(p);
  vec3 norm=normalize(cross(dFdx(pos),dFdy(pos)));
  float light=max(.0,dot(norm,normalize(vec3(.6,.8,-.3))));
  float stripes=sin(p.y*4.+noise(p*.64)*2.)*.04+noise(p*40.)*.17;
  vec3 grass=mix(vec3(.009,.08,.005),vec3(.16,.50,.015),clamp(light*.6+noise(p*.12)*.68+stripes,0.,1.));
  grass *= mix(vec3(1),vec3(1.86,.56,.56),dusk);
  grass *= .62+.54*cloud(p*.17+t*.07);
  vec2 lake=vec2(p.x*.72,p.y);
  float shore=length(lake)+1.44*noise(p*.37)+.18*noise(p*2.3);
  vec3 spring=mix(vec3(.004,.18,.35),vec3(.007,.60,.52),smoothstep(2.,6.,shore));
  spring=mix(spring,vec3(1.05,.29,.013),smoothstep(5.8,7.7,shore));
  spring=mix(spring,vec3(.68,.24,.04),smoothstep(7.2,10.1,shore));
  spring+=.16*pow(.5+.5*sin(shore*6.-t*2.+noise(p*3.)*1.8),6.);
  grass=mix(grass,spring,steam*(1.-smoothstep(10.,13.,shore)));
  grass=mix(grass,vec3(.86,.93,1.),steam*smoothstep(7.,10.,pos.y));
  vec2 q=p*.75;
  vec2 grid=abs(fract(q-.5)-.5)/max(fwidth(q),vec2(.00001));
  float g=min(grid.x,grid.y);
  float band=.5+.5*sin(d*1.4-beat*1.57);
  vec3 tint=mix(lime,berry,.5+.5*sin(.33*p.x+beat*.17));
  vec3 base=vec3(.005,.005,.027)+.047*tint+(.19+.7*band)*tint*(.1+drive*.5)*exp(-g*.98);
  base+=tint*(.064+.27*kick)*pow(band,9.);
  vec3 c=mix(base,grass,day);
  float fog=smoothstep(16.,67.,distance(cameraPosition,pos));
  c=mix(c,mix(vec3(.024,.01,.08),mix(vec3(.51,.79,1.),vec3(1.,.4,.24),dusk),day),fog);
  gl_FragColor=vec4(c,1.);
}`;

// Deterministic locations keep blades and sparkles fixed across rewinds and replays.
export function seed(i: number) {
  const n = Math.sin(34.731 * i + 3.42) * 7817.12;
  return n - Math.floor(n);
}

export class Landscape {
  readonly group = new THREE.Group();
  readonly uniforms = {
    t: { value: 0 },
    day: { value: 0 },
    dusk: { value: 0 },
    steam: { value: 0 },
    beat: { value: 0 },
    drive: { value: 0 },
    kick: { value: 0 },
    lime: { value: new THREE.Color() },
    berry: { value: new THREE.Color() },
  };
  private readonly grass: THREE.Mesh;
  constructor() {
    const uniforms = this.uniforms;
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(118, 48, 32),
      new THREE.ShaderMaterial({
        uniforms,
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `varying vec3 pos;
        void main(){pos=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.);}`,
        fragmentShader: sky,
      }),
    );
    dome.renderOrder = -2;
    const hills = new THREE.Mesh(
      new THREE.PlaneGeometry(154, 154, 290, 290).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        uniforms,
        side: THREE.DoubleSide,
        fragmentShader: floor,
        vertexShader: `${atmosphere}
      ${noise}
      ${terrain}
      void main(){pos=position;pos.y=heightAt(pos.xz);gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.);}`,
      }),
    );
    const blades = new THREE.InstancedBufferGeometry();
    blades.setAttribute('position', new THREE.Float32BufferAttribute([-0.026, 0, 0, 0.026, 0, 0, -0.018, 0.16, 0, 0.018, 0.16, 0, 0, 0.28, 0], 3));
    blades.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    const centers = [];
    for (let i = 0; i < 23500; i++) {
      const a = seed(i) * Math.PI * 2;
      const r = 1.55 + seed(i + 30000) * 12;
      centers.push(Math.cos(a) * r, seed(i + 60000), Math.sin(a) * r);
    }
    blades.setAttribute('center', new THREE.InstancedBufferAttribute(new Float32Array(centers), 3));
    this.grass = new THREE.Mesh(
      blades,
      new THREE.ShaderMaterial({
        uniforms,
        side: THREE.DoubleSide,
        vertexShader: `${atmosphere}
      ${noise}
      ${terrain}
      attribute vec3 center;
      varying vec3 col;
      void main(){
        vec2 p=center.xz;
        float f=position.y*3.6;
        float s=(.38+center.y)*day*(1.-steam);
        float wind=sin(1.5*p.x+.4*p.y+t*2.)*.117;
        pos=vec3(p.x,heightAt(p)-.051,p.y)+s*(position+vec3((wind+.32*center.y-.12)*f*f,0.,0.));
        col=mix(vec3(.01,.08,.003),vec3(.25,.54,.013),f)*(.48+.74*center.y)*(1.-vec3(-.68,.54,.25)*dusk);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.);
      }`,
        fragmentShader: 'varying vec3 col; void main(){gl_FragColor=vec4(col,1.);}',
      }),
    );
    this.grass.frustumCulled = false;
    this.group.add(dome, hills, this.grass);
  }
  update(s: Score) {
    const u = this.uniforms;
    u.t.value = s.time * (s.soft ? 0.25 : 1);
    u.beat.value = s.b * (s.soft ? 0.25 : 1);
    u.day.value = s.daylight;
    u.dusk.value = s.sunset;
    u.steam.value = s.geyser;
    u.drive.value = s.energy;
    u.kick.value = s.kick;
    this.grass.visible = s.daylight * (1 - s.geyser) > 0.05;
  }
}
