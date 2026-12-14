import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { OfficeGhosttyCore } from '../src/shared/office-ghostty/index.js';
const module = new WebAssembly.Module(await readFile(new URL('../src/client/public/terminal/ghostty-vt.wasm', import.meta.url)));
const rowText = (core: OfficeGhosttyCore, row: number, cols: number) =>
  Array.from({ length: cols }, (_, col) => core.getCell(row, col))
    .filter((c) => c.width !== 0)
    .map((c) => c.chars ?? String.fromCodePoint(c.char || 32))
    .join('')
    .trimEnd();
const GOLDEN_ATTACH_CASES = [
  { label: 'VT cursor moves and styled text', wire: 'alpha\r\n\x1b[32mbra\x1b[0mZ\x1b[32mo\x1b[1D\x1b[0m', cursor: { row: 1, col: 4 }, lines: ['alpha', 'braZo'] },
  { label: 'CJK', wire: 'A漢B', cursor: { row: 0, col: 4 }, lines: ['A漢B'], widths: [1, 2, 0, 1] },
  { label: 'combining mark', wire: 'e\u0301', cursor: { row: 0, col: 1 }, lines: ['e\u0301'] },
  { label: 'ZWJ', wire: '👩‍💻', cursor: { row: 0, col: 4 } },
  { label: 'mixed precomposed text', wire: 'A漢é👩‍💻!', cursor: { row: 0, col: 9 } },
  { label: 'mixed combining text', wire: 'A漢e\u0301👩‍💻!', cursor: { row: 0, col: 9 } },
  { label: 'flag width under legacy mode', wire: '🇺🇸', cursor: { row: 0, col: 4 } },
  { label: 'skin tone', wire: '👍🏽', cursor: { row: 0, col: 4 } },
  { label: 'variation selector', wire: '❤️', cursor: { row: 0, col: 1 } },
] as const;
test('saved ANSI history retains its cursor, cells and styles', async (t) => {
  for (const entry of GOLDEN_ATTACH_CASES)
    await t.test(entry.label, () => {
      const ghost = new OfficeGhosttyCore(module);
      ghost.init(40, 8);
      try {
        void (ghost.writeString('\x1b[?2027l'), ghost.writeString(entry.wire));
        const { row, col } = ghost.getCursor();
        assert.deepEqual({ row, col }, entry.cursor);
        if ('lines' in entry) for (let row = 0; row < 8; row++) assert.equal(rowText(ghost, row, 40), entry.lines[row] ?? '');
        if ('widths' in entry)
          assert.deepEqual(
            entry.widths.map((_, col) => ghost.getCell(0, col).width),
            [...entry.widths],
          );
        if (entry.label === 'VT cursor moves and styled text') {
          for (const col of [0, 1, 2, 4]) assert.equal(ghost.getCell(1, col).fg, 2);
          assert.equal(ghost.getCell(1, 3).fgRgb, undefined);
        }
      } finally {
        ghost.dispose();
      }
    });
});
test('a binary checkpoint followed by a live VT suffix preserves grid, scrollback, styles and cursor', () => {
  const host = new OfficeGhosttyCore(module, { scrollbackLines: 32 });
  const ghost = new OfficeGhosttyCore(module, { scrollbackLines: 32 });
  try {
    void (host.init(40, 6), ghost.init(80, 24));
    const earlier = ['hist-0', 'hist-1', 'alpha', '\x1b[38;2;12;34;56mbra\x1b[0mZ\x1b[38;2;12;34;56mo\x1b[1D\x1b[0m'].join('\r\n');
    const liveSuffix = '!\r\nline-4\r\nline-5\r\nline-6\r\n\x1b[?1049hALT-ONLY\x1b[?1049l\x1b[1;38;2;200;100;50mDONE\x1b[0m';
    void (host.writeString(earlier), ghost.restore(host.checkpoint()), assert.deepEqual([ghost.getCols(), ghost.getRows()], [40, 6]));
    const before = ghost.getCursor();
    void (assert.deepEqual({ row: before.row, col: before.col }, { row: 3, col: 4 }), assert.equal(rowText(ghost, 3, 40), 'braZo'), ghost.writeString(liveSuffix), assert.equal(ghost.usingAltScreen(), false));
    assert.equal(ghost.getScrollbackCount(), 2);
    const historyLine = (offset: number) =>
      Array.from({ length: ghost.getScrollbackLineLen(offset) }, (_, col) => ghost.getScrollbackCell(offset, col))
        .filter((c) => c.width !== 0)
        .map((c) => c.chars ?? String.fromCodePoint(c.char || 32))
        .join('')
        .trimEnd();
    void (assert.equal(historyLine(1), 'hist-0'), assert.equal(historyLine(0), 'hist-1'));
    const visible = Array.from({ length: 6 }, (_, row) => rowText(ghost, row, 40));
    assert.deepEqual(visible, ['alpha', 'braZ!', 'line-4', 'line-5', 'line-6', 'DONE']);
    const after = ghost.getCursor();
    void (assert.deepEqual({ row: after.row, col: after.col }, { row: 5, col: 4 }), assert.equal(ghost.getCell(1, 0).fgRgb, (12 << 16) | (34 << 8) | 56));
    void (assert.equal(ghost.getCell(5, 0).fgRgb, (200 << 16) | (100 << 8) | 50), assert.ok((ghost.getCell(5, 0).flags & 1) !== 0, 'SGR 1 bold flag set'));
  } finally {
    void (host.dispose(), ghost.dispose());
  }
});
