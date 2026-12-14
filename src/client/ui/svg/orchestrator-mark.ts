import { strokeSvg, svgEl } from './dom';
export const ORCHESTRATOR_PATHS =
  '<rect class="orc-mark-frame" x="7" y="7" width="10" height="10" rx="2"/><rect class="orc-mark-core" x="10.5" y="10.5" width="3" height="3" rx="0.6" fill="currentColor" stroke="none"/><path class="orc-mark-stem" d="M12 7V4.5"/><rect class="orc-mark-node orc-mark-node-a" x="10.5" y="1.5" width="3" height="3" rx="0.6" fill="currentColor" stroke="none"/><path class="orc-mark-stem" d="M7 12H4.5"/><rect class="orc-mark-node orc-mark-node-b" x="1.5" y="10.5" width="3" height="3" rx="0.6" fill="currentColor" stroke="none"/><path class="orc-mark-plinth" d="M12 17v3.5M7 20.5h10"/><g class="orc-mark-arrow"><path d="M17 12h4"/><path d="M18.75 9.75 21 12l-2.25 2.25"/></g>';
export const orchestratorIcon = (size = 16, { animated = true }: { animated?: boolean } = {}): SVGSVGElement => strokeSvg(ORCHESTRATOR_PATHS, { size, strokeWidth: 1.75, className: animated ? 'icon orc-mark' : 'icon orc-mark static' });
export const orchestratorHeroBus = (): SVGSVGElement =>
  svgEl(
    'svg',
    { class: 'orc-hero-bus', width: 180, height: 45, viewBox: '0 0 180 45', preserveAspectRatio: 'xMaxYMid meet', 'aria-hidden': 'true' },
    svgEl('path', { class: 'orc-bus-rail', d: 'M0 22.5h10M14 22.5h22.5V7.5h138M14 22.5h160.5M14 22.5h22.5v15h138' }),
    svgEl('rect', { class: 'orc-bus-junction', x: 10, y: 20.5, width: 4, height: 4, rx: 0.6 }),
    ...[5, 20, 35].map((y) => svgEl('rect', { class: 'orc-bus-pad', x: 174.5, y, width: 5, height: 5, rx: 0.8 })),
    svgEl('rect', { class: 'orc-bus-packet', x: 42, y: 6.5, width: 10, height: 2, rx: 0.5 }),
    svgEl('rect', { class: 'orc-bus-packet orc-bus-packet-b', x: 22, y: 21.5, width: 10, height: 2, rx: 0.5 }),
    svgEl('rect', { class: 'orc-bus-packet orc-bus-packet-c', x: 42, y: 36.5, width: 10, height: 2, rx: 0.5 }),
  );
