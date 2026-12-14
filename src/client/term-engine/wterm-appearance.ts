import type { CellData, TerminalCore } from '@wterm/core';
const display = (c: CellData): CellData => {
  if (c.linkUri) c = { ...c, linkUri: undefined, linkId: undefined, linkKey: undefined };
  return c.char === 0x10eeee ? { ...c, char: 32, chars: undefined, flags: c.flags & ~8, underlineStyle: 'none' } : c;
};
const METHODS =
  'init resize writeString writeRaw getRowMetadata getRowId isRowContentDirty isDirtyRow clearDirty getCols getRows trackPosition getCursor cursorKeysApp bracketedPaste usingAltScreen mouseTracking mouseSgr mouseEncoding focusEvents synchronizedOutput synchronizedOutputGeneration kittyKeyboardFlags modifyOtherKeys getTitle getWorkingDirectory getBellCount getClipboardWrite getShellIntegrationState getResponse getResourceState getGraphicsState getGraphicsImage getScrollbackCount getScrollbackDiscardedCount setScrollbackLines getScrollbackLineLen getScrollbackRowMetadata findPrompt getUnhandledSequences setUpdateListener setThemeColors getColorOverrides'.split(
    ' ',
  );
export function wtermAppearance(core: TerminalCore): TerminalCore {
  const bound: Record<string, unknown> = { getCell: (r: number, c: number) => display(core.getCell(r, c)), getScrollbackCell: (r: number, c: number) => display(core.getScrollbackCell(r, c)) };
  for (const k of METHODS) {
    const fn = (core as unknown as Record<string, unknown>)[k];
    bound[k] = typeof fn === 'function' ? fn.bind(core) : undefined;
  }
  return bound as unknown as TerminalCore;
}
