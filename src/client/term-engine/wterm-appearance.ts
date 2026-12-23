import type { CellData, TerminalCore } from '@wterm/core';
import type { OfficeGhosttyCore } from '../../shared/office-ghostty';
const sameCell = (a: CellData, b: CellData) => {
  if (a === b) return true;
  for (const k in a) if (a[k as keyof CellData] !== b[k as keyof CellData]) return false;
  for (const k in b) if (!(k in a)) return false;
  return true;
};
const display = (c: CellData): CellData => {
  if (c.linkUri) c = { ...c, linkUri: undefined, linkId: undefined, linkKey: undefined };
  return c.char === 0x10eeee ? { ...c, char: 32, chars: undefined, flags: c.flags & ~8, underlineStyle: 'none' } : c;
};
const METHODS =
  'init resize writeString writeRaw getRowMetadata getRowId isRowContentDirty isDirtyRow clearDirty getCols getRows trackPosition getCursor cursorKeysApp bracketedPaste usingAltScreen mouseTracking mouseSgr mouseEncoding focusEvents synchronizedOutput synchronizedOutputGeneration kittyKeyboardFlags modifyOtherKeys getTitle getWorkingDirectory getBellCount getClipboardWrite getShellIntegrationState getResponse getResourceState getGraphicsState getGraphicsImage getScrollbackCount getScrollbackDiscardedCount setScrollbackLines getScrollbackLineLen getScrollbackRowMetadata findPrompt getUnhandledSequences setUpdateListener setThemeColors getColorOverrides'.split(
    ' ',
  );
type Appearance = TerminalCore & { scrollbackSnapshot(offset: number, previous?: readonly CellData[]): readonly CellData[] | null };
export function wtermAppearance(core: OfficeGhosttyCore): Appearance {
  const bound: Record<string, unknown> = {
    getCell: (r: number, c: number) => display(core.getCell(r, c)),
    getScrollbackCell: (r: number, c: number) => display(core.getScrollbackCell(r, c)),
    // Ghostty creates new rows on writes. Compare their complete contents even at identical offsets and sizes.
    scrollbackSnapshot: (offset: number, previous?: readonly CellData[]) => {
      const cells = core.getScrollbackRow(offset);
      return cells && previous && cells.length === previous.length && cells.every((cell, i) => sameCell(cell, previous[i])) ? previous : cells;
    },
  };
  for (const k of METHODS) {
    const fn = (core as unknown as Record<string, unknown>)[k];
    bound[k] = typeof fn === 'function' ? fn.bind(core) : undefined;
  }
  return bound as unknown as Appearance;
}
