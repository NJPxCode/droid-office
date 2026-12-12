import { frag } from './common';

/** A pair of glass bells at different depths, refracting the reef through their skin. */
export const CAUSTICS = frag(`
vec4 medusa(vec2 delta, float size, float phase, bool right) {
  float eddy = phase*0.29, beat = phase*1.48;
  // A short contraction draws the margin in and jets the bell up, followed by a long refill.
  float stroke = 0.5 + 0.5*cos(beat - 0.56*(1.0-cos(beat)));
  float width = 1.0 - 0.22*stroke*stroke, height = 0.61 + 0.23*stroke*stroke;
  mat2 tilt = turn(-0.19*cos(eddy));
  vec2 q = tilt*delta/size;
  float px = pixel()/size;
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
    vec2 bend = transpose(tilt)*cap*size*z*0.55*vec2(right ? -1.0 : 1.0,1.0);
    lens = vec4(texture(uLightMap,artUV()-bend*uArt.xy/(pixel()*uRes)).rgb,1.0)*(0.46*z*skin);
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
    float lag = (sin(eddy-down*0.25)-sin(eddy))*8.0/size;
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
  return over(lightColor(light*1.65),lens);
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

vec4 scene(vec2 p, float h, bool right) {
  float phase = uTime+(right ? 0.0 : 4.9);
  float beat = 1.48*phase;
  vec2 center = vec2(43.0+8.0*sin(phase*0.29),h*(right ? 0.42 : 0.67)+15.0*cos(phase*0.17)-5.0*sin(beat));
  vec2 delta = p-center;
  vec3 mist = tone(0)*0.19*exp(-0.0006*delta.x*delta.x-0.00022*delta.y*delta.y);
  vec2 drift = vec2(7.0*sin(phase*0.33+9.0*p.y/h),phase*3.0);
  mist += motes((p+drift)*0.064,0.034)*0.53 + motes((p+drift*1.6)*0.037,0.033)*0.46;
  if (uArt.x==0.0) return lightColor(mist);
  vec4 bell = medusa(delta,right ? 29.0 : 16.8,phase,right);
  return over(bell,lightColor(mist));
}
`);
