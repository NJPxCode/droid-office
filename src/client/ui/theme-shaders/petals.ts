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
vec4 airborne(vec2 p, float scale, float chance, float t, float px, vec3 sun) {
  vec2 g = p*scale + vec2(-0.08,0.39)*t;
  g.x += 0.22*sin(p.y*0.023+t*0.54);
  vec3 h = hash32(floor(g)+scale*2.3);
  if (h.z > chance) return vec4(0);
  float beat = t*(0.69+h.x*0.65)+h.y*26.0;
  vec2 delta = fract(g)-0.5-(h.xy-0.5)*0.35 - vec2(0.12*sin(beat),0.07*cos(beat*1.3));
  float size = 0.08+0.074*h.y;
  return silk(delta/size,px*scale/size,beat,0.92*sin(beat*0.73)+h.x*5.0,h.y*16.0,sun);
}

// Fold five notched petals around a crown of gold stamens. Light passes through their thin tips.
vec4 blossom(vec2 p, float radius, float wind) {
  if (dot(p,p)>4.0*radius*radius) return vec4(0);
  vec2 q = turn(-wind)*p/radius;
  float aa = pixel()/radius;
  vec4 flower = vec4(0);
  for (int i=0;i<5;i++) {
    vec2 local = turn(1.256637*float(i))*q;
    vec2 petal = vec2(local.x, -local.y-0.82);
    float d = outline(petal);
    float coverage = 1.0-smoothstep(-aa,aa,d);
    float vein = 0.05*cos(34.0*atan(petal.x,1.1+petal.y));
    vec3 pink = mix(vec3(0.7,0.11,0.29),tone(0),smoothstep(-1.0,0.12,petal.y));
    pink = mix(pink,tone(1),smoothstep(0.0,0.94,petal.y)+vein);
    pink += vec3(0.13)*exp(-abs(d)*14.0);
    flower = over(vec4(pink,1)*coverage*0.93,flower);
    float stem = max(abs(local.x+local.y*0.16)-0.026,abs(local.y+0.24)-0.24);
    float pollen = length(local-vec2(0.08,-0.48))-0.08;
    flower = over(vec4(1,0.79,0.42,1)*(1.0-smoothstep(-aa,aa,min(stem,pollen))),flower);
  }
  return flower;
}
vec4 scene(vec2 p, float h, bool right) {
  float t = uTime+(right ? 0.0 : 4.16);
  float wind = t*0.48;
  vec3 sun = normalize(vec3(-0.5,0.27,-0.52));
  vec2 air = p*vec2(1,-1);
  vec4 petals = airborne(air,0.036,0.23,t,pixel(),sun)*0.65;
  if (uArt.x>0.0) {
    float branch = h*(right ? 0.72 : 0.23);
    for (int i=0;i<3;i++) {
      float k = float(i);
      vec2 pos = vec2(17.0+15.0*k+3.0*sin(wind),branch+28.0*k+2.0*cos(wind+k));
      petals = over(blossom(p-pos,17.0-3.0*k,0.384*k+0.122*sin(wind)),petals);
    }
  }
  petals = over(airborne(air+17.0,0.019,0.41,t,pixel(),sun)*0.83,petals);
  return over(airborne(air-29.0,0.012,0.49,t,pixel(),sun),petals);
}
`);
