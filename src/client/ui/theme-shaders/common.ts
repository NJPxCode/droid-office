// Shared GLSL header, vertex shader, and reusable chunks for theme-stage.ts.
// Every fragment source shares HEADER's uniforms (uRes in device pixels, uTime in shader
// seconds, uColors and uColorCount from the theme) and helpers. Overlays paint premultiplied light on transparency over the artwork.

/** A fullscreen triangle from gl_VertexID alone, so the stage binds no buffers. */
export const THEME_VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const HEADER = `precision highp float;
uniform vec2 uRes;
// Window UV -> top-left-origin artwork UV; zero when showing no picture or a custom wallpaper.
uniform vec4 uArt;
uniform sampler2D uLightMap;
uniform float uTime;
uniform vec3 uColors[4];
uniform int uColorCount;
uniform float uAlphaScale;
out vec4 outColor;

// Dave Hoskins' sine-free hashes: identical on every GPU and stable at large coordinates.
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
const mat2 OCTAVE = mat2(1.6, 1.2, -1.2, 1.6);
// Two independent value noises for the price of one lattice walk.
vec2 noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash22(i), hash22(i + vec2(1.0, 0.0)), u.x), mix(hash22(i + vec2(0.0, 1.0)), hash22(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec2 fbm3x2(vec2 p) {
  vec2 v = noise2(p) * 0.5;
  p = OCTAVE * p;
  v += noise2(p) * 0.25;
  p = OCTAVE * p;
  return (v + noise2(p) * 0.125) / 0.875;
}
float fbm3(vec2 p) {
  float v = noise(p) * 0.5;
  p = OCTAVE * p;
  v += noise(p) * 0.25;
  p = OCTAVE * p;
  return (v + noise(p) * 0.125) / 0.875;
}
// The theme's i-th color (theme-stage.ts repeats the last one to fill all four).
vec3 tone(int i) { return uColors[clamp(i, 0, 3)]; }
// Centered coordinates: y runs -0.5..0.5 over the window's height, x by its aspect.
vec2 centered() { return (gl_FragCoord.xy - 0.5 * uRes) / uRes.y; }
vec2 artUV() { return vec2(gl_FragCoord.x / uRes.x, 1.0 - gl_FragCoord.y / uRes.y) * uArt.xy + uArt.zw; }
// Isotropic distance in heights of the original 5504 x 3072 painting.
vec2 artDelta(vec2 uv, vec2 origin) { return (uv - origin) * vec2(5504.0 / 3072.0, 1.0); }
mat2 turn(float a) { float s = sin(a), c = cos(a); return mat2(c,s,-s,c); }
// One device pixel in centered units.
float devicePx() { return 1.0 / uRes.y; }
// Triangular dither of about one 8-bit step, so long gradients never band.
float dither() { return (hash12(gl_FragCoord.xy) + hash12(gl_FragCoord.xy + 17.17) - 1.0) / 255.0; }
// At most one star per cell of a grid \`scale\` cells tall, \`chance\` of cells lit; returns its light.
float starLayer(vec2 p, float scale, float chance, float t) {
  vec2 g = p * scale;
  vec2 id = floor(g);
  vec3 h = hash32(id + scale * 7.0);
  if (h.z > chance) return 0.0;
  vec2 f = fract(g) - 0.5 - (h.xy - 0.5) * 0.7;
  float r = scale * devicePx() * mix(0.8, 2.0, h.x * h.x);
  float r2 = dot(f, f);
  if (r2 > 20.0 * r * r) return 0.0;
  float core = exp(-r2 / (r * r));
  float twinkle = 0.7 + 0.3 * sin(t * (0.6 + 2.2 * h.y) + h.x * 40.0);
  float mag = fract(h.x * 7.13 + h.y * 3.7);
  return core * twinkle * mix(0.25, 1.0, mag * mag * mag);
}
// Like starLayer, tinted by the theme, with a soft halo and, where spikes is 1, diffraction spikes on the brightest.
vec3 starCell(vec2 p, float scale, float chance, float t, float spikes) {
  vec2 g = p * scale;
  vec3 h = hash32(floor(g) + scale * 3.7);
  if (h.z > chance) return vec3(0.0);
  vec2 f = fract(g) - 0.5 - (h.xy - 0.5) * 0.6;
  float px = scale * devicePx();
  float mag = pow(fract(h.x * 7.13 + h.y * 3.7), 2.5);
  float r = px * mix(0.8, 2.1, mag);
  float core = exp(-dot(f, f) / (r * r));
  float halo = exp(-length(f) / (px * 6.0)) * 0.05 * mag;
  float spike = 0.0;
  if (spikes > 0.0 && mag >= 0.86) {
    vec2 d = abs(f) / px;
    spike = (exp(-dot(d, vec2(1.0 / 0.7, 1.0 / 9.0))) + exp(-dot(d, vec2(1.0 / 9.0, 1.0 / 0.7)))) * 0.35 * spikes;
  }
  float twinkle = 0.62 + 0.38 * sin(t * (0.8 + 2.4 * h.y) + h.x * 40.0);
  vec3 tint = mix(vec3(1.0), tone(int(h.y * 3.0)), 0.25 + 0.6 * fract(h.z * 31.0));
  return tint * (core + halo + spike) * twinkle * mix(0.3, 1.15, mag);
}
// Light over transparency, premultiplied: alpha is the light's strength scaled by uAlphaScale
// (0 for pure additive plus-lighter, 0.65 for screen-equivalent over dark artwork, 1 for normal).
vec4 lightColor(vec3 c) {
  c = max(c + dither(), 0.0);
  float a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  return vec4(min(c, vec3(a)), a * uAlphaScale);
}
`;

