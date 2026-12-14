export const KITTY_CELL_PX_W = 18;
export const KITTY_CELL_PX_H = 36;
export const KITTY_PLACEHOLDER_CHAR = '\udbfb\udeee';
export const KITTY_DIACRITICS: readonly number[] = [
  773, 781, 782, 784, 786, 829, 830, 831, 838, 842, 843, 844, 848, 849, 850, 855, 859, 867, 868, 869, 870, 871, 872, 873, 874, 875, 876, 877, 878, 879, 1155, 1156, 1157, 1158, 1159, 1426, 1427, 1428, 1429, 1431, 1432, 1433, 1436, 1437,
  1438, 1439, 1440, 1441, 1448, 1449, 1451, 1452, 1455, 1476, 1552, 1553, 1554, 1555, 1556, 1557, 1558, 1559, 1623, 1624, 1625, 1626, 1627, 1629, 1630, 1750, 1751, 1752, 1753, 1754, 1755, 1756, 1759, 1760, 1761, 1762, 1764, 1767, 1768,
  1771, 1772, 1840, 1842, 1843, 1845, 1846, 1850, 1853, 1855, 1856, 1857, 1859, 1861, 1863, 1865, 1866, 2027, 2028, 2029, 2030, 2031, 2032, 2033, 2035, 2070, 2071, 2072, 2073, 2075, 2076, 2077, 2078, 2079, 2080, 2081, 2082, 2083, 2085,
  2086, 2087, 2089, 2090, 2091, 2092, 2093, 2385, 2387, 2388, 3970, 3971, 3974, 3975, 4957, 4958, 4959, 6109, 6458, 6679, 6773, 6774, 6775, 6776, 6777, 6778, 6779, 6780, 7019, 7021, 7022, 7023, 7024, 7025, 7026, 7027, 7376, 7377, 7378,
  7386, 7387, 7392, 7616, 7617, 7619, 7620, 7621, 7622, 7623, 7624, 7625, 7627, 7628, 7633, 7634, 7635, 7636, 7637, 7638, 7639, 7640, 7641, 7642, 7643, 7644, 7645, 7646, 7647, 7648, 7649, 7650, 7651, 7652, 7653, 7654, 7678, 8400, 8401,
  8404, 8405, 8406, 8407, 8411, 8412, 8417, 8423, 8425, 8432, 11503, 11504, 11505, 11744, 11745, 11746, 11747, 11748, 11749, 11750, 11751, 11752, 11753, 11754, 11755, 11756, 11757, 11758, 11759, 11760, 11761, 11762, 11763, 11764, 11765,
  11766, 11767, 11768, 11769, 11770, 11771, 11772, 11773, 11774, 11775, 42607, 42620, 42621, 42736, 42737, 43232, 43233, 43234, 43235, 43236, 43237, 43238, 43239, 43240, 43241, 43242, 43243, 43244, 43245, 43246, 43247, 43248, 43249, 43696,
  43698, 43699, 43703, 43704, 43710, 43711, 43713, 65056, 65057, 65058, 65059, 65060, 65061, 65062, 68111, 68152, 119173, 119174, 119175, 119176, 119177, 119210, 119211, 119212, 119213, 119362, 119363, 119364,
];
const DIACRITIC_MAP = new Map<number, number>(KITTY_DIACRITICS.map((cp, idx) => [cp, idx]));
export const isKittyPlaceholderCell = (chars: string): boolean => chars.length >= 2 && chars.charCodeAt(0) === 0xdbfb && chars.charCodeAt(1) === 0xdeee;
export function stripKittyPlaceholders(text: string, replacement = ''): string {
  if (!text.includes(KITTY_PLACEHOLDER_CHAR)) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 0xdbfb && text.charCodeAt(i + 1) === 0xdeee) {
      i += 2;
      while (i < text.length) {
        const cp = text.codePointAt(i)!;
        const step = cp > 0xffff ? 2 : 1;
        if (DIACRITIC_MAP.has(cp) || (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe20 && cp <= 0xfe2f)) i += step;
        else break;
      }
      out += replacement;
      continue;
    }
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    void ((out += text.slice(i, i + step)), (i += step));
  }
  return out;
}
export type DecodedPlaceholder = { imageId: number; placementId: number; row: number; col: number; msb: number };
export function decodePlaceholderCell(chars: string, fgLow24: number, underlineLow24 = 0, prev?: DecodedPlaceholder): DecodedPlaceholder | undefined {
  if (!isKittyPlaceholderCell(chars)) return undefined;
  let dCount = 0;
  let d0 = -1;
  let d1 = -1;
  let d2 = -1;
  let i = 2;
  while (i < chars.length && dCount < 3) {
    const cp = chars.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    const idx = DIACRITIC_MAP.get(cp);
    if (idx !== undefined) {
      if (dCount === 0) d0 = idx;
      else if (dCount === 1) d1 = idx;
      else d2 = idx;
      dCount++;
    }
  }
  const baseId = fgLow24 & 0xffffff;
  const placementId = underlineLow24 & 0xffffff;
  let msb = 0;
  if (dCount >= 3) msb = d2 & 0xff;
  else if (prev && (prev.imageId & 0xffffff) === baseId && prev.placementId === placementId) msb = prev.msb;
  const imageId = (((msb & 0xff) << 24) | baseId) >>> 0;
  if (!imageId) return undefined;
  const samePrev = prev && prev.imageId === imageId && prev.placementId === placementId;
  let row = 0;
  let col = 0;
  if (dCount === 0) {
    if (samePrev) void ((row = prev.row), (col = prev.col + 1));
  } else if (dCount === 1) {
    row = d0;
    if (samePrev && prev.row === row) col = prev.col + 1;
  } else void ((row = d0), (col = d1));
  return { imageId, placementId, row, col, msb };
}
export function decodeTerminalPlaceholder(cell: { char: number; chars?: string; fg: number; fgRgb?: number; underlineRgb?: number; underlineColorIndex?: number }, prev?: DecodedPlaceholder): DecodedPlaceholder | undefined {
  if (cell.char !== KITTY_PLACEHOLDER_CHAR.codePointAt(0)) return;
  const fg = cell.fg >= 0 && cell.fg < 256 ? cell.fg : (cell.fgRgb ?? 0);
  return decodePlaceholderCell(cell.chars ?? KITTY_PLACEHOLDER_CHAR, fg, cell.underlineColorIndex ?? cell.underlineRgb, prev);
}
export function cellUnderlineId(cell: unknown): number {
  const c = cell as { hasExtendedAttrs?: () => number | boolean; extended?: { underlineColor?: number }; getUnderlineColor?: () => number } | null | undefined;
  const uc = c?.hasExtendedAttrs?.() ? c.extended?.underlineColor : 0;
  return !uc || uc === -1 || (uc & 0x03000000) === 0 ? 0 : (c?.getUnderlineColor?.() ?? 0) & 0xffffff;
}
