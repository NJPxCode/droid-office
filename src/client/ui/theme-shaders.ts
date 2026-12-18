// The GLSL behind theme-stage.ts: one fragment source per THEME_SHADERS name, each drawn as a single
// fullscreen triangle. Every source shares HEADER's uniforms (uRes in device pixels, uTime in shader
// seconds, uColors and uColorCount from the theme) and helpers. Overlays paint premultiplied light on transparency over the artwork.

import type { ThemeShader } from '../../shared/companion-themes';
import { CAUSTICS } from './theme-shaders/caustics';
import { THEME_VERTEX_SHADER } from './theme-shaders/common';
import { EMBERS } from './theme-shaders/embers';
import { FIREFLIES } from './theme-shaders/fireflies';
import { FOUNDRY } from './theme-shaders/foundry';
import { NEBULA } from './theme-shaders/nebula';
import { PETALS } from './theme-shaders/petals';
import { RAIN } from './theme-shaders/rain';
import { STARFIELD } from './theme-shaders/starfield';

export { THEME_VERTEX_SHADER };

export const THEME_FRAGMENT_SHADERS: Record<ThemeShader, string> = {
  nebula: NEBULA,
  starfield: STARFIELD,
  fireflies: FIREFLIES,
  embers: EMBERS,
  foundry: FOUNDRY,
  caustics: CAUSTICS,
  petals: PETALS,
  rain: RAIN,
};
