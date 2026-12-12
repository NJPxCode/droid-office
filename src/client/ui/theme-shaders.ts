// The stage draws each scene twice, once along each edge of the artwork.

import type { ThemeShader } from '../../shared/companion-themes';
import { CANAL } from './theme-shaders/canal';
import { CAUSTICS } from './theme-shaders/caustics';
import { THEME_VERTEX_SHADER } from './theme-shaders/common';
import { EMBERS } from './theme-shaders/embers';
import { FIREFLIES } from './theme-shaders/fireflies';
import { FOUNDRY } from './theme-shaders/foundry';
import { NEBULA } from './theme-shaders/nebula';
import { PETALS } from './theme-shaders/petals';
import { STARFIELD } from './theme-shaders/starfield';

export { THEME_VERTEX_SHADER };

export const THEME_FRAGMENT_SHADERS: Record<ThemeShader, string> = {
  nebula: NEBULA,
  starfield: STARFIELD,
  canal: CANAL,
  fireflies: FIREFLIES,
  embers: EMBERS,
  foundry: FOUNDRY,
  caustics: CAUSTICS,
  petals: PETALS,
};
