import { type LayoutMode, rectsFor } from '../../dashboard-workspace';
import { svgEl } from './dom';
export function layoutGlyph(mode: LayoutMode): SVGSVGElement {
  const rects = rectsFor(mode, 0.5, 0.5);
  const half = rects.length > 4 ? 0.5 : 0.75;
  const inset = (inner: boolean) => (inner ? half : 0);
  return svgEl(
    'svg',
    { width: 18, height: 14, viewBox: '0 0 18 14', 'aria-hidden': 'true' },
    ...rects.map(([x, y, w, hgt], i) => {
      const rect = svgEl('rect', {
        x: 1 + x * 16 + inset(x > 0.001),
        y: 1 + y * 12 + inset(y > 0.001),
        width: Math.max(1.5, w * 16 - inset(x > 0.001) - inset(x + w < 0.999)),
        height: Math.max(1.5, hgt * 12 - inset(y > 0.001) - inset(y + hgt < 0.999)),
        rx: 1.2,
      });
      if (i === 0) rect.classList.add('lead');
      return rect;
    }),
  );
}
