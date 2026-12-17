import * as THREE from 'three';
import { LightProbeGridWebGL } from 'three/examples/jsm/lighting/LightProbeGridWebGL.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { FLOOR, WALL_HEIGHT } from '../../shared/layout';
import { BAKE_BUDGET_MAX_MS, probeCount, type RenderParams, type ToneMap, whiteBalance } from '../remaster-settings';
import { HdrPresenter } from './hdr-present';
import { MetalLayers } from './metal-layers';
import { axisProbeTexture, axisProbeUniforms, toHalfProbeAtlas } from './probe-axis';
import { CLEAR_NIGHT, remasterUniforms, withBaselineOfficeFill } from './sky';
import { surfaceUniforms } from './surface';
export type RemasterLights = { sun: THREE.DirectionalLight; hemi: THREE.HemisphereLight; ambient: THREE.AmbientLight };
const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;
const TONEMAP_GLSL = THREE.ShaderChunk.tonemapping_pars_fragment.replace('uniform float toneMappingExposure;', '').replaceAll('toneMappingExposure', '1.0');
const COMMON = /* glsl */ `
float srgb1( float x ) { return x <= 0.0031308 ? 12.92 * x : 1.055 * pow( x, 1.0 / 2.4 ) - 0.055; }
// The sRGB curve carried on past 1: what an extended-range canvas reads.
vec3 srgb( vec3 c ) { c = max( c, 0.0 ); return vec3( srgb1( c.r ), srgb1( c.g ), srgb1( c.b ) ); }
float hash( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
`;
const GRADE = /* glsl */ `
#include <common>
${TONEMAP_GLSL}
${COMMON}
uniform sampler2D tColor;
uniform float exposure;
uniform vec3 balance;
uniform float contrast;
uniform float saturation;
uniform float vibrance;
uniform float peak;
uniform int view;
uniform float dither;
varying vec2 vUv;

vec3 curve( vec3 c ) {
  // AgX's log floor is slightly above zero. A switched-off OLED pixel stays switched off.
  if ( max( c.r, max( c.g, c.b ) ) <= 0.0 ) return vec3( 0.0 );
  // Compile only the selected curve instead of selecting among every curve at each pixel.
  #if RM_TONE_MAP == 0
    return NeutralToneMapping( c );
  #elif RM_TONE_MAP == 1
    return AgXToneMapping( c );
  #elif RM_TONE_MAP == 2
    return ACESFilmicToneMapping( c );
  #elif RM_TONE_MAP == 3
    return ReinhardToneMapping( c );
  #elif RM_TONE_MAP == 4
    return CineonToneMapping( c );
  #else
    return clamp( c, 0.0, 1.0 );
  #endif
}

// Grey up to white, then blue, green, yellow and red at 1×, 2×, 4× and 8× white.
vec3 heat( float l ) {
  if ( l <= 1.0 ) return vec3( l * 0.4 );
  float t = clamp( log2( l ) / 3.0, 0.0, 1.0 );
  if ( t < 0.333 ) return mix( vec3( 0.1, 0.3, 1.0 ), vec3( 0.1, 1.0, 0.4 ), t * 3.0 );
  if ( t < 0.666 ) return mix( vec3( 0.1, 1.0, 0.4 ), vec3( 1.0, 0.9, 0.1 ), ( t - 0.333 ) * 3.0 );
  return mix( vec3( 1.0, 0.9, 0.1 ), vec3( 1.0, 0.1, 0.1 ), ( t - 0.666 ) * 3.0 );
}

void main() {
  vec3 c = texture2D( tColor, vUv ).rgb;
  c *= exposure * balance;
  #if RM_IDENTITY_GRADE == 0
  // Contrast around middle grey, in log space, so highlights are treated the same in SDR and HDR.
  if ( contrast != 1.0 ) c = 0.18 * pow( max( c, 0.0 ) / 0.18, vec3( contrast ) );
  if ( saturation != 1.0 || vibrance != 0.0 ) {
    float luma = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
    float hi = max( c.r, max( c.g, c.b ) );
    float lo = min( c.r, min( c.g, c.b ) );
    float chroma = hi > 0.0 ? ( hi - lo ) / hi : 0.0;
    c = max( mix( vec3( luma ), c, saturation * ( 1.0 + vibrance * ( 1.0 - chroma ) ) ), 0.0 );
  }
  #endif
  // Up to the display's peak: 1 in SDR, the HDR peak on an EDR display.
  #if RM_TONE_MAP == 5
    // Linear mapping needs only a clamp. SDR white and the locked HDR peak are powers of two,
    // so this preserves the original divide/clamp/multiply result without its extra work.
    c = clamp( c, 0.0, peak );
  #else
    c = peak * curve( c / peak );
  #endif
  #if RM_IDENTITY_GRADE == 0
  if ( view == 1 ) {
    gl_FragColor = vec4( srgb( heat( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ) ), 1.0 );
    return;
  }
  #endif
  c = srgb( c );
  // Half a step of 8-bit noise, so the dark night sky doesn't band on an 8-bit canvas. Not grain: too faint to see.
  if ( dither > 0.0 && max( c.r, max( c.g, c.b ) ) > 0.0 ) c += ( hash( gl_FragCoord.xy ) - 0.5 ) / 255.0;
  gl_FragColor = vec4( c, 1.0 );
}
`;
const PRESENT = /* glsl */ `
${COMMON}
uniform sampler2D tColor;
uniform vec2 texel;
uniform float sharpness;
uniform float dither;
varying vec2 vUv;
void main() {
  vec3 c = texture2D( tColor, vUv ).rgb;
  if ( sharpness > 0.0 ) {
    vec3 n = texture2D( tColor, vUv + vec2( 0.0, texel.y ) ).rgb;
    vec3 s = texture2D( tColor, vUv - vec2( 0.0, texel.y ) ).rgb;
    vec3 e = texture2D( tColor, vUv + vec2( texel.x, 0.0 ) ).rgb;
    vec3 w = texture2D( tColor, vUv - vec2( texel.x, 0.0 ) ).rgb;
    vec3 lo = min( c, min( min( n, s ), min( e, w ) ) );
    vec3 hi = max( c, max( max( n, s ), max( e, w ) ) );
    // Normalized to the brightest neighbor, so HDR highlights past 1 sharpen like the rest.
    vec3 top = max( hi, vec3( 1.0 ) );
    vec3 amp = sqrt( clamp( min( lo / top, 1.0 - hi / top ) / max( hi / top, vec3( 1e-4 ) ), 0.0, 1.0 ) );
    vec3 k = -amp / mix( 8.0, 5.0, sharpness );
    c = ( c + ( n + s + e + w ) * k ) / ( 1.0 + 4.0 * k );
  }
  if ( dither > 0.0 && max( c.r, max( c.g, c.b ) ) > 0.0 ) c += ( hash( gl_FragCoord.xy ) - 0.5 ) / 255.0;
  gl_FragColor = vec4( max( c, 0.0 ), 1.0 );
}
`;
const TONE_INDEX: Record<ToneMap, number> = { neutral: 0, agx: 1, aces: 2, reinhard: 3, cineon: 4, linear: 5 };
const VIEW_INDEX: Record<RenderParams['debug'], number> = { final: 0, gi: 0, hdr: 1 };
const gradeDefines = (s: RenderParams): Record<string, number> => ({ RM_TONE_MAP: TONE_INDEX[s.toneMap], RM_IDENTITY_GRADE: s.contrast === 1 && s.saturation === 1 && s.vibrance === 0 && s.debug !== 'hdr' ? 1 : 0 });
const THREE_TONE: Record<ToneMap, THREE.ToneMapping> = {
  neutral: THREE.NeutralToneMapping,
  agx: THREE.AgXToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  reinhard: THREE.ReinhardToneMapping,
  cineon: THREE.CineonToneMapping,
  linear: THREE.LinearToneMapping,
};
const shader = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
const CAPTURE = { cubemapSize: 16, near: 0.05, far: 60 } as const;
const GI_BOX = { minX: FLOOR.minX + 0.3, maxX: FLOOR.maxX - 0.3, minZ: FLOOR.minZ + 0.3, maxZ: FLOOR.maxZ - 0.3, minY: 0.2, maxY: WALL_HEIGHT - 0.6 };
export function allocateAtlas(renderer: Pick<THREE.WebGLRenderer, 'initRenderTarget'>, grid: LightProbeGridWebGL): boolean {
  const internal = grid as LightProbeGridWebGL & { _ensureTextures?: () => void; _renderTarget?: THREE.WebGL3DRenderTarget | null };
  if (typeof internal._ensureTextures !== 'function' || Object.hasOwn(grid, 'bake')) return false;
  void (internal._ensureTextures(), grid.updateBoundingBox());
  if (internal._renderTarget) renderer.initRenderTarget(internal._renderTarget);
  return true;
}
export type SavedBake = { key: string; width: number; height: number; depth: number; data: Float32Array };
export type BakeStore = { load(key: string): Promise<SavedBake | null>; save(bake: SavedBake): Promise<void> };
export class ProbeGI {
  grid: LightProbeGridWebGL | null = null;
  progress = 0;
  baked = false;
  paused = false;
  hideWhileBaking: () => THREE.Object3D[] = () => [];
  overhead = 1;
  budgetMs = BAKE_BUDGET_MAX_MS;
  private spacing: number | null = null;
  private cursor = 0;
  private pass = 0;
  private passes = 1;
  private full = false;
  private msPerProbe = 2;
  private key = '';
  private ticket = 0;
  private restoring: SavedBake | null = null;
  private axis: THREE.Data3DTexture | null = null;
  private halfAtlas: THREE.Data3DTexture | null = null;
  constructor(
    private readonly scene: THREE.Scene,
    private readonly store: BakeStore | null,
  ) {}
  get probes(): number {
    const r = this.grid?.resolution;
    return r ? r.x * r.y * r.z : 0;
  }
  get baking(): boolean {
    return this.full;
  }
  get activeStep(): boolean {
    return Boolean(this.grid && !this.paused && (this.restoring !== null || this.full));
  }
  configure(on: boolean, spacing: number, bounces: number) {
    if (!on) {
      this.drop();
      return;
    }
    this.passes = 1 + bounces;
    if (spacing === this.spacing && this.grid) return;
    this.drop();
    const w = GI_BOX.maxX - GI_BOX.minX;
    const h = GI_BOX.maxY - GI_BOX.minY;
    const d = GI_BOX.maxZ - GI_BOX.minZ;
    const [nx, ny, nz] = [probeCount(w, spacing), probeCount(h, spacing), probeCount(d, spacing)];
    const grid = new LightProbeGridWebGL(w + w / (nx - 1), h + h / (ny - 1), d + d / (nz - 1), nx, ny, nz);
    void (grid.position.set((GI_BOX.minX + GI_BOX.maxX) / 2, (GI_BOX.minY + GI_BOX.maxY) / 2, (GI_BOX.minZ + GI_BOX.maxZ) / 2), grid.updateBoundingBox(), this.scene.add(grid), (this.grid = grid), (this.spacing = spacing));
  }
  setKey(key: string) {
    if (!this.grid || !key || key === this.key) return;
    this.key = key;
    if (!this.store) {
      this.rebake();
      return;
    }
    const ticket = ++this.ticket;
    void ((this.full = false), (this.restoring = null));
    this.store.load(key).then(
      (saved) => {
        if (ticket !== this.ticket) return;
        if (saved) this.restoring = saved;
        else this.rebake();
      },
      () => ticket === this.ticket && this.rebake(),
    );
  }
  rebake() {
    void (this.dropAxis(), this.ticket++, (this.restoring = null), (this.cursor = 0), (this.pass = 0), (this.full = true), (this.progress = 0));
  }
  step(renderer: THREE.WebGLRenderer) {
    const grid = this.grid;
    if (!grid || this.paused) return;
    if (this.restoring) {
      const saved = this.restoring;
      this.restoring = null;
      if (this.restore(renderer, grid, saved)) void ((this.baked = true), (this.progress = 1));
      else this.rebake();
      return;
    }
    if (!this.full) return;
    const total = this.probes;
    const count = Math.min(Math.max(1, Math.floor(this.budgetMs / this.msPerProbe)), total - this.cursor, 96);
    const t0 = performance.now();
    this.hidden(() => grid.bake(renderer, this.scene, { start: this.cursor, count, pass: this.pass, ...CAPTURE }));
    void ((this.msPerProbe = THREE.MathUtils.lerp(this.msPerProbe, Math.max(0.05, (performance.now() - t0) / count), 0.3)), (this.cursor += count));
    if (this.cursor >= total) {
      void ((this.cursor = 0), this.pass++);
      if (this.pass >= this.passes) void ((this.full = false), (this.baked = true), this.save(renderer, grid));
    }
    this.progress = this.full ? (this.pass * total + this.cursor) / (this.passes * total) : 1;
  }
  private hidden(bake: () => void) {
    const hide = this.hideWhileBaking();
    const was = hide.map((o) => o.visible);
    for (const o of hide) o.visible = false;
    const surface = surfaceUniforms.rmSurface.value;
    surfaceUniforms.rmSurface.value = 0;
    try {
      withBaselineOfficeFill(this.overhead, bake);
    } finally {
      void ((surfaceUniforms.rmSurface.value = surface), hide.forEach((o, i) => void (o.visible = was[i])));
    }
  }
  private restore(_renderer: THREE.WebGLRenderer, grid: LightProbeGridWebGL, saved: SavedBake): boolean {
    const expectedW = grid.resolution.x;
    const expectedH = grid.resolution.y;
    const expectedD = 7 * (grid.resolution.z + 2);
    if (saved.width !== expectedW || saved.height !== expectedH || saved.depth !== expectedD || saved.data.length !== expectedW * expectedH * expectedD * 4) return false;
    void (grid.updateBoundingBox(), this.prepareAxis(grid, saved));
    return true;
  }
  private save(renderer: THREE.WebGLRenderer, grid: LightProbeGridWebGL) {
    const atlas = grid.texture;
    if (!atlas) return;
    const { width, height, depth } = atlas.image;
    const copy = new THREE.WebGL3DRenderTarget(width, height, depth, { format: THREE.RGBAFormat, type: THREE.FloatType, depthBuffer: false });
    const was = renderer.getRenderTarget();
    const data = new Float32Array(width * height * depth * 4);
    const layer = width * height * 4;
    try {
      void (renderer.initRenderTarget(copy), renderer.copyTextureToTexture(atlas, copy.texture));
      for (let z = 0; z < depth; z++) void (renderer.setRenderTarget(copy, z), renderer.readRenderTargetPixels(copy, 0, 0, width, height, data.subarray(z * layer, (z + 1) * layer)));
    } finally {
      void (renderer.setRenderTarget(was), copy.dispose());
    }
    const saved = { key: this.key, width, height, depth, data };
    this.prepareAxis(grid, saved);
    if (this.store && this.key) void this.store.save(saved).catch(() => {});
  }
  private prepareAxis(grid: LightProbeGridWebGL, saved: SavedBake) {
    this.dropAxis();
    this.halfAtlas = toHalfProbeAtlas(saved);
    grid.texture = this.halfAtlas;
    void ((this.axis = axisProbeTexture(saved)), (axisProbeUniforms.rmAxisSH.value = this.axis), (axisProbeUniforms.rmAxisReady.value = 1));
  }
  private dropAxis() {
    if (this.grid && this.halfAtlas && this.grid.texture === this.halfAtlas) {
      const internal = this.grid as LightProbeGridWebGL & { _renderTarget?: THREE.WebGL3DRenderTarget | null };
      this.grid.texture = internal._renderTarget?.texture ?? null;
    }
    void ((axisProbeUniforms.rmAxisReady.value = 0), (axisProbeUniforms.rmAxisSH.value = null), this.axis?.dispose(), (this.axis = null), this.halfAtlas?.dispose(), (this.halfAtlas = null));
  }
  private drop() {
    this.dropAxis();
    if (this.grid) void (this.scene.remove(this.grid), this.grid.dispose());
    void ((this.grid = null), (this.spacing = null), (this.baked = false), (this.full = false), (this.progress = 0), (this.key = ''), this.ticket++, (this.restoring = null));
  }
}
export class Remaster {
  private readonly layers = new MetalLayers();
  resolution = 1;
  private viewportHeight = 0;
  settings: RenderParams;
  readonly hdr: HdrPresenter;
  readonly gi: ProbeGI;
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private graded: THREE.WebGLRenderTarget | null = null;
  private readonly quad = new FullScreenQuad();
  private readonly outputSize = new THREE.Vector2();
  private readonly sizesOut = { render: { width: 1, height: 1 }, output: { width: 1, height: 1 } };
  private lastTemp = Number.NaN;
  private lastTint = Number.NaN;
  private readonly grade = shader(GRADE, {
    tColor: { value: null },
    exposure: { value: 1 },
    balance: { value: new THREE.Vector3(1, 1, 1) },
    contrast: { value: 1 },
    saturation: { value: 1 },
    vibrance: { value: 0 },
    peak: { value: 1 },
    view: { value: 0 },
    dither: { value: 0 },
  });
  private readonly present = shader(PRESENT, { tColor: { value: null }, texel: { value: new THREE.Vector2() }, sharpness: { value: 0 }, dither: { value: 1 } });
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    private readonly lights: RemasterLights,
    settings: RenderParams,
    onHdr: () => void,
    bakes: BakeStore | null,
  ) {
    void ((this.settings = settings), Object.assign(this.grade.defines, gradeDefines(settings)), (this.hdr = new HdrPresenter(renderer.getContext() as WebGL2RenderingContext, renderer.domElement, onHdr)));
    this.gi = new ProbeGI(scene, bakes);
  }
  shaderPasses(): { material: THREE.Material; pipeline: 'float' | 'canvas' }[] {
    return [
      { material: this.grade, pipeline: 'float' },
      { material: this.grade, pipeline: 'canvas' },
      { material: this.present, pipeline: 'canvas' },
      { material: this.layers.occluder, pipeline: 'canvas' },
      { material: this.layers.backing, pipeline: 'float' },
    ];
  }
  sizes(resolution = this.resolution): { render: { width: number; height: number }; output: { width: number; height: number } } {
    this.renderer.getDrawingBufferSize(this.outputSize);
    const outW = this.outputSize.x;
    const outH = resolution === 1 ? this.outputSize.y : Math.round(this.viewportHeight * this.renderer.getPixelRatio());
    const percent = Math.round(resolution * 100);
    const limit = this.renderer.capabilities.maxTextureSize;
    const out = this.sizesOut;
    void ((out.output.width = outW), (out.output.height = outH));
    out.render.width = Math.max(1, Math.min(limit, Math.round((outW * percent) / 100)));
    out.render.height = Math.max(1, Math.min(limit, Math.round((outH * percent) / 100)));
    return out;
  }
  get peak(): number {
    return this.settings.hdr && this.hdr.active ? this.settings.hdrPeak : 1;
  }
  describe(): string {
    const s = this.settings;
    const aa = s.msaa ? `${s.msaa}× MSAA` : 'no AA';
    const hdr = s.hdr ? (this.hdr.active ? `HDR ${s.hdrPeak}×` : this.hdr.state === 'starting' ? 'HDR starting' : 'SDR (HDR unavailable)') : 'SDR';
    const gi = s.gi ? (this.gi.baking ? ` · GI ${Math.round(this.gi.progress * 100)}%` : ' · GI') : '';
    return `${this.resolution < 1 ? `MetalFX ${Math.round(this.resolution * 100)}% · ` : ''}${aa} · ${hdr}${gi}`;
  }
  configure(s: RenderParams) {
    this.settings = s;
    const defines = gradeDefines(s);
    if (Object.entries(defines).some(([key, value]) => this.grade.defines[key] !== value)) void (Object.assign(this.grade.defines, defines), (this.grade.needsUpdate = true));
    const u = remasterUniforms;
    void ((u.glow.value = s.screenGlow), (u.emissive.value = s.emissive), (u.screens.value = s.screenLight), (u.fill.value = s.officeFill), (u.lamps.value = s.lampLight));
    void ((u.gi.value = s.gi ? s.giIntensity : 0), (u.giOnly.value = s.gi && s.debug === 'gi' ? 1 : 0), (surfaceUniforms.rmSurface.value = 1));
    void ((surfaceUniforms.rmContact.value = 1), this.gi.configure(s.gi, s.giSpacing, s.giBounces), this.hdr.set(s.hdr));
    void ((this.renderer.toneMapping = THREE_TONE[s.toneMap]), (this.renderer.toneMappingExposure = s.exposure));
    if (this.sceneRT && this.sceneRT.samples !== this.msaaSamples()) this.disposeTargets();
  }
  private msaaSamples(): number {
    return this.settings.msaa;
  }
  resized(resolution: number, height: number) {
    this.resolution = resolution;
    this.viewportHeight = height;
    this.hdr.resized();
  }
  private ensure(render: { width: number; height: number }) {
    const { width: w, height: h } = render;
    if (this.sceneRT && this.sceneRT.width === w && this.sceneRT.height === h) return;
    this.disposeTargets();
    const hdr = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, { ...hdr, depthBuffer: true, samples: this.msaaSamples(), resolveDepthBuffer: false, storeMultisampledDepthBuffer: false });
    this.graded = new THREE.WebGLRenderTarget(w, h, { ...hdr, depthBuffer: false });
  }
  draw(scene: THREE.Scene, camera: THREE.Camera) {
    const s = this.settings;
    const r = this.renderer;
    const { render, output } = this.sizes();
    this.ensure(render);
    const sceneRT = this.sceneRT!;
    const { sun, hemi, ambient } = this.lights;
    const sun0 = sun.intensity;
    const hemi0 = hemi.intensity;
    const amb0 = ambient.intensity;
    void ((sun.intensity = sun0 * s.moon), (hemi.intensity = hemi0 * s.skyFill), (ambient.intensity = amb0 * s.ambientFill));
    try {
      if (s.gi && this.gi.activeStep) {
        const u = remasterUniforms;
        const bakeGlow0 = u.bakeGlow.value;
        const emissive0 = u.emissive.value;
        const sunNow = sun.intensity;
        const hemiNow = hemi.intensity;
        const ambNow = ambient.intensity;
        void ((u.bakeGlow.value = s.giGlow), (u.emissive.value = emissive0 * s.giGlow), (sun.intensity = CLEAR_NIGHT.moon * s.moon), (hemi.intensity = CLEAR_NIGHT.hemi * s.skyFill));
        ambient.intensity = CLEAR_NIGHT.ambient * s.ambientFill;
        try {
          this.gi.step(r);
        } finally {
          void ((u.bakeGlow.value = bakeGlow0), (u.emissive.value = emissive0), (sun.intensity = sunNow), (hemi.intensity = hemiNow), (ambient.intensity = ambNow));
        }
      }
      r.setRenderTarget(sceneRT);
      if (this.resolution < 1) this.layers.drawScene(scene, camera, r, render.height, output.height);
      else r.render(scene, camera);
    } finally {
      void ((sun.intensity = sun0), (hemi.intensity = hemi0), (ambient.intensity = amb0), r.setRenderTarget(null));
    }
    const g = this.grade.uniforms;
    void ((g.tColor.value = sceneRT.texture), (g.exposure.value = s.exposure * (this.peak > 1 ? s.paperWhite : 1)), (r.toneMappingExposure = g.exposure.value));
    if (s.temperature !== this.lastTemp || s.tint !== this.lastTint) {
      void ((this.lastTemp = s.temperature), (this.lastTint = s.tint));
      const wb = whiteBalance(s.temperature, s.tint);
      g.balance.value.set(wb[0], wb[1], wb[2]);
    }
    void ((g.contrast.value = s.contrast), (g.saturation.value = s.saturation), (g.vibrance.value = s.vibrance), (g.peak.value = this.peak), (g.view.value = VIEW_INDEX[s.debug]));
    const dither = this.hdr.active ? 0 : 1;
    if (this.resolution < 1) r.setViewport(0, 0, render.width / r.getPixelRatio(), render.height / r.getPixelRatio());
    const direct = s.sharpen === 0 && (this.resolution < 1 || (render.width === this.outputSize.x && render.height === this.outputSize.y));
    void ((g.dither.value = direct ? dither : 0), this.blit(this.grade, direct ? null : this.graded));
    if (direct) return;
    const p = this.present.uniforms;
    void ((p.tColor.value = this.graded!.texture), p.texel.value.set(1 / render.width, 1 / render.height), (p.sharpness.value = s.sharpen), (p.dither.value = dither), this.blit(this.present, null));
  }
  private blit(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    void ((this.quad.material = material), this.renderer.setRenderTarget(target), this.quad.render(this.renderer));
  }
  drawLabels(scene: THREE.Scene, camera: THREE.Camera) {
    if (this.resolution < 1) {
      const { width, height } = this.sizesOut.output;
      this.layers.drawLabels(scene, camera, this.renderer, width, height);
    }
  }
  finishFrame() {
    const r = this.renderer;
    if (this.resolution < 1) r.setViewport(0, 0, r.domElement.width / r.getPixelRatio(), r.domElement.height / r.getPixelRatio());
    this.hdr.present();
  }
  private disposeTargets() {
    void (this.sceneRT?.dispose(), this.graded?.dispose(), (this.sceneRT = this.graded = null));
  }
}
