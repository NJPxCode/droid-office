import { frag } from './common';

/** A rotating crescent sets behind the painted planet, seen through folded sheets of auroral light. */
export const STARFIELD = frag(`
// Use fewer tiles at high latitudes to keep the scattered impact bowls round.
vec3 basins(vec2 angles, float bands) {
  float v = (angles.y / 3.141593 + 0.5) * bands;
  float around = max(3.0, floor(2.0*bands*sin((floor(v)+0.5)*3.141593/bands)+0.5));
  vec2 g = vec2(fract(angles.x/6.283185 + 0.5 + floor(v)*0.354)*around, v);
  vec3 seed = hash32(floor(g) + bands);
  if (seed.x < 0.24) return vec3(0.0);
  vec2 d = (fract(g)-0.5-(seed.xy-0.5)*0.31) / mix(0.095,0.27,seed.z);
  float r = length(d);
  // Inward-facing slopes inside the bowl, outward-facing slopes over the lip.
  float wall = smoothstep(0.22,0.70,r)*(1.0-smoothstep(0.79,0.97,r));
  float rim = smoothstep(0.81,0.97,r)*(1.0-smoothstep(1.01,1.25,r));
  return vec3(d/max(r,0.01)*(0.48*rim-0.74*wall), 0.20*rim-0.14*(1.0-smoothstep(0.62,1.0,r)));
}

vec4 crescent(vec2 uv, float altitude, float px, float t) {
  float a = t*0.045 + 0.22;
  float depth = sin(a);
  vec2 pos = vec2(0.49 + 0.23*depth + 0.032*cos(a), 0.516 - 0.33*cos(a) + 0.044*depth);
  float radius = 0.068 + 0.010*depth;
  vec2 q = artDelta(uv,pos)/radius;
  float aa = px/radius;
  float r2 = dot(q,q);
  if (altitude < -px || r2 > 1.0+2.0*aa) return vec4(0.0);

  vec3 n = vec3(q, sqrt(max(0.0,1.0-r2)));
  vec2 az = n.xz / max(length(n.xz),0.0001);
  vec3 east = vec3(az.y,0.0,-az.x);
  vec3 north = cross(n,east);
  float spin = t*0.085 + 0.46;
  vec2 angles = vec2(atan(n.x,n.z+0.00001)+spin, asin(clamp(n.y,-1.0,1.0)));
  vec3 rock = n;
  rock.xz = turn(-spin)*rock.xz;
  vec2 ground = rock.xy + vec2(-0.62,0.38)*rock.z;
  vec2 strata = fbm3x2(ground*3.1 + 0.5*fbm3x2(ground*6.7));
  float highland = smoothstep(0.32,0.68,strata.x);
  // Broad lava plains interrupt the crater field; fine relief disappears where the limb foreshortens it.
  vec3 relief = (0.6*basins(angles,5.0) + 0.39*basins(angles+vec2(0.53,0.0),14.0))
    * (0.25+0.75*highland)*smoothstep(0.11,0.44,n.z);
  vec3 normal = normalize(n + relief.x*east + relief.y*north);
  vec3 sun = normalize(vec3(0.76,0.53,-0.39));
  // The sunrise on the lower right lights the crater walls; cool planetshine separates the night side from space.
  float day = max(0.0,dot(normal,sun))*smoothstep(-0.06,0.12,dot(n,sun));
  float albedo = 0.38 + 0.52*highland + relief.z + 0.14*strata.y + 0.12*noise(ground*58.0);
  vec3 stone = albedo*(vec3(0.13,0.10,0.18)*(0.64+0.39*n.z) + mix(tone(2),tone(0),0.26)*day*1.22);
  // The moon loses contrast through thicker atmosphere, then sets behind the solid limb.
  float transmission = smoothstep(-px,px,altitude)*(0.16+0.84*smoothstep(0.0,0.11,altitude));
  float mask = (1.0-smoothstep(1.0-aa,1.0+aa,r2))*transmission;
  return vec4(stone*mask,mask);
}

// Ribbon footpoints follow the limb. Rising rays shear sideways with height, revealing folds at two depths.
float curtain(float x, float h, float t, float seed) {
  float s = x + h*(0.19+0.08*sin(9.0*x+seed)) + seed;
  float fold = sin(17.0*s+t*0.19 + 2.1*sin(8.0*s-t*0.16));
  float foot = 0.012+0.013*fold + 0.006*sin(42.0*s+t*0.24);
  float rise = h-foot;
  float gather = 0.28+0.72*noise(vec2(s*36.0-t*0.27,seed));
  float rays = noise(vec2(180.0*s+1.2*fold-t*0.42,seed));
  float base = exp(-abs(rise)*235.0);
  float veil = smoothstep(-0.004,0.007,rise)*exp(-max(rise,0.0)/(0.018+0.035*gather));
  return gather*(0.34*base+veil*(0.14+0.81*rays*rays));
}

void main() {
  vec2 p = centered();
  float t = uTime;
  vec3 c = starCell(p + vec2(t * 0.002, 0.0), 26.0, 0.2, t, 1.0);
  c += starCell(p + vec2(t * 0.0012, 0.0) + 5.3, 60.0, 0.1, t, 0.0) * 0.8;
  c += starCell(p + vec2(t * 0.0006, 0.0) - 2.9, 140.0, 0.06, t, 0.0) * 0.55;
  c *= smoothstep(-0.28, 0.02, p.y);
  float period = 9.0;
  float k = floor(t / period);
  float phase = fract(t / period) / 0.11;
  if (phase < 1.0) {
    vec2 h = hash22(vec2(k, 7.0));
    vec2 start = vec2(mix(-0.4, 0.9, h.x), mix(0.2, 0.48, h.y));
    vec2 dir = normalize(vec2(-1.0, -0.42 - 0.3 * h.y));
    vec2 head = start + dir * phase * 0.55;
    vec2 rel = p - head;
    float along = -dot(rel, dir);
    float across = abs(rel.x * dir.y - rel.y * dir.x);
    float len = 0.16;
    float tail = step(0.0, along) * (1.0 - smoothstep(0.0, len, along)) * smoothstep(-0.004, 0.0, along + 0.002);
    float width = devicePx() * (1.0 + 1.5 * (1.0 - along / len));
    float fade = sin(3.14159265 * phase);
    c += mix(vec3(1.0), tone(2), 0.3) * tail * exp(-across * across / (width * width)) * fade * 1.4;
  }
  vec4 moon = vec4(0.0);
  if (uArt.x > 0.0) {
    vec2 uv = artUV();
    float limb = 0.663 + 0.47*(uv.x-0.448)*(uv.x-0.448) - uv.y;
    moon = crescent(uv,limb,devicePx()*uArt.y,t);
    c *= 0.62*smoothstep(0.006,0.045,limb)*(1.0-moon.a);
    if (limb > 0.0 && limb < 0.23) {
      float far = curtain(uv.x,limb+0.008,t*0.73,3.4);
      float near = curtain(uv.x,limb-0.011,t,0.7);
      float night = 1.0-smoothstep(0.56,0.93,uv.x);
      vec3 glow = vec3(0.39,0.19,0.82)*near + tone(1)*far*0.58;
      c += glow*(0.18+0.82*night)*smoothstep(0.0,0.009,limb)*(1.0-smoothstep(0.13,0.23,limb));
    }
  }
  outColor = moon + lightColor(c);
}
`);
