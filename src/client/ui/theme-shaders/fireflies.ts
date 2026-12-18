import { frag } from './common';

/** Fireflies above the waterline, lanterns on its surface, and koi swimming beneath it. */
export const FIREFLIES = frag(`
// The pond plane recedes beneath the bridge. Keep fish, reflections and wakes off its moss banks.
float pondMask(vec2 uv) {
  float left = 0.217 + 0.163*smoothstep(0.80,1.01,uv.y) + 0.34*(1.0-smoothstep(0.652,0.73,uv.y));
  float right = 0.694 + 0.115*(1.0-smoothstep(0.70,0.81,uv.y)) + 0.126*smoothstep(0.883,1.0,uv.y);
  return smoothstep(0.656,0.684,uv.y)*smoothstep(left,left+0.016,uv.x)*(1.0-smoothstep(right-0.016,right,uv.x));
}
const float pitch = 0.53, lift = 0.848; // the receding pond and vertical air axes in screen y
vec4 koiPose(float a, float small) {
  vec2 travel = mix(vec2(0.105,0.073),vec2(0.088,0.049),small);
  vec2 pos = mix(vec2(0.548,0.846),vec2(0.522,0.797),small)+travel*vec2(sin(a),cos(a));
  vec2 tangent = travel*vec2(1.792*cos(a),-sin(a)/pitch);
  return vec4(pos,normalize(tangent)*mix(1.0,-1.0,small));
}
float sinceBreath() { return mod(uTime-16.4,14.0); }
// Ray through a flexing, tapered body. Its markings stay attached to the hit point on the skin.
vec4 koi(vec2 uv, float a, float small, float wave, vec3 water) {
  vec4 pose = koiPose(a,small);
  float size = mix(0.064,0.043,small)*(0.96+0.12*cos(a));
  vec2 p = artDelta(uv,pose.xy)/size;
  if (dot(p,p)>2.5) return vec4(0.0);
  float surface = 1.0-smoothstep(0.0,4.2,min(sinceBreath(),14.0-sinceBreath()));
  p.y -= (1.0-surface)*(1.0-small)*0.12;
  p.x += wave*0.016;
  vec2 fwd = pose.zw;
  vec2 side = vec2(-fwd.y,fwd.x);
  vec2 plane = vec2(p.x,p.y/pitch);
  vec2 q = vec2(dot(plane,fwd),dot(plane,side));
  float beat = uTime*3.15+small*4.3;
  float bend = pow(clamp((0.60-q.x)/1.94,0.0,1.0),2.0)*0.49*sin(beat+q.x*2.3);
  q.y -= bend;

  // Paired oar-shaped pectorals sweep back; the split caudal fin folds upright behind the body.
  float sweep = 0.38+0.17*sin(beat*0.55);
  vec2 wing = vec2((q.x-0.24+(abs(q.y)-0.17)*sweep*2.4)/0.18,(abs(q.y)-0.27)/0.21);
  float pec = 1.0-smoothstep(0.70,1.12,dot(wing,wing));
  vec2 along = vec2(fwd.x,pitch*fwd.y), across = vec2(side.x,pitch*side.y);
  float baseBend = 0.22*sin(beat-1.56);
  vec2 tailRoot = -0.68*along+baseBend*across;
  vec2 tailVec = -0.66*along+(0.49*sin(beat-2.8)-baseBend)*across;
  vec2 fanAxis = across*0.13-vec2(0.0,lift*0.28);
  mat2 fan = mat2(tailVec,fanAxis);
  float caudal = 0.0;
  if (abs(determinant(fan))>0.018) {
    vec2 v = inverse(fan)*(p-tailRoot);
    float spread = 0.10+0.84*smoothstep(0.12,0.94,v.x), lobe = abs(v.y);
    float finEdge = max(max(-v.x,lobe-spread),v.x-0.72-0.26*sin(min(lobe,1.0)*2.1));
    float rays = cos(clamp(v.y/max(0.16,spread),-1.0,1.0)*16.0);
    caudal = (1.0-smoothstep(-0.035,0.10,finEdge))*(0.93-0.34*v.x+0.15*rays);
  }
  float finCover = max(pec,caudal)*0.42;
  vec4 fish = vec4(vec3(0.56,0.55,0.45),1.0)*finCover;

  vec3 origin = vec3(dot(vec2(p.x,pitch*p.y),fwd),dot(vec2(p.x,pitch*p.y),side),-lift*p.y);
  vec3 ray = vec3(lift*fwd.y,lift*side.y,pitch);
  float girth = mix(0.43,1.0,smoothstep(-0.82,0.30,q.x));
  vec3 radii = vec3(0.89,0.275*girth,0.205*girth);
  vec3 o = (origin-vec3(0.035,bend,0.0))/radii, d = ray/radii;
  vec3 mid = o-d*(dot(o,d)/dot(d,d));
  float disc = 1.0-dot(mid,mid);
  if (disc > 0.0) {
    vec3 hit = mid+d*sqrt(disc/dot(d,d));
    vec3 n = normalize(hit/radii);
    vec3 normal = vec3(fwd*n.x+side*n.y,n.z);
    float pigment = noise(vec2(hit.x*3.7,hit.y*1.3+hit.z*0.45)+small*13.2);
    vec3 color = mix(vec3(0.82,0.77,0.63),mix(vec3(0.86,0.235,0.085),vec3(0.81,0.52,0.15),small),smoothstep(0.36,0.50,pigment));
    color *= mix(1.0,0.19,smoothstep(0.75,0.84,pigment)*(0.55+small*0.45));
    float eye = length(vec3(hit.x,abs(hit.y),hit.z)-vec3(0.79,0.55,0.27));
    color *= 0.20+0.80*smoothstep(0.060,0.11,eye);
    float scales = noise(vec2(hit.x*38.0,hit.y*9.0+hit.z*4.0));
    float sun = max(0.0,dot(normal,vec3(-0.49,-0.36,0.79)));
    color = color*(0.26+0.57*sun)+vec3(0.045,0.087,0.092)+0.12*water+smoothstep(0.35,0.81,scales)*0.09*sun*sun;
    float cover = smoothstep(0.0,0.11,disc);
    fish = mix(fish,vec4(color,1.0),cover);
  }
  // Let the original vertical reflections pass over the backs; the smaller fish swims deeper.
  float film = smoothstep(0.04,0.54,max(water.r,water.b))*(0.59+0.16*wave);
  return fish*mix(0.63+0.17*surface,0.56,small)*(1.0-film);
}
vec3 bankFireflies(vec2 uv, float wet, float wave) {
  vec3 light = vec3(0.0);
  for (int i=0;i<16;i++) {
    vec3 h = hash32(vec2(float(i),14.0));
    float pulse = fract(uTime*(0.21+0.12*h.x)+h.y*8.0);
    float blink = smoothstep(0.01,0.19,pulse)*(1.0-smoothstep(0.22,0.80,pulse));
    if (blink<0.002) continue;
    float a = uTime*(0.32+0.27*h.z)+float(i)*2.4;
    // The nearest two patrol opposite banks instead of disappearing outside the garden crop.
    float depth = 1.0/((i<2 ? 1.25 : 1.28+2.3*h.x)+0.23*cos(a));
    float bank = i<2 ? mix(-0.32,0.29,float(i)) : (h.y-0.52)*2.6;
    float x = bank + 0.104*sin(a)+0.038*sin(2.41*a);
    float base = 0.569+0.42*depth;
    float altitude = (0.060+0.51*h.z+0.052*sin(1.31*a))*depth;
    vec2 lamp = vec2(0.588+x*depth,base-altitude);
    float r = max(0.60*devicePx()*uArt.y,0.00063+0.0037*depth*depth);
    vec2 d = artDelta(uv,lamp)/r;
    vec3 hue = mix(tone(0),tone(1),h.z*h.z);
    float rr = dot(d,d);
    if (rr<260.0) light += (mix(hue,vec3(1.0),0.43)*exp(-rr*0.69) + hue*(0.42*exp(-rr*0.11)+0.16*exp(-rr*0.018)))*blink;
    if (wet>0.0) {
      d = artDelta(uv,vec2(lamp.x,base+altitude))/r;
      d = vec2((d.x+wave*0.85)*0.54,d.y*0.13);
      rr = dot(d,d);
      if (rr<10.0) light += hue*(wet*blink*exp(-rr)*0.40*(0.53+0.47*wave));
    }
  }
  return light;
}
vec3 swarm(vec2 p, float scale, float t, float soft) {
  vec2 g = p * scale;
  vec2 id = floor(g);
  vec2 side = step(0.5, fract(g)) * 2.0 - 1.0;
  float px = scale * devicePx();
  vec3 c = vec3(0.0);
  for (int y = 0; y <= 1; y++) {
    for (int x = 0; x <= 1; x++) {
      vec2 cell = id + vec2(float(x), float(y)) * side;
      vec3 h = hash32(cell + scale * 1.7);
      if (h.z > 0.55) continue;
      vec2 wander = 0.3 * vec2(sin(t * (0.21 + 0.2 * h.x) + h.y * 30.0) + 0.4 * sin(t * 0.53 + h.x * 9.0), cos(t * (0.17 + 0.2 * h.y) + h.x * 21.0) + 0.4 * cos(t * 0.47 + h.y * 7.0));
      vec2 pos = cell + 0.5 + (h.xy - 0.5) * 0.12 + wander;
      vec2 d = g - pos;
      float r2 = dot(d, d);
      float pulse = 0.5 + 0.5 * sin(t * (0.5 + 0.6 * h.y) + h.x * 50.0);
      float blink = pulse * pulse * pulse;
      float core = exp(-r2 / (px * px * mix(4.0, 9.0, h.y) * soft * soft));
      float halo = exp(-r2 * 26.0 / (soft * soft)) * 0.22 * smoothstep(0.25, 0.09, r2);
      vec3 tint = tone(int(fract(h.x * 13.0) * 3.0));
      c += tint * (core * 1.3 + halo) * blink;
    }
  }
  return c;
}
void main() {
  float t = uTime;
  if (uArt.x==0.0) {
    vec2 p = centered();
    vec3 c = swarm(p + vec2(0.0, t * 0.004), 4.0, t, 2.2) * 0.75;
    c += swarm(p + vec2(3.1, 1.7 + t * 0.003), 9.0, t * 0.9, 1.0) * 0.8;
    outColor = lightColor(c*(0.15+0.85*(1.0-smoothstep(-0.05,0.42,p.y))));
    return;
  }
  vec2 uv = artUV();
  if (uv.y<0.32) { outColor = vec4(0.0); return; }
  float wet = pondMask(uv), wave = 0.0;
  vec4 fish = vec4(0.0);
  vec3 light = vec3(0.0);
  if (wet>0.0) {
    vec3 water = texture(uLightMap,uv).rgb;
    // Visible lily pads carry pigment, unlike the blue/black water around them.
    float pads = smoothstep(0.015,0.095,water.g-water.b)*smoothstep(0.0,0.042,water.g-water.r);
    wet *= 1.0-pads;
    float ripples = (uv.y-0.65)/(uv.y-0.47)*154.0;
    wave = sin(ripples*3.2 + 1.9*sin(uv.x*42.0+t*0.53) - t*2.7);
    vec3 glint = texture(uLightMap,uv+vec2(wave*0.0029,0.0)).rgb;
    light = max(glint-water*0.76,0.0)*wet*(0.32+0.51*wave*wave);
    vec4 deep = koi(uv,-0.132*t+0.14,1.0,wave,water);
    vec4 near = koi(uv,0.156*t,0.0,wave,water);
    fish = (near+deep*(1.0-near.a))*wet;

    // An intermittent breath leaves a pair of wavefronts behind at the point of surfacing.
    float age = sinceBreath();
    if (age<3.9) {
      float a = 0.156*(t-age), nose = 0.056*(0.96+0.12*cos(a));
      vec4 pose = koiPose(a,0.0);
      vec2 delta = artDelta(uv,pose.xy)*vec2(1.0,1.0/pitch)-nose*pose.zw;
      float radius = length(delta)-0.034*age+wave*0.0012;
      float ring = exp(-abs(radius)*660.0)+0.47*exp(-abs(radius+0.014)*500.0);
      float slope = 0.2+0.8*abs(dot(delta,vec2(-0.81,0.59)))/max(length(delta),0.001);
      light += (vec3(0.025,0.065,0.072)+0.60*glint)*wet*slope*ring*smoothstep(0.0,0.29,age)*(1.0-smoothstep(1.0,3.9,age));
    }
  }
  outColor = fish+lightColor(light+bankFireflies(uv,wet,wave));
}
`);
