import type { WTermAdapter } from '../../term-engine/wterm';
export type TerminalSizerOptions = {
  term: Pick<WTermAdapter, 'cols' | 'rows' | 'resize'>;
  readOnly?: boolean;
  ignoreSameGridGeometry?: boolean;
  disconnected?: () => boolean;
  canSend: () => boolean;
  sendResize: (cols: number, rows: number) => void;
};
export type TerminalSizer = {
  markBoxChanged(): void;
  setAdoptShared(next: boolean): void;
  needsClaimOnInput(): boolean;
  sendSize(claim: boolean, dimensions: () => WTermAdapter['observedDimensions']): void;
  onGeometry(cols: number, rows: number): void;
  onSnapshot(cols: number, rows: number, shared: boolean | undefined, keepExistingWhenUndefined: boolean): void;
};
export function createTerminalSizer(opts: TerminalSizerOptions): TerminalSizer {
  const { term, readOnly = false, ignoreSameGridGeometry = false } = opts;
  let lastSentSize = '';
  let ptyCols = 0;
  let ptyRows = 0;
  const pendingSizes: string[] = [];
  let boxChanged = false;
  let lastFit: WTermAdapter['observedDimensions'];
  let adoptSharedSize = false;
  return {
    markBoxChanged() {
      boxChanged = true;
    },
    setAdoptShared(next: boolean) {
      adoptSharedSize = next;
    },
    needsClaimOnInput: () => adoptSharedSize || boxChanged,
    sendSize(claim, dimensions) {
      if (readOnly) {
        dimensions();
        return;
      }
      if (!opts.canSend()) {
        // A claim can apply a pending font change; leave it for the first sendable fit.
        if (!claim && !opts.disconnected?.()) lastFit ??= dimensions();
        return;
      }
      if (claim) adoptSharedSize = false;
      const size = dimensions();
      if (!size) return;
      // Connection notices can change the box twice without changing its settled grid.
      if (boxChanged && lastFit && (size.cols !== lastFit.cols || size.rows !== lastFit.rows)) adoptSharedSize = false;
      lastFit = size;
      boxChanged = false;
      if (adoptSharedSize) {
        if (ptyCols !== term.cols || ptyRows !== term.rows) term.resize(ptyCols, ptyRows);
        return;
      }
      term.resize(Math.max(20, Math.min(400, size.cols)), Math.max(5, Math.min(200, size.rows)));
      const key = `${term.cols}x${term.rows}`;
      if ((pendingSizes.length || ptyCols !== term.cols || ptyRows !== term.rows) && key !== lastSentSize) void ((lastSentSize = key), pendingSizes.push(key), (adoptSharedSize = false), opts.sendResize(term.cols, term.rows));
    },
    onGeometry(cols, rows) {
      if (cols === ptyCols && rows === ptyRows) return;
      void ((ptyCols = cols), (ptyRows = rows));
      const key = `${cols}x${rows}`;
      const acknowledged = pendingSizes.indexOf(key);
      if (acknowledged >= 0) pendingSizes.splice(0, acknowledged + 1);
      else if (key !== lastSentSize && (!ignoreSameGridGeometry || cols !== term.cols || rows !== term.rows)) void ((adoptSharedSize = true), term.resize(cols, rows), (lastSentSize = ''), (pendingSizes.length = 0));
    },
    onSnapshot(cols, rows, shared, keepExistingWhenUndefined) {
      void ((adoptSharedSize = keepExistingWhenUndefined ? (shared ?? adoptSharedSize) : shared === true), (ptyCols = cols), (ptyRows = rows), (lastSentSize = ''), (pendingSizes.length = 0));
    },
  };
}
