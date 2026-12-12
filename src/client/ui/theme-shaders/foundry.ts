import { frag, SPARKS } from './common';

/** An eclipsed furnace seen through two counter-rotating courses of heat shields. */
export const FOUNDRY = frag(`${SPARKS}
vec4 scene(vec2 p, float h, bool right) {
  float t = uTime;
  vec2 q = p-vec2(-88.0,h*(right ? 0.48 : 0.71));
  vec4 ash = lightColor(sparks(vec2(p.x,-p.y)+(right ? 0.0 : 79.0),0.057,0.78,t,1.06,0.21));
  float r = length(q);
  if (uArt.x==0.0 || r>184.0) return ash;
  float a = atan(q.y,q.x);
  float d = r-125.0;
  float flare = noise(vec2(a*31.0+t*0.52,d*0.04-t*0.24));
  vec3 heat = mix(tone(0),tone(1),flare*0.61)*exp(-abs(d)*0.054)*(0.67+0.48*flare);
  heat += tone(2)*exp(-abs(d)*0.83)*1.4;
  vec4 forge = over(lightColor(heat),vec4(0.068,0.017,0.044,0.82)*(1.0-smoothstep(-pixel(),pixel(),d)));
  for (int i=0;i<2;i++) {
    float x = r-137.0-11.0*float(i);
    if (abs(x)>5.0) continue;
    float arc = fract(a*3.819719+t*(i==0 ? -0.33333 : 0.16667));
    float bevel = 1.0-smoothstep(2.55,3.25,abs(x));
    float seam = smoothstep(0.0,0.024,arc)*(1.0-smoothstep(0.91,0.94,arc));
    float stripe = exp(-abs(x)*1.4)*(0.45+0.67*(1.0-smoothstep(0.08,0.13,arc)));
    vec3 armor = vec3(0.14,0.055,0.074)+tone(0)*exp(-abs(x+2.35)*2.4)*0.52;
    armor += tone(i==0 ? 2 : 1)*stripe*(1.0-smoothstep(0.73,0.8,arc));
    forge = over(vec4(armor,1.0)*bevel*seam,forge);
  }
  return over(ash,forge);
}
`);
