export const TILE_SCALE = 4;
export const LABEL_SCALE = 3;
export const SCREEN_SCALE = 2;
export const ANISOTROPY = 16;
const MAX_SIDE = 4096;
export const fitScale = (w: number, h: number, scale: number): number => Math.min(scale, MAX_SIDE / Math.max(w, h));
