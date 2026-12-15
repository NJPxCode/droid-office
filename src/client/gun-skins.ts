export const GUN_SKINS = [
  { id: 'space-gray', label: 'Space Gray', frame: '#494a4f', steel: '#58595f', grip: '#292a2e', trim: '#1a1b1e', accent: '#bac1cb' },
  { id: 'carbon', label: 'Carbon', frame: '#191d25', steel: '#2d3340', grip: '#13151c', trim: '#0c0e12', accent: '#ff4937' },
  { id: 'tidal', label: 'Tidal', frame: '#125976', steel: '#37a5ac', grip: '#173751', trim: '#0e2534', accent: '#8bffe3' },
  { id: 'royal', label: 'Royal', frame: '#392356', steel: '#e4b65e', grip: '#341c40', trim: '#211832', accent: '#ffd879' },
  { id: 'sakura', label: 'Sakura', frame: '#ffe2e0', steel: '#e38ca2', grip: '#aa526d', trim: '#5f374c', accent: '#ff416b' },
] as const;
export type GunSkin = (typeof GUN_SKINS)[number]['id'];
export const gunSkin = (id?: unknown) => GUN_SKINS.find((skin) => skin.id === id) ?? GUN_SKINS[0];
