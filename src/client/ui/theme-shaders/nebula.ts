import { frag } from './common';

/** Project the four equatorial vertices of a suspended crystal, hiding the rear facets and ring. */
export const NEBULA = frag(`
vec4 prism(vec2 q, float spin, float aa) {
  vec4 gem = vec4(0);
  for (int i=0;i<4;i++) {
    float a = spin+1.5707963*float(i);
    vec2 v = vec2(cos(a),sin(a));
    vec2 left = vec2(-19.0*v.y,5.0*v.x);
    vec2 right = v*vec2(19,5);
    if (right.x<=left.x) continue;
    for (int j=0;j<2;j++) {
      float pole = j==0 ? -1.0 : 1.0;
      vec2 tip = vec2(0,49.0*pole);
      vec2 edge = right-left;
      float d = pole*dot(q-left,normalize(vec2(-edge.y,edge.x)));
      vec2 l = tip-left, r = right-tip;
      d = min(d,pole*dot(q-left,normalize(vec2(l.y,-l.x))));
      d = min(d,pole*dot(q-tip,normalize(vec2(r.y,-r.x))));
      if (d < -aa) continue;
      float key = 0.5+0.5*cos(a+pole*0.82);
      vec3 face = mix(vec3(0.25,0.1,0.53),tone(j==0 ? 2 : 1),key*key);
      float vein = noise(q*vec2(0.77,0.07)+spin);
      face *= 0.71+0.28*vein+0.2*abs(q.y)/49.0;
      face += tone(0)*exp(-abs(d)*1.35)*0.88;
      gem = over(vec4(face,1)*smoothstep(-aa,aa,d),gem);
    }
  }
  return gem;
}
vec4 scene(vec2 p, float h, bool right) {
  float phase = uTime+(right ? 0.0 : 4.8);
  vec2 drift = p+vec2(0,phase*5.0);
  float dust = starLayer(drift,0.046,0.46,phase)+0.48*starLayer(drift+vec2(8,phase*3.0),0.093,0.2,phase);
  float scale = right ? 1.0 : 0.54;
  vec2 center = vec2(39.0,h*(right ? 0.49 : 0.67)+12.0*sin(phase*0.7));
  vec2 q = turn(-0.14*cos(phase*0.35))*(p-center)/scale;
  vec3 mist = tone(0)*0.32*exp(-0.00068*q.x*q.x-0.0002*q.y*q.y);
  vec4 sky = lightColor(tone(1)*dust+mist);
  if (uArt.x==0.0 || abs(q.y)>99.0) return sky;
  float aa = pixel()/scale;
  vec4 gem = prism(q,phase*0.47+0.28,aa);
  vec2 orbit = q/vec2(36,11);
  float radius = length(orbit);
  float d = abs(radius-1.0)/max(0.01,length(orbit/vec2(36,11)));
  vec2 bead = q-vec2(36.0*cos(phase),11.0*sin(phase));
  float shine = exp(-dot(bead,bead)*0.031);
  vec4 ring = lightColor(tone(1)*(0.89*exp(-d/(0.52+0.39*aa))+0.41*shine+1.2*pow(shine,9.0)));
  vec2 fire = (q-vec2(0,49))/vec2(6,16);
  vec4 flame = lightColor(tone(1)*exp(-dot(fire,fire)));
  return over(flame,over(q.y>0.0 ? over(ring,gem) : over(gem,ring),sky));
}
`);
