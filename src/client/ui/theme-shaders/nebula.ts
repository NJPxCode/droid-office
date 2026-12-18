import { frag } from './common';

/** Gold suspended in the cathedral's shafts of light; free nebula and stars on other backdrops. */
export const NEBULA = frag(`
// An orthographic ray through a tumbling, double-ended crystal. Horizontal slices
// are squares: of the two faces toward the eye, the first intersection supplies the normal.
vec4 splinter(vec2 delta, float spin, float size, float px) {
  if (dot(delta,delta)>size*size*5.0) return vec4(0.0);
  vec2 p = turn(0.56*sin(spin*0.72)+0.23)*delta/vec2(size*0.52,size*1.65);
  vec2 axis = vec2(cos(spin),sin(spin));
  // A flat shank with two broken end planes, rather than a symmetrical gem.
  float width = 1.0-max(max((-p.y-0.29)*1.41,(p.y-0.12)*1.14),0.0);
  p.x += 0.23*p.y;
  float edge = width-abs(p.x)/(abs(axis.x)+abs(axis.y));
  float cover = smoothstep(-px/size,px/size,edge);
  if (cover==0.0) return vec4(0.0);
  vec2 nx = sign(vec2(axis.y,axis.x))*vec2(axis.x,-axis.y);
  vec2 nz = abs(axis.yx);
  vec2 z = (width-nx*p.x)/max(nz,vec2(0.0001));
  vec2 n = z.x<z.y ? vec2(nx.x,nz.x) : vec2(nx.y,nz.y);
  float key = max(0.0,dot(n,vec2(-0.84,0.54))-sign(p.y)*step(width,0.999)*0.21);
  float hit = min(z.x,z.y);
  float along = z.x<z.y ? axis.x*hit-axis.y*p.x : axis.x*p.x+axis.y*hit;
  // Borrow the grain from the illuminated left face of the actual monolith.
  vec3 stone = texture(uLightMap,vec2(0.564+0.009*along,0.30+0.134*p.y)).rgb;
  vec3 facet = stone*(0.55+key*1.8) + vec3(0.73,0.51,0.27)*key*key;
  facet += tone(1)*max(0.0,p.y)*0.46;
  return vec4(facet,1.0)*cover;
}
// q is measured in orbit radii from the amber corner of each painted stone, y down.
vec3 votive(vec2 q, float halfWidth, float phase, float px, inout vec4 grains) {
  if (abs(q.x)>1.25 || q.y < -1.5 || q.y>3.2) return vec3(0.0);
  float t = uTime*0.53 + phase + 2.5;
  float down = q.y + 0.36*min(abs(q.x),halfWidth);
  float width = 0.11 + 0.15*max(down,0.0);
  float ray = (q.x + 0.09*down)/width;
  float shaft = exp(-ray*ray - 1.6*max(down,0.0))*smoothstep(-0.07,0.05,down);
  float streak = noise(vec2(ray*4.5+0.25*sin(t),down-t*0.46));
  vec3 gold = mix(tone(1),vec3(1.0,0.59,0.33),0.5);
  vec3 light = gold*shaft*(0.31+0.67*streak);
  if (q.y > -0.15 || q.y < -1.34) return light;

  // Unproject an inclined circle. Its far half passes behind the monolith; the nearer
  // sweep runs across the face and throws a wider, softer amber wash onto the stone.
  mat2 tilt = turn(0.19*sin(t*0.31));
  vec2 offset = vec2(q.x,q.y+0.75);
  float incline = 0.30 + 0.055*sin(t*0.37);
  vec2 orbit = (tilt*offset)/vec2(1.0,incline);
  float radius = length(orbit);
  float face = 1.0-smoothstep(halfWidth-px,halfWidth+px,abs(q.x));
  float visible = orbit.y<0.0 ? 1.0-face : 1.0;
  for (int i=0;i<3;i++) {
    float k = float(i);
    float a = t-0.58*k+0.15*sin(t*0.41+k);
    float depth = sin(a);
    float track = 0.94 + 0.045*sin(3.0*a-t*0.8);
    vec2 center = transpose(tilt)*vec2(cos(a),depth*incline)*track;
    center.y += 0.052*sin(t*1.2+k*2.0);
    float size = (0.075-0.017*k)*(1.0+0.23*depth);
    vec4 grain = splinter(offset-center,t*1.18+k*2.5,size,px);
    grain *= depth<0.0 ? 1.0-face : 1.0;
    grains = grain + grains*(1.0-grain.a);
  }
  if (radius<0.58 || radius>1.31 || visible<0.001) return light;
  float angle = atan(orbit.y,orbit.x);
  float wave = angle-t;
  float crest = 0.5+0.5*cos(wave);
  float current = pow(crest,5.0) + 0.28*pow(1.0-crest,4.0);
  float lane = 0.94 + 0.045*sin(3.0*angle-t*0.8);
  float r = radius-lane;
  float dust = noise(orbit*vec2(38.0,11.0)-vec2(t*1.7,t*0.8));
  float veil = exp(-r*r*92.0)*(0.20+0.56*dust);
  // A few grains pick up the light at a time, rather than outlining the whole ellipse.
  float cell = fract(wave*(30.0/6.2831853));
  float grain = exp(-160.0*(cell-0.5)*(cell-0.5)-1250.0*r*r);
  float flecks = grain*smoothstep(0.27,0.74,dust);
  float bounce = face*exp(-r*r*24.0)*0.26;
  return light + visible*current*(gold*(veil+bounce) + mix(gold,tone(2),0.57)*flecks);
}
vec4 cathedral(vec2 uv) {
  vec3 paint = texture(uLightMap,uv).rgb;
  float opening = smoothstep(0.29,0.56,paint.b);
  vec3 light = vec3(0.0);
  if (uv.y<0.78 && opening>0.0) {
    // Shafts rake down-left with the painted skylight; dust moves across them, not with them.
    float slant = uv.x+0.115*uv.y;
    float shafts = noise(vec2(slant*64.0+uTime*0.11,uv.y*0.85));
    float altitude = 1.0-smoothstep(0.59,0.78,uv.y);
    vec2 air = artDelta(uv,vec2(0.5)) + uTime*vec2(0.005,0.008);
    float motes = starLayer(air,38.0,0.32,uTime)+0.54*starLayer(air*1.4+vec2(3.3,-uTime*0.01),91.0,0.22,uTime);
    light = opening*altitude*(tone(0)*0.16*shafts*shafts + mix(tone(2),tone(1),0.45)*motes*(0.24+shafts));
    // Low mist drifts through successive arches, invisible against their dark piers.
    float mist = 1.0-smoothstep(0.02,0.117,abs(uv.y-0.69+0.095*(uv.x-0.55)));
    if (mist>0.0) {
      vec2 drift = uv*vec2(14.0,24.0)-vec2(uTime*0.19,0.0);
      light += tone(0)*0.24*opening*mist*(1.0-smoothstep(0.75,0.78,uv.y))*smoothstep(0.2,0.8,noise(drift+0.56*noise(drift*2.1)));
    }
  }
  float px = uArt.y*devicePx();
  vec4 grains = vec4(0.0);
  light += votive(artDelta(uv,vec2(0.5754,0.513))/0.118,0.36,0.0,px/0.118,grains);
  light += votive(artDelta(uv,vec2(0.189,0.254))/0.078,0.38,1.8,px/0.078,grains);
  light += votive(artDelta(uv,vec2(0.910,0.398))/0.056,0.36,4.1,px/0.056,grains);
  if (uv.y>0.814) {
    // Roughness breaks the reflection across the flagstones. It fans out toward the viewer.
    float depth = uv.y-0.674;
    float across = (uv.x-0.549)/depth;
    float pulse = sin(uTime*0.53+2.5);
    float streak = (across-0.045-0.036*pulse)*4.7;
    float polish = smoothstep(0.04,0.41,paint.r-0.39*paint.b);
    light += tone(1)*exp(-streak*streak)*polish*smoothstep(0.814,0.834,uv.y)*(0.24+0.22*pulse);
  }
  return grains + lightColor(light)*(1.0-grains.a);
}
void main() {
  if (uArt.x>0.0) {
    outColor = cathedral(artUV());
    return;
  }
  vec2 p = centered();
  float t = uTime * 0.035;
  vec2 q = p * 1.9 + vec2(t * 0.5, -t * 0.2);
  vec2 w = fbm3x2(q * 0.6 + vec2(t * -0.3, t));
  float f = fbm3(q + 1.7 * w);
  float gas = smoothstep(0.3, 0.95, f);
  // Fine wisps only where there is gas to carry them.
  if (gas > 0.003) gas *= 0.45 + 0.9 * fbm3(q * 4.3 + w * 3.0 - t * 0.6);
  float region = smoothstep(0.45, 0.65, w.y + 0.25 * (f - 0.5));
  vec3 cloud = mix(tone(0), tone(1), region);
  float dust = smoothstep(0.5, 0.78, w.x * 0.55 + f * 0.5);
  vec3 light = (cloud * (gas * 0.5 + gas * gas * 1.2) + tone(2) * pow(gas, 4.0) * 1.1) * (1.0 - 0.5 * dust) + cloud * 0.03 * smoothstep(0.2, 0.7, f);
  vec3 stars = starCell(p, 32.0, 0.12, uTime, 1.0) + vec3(starLayer(p + 1.7, 90.0, 0.1, uTime) * 0.7 + starLayer(p - 4.3, 200.0, 0.1, uTime) * 0.4);
  outColor = lightColor(light * 0.6 + stars * 0.35);
}
`);
