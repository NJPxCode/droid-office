import { frag } from './common';

/** A cratered violet moon, with three inclined rings and a sunlit satellite. */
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

vec4 globe(vec2 q, float aa, float t) {
  float r2 = dot(q,q);
  if (r2 > 1.0+2.0*aa) return vec4(0.0);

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
  vec3 sun = normalize(vec3(-0.76,0.53,0.06));
  float day = max(0.0,dot(normal,sun))*smoothstep(-0.06,0.12,dot(n,sun));
  float albedo = 0.38 + 0.52*highland + relief.z + 0.14*strata.y + 0.12*noise(ground*58.0);
  vec3 stone = albedo*(vec3(0.18,0.09,0.34)+mix(tone(1),tone(2),day*day)*day*1.2);
  stone += tone(1)*pow(1.0-n.z,2.0)*0.82;
  float mask = 1.0-smoothstep(1.0-aa,1.0+aa,r2);
  return vec4(stone*mask,mask);
}

vec4 scene(vec2 p, float h, bool right) {
  float t = uTime+(right ? 0.0 : 16.0);
  vec3 stars = starCell(p-vec2(1.2*t,0),0.05,0.22,t,1.0);
  stars += 0.8*starCell(p-vec2(0.6*t,5.3),0.105,0.12,t,0.0);
  stars += 0.55*starCell(p-vec2(0.3*t,2.9),0.19,0.07,t,0.0);
  vec2 d = p-vec2(41.0+5.0*sin(t*0.13),h*(right ? 0.36 : 0.6)+15.0*sin(t*0.16));
  vec3 haze = vec3(0.46,0.23,1)*0.31*exp(-dot(d,d)*0.00053);
  vec4 sky = lightColor(stars*(1.0-smoothstep(0.48,0.78,p.y/h))+haze);
  if (uArt.x==0.0 || dot(d,d)>3600.0) return sky;
  float scale = right ? 1.0 : 0.49;
  float aa = pixel()/scale;
  vec2 q = turn(-0.419-0.087*sin(t*0.22))*d/scale;
  vec4 moon = globe(q/24.0,aa/24.0,t);
  float incline = 0.29+0.08*sin(0.26*t);
  vec2 orbit = q/vec2(1,incline);
  float r = length(orbit);
  float slope = max(0.01,length(orbit/vec2(1,incline)));
  vec3 rings = vec3(0.0);
  for (int i=0;i<3;i++) {
    float dist = abs(r-33.0-5.0*float(i))*r/slope;
    float width = i==1 ? 1.35 : (i==0 ? 0.66 : 0.34);
    rings += tone(i==1 ? 1 : 2)*(1.0-smoothstep(width-aa,width+aa,dist))*0.77;
  }
  vec4 belt = lightColor(rings*(0.84+0.16*cos(2.5*r-t)));
  vec4 planet = q.y<0.0 ? over(moon,belt) : over(belt,moon);
  float a = 0.44*t+2.4;
  float s = length(q-47.0*vec2(cos(a),incline*sin(a)));
  vec4 satellite = lightColor(tone(2)*(1.0-smoothstep(2.6-aa,2.6+aa,s)+0.42*exp(-s*s*0.043)));
  return over(sin(a)>0.0 ? over(satellite,planet) : over(planet,satellite),sky);
}
`);
