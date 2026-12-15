import * as THREE from 'three';
import { toonUnique } from '../toon';

const SIZE = 64;
let weave: THREE.DataTexture | undefined;
function knitNormal() {
  if (weave) return weave;
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  const thread = (x: number, y: number) => {
    const u = ((x + y) * Math.PI) / 8;
    const v = ((y - x) * Math.PI) / 8;
    const over = 0.5 + 0.5 * Math.cos(u) * Math.cos(v);
    return over * Math.cos(2 * u) + (1 - over) * Math.cos(2 * v);
  };
  const normal = new THREE.Vector3();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      normal.set(thread(x - 1, y) - thread(x + 1, y), thread(x, y - 1) - thread(x, y + 1), 1).normalize();
      normal
        .multiplyScalar(127)
        .addScalar(128)
        .toArray(pixels, (y * SIZE + x) * 4);
      pixels[(y * SIZE + x) * 4 + 3] = 255;
    }
  }
  weave = new THREE.DataTexture(pixels, SIZE, SIZE);
  weave.wrapS = weave.wrapT = THREE.RepeatWrapping;
  weave.minFilter = THREE.LinearMipmapLinearFilter;
  weave.magFilter = THREE.LinearFilter;
  weave.generateMipmaps = true;
  weave.anisotropy = 4;
  weave.needsUpdate = true;
  return weave;
}

// Hands render in camera space with room shading switched off. Use their actual key
// light and the same finish parameters rather than sampling an unrelated world probe.
const HAND_LIGHT = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
  vec3 handView = normalize( vViewPosition );
  float handEdge = 1.0 - clamp( dot( normal, handView ), 0.0, 1.0 );
  float handMetal = step( 0.3, rmFinish.x );
  float handGloss = 1.0 - rmFinish.y;
  float handKey = max( dot( normal, normalize( directionalLights[0].direction + handView ) ), 0.0 );
  float handLobe = pow( handKey, 7.0 + handGloss * handGloss * 100.0 );
  vec3 handF0 = rmFinish.x * mix( vec3( 1.0 ), sqrt( diffuseColor.rgb ), handMetal );
  vec3 handRim = mix( 0.05 * vec3( 0.5, 0.74, 1.0 ), handF0, handMetal );
  outgoingLight += directionalLights[0].color * ( handF0 * handLobe + handRim * handEdge * handEdge );
#endif
`;
export function handMaterial(color: string, finish: 'metal' | 'fabric' | 'rubber') {
  const mat = toonUnique(color, finish);
  if (finish !== 'metal') {
    mat.normalMap = knitNormal();
    mat.normalScale.setScalar(finish === 'fabric' ? 0.42 : 0.28);
  }
  mat.onBeforeCompile = function (shader, renderer) {
    THREE.Material.prototype.onBeforeCompile.call(this, shader, renderer);
    if (shader.uniforms.rmFinish) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `${HAND_LIGHT}\n#include <opaque_fragment>`);
  };
  return mat;
}

export function knitUV(geo: THREE.BufferGeometry, width: number, length: number) {
  const uv = geo.getAttribute('uv');
  const tiles = Math.round(width / 0.023);
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * tiles, (uv.getY(i) * length) / 0.023);
  return geo;
}
