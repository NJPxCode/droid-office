import { frag } from './common';

/** Rain slanting past the lens at three depths, tinted by the neon. */
export const RAIN = frag(`
float streaks(vec2 p, float cols, float fall, float t, float len, float chance) {
  vec2 g = vec2((p.x + p.y * 0.12) * cols, p.y * cols * 0.12 + t * fall);
  vec2 id = floor(g);
  vec3 h = hash32(id + cols);
  if (h.z > chance) return 0.0;
  vec2 f = fract(g);
  float x = (f.x - 0.5 - (h.x - 0.5) * 0.7) / cols;
  float w = devicePx() * mix(0.7, 1.4, h.y);
  float y = f.y - h.y * (1.0 - len);
  if (y <= 0.0 || y >= len || x * x > 20.0 * w * w) return 0.0;
  float body = smoothstep(0.0, 0.04, y) * (1.0 - smoothstep(0.0, len, y));
  return exp(-x * x / (w * w)) * body * body * mix(0.4, 1.0, h.x);
}
void main() {
  vec2 p = centered();
  float t = uTime;
  vec2 uv = artUV();
  vec3 city = vec3(0.25,0.25,0.35);
  if (uArt.x > 0.0) {
    city = texture(uLightMap,uv).rgb;
    // The lower desk, laptop, mullions and unlit foliage are in front of the rain.
    float sill = uv.x < 0.32 ? 0.56 : 0.735 + 0.25*max(uv.x-0.76,0.0);
    if (uv.y > sill || abs(uv.x-0.324)<0.015 || abs(uv.x-0.92)<0.018 || max(city.b,city.r)<0.095) { outColor=vec4(0); return; }
  }
  float r = streaks(p, 90.0, 2.6, t, 0.55, 0.22) * 0.55;
  r += streaks(p + 1.3, 55.0, 2.0, t, 0.5, 0.18) * 0.8;
  r += streaks(p + 2.9, 28.0, 1.5, t, 0.45, 0.14);
  vec3 neon = mix(tone(0), tone(1), smoothstep(-0.2, 0.6, p.x + 0.2 * p.y));
  if (uArt.x > 0.0) neon = mix(neon, city, 0.55);
  vec3 c = mix(neon, tone(2), 0.25) * r * 1.5;
  outColor = lightColor(c);
}
`);
