export type RemasterSettings = { enabled: boolean; hdr: boolean };
export const REMASTER_DEFAULTS: RemasterSettings = { enabled: false, hdr: false };
export function normalizeRemaster(saved: unknown): RemasterSettings {
  const out: RemasterSettings = { ...REMASTER_DEFAULTS };
  if (!saved || typeof saved !== 'object') return out;
  const s = saved as Record<string, unknown>;
  if (typeof s.enabled === 'boolean') out.enabled = s.enabled;
  if (typeof s.hdr === 'boolean') out.hdr = s.hdr;
  return out;
}
export type ToneMap = 'neutral' | 'agx' | 'aces' | 'reinhard' | 'cineon' | 'linear';
export type ToonRamp = 'classic' | 'bands5' | 'soft' | 'smooth';
export type DebugView = 'final' | 'hdr' | 'gi';
export type PaceMode = 'adaptive' | 'full';
export type RenderParams = {
  enabled: boolean;
  resolution: number;
  msaa: number;
  sharpen: number;
  hdr: boolean;
  hdrPeak: number;
  paperWhite: number;
  toneMap: ToneMap;
  exposure: number;
  gi: boolean;
  giIntensity: number;
  giGlow: number;
  giSpacing: number;
  giBounces: number;
  saturation: number;
  vibrance: number;
  contrast: number;
  temperature: number;
  tint: number;
  moon: number;
  skyFill: number;
  ambientFill: number;
  officeFill: number;
  screenLight: number;
  lampLight: number;
  emissive: number;
  screenGlow: number;
  toonRamp: ToonRamp;
  outlines: boolean;
  outlineThickness: number;
  outlineOpacity: number;
  debug: DebugView;
  pace: PaceMode;
};
const HDR_GLOW = 1.6;
const HDR_PEAK = 4;
export const resolveRemaster = (s: RemasterSettings): RenderParams => ({
  enabled: s.enabled,
  resolution: 1,
  msaa: 2,
  sharpen: 0,
  hdr: s.hdr,
  hdrPeak: HDR_PEAK,
  paperWhite: 1,
  toneMap: 'linear',
  exposure: 1.25,
  gi: true,
  giIntensity: 0.25,
  giSpacing: 1.4,
  giBounces: 2,
  saturation: 1,
  vibrance: 0,
  contrast: 1,
  temperature: 0,
  tint: 0,
  moon: 1,
  skyFill: 1,
  ambientFill: 0.95,
  officeFill: 0.95,
  screenLight: 1,
  lampLight: 0.9,
  emissive: 1,
  screenGlow: s.hdr ? HDR_GLOW : 1,
  giGlow: 0.25,
  toonRamp: 'smooth',
  outlines: false,
  outlineThickness: 1.8,
  outlineOpacity: 1,
  debug: 'final',
  pace: 'adaptive',
});
export const BAKE_FORMAT = 2;
export function bakeKey(p: RenderParams, overhead: number, build: string): string {
  if (!p.enabled || !p.gi || !build) return '';
  const inputs = [p.giSpacing, p.giBounces, p.giIntensity, p.giGlow, p.moon, p.skyFill, p.ambientFill, p.officeFill, p.screenLight, p.lampLight, p.emissive, p.screenGlow, p.toonRamp, overhead];
  return `gi${BAKE_FORMAT}|${build}|${inputs.join('|')}`;
}
export const probeCount = (span: number, spacing: number): number => Math.max(2, Math.round(span / spacing) + 1);
export const BAKE_BUDGET_MAX_MS = 14;
const BAKE_FRAME_SHARE = 0.5;
export function bakeBudget(fpsCap: number, refreshMs = 0): number {
  const interval = Math.max(fpsCap > 0 ? 1000 / fpsCap : 0, refreshMs > 0 ? refreshMs : 0);
  return !(interval > 0) ? BAKE_BUDGET_MAX_MS : Math.min(BAKE_BUDGET_MAX_MS, interval * BAKE_FRAME_SHARE);
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export function whiteBalance(temperature: number, tint: number): [number, number, number] {
  const t = clamp(temperature, -1, 1) * 0.25;
  const g = clamp(tint, -1, 1) * 0.15;
  const r = 1 + t;
  const b = 1 - t;
  const gg = 1 - g;
  const norm = 3 / (r + gg + b);
  return [r * norm, gg * norm, b * norm];
}
export const REMASTER_KEY = 'droid-office.remaster';
export function loadRemaster(): RemasterSettings {
  try {
    return normalizeRemaster(JSON.parse(localStorage.getItem(REMASTER_KEY) ?? 'null'));
  } catch {
    return { ...REMASTER_DEFAULTS };
  }
}
export function saveRemaster(s: RemasterSettings) {
  try {
    localStorage.setItem(REMASTER_KEY, JSON.stringify(s));
  } catch {
    // storage blocked
  }
}
