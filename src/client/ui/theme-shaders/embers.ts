import { frag, SPARKS } from './common';

export const EMBERS = frag(`${SPARKS}
// The polished fold across the foreground laminate, in the uncropped painting.
float foldY(float x) { return 0.941 - 0.395*x + 0.025*exp(-7.0*x) + 0.0015*(1.0-smoothstep(0.29,0.40,x)); }
float hotSpot(float t) { return 0.37 + 0.24*sin(t*0.31+1.1); }

// Hot copper flakes peel off at the point of contact; each keeps its launch position
// as the highlight moves on. The near face hides flakes that fall back behind it.
vec3 copperFlakes(vec2 uv, float t, float edge) {
  if (abs(uv.x-hotSpot(t)) > 0.31 || edge < -0.31 || edge > 0.070) return vec3(0.0);
  vec3 c = vec3(0.0);
  float aa = devicePx()*uArt.y;
  // Below the lip only a short, softened reflection reaches the resin face.
  uv.y -= 2.9*max(edge,0.0);
  float reflection = exp(-max(0.0,edge)*95.0);
  for (int i = 0; i < 12; ++i) {
    float cycle = t*0.56 + float(i)/12.0;
    float age = fract(cycle);
    vec3 h = hash32(vec2(float(i),floor(cycle)));
    float start = hotSpot(t-age/0.56) + (h.x-0.5)*0.008;
    vec2 launch = vec2((h.y-0.36)*0.42,-0.26-0.35*h.z);
    vec2 travel = age*(launch+vec2(0.0,0.48*age));
    vec2 d = artDelta(uv,vec2(start,foldY(start))) - travel;
    float r2 = dot(d,d);
    if (r2 > 0.0016) continue;
    float spin = age*(3.4+5.5*h.z) + h.y*16.0;
    vec2 flake = turn(spin)*d;
    // The swarf curls: its width foreshortens, and the two sides catch the light at different angles.
    float reach = (0.003+0.014*h.x*h.x)*(1.0-0.34*age);
    float u = clamp(flake.x/reach,-1.0,1.0);
    float tilt = spin*1.7+u*0.87;
    flake.y -= reach*(0.18*u*u-0.09)*sin(tilt);
    float width = reach*(0.04+0.27*abs(cos(tilt)))*(1.0-0.70*abs(u));
    float body = 1.0-smoothstep(-aa,aa,max(abs(flake.y)-width,abs(flake.x)-reach));
    float flash = pow(max(0.0,cos(tilt+sign(flake.y)*0.58)),6.0);
    // An incandescent wake only at launch, along the tangent of the ballistic arc.
    vec2 stepBack = min(age,0.052)*(launch+vec2(0.0,0.96*age));
    float tail = clamp(-dot(stepBack,d)/max(dot(stepBack,stepBack),0.000001),0.0,1.0);
    float wake = (1.0-smoothstep(0.0002,0.0014,length(d+tail*stepBack)))*(1.0-tail)*(1.0-smoothstep(0.04,0.47,age));
    float heat = (1.0-smoothstep(0.38,1.0,age))*reflection;
    c += heat*((tone(0)*(1.2-0.61*age)+vec3(0.64,0.88,0.73)*flash)*body + tone(0)*(wake*0.82+0.22*exp(-r2*21000.0)));
  }
  return c;
}

void main() {
  vec2 p = centered();
  float t = uTime;
  vec2 drift = vec2(noise(p * 2.2 + vec2(0.0, -t * 0.25)) - 0.5, 0.0) * 0.14;
  vec2 q = p + drift;
  vec3 near = sparks(q, 5.0, 0.5, t, 2.6, 0.2) * 0.9;
  vec3 far = sparks(q + vec2(1.3, 0.0), 11.0, 0.8, t, 1.2, 0.26);
  far += sparks(q - vec2(2.1, 0.0), 22.0, 1.2, t, 1.0, 0.24) * 0.65;
  float floorHeat = 1.0-smoothstep(-0.55,0.6,p.y);
  float air = 0.15 + 0.85*floorHeat*floorHeat;
  if (uArt.x <= 0.0) {
    outColor = lightColor((near+far)*air + tone(0)*0.06*exp(-(p.y+0.5)*5.0));
    return;
  }

  vec2 uv = artUV();
  float edge = uv.y-foldY(uv.x);
  vec3 finish = texture(uLightMap,uv).rgb;
  vec3 c = air*(near*0.26 + far*0.39*(1.0-smoothstep(-0.05,0.0,edge)));

  // Light stretches along the polished lip but breaks into individual yarns on the matte face.
  float along = uv.x-hotSpot(t);
  float lip = exp(-along*along*520.0-abs(edge)*350.0);
  float graze = exp(-along*along*90.0-abs(edge)*32.0);
  float yarn = max(0.0, finish.r - textureOffset(uLightMap,uv,ivec2(2,-1)).r);
  c += tone(0)*graze*(0.30+finish.r*1.26+yarn*2.5) + vec3(2.25,1.55,0.83)*lip;
  // The same light reflected up the sloping back plate picks out only the raised twill.
  float bounce = along - 0.31*edge;
  c += vec3(1.0,0.68,0.48)*yarn*exp(-bounce*bounce*68.0)*1.85;
  c += copperFlakes(uv,t,edge);

  // The opposing reflection tracks the lacquered facets. Only existing blue steel catches it.
  float sweep = uv.x + 0.39*uv.y - 0.98 - 0.22*sin(t*0.23);
  float steel = max(0.0,finish.b-finish.r*0.85);
  c += vec3(0.58,0.78,1.0)*steel*exp(-sweep*sweep*98.0)*1.16;
  outColor = lightColor(c);
}
`);
