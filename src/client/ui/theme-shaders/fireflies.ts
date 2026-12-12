import { frag } from './common';

/** Candlelight diffuses through ribbed paper. The tassel lags the swing of the lantern. */
export const FIREFLIES = frag(`
vec4 lantern(vec2 p, float breeze, float scale) {
  vec2 pivot = vec2(0,-88);
  vec2 q = (turn(-0.087*sin(breeze))*(p-pivot)+pivot)/scale;
  float aa = pixel()/scale;
  vec3 ink = vec3(0.21,0.08,0.07);
  vec4 cord = vec4(ink,1)*(1.0-smoothstep(0.25,0.65+aa,abs(q.x)))*0.72*step(q.y,35.0);
  if (abs(q.y)>95.0) return cord;
  float flicker = 0.93+0.07*cos(2.0*uTime);
  vec3 glow = tone(2)*exp(-dot(q,q)*0.00073)*0.52*flicker;
  vec4 lamp = over(lightColor(glow),cord);
  float r = length(q/vec2(21,28));
  float rib = q.y-2.1*sqrt(max(0.0,1.0-q.x*q.x/441.0));
  float line = abs(mod(rib+2.33,4.66)-2.33);
  float slat = 1.0-smoothstep(0.15,0.44+aa,line);
  vec3 paper = mix(vec3(1,0.98,0.73),tone(2),smoothstep(0.08,0.68,r));
  paper = mix(paper,vec3(0.8,0.21,0.055),smoothstep(0.59,1.02,r));
  paper *= (0.97+0.06*noise(q*1.8))*(1.0-0.37*slat)*flicker;
  float body = 1.0-smoothstep(1.0-aa/21.0,1.0+aa/21.0,r);
  lamp = over(vec4(paper,1.0)*body,lamp);
  float band = max(abs(q.x)-11.0,abs(abs(q.y)-26.0)-2.0);
  float tassel = max(abs(q.y-41.0)-6.0,abs(q.x-0.25*(q.y-35.0)*sin(breeze-0.6))-1.5);
  lamp = over(vec4(ink,1)*(1.0-smoothstep(-aa,aa,band)),lamp);
  return over(vec4(0.92,0.27,0.10,1)*(1.0-smoothstep(-aa,aa,tassel)),lamp);
}

vec4 scene(vec2 p, float h, bool right) {
  float breeze = uTime*0.65 + (right ? 0.0 : 2.1);
  vec4 lamp = vec4(0.0);
  if (uArt.x>0.0) lamp = lantern(p-vec2(39.0,h*(right ? 0.38 : 0.66)),breeze,right ? 1.0 : 0.62);
  vec3 light = vec3(0.0);
  for (int i=0;i<24;i++) {
    vec3 seed = hash32(vec2(float(i),right ? 17.0 : 5.0));
    if (abs(p.y-h*seed.y)>40.0) continue;
    float a = breeze*(0.38+seed.z)+seed.x*26.0;
    vec2 d = p-vec2(80.0*seed.x,h*seed.y)-vec2(12.0*sin(a),15.0*cos(1.3*a));
    float r2 = dot(d,d)/(0.7+seed.z);
    float pulse = 0.53+0.46*sin(a*1.7);
    vec3 hue = tone(seed.z>0.6 ? 1 : 0);
    light += pulse*pulse*(hue*(0.35*exp(-0.017*r2)+0.85*exp(-0.35*r2))+vec3(1)*exp(-r2));
  }
  return over(lightColor(light),lamp);
}
`);
