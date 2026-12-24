import { encode } from 'uqr';
import { DIAL_VIEWBOX, dialGeometry } from '../../../shared/effort-dial';
import type { FactoryMetricSample } from '../../../shared/factory-computers';
import type { AgentEffort } from '../../../shared/protocol';
import type { ThreadToolIcon } from '../../../shared/thread-presentation';
import { EFFORT_LABEL } from '../effort-label';
import type { FileIcon } from '../file-icons';
export const SVG_NS = 'http://www.w3.org/2000/svg';
export type SvgAttrs = Record<string, string | number | undefined>;
export type StrokeSvgOptions = { size?: number; strokeWidth?: number; className?: string; viewBox?: string };
export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: SvgAttrs = {}, ...children: Node[]): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) node.setAttribute(k, String(v));
  if (children.length) node.append(...children);
  return node;
}
export const svgStop = (offset: string | number, color: string, opacity?: number): SVGStopElement => svgEl('stop', { offset, 'stop-color': color, 'stop-opacity': opacity });
export function strokeSvg(paths: string, { size = 16, strokeWidth = 1.75, className = 'icon', viewBox = '0 0 24 24' }: StrokeSvgOptions = {}): SVGSVGElement {
  const svg = svgEl('svg', { viewBox, width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': strokeWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: className });
  return (svg.innerHTML = paths), svg;
}
export const LUCIDE_SHARED = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  copyLucide: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  fileFolded: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
} as const;
export const UI_ICON_PATHS = {
  star: '<path d="m12 2 3.1 6.4 7 1-5 4.9 1.2 7L12 18l-6.3 3.3 1.2-7-5-4.9 7-1Z"/>',
  tag: '<path d="M3 3h9l9 9-9 9-9-9Z"/><circle cx="8" cy="8" r="1"/>',
  search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><path d="M12 20h.01"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  board: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21l2.5-5M16 21l-2.5-5"/><path d="M7 8h6M7 11h10"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  usage: '<path d="M4 19V5M4 19h16M8 15v-3M12 15V8M16 15v-5M20 15V6"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  external: LUCIDE_SHARED.external,
  check: LUCIDE_SHARED.check,
  alert: LUCIDE_SHARED.alert,
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  plus: LUCIDE_SHARED.plus,
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  home: '<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/>',
  play: '<path d="m7 4 13 8-13 8z"/>',
  message: LUCIDE_SHARED.message,
  back: '<path d="m12 19-7-7 7-7M19 12H5"/>',
  link: LUCIDE_SHARED.link,
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
  cube: '<path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10"/>',
  minus: LUCIDE_SHARED.minus,
  frame: '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/>',
  arrow: '<path d="M5 12h14M13 5l7 7-7 7"/>',
  arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  diff: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M12 7v6M9 10h6M9 17h6"/>',
  fork: '<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V9M12 12v3"/>',
  branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  x: LUCIDE_SHARED.x,
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  maximize: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  minimize: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>',
  paneAdd: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="M15 8.5v7M11.5 12h7"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
  panes: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  bot: LUCIDE_SHARED.bot,
  phone:
    '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  phoneOff:
    '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><path d="M22 2 2 22"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><path d="M12 18v4"/>',
  micOff: '<path d="M2 2l20 20"/><path d="M18.89 13.23A7 7 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><path d="M12 19v3"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
} as const;
export type IconName = keyof typeof UI_ICON_PATHS;
export const icon = (name: IconName, size = 16): SVGSVGElement => strokeSvg(UI_ICON_PATHS[name], { size, strokeWidth: 1.75, className: 'icon' });
export const MD_ICON_PATHS = {
  copy: LUCIDE_SHARED.copyLucide,
  check: LUCIDE_SHARED.check,
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  sparkles:
    '<path d="M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.14a.5.5 0 0 1 .96 0L14.06 8.5A2 2 0 0 0 15.5 9.94l6.14 1.58a.5.5 0 0 1 0 .96L15.5 14.06a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
  messageSquare: LUCIDE_SHARED.message,
  triangleAlert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  circleAlert: LUCIDE_SHARED.alert,
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  reset: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  plus: LUCIDE_SHARED.plus,
  minus: LUCIDE_SHARED.minus,
  x: LUCIDE_SHARED.x,
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  textQuote: '<path d="M17 6H3"/><path d="M21 12H8"/><path d="M21 18H8"/><path d="M3 12v6"/>',
  image: LUCIDE_SHARED.image,
} as const;
export type MdIconName = keyof typeof MD_ICON_PATHS;
export const mdIcon = (name: MdIconName, size = 16): SVGSVGElement => strokeSvg(MD_ICON_PATHS[name], { size, strokeWidth: 2, className: 'icon' });
export const TOOL_ICON_PATHS = {
  read: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  glob: '<path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M4.268 21a2 2 0 0 0 1.727 1H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3"/><path d="m9 18-1.5-1.5"/><circle cx="5" cy="14" r="3"/>',
  list: '<path d="M21 12h-8"/><path d="M21 6H8"/><path d="M21 18h-8"/><path d="M3 6v4c0 1.1.9 2 2 2h3"/><path d="M3 10v6c0 1.1.9 2 2 2h3"/>',
  web: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  link: LUCIDE_SHARED.link,
  terminal: '<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>',
  edit: '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
  create: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 18v-6"/>',
  delete: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  patch: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M9 10h6"/><path d="M12 13V7"/><path d="M9 17h6"/>',
  ask: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  plan: '<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>',
  bot: LUCIDE_SHARED.bot,
  skill: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  spec: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  image: LUCIDE_SHARED.image,
  memory: LUCIDE_SHARED.fileFolded,
  tool: LUCIDE_SHARED.fileFolded,
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  copy: LUCIDE_SHARED.copyLucide,
  check: LUCIDE_SHARED.check,
  alert: LUCIDE_SHARED.alert,
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  external: LUCIDE_SHARED.external,
} satisfies Record<ThreadToolIcon | string, string>;
export type ThreadToolGlyph = keyof typeof TOOL_ICON_PATHS;
export const toolGlyph = (name: ThreadToolGlyph, size = 14): SVGSVGElement => strokeSvg(TOOL_ICON_PATHS[name], { size, strokeWidth: 1.7, className: 'icon' });
export const PIN_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M16 9V4h1a1 1 0 0 0 0-2H7a1 1 0 0 0 0 2h1v5a3 3 0 0 1-3 3v2h5.97v7l1 1 1-1v-7H19v-2a3 3 0 0 1-3-3z"/></svg>';
export const checkGlyph = (): SVGSVGElement =>
  svgEl(
    'svg',
    { viewBox: '0 0 12 12', width: 10, height: 10, 'aria-hidden': 'true' },
    svgEl('path', { d: 'M2.3 6.2 4.9 8.8 9.7 3.4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
export const pictureGlyph = (): SVGSVGElement =>
  svgEl(
    'svg',
    { viewBox: '0 0 20 20', width: 18, height: 18, 'aria-hidden': 'true' },
    svgEl('rect', { x: 2.25, y: 3.25, width: 15.5, height: 13.5, rx: 2, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4 }),
    svgEl('circle', { cx: 7, cy: 7.8, r: 1.4, fill: 'currentColor' }),
    svgEl('path', { d: 'M3 15.2 7.6 10.8 11.2 14 13.8 11.6 17 15.2', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
export const searchGlassIcon = (): SVGSVGElement => svgEl('svg', { viewBox: '0 0 24 24', width: 18, height: 18 }, svgEl('circle', { cx: 11, cy: 11, r: 6.5 }), svgEl('path', { d: 'm16 16 4.5 4.5' }));
export const fsIcon = (): SVGSVGElement =>
  svgEl(
    'svg',
    { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    svgEl('path', { d: 'M2.5 6V2.5H6.5M9.5 2.5H13.5V6.5M13.5 10v3.5H10M6.5 13.5H2.5V10', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
export const computerLoadBarSvg = (pct: number): SVGSVGElement =>
  svgEl('svg', { viewBox: '0 0 100 4', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svgEl('rect', { class: 'cmp-bar-track', width: 100, height: 4 }), svgEl('rect', { class: 'cmp-bar-fill', width: pct, height: 4 }));
export function computerTelemetryChartSvg(name: string, samples: FactoryMetricSample[], value: (s: FactoryMetricSample) => number, hours: number, start: number, end: number): SVGSVGElement {
  const [W, H] = [600, 120];
  const x = (at: number) => ((at - start) / (end - start)) * W;
  const y = (v: number) => H - (Math.max(0, Math.min(100, v)) / 100) * H;
  const runs: FactoryMetricSample[][] = [];
  for (const s of samples) {
    const run = runs[runs.length - 1];
    if (run && s.at - run[run.length - 1].at <= 16 * 60_000) run.push(s);
    else runs.push([s]);
  }
  const paths: SVGElement[] = [svgEl('line', { x1: 0, y1: y(90), x2: W, y2: y(90), class: 'grid' })];
  for (const run of runs) {
    const line = run.map((s, i) => `${i ? 'L' : 'M'}${x(s.at).toFixed(1)},${y(value(s)).toFixed(1)}`).join('');
    if (run.length > 1) paths.push(svgEl('path', { d: `${line}L${x(run[run.length - 1].at).toFixed(1)},${H}L${x(run[0].at).toFixed(1)},${H}Z`, class: 'fill' }));
    paths.push(svgEl('path', { d: run.length > 1 ? line : `M${x(run[0].at) - 1},${y(value(run[0]))}h2`, class: 'line' }));
  }
  return svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${name} over the last ${hours} hours` }, ...paths);
}
export function effortDial(effort: AgentEffort): SVGSVGElement {
  const g = dialGeometry(effort);
  const label = `${EFFORT_LABEL[effort]} effort`;
  const title = svgEl('title');
  title.textContent = label;
  return svgEl(
    'svg',
    { class: 'effort-dial', viewBox: DIAL_VIEWBOX.join(' '), width: DIAL_VIEWBOX[2], height: DIAL_VIEWBOX[3], role: 'img', 'aria-label': label, 'data-effort': effort },
    title,
    ...g.ticks.map((t) => svgEl('line', { class: 'effort-dial-tick', ...t })),
    svgEl('path', { class: 'effort-dial-track', d: g.track }),
    svgEl('path', { class: 'effort-dial-arc', d: g.arc, stroke: g.color }),
    svgEl('line', { class: 'effort-dial-needle', ...g.needle, stroke: g.color }),
    svgEl('circle', { class: 'effort-dial-hub', ...g.hub }),
  );
}
export function sparklineSvg(nums: number[], formatNumber: (n: number) => string): SVGSVGElement {
  const [width, height, pad] = [120, 32, 3];
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min;
  const coords = nums.map(
    (v, idx) => [Number((nums.length === 1 ? width / 2 : pad + (idx / (nums.length - 1)) * (width - pad * 2)).toFixed(2)), Number((span === 0 ? height / 2 : height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(2))] as const,
  );
  const shapes: SVGElement[] =
    coords.length >= 2
      ? [
          svgEl('polygon', { class: 'jr-sparkline-area', points: `${coords[0][0]},${height - pad} ${coords.map(([x, y]) => `${x},${y}`).join(' ')} ${coords[coords.length - 1][0]},${height - pad}` }),
          svgEl('polyline', { class: 'jr-sparkline-line', fill: 'none', points: coords.map(([x, y]) => `${x},${y}`).join(' ') }),
        ]
      : [svgEl('line', { class: 'jr-sparkline-line', x1: pad, y1: height / 2, x2: width - pad, y2: height / 2 })];
  const last = coords[coords.length - 1];
  shapes.push(svgEl('circle', { class: 'jr-sparkline-dot', cx: last[0], cy: last[1], r: 2.25 }));
  return svgEl(
    'svg',
    { viewBox: `0 0 ${width} ${height}`, class: 'jr-sparkline-svg', role: 'img', 'aria-label': `Sparkline from ${formatNumber(nums[0])} to ${formatNumber(nums[nums.length - 1])} (min ${formatNumber(min)}, max ${formatNumber(max)})` },
    ...shapes,
  );
}
export function qrShape(text: string): { size: number; path: string; badge: number } {
  const qr = encode(text, { ecc: 'Q', border: 3 });
  const badge = 9 + ((qr.size - 15) % 2);
  const lo = (qr.size - badge) / 2;
  let path = '';
  return (
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark && !(x >= lo && x < lo + badge && y >= lo && y < lo + badge)) path += `M${x} ${y}h1v1h-1z`;
      }),
    ),
    { size: qr.size, path, badge }
  );
}
export function qrCode(text: string): SVGSVGElement {
  const { size, path, badge } = qrShape(text);
  const at = (size - badge) / 2;
  return svgEl(
    'svg',
    { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': 'Pairing QR code for Droid Office for Android', 'shape-rendering': 'crispEdges' },
    svgEl('rect', { width: size, height: size, fill: '#ffffff' }),
    svgEl('path', { d: path, fill: '#0a0a0a' }),
    svgEl('rect', { x: at + 0.5, y: at + 0.5, width: badge - 1, height: badge - 1, rx: 1.6, fill: '#ffffff', 'shape-rendering': 'geometricPrecision' }),
    svgEl('image', { href: '/favicon.svg', x: at + 1.25, y: at + 1.25, width: badge - 2.5, height: badge - 2.5 }),
  );
}
function fileLabel(text: string, x: number, y: number, size: number, fill: string): SVGTextElement {
  const t = svgEl('text', { x, y, 'font-size': size, fill, 'text-anchor': 'middle', 'font-weight': 700, 'font-family': 'var(--font-sans)', 'letter-spacing': '-0.02em' });
  return (t.textContent = text), t;
}
export function iconSvg(icon: FileIcon, open = false): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: 16, height: 16, class: 'ft-icon', 'aria-hidden': 'true', focusable: 'false' });
  const { color } = icon;
  if (icon.shape === 'badge') {
    const text = icon.label ?? '';
    svg.append(svgEl('rect', { x: 1, y: 2.5, width: 14, height: 11, rx: 2.2, fill: color }), fileLabel(text, 8, text.length >= 3 ? 10.2 : 10.7, text.length >= 3 ? 5.6 : text.length === 2 ? 7 : 8.2, icon.darkText ? '#141414' : '#ffffff'));
  } else if (icon.shape === 'page')
    svg.append(
      svgEl('path', { d: 'M3.5 1.5h6l3 3v10h-9z', fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
      svgEl('path', { d: 'M9.5 1.5v3h3', fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
      icon.label
        ? fileLabel(icon.label, 8, 12.2, icon.label.length >= 3 ? 4.4 : icon.label.length === 2 ? 5.2 : 6.6, color)
        : svgEl('path', { d: 'M5.5 8h5M5.5 10.2h5M5.5 12.4h3', stroke: color, 'stroke-width': 1, 'stroke-linecap': 'round', opacity: 0.8 }),
    );
  else if (icon.shape === 'cog')
    svg.append(
      svgEl('circle', { cx: 8, cy: 8, r: 5, fill: 'none', stroke: color, 'stroke-width': 2.4, 'stroke-dasharray': '2.2 1.73' }),
      svgEl('circle', { cx: 8, cy: 8, r: 3.6, fill: 'none', stroke: color, 'stroke-width': 1.3 }),
      svgEl('circle', { cx: 8, cy: 8, r: 1.2, fill: color }),
    );
  else if (icon.shape === 'lock')
    svg.append(
      svgEl('path', { d: 'M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7', fill: 'none', stroke: color, 'stroke-width': 1.4 }),
      svgEl('rect', { x: 3.5, y: 7, width: 9, height: 7, rx: 1.5, fill: color }),
      svgEl('circle', { cx: 8, cy: 10.5, r: 1.1, fill: '#141414' }),
    );
  else if (icon.shape === 'info')
    svg.append(svgEl('circle', { cx: 8, cy: 8, r: 6.3, fill: color }), svgEl('circle', { cx: 8, cy: 5, r: 1.05, fill: '#141414' }), svgEl('rect', { x: 7.1, y: 6.9, width: 1.8, height: 5, rx: 0.6, fill: '#141414' }));
  else if (icon.shape === 'braces') {
    svg.append(
      svgEl('path', {
        d: 'M5.5 2.5c-1.6 0-2 .7-2 2v1.6c0 1-.5 1.6-1.5 1.9 1 .3 1.5.9 1.5 1.9v1.6c0 1.3.4 2 2 2M10.5 2.5c1.6 0 2 .7 2 2v1.6c0 1 .5 1.6 1.5 1.9-1 .3-1.5.9-1.5 1.9v1.6c0 1.3-.4 2-2 2',
        fill: 'none',
        stroke: color,
        'stroke-width': 1.4,
        'stroke-linecap': 'round',
      }),
      svgEl('circle', { cx: 8, cy: 8, r: 1, fill: color }),
    );
  } else if (icon.shape === 'folder') {
    svg.append(
      ...(open
        ? [
            svgEl('path', { d: 'M1.5 12.5v-9a1 1 0 0 1 1-1h3.2l1.5 1.5h5.3a1 1 0 0 1 1 1v1.5', fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
            svgEl('path', { d: 'M1.5 12.5l2-6h11.5l-2 6z', fill: color, 'fill-opacity': 0.35, stroke: color, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
          ]
        : [svgEl('path', { d: 'M1.5 3.5a1 1 0 0 1 1-1h3.2l1.5 1.5h6.3a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z', fill: color, 'fill-opacity': 0.35, stroke: color, 'stroke-width': 1.2, 'stroke-linejoin': 'round' })]),
    );
  }
  return svg;
}
export type ToolGlyph = 'chevron' | 'collapse' | 'expand' | 'locate' | 'refresh' | 'search' | 'files';
export const GLYPH_PATHS: Record<ToolGlyph, string> = {
  chevron: 'M6 4l4 4-4 4',
  collapse: 'M4 3l4 4 4-4M4 13l4-4 4 4',
  expand: 'M4 6l4-4 4 4M4 10l4 4 4-4',
  locate: 'M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.3 10.3l3.2 3.2',
  files: 'M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3',
};
export const glyph = (name: ToolGlyph, cls = 'ft-glyph'): SVGSVGElement =>
  svgEl(
    'svg',
    { viewBox: '0 0 16 16', width: 16, height: 16, class: cls, 'aria-hidden': 'true', focusable: 'false' },
    svgEl('path', { d: GLYPH_PATHS[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
