import { frag } from './common';

/** Sakura Mist: loose petals in the valley air and a close bough shedding blossoms into the sunrise. */
export const PETALS = frag(`
// Clip the curved sheet to a tapered base and two rounded, notched lobes.
float outline(vec2 q) {
  float x = q.x - 0.07*(1.0-q.y*q.y);
  float tip = max(q.y,0.0)*0.18*exp(-46.0*(x-0.06)*(x-0.06));
  return length(vec2(x / max(0.24,0.61+0.26*q.y), q.y+tip-0.055*x)) - 1.0;
}
// In petal space z = k.x*x² + k.y*y². Intersect both sides of the curl so even its
// edge-on silhouette has thickness; use the visible surface normal to light the lip.
vec4 silk(vec2 offset, float px, float roll, float swing, float seed, vec3 sun) {
  if (dot(offset,offset) > 1.5) return vec4(0);
  float pitch = 0.55 + 0.32*sin(roll*0.64+seed);
  vec3 across = vec3(cos(swing),-sin(swing),0);
  vec3 along = vec3(-across.y*cos(pitch),across.x*cos(pitch),sin(pitch));
  across = cos(roll)*across - sin(roll)*cross(across,along);
  mat3 basis = mat3(across, along, cross(across,along));
  vec3 o = vec3(offset,0)*basis, ray = vec3(0,0,1)*basis;
  vec2 k = vec2(0.87+0.20*sin(seed+roll),0.32);
  float a = dot(k,ray.xy*ray.xy), b = 2.0*dot(k,o.xy*ray.xy)-ray.z;
  float disc = b*b - 4.0*a*(dot(k,o.xy*o.xy)-o.z);
  if (disc <= 0.0) return vec4(0);
  float root = sqrt(disc);
  vec2 q = o.xy + ray.xy*((-b+root)/(2.0*a));
  // If the nearer solution falls outside the petal it doesn't cover the far lip.
  float edge = outline(q);
  float aa = min(0.32,px*(0.7+0.55/max(root,0.1)));
  vec2 far = o.xy + ray.xy*((-b-root)/(2.0*a));
  float farEdge = outline(far);
  if (edge > 0.0 && farEdge < edge) { q = far; edge = farEdge; }
  float alpha = (1.0-smoothstep(-aa,aa,edge))*smoothstep(0.0,max(0.001,2.0*a*px),disc);
  if (alpha <= 0.0) return vec4(0);

  // Fluted silk and fine veins fan out from the narrow base. Keep their contrast in the
  // close pass; distant petals should read as the same material, not flickering threads.
  float fan = atan(q.x-0.09*(1.0-q.y*q.y),max(0.13,q.y+1.10));
  float detail = 1.0-smoothstep(0.045,0.14,px);
  float flutes = cos(15.0*fan+0.65*q.y);
  float veins = pow(max(cos(37.0*fan+q.y+0.34*sin(16.0*fan)),0.0),7.0)*detail;
  vec3 n = basis*normalize(vec3(-2.0*k*q + vec2(0.24*flutes,0),1));
  if (n.z < 0.0) n = -n;
  float light = dot(n,sun);
  float tip = smoothstep(-0.87,0.82,q.y);
  float thin = smoothstep(-0.52,0.03,edge);
  float transmitted = max(-light,0.0)*(0.36+0.38*tip+0.26*thin);
  vec3 pigment = mix(tone(2)*vec3(0.92,0.74,0.91),tone(0),0.11+0.60*tip+0.14*sin(seed));
  vec3 color = mix(pigment,tone(1),0.10+0.67*transmitted+0.68*max(light,0.0));
  color += tone(1)*(0.11*exp(-abs(edge)*15.0)+0.022*flutes*detail);
  color -= vec3(0.038,0.078,0.043)*veins*(0.5+0.5*transmitted);
  alpha *= 0.96-0.12*thin;
  return vec4(clamp(color,0.0,1.0)*alpha,alpha);
}
vec4 over(vec4 front, vec4 back) { return front + back * (1.0 - front.a); }

vec4 airborne(vec2 p, float scale, float chance, float t, float px, vec3 sun) {
  vec2 g = p*scale + vec2(-0.38,0.29)*t;
  g.x += 0.31*sin(p.y*4.6+t*0.54);
  vec3 h = hash32(floor(g)+scale*2.3);
  if (h.z > chance) return vec4(0);
  float beat = t*(0.69+h.x*0.65)+h.y*26.0;
  vec2 delta = fract(g)-0.5-(h.xy-0.5)*0.35 - vec2(0.12*sin(beat),0.07*cos(beat*1.3));
  float size = 0.08+0.074*h.y;
  return silk(delta/size,px*scale/size,beat,0.92*sin(beat*0.73)+h.x*5.0,h.y*16.0,sun);
}

// Release under a real spray of blossoms. The petal rocks up on each gust, drops in the
// lull, then passes closer to the camera: the perspective scales its travel and silhouette together.
vec4 fromBough(vec2 uv, vec2 start, float stream, float t, vec3 sun) {
  float clock = t*(0.067+0.009*stream)+stream*0.231;
  float life = fract(clock);
  vec3 h = hash32(vec2(floor(clock)+19.0,stream+3.0));
  float beat = life*(11.0+5.0*h.y)+6.28*h.x;
  float gust = smoothstep(0.0,0.20,life);
  float depth = 1.0-0.55*life;
  vec2 travel = vec2((0.48+0.29*h.x)*life, -(0.25+0.28*h.z)*life);
  travel += gust*vec2(0.064*sin(beat),0.048*cos(beat));
  vec2 pos = artDelta(uv,start)*vec2(1,-1)*depth-travel;
  float size = (0.020+0.012*h.y)*(0.8+0.2*gust);
  vec4 petal = silk(pos/size,devicePx()*uArt.y*depth/size,beat+0.55*sin(beat),0.94*sin(beat*0.73)+0.55*stream,h.z*8.0,sun);
  return petal*smoothstep(0.0,0.055,life)*(1.0-smoothstep(0.92,1.0,life));
}
void main() {
  bool painted = uArt.x>0.0;
  vec2 uv = artUV();
  vec2 p = painted ? artDelta(uv,vec2(0.5))*vec2(1,-1) : centered();
  float px = devicePx()*(painted ? uArt.y : 1.0);
  vec2 towardSun = painted ? artDelta(vec2(0.272,0.466),uv)*vec2(1,-1) : vec2(-0.5,0.27);
  vec3 sun = normalize(vec3(towardSun,-0.52));
  vec4 away = airborne(p,15.0,0.13,uTime*0.76,px,sun)*0.53;
  vec4 mid = airborne(p+vec2(2.1,0.6),6.7,0.24,uTime,px,sun)*0.77;
  vec4 c = over(mid,away);
  if (painted) {
    vec3 ink = texture(uLightMap,uv).rgb;
    // Near blossom sprays screen the distant drift, but not the petals they shed in front of us.
    float bough = 1.0-smoothstep(0.26,0.40,uv.x+0.44*uv.y);
    bough += smoothstep(1.20,1.37,uv.x+0.56*uv.y);
    c *= 1.0 - bough*smoothstep(0.075,0.20,ink.r-ink.g);
    // Morning haze follows only the pale gaps between blue ridgelines.
    float valley = smoothstep(0.50,0.65,uv.y)*smoothstep(0.76,0.95,ink.r)*(1.0-smoothstep(0.04,0.13,ink.r-ink.g));
    if (valley>0.0) {
      vec2 drift = uv*vec2(5,31)-uTime*vec2(0.10,0.045);
      float fog = smoothstep(0.29,0.77,noise(drift)*0.72+noise(drift*2.1)*0.28);
      c = over(c,vec4(mix(vec3(1.0,0.89,0.85),vec3(0.90,0.88,0.98),uv.x),1)*valley*fog*0.22);
    }
    c = over(fromBough(uv,vec2(0.294,0.285),0.0,uTime,sun),c);
    c = over(fromBough(uv,vec2(0.433,0.030),1.0,uTime,sun),c);
    c = over(fromBough(uv,vec2(0.070,0.210),2.0,uTime,sun),c);
    c = over(fromBough(uv,vec2(0.196,0.114),3.0,uTime,sun),c);
  } else {
    c = over(airborne(p,3.8,0.21,uTime,px*1.5,sun)*0.85,c);
  }
  outColor = c;
}
`);
