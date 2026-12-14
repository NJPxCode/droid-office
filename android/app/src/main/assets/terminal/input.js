const [COLS, ROWS] = [
  [20, 400],
  [5, 200],
];
export const MAX_STEPS = 32;
export const [UTF8, SGR, URXVT] = [1005, 1006, 1015];
const clamp = (n, [lo, hi]) => Math.min(hi, Math.max(lo, n));
export const fitGrid = (w, h, cw, ch) => (w > 0 && h > 0 && cw > 0 && ch > 0 ? { cols: clamp(Math.floor(w / cw), COLS), rows: clamp(Math.floor(h / ch), ROWS) } : null);
export function fitScale(view, vw, vh, gw, gh, maxScale) {
  if (!(vw > 0 && vh > 0 && gw > 0 && gh > 0)) return 1;
  const s = Math.min(vw / gw, vh / gh);
  return view === 'phone' ? Math.min(1, s) : Math.min(maxScale, s);
}
export function fitFont(ideal, fits) {
  if (fits(ideal)) return;
  let [lo, hi] = [10, Math.floor(ideal * 10)];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid / 10)) lo = mid;
    else hi = mid - 1;
  }
  fits(lo / 10);
}
export function swipeInput(rows, state, col, row) {
  const n = Math.min(MAX_STEPS, Math.abs(Math.trunc(rows)));
  if (!n) return '';
  const up = rows < 0;
  if (state.mouse === 'none') return (state.appCursor ? (up ? '\x1bOA' : '\x1bOB') : up ? '\x1b[A' : '\x1b[B').repeat(n);
  const [btn, x, y] = [up ? 64 : 65, Math.max(1, col), Math.max(1, row)];
  const one =
    state.encoding === SGR
      ? `\x1b[<${btn};${x};${y}M`
      : state.encoding === URXVT
        ? `\x1b[${btn + 32};${x};${y}M`
        : `\x1b[M${String.fromCharCode(32 + btn, 32 + Math.min(x, state.encoding === UTF8 ? 2015 : 223), 32 + Math.min(y, state.encoding === UTF8 ? 2015 : 223))}`;
  return one.repeat(n);
}
export class RowAccumulator {
  constructor() {
    this.px = 0;
  }
  add(px, rowPx) {
    if (!(rowPx > 0)) return 0;
    this.px += px;
    const rows = Math.trunc(this.px / rowPx);
    return (this.px -= rows * rowPx), rows;
  }
  reset() {
    this.px = 0;
  }
}