export const frag = (body: string) => `#version 300 es\n${HEADER}${body}`;

/** Sparks rising through a turbulent updraft at three depths, leaning with their drift and flickering as they cool, thickest near the floor. */
export const SPARKS = `
vec3 sparks(vec2 p, float scale, float rise, float t, float soft, float chance) {
  vec2 g = p * scale + vec2(0.0, -t * rise);
  vec2 id = floor(g);
  float px = scale * devicePx();
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 0; y++) {
    vec2 cell = id + vec2(0.0, float(y));
    vec3 h = hash32(cell + scale * 5.1);
    if (h.z > chance) continue;
    float rate = 0.9 + h.y;
    float phase = t * rate + h.x * 20.0 + cell.y * 0.7;
    vec2 pos = cell + vec2(0.5 + (h.x - 0.5) * 0.45 + 0.28 * sin(phase), 0.5 + (h.y - 0.5) * 0.8);
    vec2 d = g - pos;
    float r2 = dot(d, d);
    float w = px * mix(1.0, 1.9, h.y) * soft;
    // The glow is the widest falloff (sqrt(40) * w; the core is at most 3.2 * w).
    if (r2 > 20.0 * 40.0 * w * w) continue;
    vec2 dir = normalize(vec2(0.28 * rate * cos(phase), rise));
    vec2 local = vec2(dot(d, vec2(dir.y, -dir.x)), dot(d, dir));
    float len = w * mix(1.3, 3.2, h.x);
    float core = exp(-(local.x * local.x) / (w * w) - (local.y * local.y) / (len * len));
    float glow = exp(-r2 / (w * w * 40.0)) * 0.16;
    float flicker = 0.6 + 0.4 * sin(t * (6.0 + 8.0 * h.x) + h.y * 60.0) * sin(t * 2.3 + h.x * 11.0);
    float heat = 0.3 + 0.7 * fract(h.z * 17.0 + h.x);
    vec3 tint = mix(tone(0), tone(1), heat * fract(h.y * 23.0));
    if (fract(h.x * 91.0) > 0.94) tint = tone(2);
    c += tint * (core * mix(1.2, 2.4, heat) + glow) * flicker;
  }
  return c;
}
`;
