import { frag, SPARKS } from './common';

/** Two twisting carbon tows. Light skims the outer strands as each passes the other. */
export const EMBERS = frag(`${SPARKS}
vec4 scene(vec2 p, float h, bool right) {
  float t = uTime;
  float y = p.y - h*(right ? 0.59 : 0.31) - 12.0*sin(0.36*t);
  vec2 air = vec2(p.x,-p.y) + (right ? 0.0 : 113.0);
  vec3 dust = sparks(air,0.05,0.66,t,1.1,0.20) + sparks(air,0.088,0.62,t,0.64,0.14)*0.54;
  if (uArt.x == 0.0 || abs(y)>170.0) return lightColor(dust);
  float a = 0.03*y - 0.33*t;
  float fade = 1.0-smoothstep(72.0,170.0,abs(y));
  vec3 heat = tone(right ? 0 : 2)*0.23*exp(-0.00048*p.x*p.x-0.0001*y*y);
  vec4 weave = lightColor(heat);
  for (int i=0; i<2; i++) {
    float side = (cos(a)>0.0)==(i==1) ? 1.0 : -1.0;
    float depth = side*cos(a);
    float width = 4.5+3.5*depth;
    float x = p.x-32.0+0.10*y-25.0*side*sin(a);
    float d = abs(x)-width;
    vec3 metal = tone((side>0.0)==right ? 0 : 2);
    float filaments = 0.5+0.5*cos(x*17.0/width);
    float glint = pow(max(0.0,cos(0.79*a+0.047*x+t*0.83)),6.0);
    float rim = exp(-abs(d)*1.8);
    vec3 fiber = metal*(0.37+0.35*filaments+0.37*glint) + rim*mix(metal,vec3(1),0.58);
    float cover = 1.0-smoothstep(-pixel(),pixel(),d);
    weave = over(vec4(fiber,1.0)*cover*(0.53+0.41*depth),weave);
    weave.rgb += metal*exp(-abs(d)*0.19)*(0.1+0.08*depth);
  }
  return over(lightColor(dust),weave*fade);
}
`);
