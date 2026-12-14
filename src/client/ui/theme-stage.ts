import { parseHex, type ThemeShader, type ThemeStageSpec } from '../../shared/companion-themes';
import { THEME_FRAGMENT_SHADERS, THEME_VERTEX_SHADER } from './theme-shaders';
export type ThemeStage = { show(spec: ThemeStageSpec | null, animate: boolean, artwork?: HTMLImageElement): void; destroy(): void };
export function colorUniforms(colors: readonly string[]): Float32Array {
  const list = colors.length ? colors.slice(0, 4) : ['#000000'];
  const out = new Float32Array(12);
  for (let i = 0; i < 4; i++) {
    const { r, g, b } = parseHex(list[Math.min(i, list.length - 1)]);
    void ((out[i * 3] = r / 255), (out[i * 3 + 1] = g / 255), (out[i * 3 + 2] = b / 255));
  }
  return out;
}
export const edgeWidth = (width: number, height: number) => Math.floor(Math.min(width / 8, height * 0.26));
export function stageSize(cssW: number, cssH: number, dpr: number): { width: number; height: number } {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return { width: Math.max(1, Math.round(cssW * ratio)), height: Math.max(1, Math.round(cssH * ratio)) };
}
export function observedSize(device: { inlineSize: number; blockSize: number } | undefined, cssW: number, cssH: number, dpr: number): { width: number; height: number } {
  const scaled = stageSize(cssW, cssH, dpr);
  return device && Math.abs(device.inlineSize - scaled.width) <= 1 && Math.abs(device.blockSize - scaled.height) <= 1 ? { width: Math.max(1, device.inlineSize), height: Math.max(1, device.blockSize) } : scaled;
}
const MAX_STEP = 0.1;
export const stageAlphaScale = (blend: ThemeStageSpec['blend']): number => (blend === 'plus-lighter' ? 0 : blend === 'screen' ? 0.65 : 1);
export const stageCssBlend = (blend: ThemeStageSpec['blend']): ThemeStageSpec['blend'] => (blend === 'plus-lighter' || blend === 'screen' ? 'normal' : blend);
type Program = {
  program: WebGLProgram;
  uRes: WebGLUniformLocation | null;
  uArt: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uColors: WebGLUniformLocation | null;
  uEdge: WebGLUniformLocation | null;
  uAlphaScale: WebGLUniformLocation | null;
};
export function createThemeStage(canvas: HTMLCanvasElement): ThemeStage | null {
  const attrs: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' };
  const maybeGl = canvas.getContext('webgl2', attrs);
  if (!maybeGl) return null;
  const gl: WebGL2RenderingContext = maybeGl;
  let vao: WebGLVertexArrayObject | null = null;
  let vertex: WebGLShader | null = null;
  const programs = new Map<ThemeShader, Program | null>();
  let bound: Program | null = null;
  let spec: ThemeStageSpec | null = null;
  let specKey = '';
  let artwork: HTMLImageElement | undefined;
  let lightMap: WebGLTexture | null = null;
  let mappedSrc = '';
  let colors: Float32Array = new Float32Array(12);
  let alphaScale = 1;
  let animate = false;
  let time = 0;
  let last: number | null = null;
  let raf = 0;
  let lost = false;
  let destroyed = false;
  function compile(type: number, source: string, label: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    void (gl.shaderSource(sh, source), gl.compileShader(sh));
    return !gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost() ? (console.error(`theme-stage: ${label} failed to compile\n${gl.getShaderInfoLog(sh) ?? ''}`), gl.deleteShader(sh), null) : sh;
  }
  function setup() {
    void ((vao = gl.createVertexArray()), (vertex = compile(gl.VERTEX_SHADER, THEME_VERTEX_SHADER, 'vertex shader')), (lightMap = gl.createTexture()), gl.bindTexture(gl.TEXTURE_2D, lightMap));
    void (gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 512, 286), gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR), gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE));
    void (gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE), (mappedSrc = ''));
  }
  function programFor(shader: ThemeShader): Program | null {
    if (programs.has(shader)) return programs.get(shader) ?? null;
    let built: Program | null = null;
    const frag = vertex && compile(gl.FRAGMENT_SHADER, THEME_FRAGMENT_SHADERS[shader], shader);
    const program = frag && gl.createProgram();
    if (vertex && frag && program) {
      void (gl.attachShader(program, vertex), gl.attachShader(program, frag), gl.linkProgram(program), gl.detachShader(program, vertex), gl.detachShader(program, frag));
      if (gl.getProgramParameter(program, gl.LINK_STATUS))
        built = {
          program,
          uRes: gl.getUniformLocation(program, 'uRes'),
          uArt: gl.getUniformLocation(program, 'uArt'),
          uTime: gl.getUniformLocation(program, 'uTime'),
          uColors: gl.getUniformLocation(program, 'uColors'),
          uEdge: gl.getUniformLocation(program, 'uEdge'),
          uAlphaScale: gl.getUniformLocation(program, 'uAlphaScale'),
        };
      else {
        if (!gl.isContextLost()) console.error(`theme-stage: ${shader} failed to link\n${gl.getProgramInfoLog(program) ?? ''}`);
        gl.deleteProgram(program);
      }
    }
    if (frag) gl.deleteShader(frag);
    return programs.set(shader, built), built;
  }
  function clear() {
    void (gl.clearColor(0, 0, 0, 0), gl.clear(gl.COLOR_BUFFER_BIT));
  }
  function draw() {
    if (lost || destroyed) return;
    const p = bound ?? (spec && programFor(spec.shader));
    if (!p) {
      clear();
      return;
    }
    if (!bound) {
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const edge = edgeWidth(w, h);
      if (!edge) {
        clear();
        return;
      }
      void (gl.viewport(0, 0, w, h), gl.useProgram(p.program), gl.uniform2f(p.uRes, w, h), gl.uniform1f(p.uEdge, edge));
      if (artwork?.complete && artwork.naturalWidth) {
        if (mappedSrc !== artwork.src) {
          const small = document.createElement('canvas');
          void ((small.width = 512), (small.height = 286), small.getContext('2d')!.drawImage(artwork, 0, 0, small.width, small.height), gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, small));
          mappedSrc = artwork.src;
        }
        const [x, y] = artwork.style.objectPosition.split(' ').map(Number.parseFloat);
        const scale = Math.max(w / artwork.naturalWidth, h / artwork.naturalHeight);
        const sx = w / (artwork.naturalWidth * scale);
        const sy = h / (artwork.naturalHeight * scale);
        gl.uniform4f(p.uArt, sx, sy, (1 - sx) * x * 0.01, (1 - sy) * y * 0.01);
      } else gl.uniform4f(p.uArt, 0, 0, 0, 0);
      gl.uniform3fv(p.uColors, colors);
      if (p.uAlphaScale) gl.uniform1f(p.uAlphaScale, alphaScale);
      void (gl.bindVertexArray(vao), (bound = p));
    }
    void (gl.uniform1f(p.uTime, time), clear(), gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 2));
  }
  const running = () => animate && !!spec && !lost && !destroyed && !document.hidden;
  function frame(now: number) {
    raf = 0;
    if (!running() || !spec) return;
    if (last !== null) time += Math.min(MAX_STEP, Math.max(0, (now - last) / 1000)) * spec.speed;
    void ((last = now), draw(), (raf = requestAnimationFrame(frame)));
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    void ((raf = 0), (last = null));
  }
  function sync() {
    if (running()) {
      if (!raf) raf = requestAnimationFrame(frame);
      return;
    }
    void (stop(), draw());
  }
  function resize(width: number, height: number) {
    if (!width || !height) return;
    if (canvas.width === width && canvas.height === height) return;
    void ((canvas.width = width), (canvas.height = height), (bound = null));
    if (!raf) draw();
  }
  const observer = new ResizeObserver((entries) => {
    const e = entries[entries.length - 1];
    const box = e.contentBoxSize?.[0];
    const cssW = box ? box.inlineSize : e.contentRect.width;
    const cssH = box ? box.blockSize : e.contentRect.height;
    if (!cssW || !cssH) return;
    const size = observedSize(e.devicePixelContentBoxSize?.[0], cssW, cssH, window.devicePixelRatio);
    resize(size.width, size.height);
  });
  try {
    observer.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    observer.observe(canvas);
  }
  const onVisibility = () => {
    if (document.hidden) stop();
    else sync();
  };
  const onLost = (e: Event) => void void (e.preventDefault(), (lost = true), stop(), programs.clear(), (bound = null), (vao = null), (vertex = null));
  const onRestored = () => void ((lost = false), setup(), sync());
  void (document.addEventListener('visibilitychange', onVisibility), canvas.addEventListener('webglcontextlost', onLost), canvas.addEventListener('webglcontextrestored', onRestored), setup());
  return {
    show(next, nextAnimate, image) {
      if (destroyed) return;
      const key = next ? `${next.shader}|${next.colors.join(',')}|${next.speed}|${next.blend}|${image?.src ?? ''}|${image?.style.objectPosition ?? ''}` : '';
      if (key === specKey && nextAnimate === animate) {
        if (!running() && !raf) draw();
        return;
      }
      if (!nextAnimate || next?.shader !== spec?.shader) time = 0;
      if (next && key !== specKey) void ((artwork = image), (colors = colorUniforms(next.colors)), (alphaScale = stageAlphaScale(next.blend)));
      if (key !== specKey) bound = null;
      void ((spec = next), (specKey = key), (animate = nextAnimate), sync());
    },
    destroy() {
      if (destroyed) return;
      void (stop(), (destroyed = true), observer.disconnect(), document.removeEventListener('visibilitychange', onVisibility), canvas.removeEventListener('webglcontextlost', onLost));
      canvas.removeEventListener('webglcontextrestored', onRestored);
      if (!gl.isContextLost()) {
        for (const p of programs.values()) if (p) gl.deleteProgram(p.program);
        if (vertex) gl.deleteShader(vertex);
        if (vao) gl.deleteVertexArray(vao);
        if (lightMap) gl.deleteTexture(lightMap);
      }
      void (programs.clear(), gl.getExtension('WEBGL_lose_context')?.loseContext());
    },
  };
}
