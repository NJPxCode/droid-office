import { frag } from './common';

/** Sunlight through a moving surface: a caustic net brightest near the top, slanting shafts and drifting motes. */
export const CAUSTICS = frag(`
vec4 medusa(vec2 uv, vec2 center, float size, float phase, float visibility) {
  float eddy = uTime*0.16 + phase, beat = uTime*(1.48+0.09*phase) + phase;
  // A short contraction draws the margin in and jets the bell up, followed by a long refill.
  float stroke = 0.5 + 0.5*cos(beat - 0.56*(1.0-cos(beat)));
  float width = 1.0 - 0.22*stroke*stroke, height = 0.61 + 0.23*stroke*stroke;
  center += vec2(0.045*sin(eddy),0.039*cos(eddy*0.81) - size*(0.18*sin(beat)+0.051*sin(2.0*beat)));
  mat2 tilt = turn(-0.08-0.30*cos(eddy));
  vec2 q = tilt*artDelta(uv,center)/size;
  float px = devicePx()*uArt.y/size;
  if (q.y < -height-px || q.y > 3.24 || abs(q.x)>1.03+px+0.76*max(q.y,0.0)) return vec4(0);
  vec3 light = vec3(0);
  vec4 lens = vec4(0);

  // Look through the front of the dome to the far rim and the folded stomach at its base.
  vec2 cap = vec2(q.x/width,min(q.y,0.0)/height);
  float radius = length(cap);
  if (radius < 1.0+px && q.y < 0.31) {
    float z = sqrt(max(0.0,1.0-radius*radius));
    float span = sqrt(max(0.0,1.0-cap.x*cap.x));
    float fringe = 0.035*cos(15.0*atan(cap.x,max(0.002,span))+phase)*span;
    float lip = span*0.20+fringe;
    float skin = (1.0-smoothstep(1.0-px,1.0+px,radius))*(1.0-smoothstep(lip-px,lip+px,q.y));
    vec3 normal = vec3(cap,z);
    // Bend the actual ribbon or rock seen through the bell, retaining the clear path around its edge.
    vec2 bend = transpose(tilt)*cap*size*z*0.55 / vec2(5504.0/3072.0,1.0);
    lens = vec4(texture(uLightMap,uv-bend).rgb,1.0)*(0.46*z*skin*visibility);
    float facing = max(0.0,dot(normal,vec3(0.35,-0.78,0.52)));
    float canal = 0.5+0.5*cos(12.0*atan(cap.x,max(z,0.002))+1.3*cap.y+phase);
    float rim = exp(-abs(q.y-lip)/(0.022+0.4*px)) + 0.28*exp(-abs(q.y+0.14*span+fringe)*26.0);
    float folds = sin(14.0*q.x/width+phase);
    float core = exp(-q.x*q.x*4.8 - 49.0*pow(abs(q.y+height*0.34-0.10*folds),2.0));
    light = skin*(tone(1)*(0.13+0.35*core) + tone(0)*(0.09+0.31*canal*canal*canal)*facing
      + tone(2)*(rim*0.66+0.53*pow(1.0-z,2.0)+0.25*pow(facing,9.0)));
  }

  if (q.y > -0.13 && q.y < 3.24) {
    float down = max(0.0,q.y);
    // The distal ends are still in the water the animal has just swum through.
    float lag = (sin(eddy-down*0.25)-sin(eddy))*0.064/size;
    float wake = lag + 0.10*down*sin(2.3*down-beat*0.57+phase);
    for (int i=0; i<8; ++i) {
      float k = float(i), a = k*2.39996 + 0.34;
      bool oral = i<2;
      float root = oral ? (k-0.5)*0.36 : 0.87*cos(a);
      float y = q.y - (oral ? -0.10 : 0.16*sin(a));
      float along = clamp(y/(oral ? 1.55+0.42*k : 2.0+1.0*sin(a+1.1)),0.0,1.0);
      float taper = 1.0-smoothstep(0.48,1.0,along);
      if (y<0.0 || taper<=0.0) continue;
      float curl = 3.9*y-beat*0.68+a;
      float path = root*width*(1.0-0.47*along)+wake+0.10*sin(curl)*down;
      float fold = sin(11.0*y-curl+phase);
      float w = (oral ? 0.04+0.075*abs(fold) : 0.013+0.006*cos(a))*taper;
      float across = q.x-path;
      float strand = (1.0-smoothstep(w*0.5,w+px,abs(across)))*taper*w/(w+0.5*px)*smoothstep(0.0,0.10,y);
      float edge = oral ? exp(-abs(across-w*fold)/(0.014+px)) : 1.0;
      light += mix(tone(1),tone(0),0.30+0.26*sin(a))*strand*(0.23+0.48*edge);
    }
  }
  vec4 emission = lightColor(light*visibility);
  return emission + lens*(1.0-emission.a);
}
float caustic(vec2 uv, float t) {
  vec2 p = mod(uv * 6.2831853, 6.2831853) - 250.0;
  vec2 i = p;
  float c = 1.0;
  vec2 base = p * 0.005;
  for (int n = 0; n < 4; n++) {
    float tt = t * (1.0 - 3.5 / float(n + 1));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    vec2 wave = vec2(sin(i.x + tt), cos(i.y + tt));
    // Multiply through the reciprocal length by |wave.x * wave.y| to avoid per-axis divides.
    vec2 weighted = base * wave.yx;
    c += abs(wave.x * wave.y) * inversesqrt(max(dot(weighted, weighted), 1e-20));
  }
  c /= 4.0;
  c = 1.17 - pow(c, 1.4);
  c *= c;
  c *= c;
  return c * c;
}
vec3 motes(vec2 g, float radius) {
  vec3 h = hash32(floor(g));
  if (h.z > 0.12) return vec3(0);
  vec2 f = fract(g) - 0.5 - (h.xy - 0.5) * 0.6;
  float mr = radius * mix(1.0, 2.2, h.x);
  float r2 = dot(f, f);
  if (r2 > 20.0*mr*mr) return vec3(0);
  return mix(tone(2), tone(1), h.y) * exp(-r2/(mr*mr)) * (0.5+0.5*sin(uTime*(0.6+h.y)+h.x*30.0));
}
// Unregistered ambient water for a custom picture or the gradient alone.
vec3 openWater(vec2 p, float t) {
  vec2 uv = p * vec2(1.0, 1.35) * 0.9 + vec2(0.0, t * 0.02);
  float net = caustic(uv, t);
  float depth = smoothstep(-0.55, 0.5, p.y);
  float mixT = smoothstep(0.3, 0.7, noise(p * 1.3 + t * 0.05));
  vec3 hue = mix(tone(0), tone(1), mixT);
  vec3 c = mix(hue, tone(2), clamp(net * 0.6, 0.0, 1.0)) * net * (0.15 + 0.85 * depth) * 1.2;
  float sx = p.x + p.y * 0.35;
  float shafts = noise(vec2(sx * 7.0 + t * 0.2, t * 0.15)) * noise(vec2(sx * 3.0 - t * 0.1, 4.0));
  c += mix(tone(2), tone(0), 0.4) * pow(shafts, 1.5) * smoothstep(-0.4, 0.5, p.y) * 0.22;
  return c + motes((p+vec2(t*0.01,t*0.025))*34.0,34.0*devicePx())*0.5;
}
void main() {
  float t = uTime*0.35;
  if (uArt.x <= 0.0) { outColor = lightColor(openWater(centered(),t)); return; }
  vec2 uv = artUV();
  vec3 rock = texture(uLightMap,uv).rgb;
  // Diverging shafts originate at the painted surface break. Only scattered light reaches open water.
  float ray = (uv.x-0.67+uv.y*0.17)/(0.20+0.46*uv.y);
  float aperture = exp(-ray*ray*2.0 - uv.y*2.8);
  float shaft = noise(vec2(ray*9.0+t*0.43,t*0.18));
  shaft *= 0.28+0.72*noise(vec2(ray*24.0-t*0.34,t*0.18+3.7));
  float light = shaft*aperture*smoothstep(0.06,0.26,rock.b);
  vec3 c = mix(tone(0),tone(2),0.60)*light*0.46;

  // Project sharp, compressed light onto ledges and surface ripples, never across the water column.
  float slope = max(0.08+0.41*uv.y-uv.x, uv.x-(0.94-0.36*uv.y));
  float surface = (1.0-smoothstep(0.015,0.14,uv.y))*smoothstep(0.08,0.52,rock.g);
  float wall = smoothstep(-0.05,0.08,slope)*smoothstep(0.06,0.48,rock.g);
  if (wall+surface > 0.004) {
    vec2 relief = vec2(uv.x*2.8+uv.y*0.64, uv.y*4.0+0.16*rock.g);
    float net = caustic(relief,t);
    c += mix(tone(0),tone(2),0.34)*net*(1.4*wall+0.9*surface);
  }
  vec2 water = artDelta(uv,vec2(0.5));
  vec2 drift = vec2(0.008*sin(6.0*uv.y+t*0.53)-t*0.008,-t*0.012);
  c += motes((water+drift)*38.0,0.032)*(0.16+light);
  c += motes((water+drift*2.6)*11.0+3.7,0.022)*(0.18+0.5*light);
  vec4 nearBell = medusa(uv,vec2(0.647,0.313),0.066,0.0,1.48);
  vec4 farBell = medusa(uv,vec2(0.417,0.576),0.029,3.7,0.69);
  vec4 animals = nearBell + farBell*(1.0-nearBell.a);
  outColor = animals + lightColor(c)*(1.0-animals.a);
}
`);
