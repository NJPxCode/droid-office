export type KittyImageFormat = 24 | 32 | 100;
export type KittyAnimationFrame = { format: KittyImageFormat; compression?: 'z'; width: number; height: number; delayMs: number; data: string };
export type KittyImageRecord = {
  id: number;
  number?: number;
  format: KittyImageFormat;
  compression?: 'z';
  width: number;
  height: number;
  cols?: number;
  rows?: number;
  unicode?: boolean;
  data: string;
  rootDelayMs?: number;
  frames: KittyAnimationFrame[];
  animState?: number;
};
export type KittyControlParams = {
  a?: string;
  f?: number;
  t?: string;
  o?: string;
  i?: number;
  I?: number;
  p?: number;
  q?: number;
  m?: number;
  s?: number;
  v?: number;
  c?: number;
  r?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  X?: number;
  Y?: number;
  C?: number;
  z?: number;
  U?: number;
  d?: string;
  rawKeys?: ReadonlySet<string>;
};
export type KittyCommandEffect =
  | { type: 'none' }
  | { type: 'query' }
  | { type: 'image'; image: KittyImageRecord; display?: KittyPlaceRequest }
  | { type: 'place'; image: KittyImageRecord; display: KittyPlaceRequest }
  | { type: 'animate'; image: KittyImageRecord }
  | { type: 'delete'; selector: string; imageId?: number; placementId?: number; z?: number; free: boolean };
export type KittyPlaceRequest = {
  imageId: number;
  placementId: number;
  unicode: boolean;
  cols?: number;
  rows?: number;
  srcX?: number;
  srcY?: number;
  srcW?: number;
  srcH?: number;
  offsetX?: number;
  offsetY?: number;
  noCursorMove: boolean;
  z: number;
};
export type KittyProcessResult = { reply?: string; effect: KittyCommandEffect };
export type KittyStoreCheckpoint = { images: readonly KittyImageRecord[]; nextAutoId: number; pending?: { params: Omit<KittyControlParams, 'rawKeys'>; keys: string[]; data: string } };
export type KittyCheckpointPlacement = {
  imageId: number;
  placementId: number;
  row: number;
  col: number;
  cols: number;
  rows: number;
  z: number;
  srcX?: number;
  srcY?: number;
  srcW?: number;
  srcH?: number;
  offsetX?: number;
  offsetY?: number;
};
export type KittyGraphicsCheckpoint = { store?: KittyStoreCheckpoint; placements: KittyCheckpointPlacement[]; normalHistory?: number; region?: boolean; horizontalMargins?: boolean };
