import { frag, SPARKS } from './common';

/** Light in the painted corona, behind the ring's dark framework. */
export const FOUNDRY = frag(`${SPARKS}
void main() {
  float t = uTime;
  vec3 light = sparks(centered(),9.0,0.38,t,1.35,0.16)*0.54;
  if (uArt.x>0.0) {
    vec2 uv = artUV();
    vec3 steel = texture(uLightMap,uv).rgb;
    float hot = smoothstep(0.18,0.62,steel.r-steel.b);
    vec2 radial = artDelta(uv,vec2(0.492,0.625));
    float corona = noise(radial/max(length(radial),0.001)*18.0 + t*0.42 + length(radial)*9.0);
    light += mix(tone(0),tone(2),corona)*hot*(0.06+0.36*corona*corona);
  }
  outColor = lightColor(light);
}
`);
