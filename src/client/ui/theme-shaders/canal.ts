import { frag } from './common';

/** Distant quay lights, refracted into broken ribbons of neon on a foreshortened canal. */
export const CANAL = frag(`
vec4 scene(vec2 p, float h, bool right) {
  float y = p.y-h*(right ? 0.54 : 0.64);
  float t = uTime;
  vec3 light = vec3(0.0);
  if (y<36.0 && y>-h*0.37-40.0) {
    for (int i=0;i<14;i++) {
      vec3 seed = hash32(vec2(float(i),right ? 7.0 : 3.0));
      vec2 d = vec2(p.x-87.0*seed.x,y+seed.y*seed.y*h*0.37)/(1.0+5.0*seed.z*seed.z);
      float r = length(d);
      if (r>7.0) continue;
      float glow = 0.45+0.19*sin(t*(0.51+seed.z)+seed.y*31.0);
      float lens = (1.0-smoothstep(0.83,1.16,r))*0.59+0.64*exp(-r*r*0.21);
      light += tone(i%7==0 ? 2 : ((i%2==0)==right ? 0 : 1))*glow*lens;
    }
  }
  if (uArt.x>0.0 && abs(y)<110.0) {
    float depth = sqrt(max(0.0,y)/110.0);
    float row = depth*30.0;
    float crest = exp(-abs(fract(row+0.5)-0.5)*8.0)*smoothstep(0.0,3.0,y);
    for (int i=0;i<4;i++) {
      float lane = float(i);
      float wave = sin(4.5*row+lane+t*1.5)+0.52*sin(1.3*row-t);
      float x = p.x-12.0-17.0*lane;
      float spread = (2.5+9.0*depth)*(0.85+0.34*wave);
      float delta = (x-wave*(2.0+4.0*depth))/spread;
      float glint = exp(-delta*delta)*crest*(1.0-depth)*(0.84+0.3*wave);
      float haze = exp(-0.009*x*x-0.00095*y*y)*(0.22+0.06*sin(lane+t));
      light += tone(i==0 ? 2 : ((i%2==0)==right ? 0 : 1))*(glint+haze);
    }
  }
  return lightColor(light);
}
`);
