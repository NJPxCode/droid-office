export type FpsCap = 40 | 60 | 120;
export const FPS_CAPS: readonly FpsCap[] = [40, 60, 120];
export const RENDER_SCALES = [67, 75, 85, 100] as const;
export type RenderScale = (typeof RENDER_SCALES)[number];
export type GraphicsSettings = { overhead: number; fpsCap: FpsCap; renderScale: RenderScale; stats: boolean; rawMouse: boolean; lookSensitivity: number };
export const OVERHEAD_STEP = 0.05;
export const LOOK_SENSITIVITY_MIN = 0.1;
export const LOOK_SENSITIVITY_MAX = 3;
export const LOOK_SENSITIVITY_STEP = 0.05;
export const GRAPHICS_DEFAULTS: GraphicsSettings = { overhead: 1, fpsCap: 120, renderScale: 100, stats: true, rawMouse: false, lookSensitivity: 1 };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export function normalizeOverhead(v: number): number {
  const step = Math.round(OVERHEAD_STEP * 100);
  return clamp(Math.round((v * 100) / step) * step, 0, 100) / 100;
}
export function normalizeLookSensitivity(v: number): number {
  const step = Math.round(LOOK_SENSITIVITY_STEP * 100);
  return clamp(Math.round((v * 100) / step) * step, LOOK_SENSITIVITY_MIN * 100, LOOK_SENSITIVITY_MAX * 100) / 100;
}
export function normalizeGraphics(saved: unknown): GraphicsSettings {
  const g = { ...GRAPHICS_DEFAULTS };
  if (!saved || typeof saved !== 'object') return g;
  const s = saved as Record<string, unknown>;
  if (typeof s.overhead === 'number' && Number.isFinite(s.overhead)) g.overhead = normalizeOverhead(s.overhead);
  if (FPS_CAPS.includes(s.fpsCap as FpsCap)) g.fpsCap = s.fpsCap as FpsCap;
  if (RENDER_SCALES.includes(s.renderScale as RenderScale)) g.renderScale = s.renderScale as RenderScale;
  if (typeof s.stats === 'boolean') g.stats = s.stats;
  if (typeof s.rawMouse === 'boolean') g.rawMouse = s.rawMouse;
  if (typeof s.lookSensitivity === 'number' && Number.isFinite(s.lookSensitivity)) g.lookSensitivity = normalizeLookSensitivity(s.lookSensitivity);
  return g;
}
export const gpuBusy = (gpuMs: number, windowMs: number): number => (windowMs > 0 ? clamp(gpuMs / windowMs, 0, 1) : 0);
export function statsText(s: {
  fps: number;
  frameMs: number;
  fpsCap: FpsCap;
  gpu: { ms: number; busy: number } | null;
  gpuNote?: string;
  pacing?: string;
  system: number | null;
  render: { width: number; height: number };
  output: { width: number; height: number };
  scale: number;
  mode: string;
}): string {
  const lines = [`${Math.round(s.fps)} FPS · cap ${s.fpsCap} · ${s.frameMs.toFixed(1)} ms`];
  if (s.pacing) lines.push(s.pacing);
  if (s.gpu) lines.push(`GPU ${s.gpu.ms.toFixed(2)} ms/frame · ${Math.round(s.gpu.busy * 100)}% busy`);
  else if (s.gpuNote) lines.push(`GPU ${s.gpuNote}`);
  if (s.system !== null) lines.push(`Mac GPU ${Math.round(s.system)}%`);
  const resized = s.render.width !== s.output.width;
  return lines.push(`${Math.round(s.scale * 100)}% ${s.render.width}×${s.render.height}${resized ? ` → ${s.output.width}×${s.output.height}` : ''} · ${s.mode}`), lines.join('\n');
}
