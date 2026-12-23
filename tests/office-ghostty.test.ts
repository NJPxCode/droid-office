import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TerminalThemeColors } from '@wterm/core';
import { wtermAppearance } from '../src/client/term-engine/wterm-appearance.js';
import { decodePlaceholderCell, KITTY_DIACRITICS, KITTY_PLACEHOLDER_CHAR } from '../src/shared/kitty.js';
import {
  DEFAULT_COLOR,
  FLAG_BOLD,
  FLAG_DIM,
  FLAG_INVISIBLE,
  FLAG_ITALIC,
  FLAG_OVERLINE,
  FLAG_REVERSE,
  FLAG_STRIKETHROUGH,
  FLAG_UNDERLINE,
  OFFICE_GHOSTTY_VERSION,
  OFFICE_GHOSTTY_WASM_URL,
  OfficeGhosttyCore,
  type OfficeGhosttyOptions,
} from '../src/shared/office-ghostty/index.js';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmBytes = await readFile(resolve(root, 'src/client/public/terminal/ghostty-vt.wasm'));
const wasmModule = new WebAssembly.Module(wasmBytes);
const DARK_THEME: TerminalThemeColors = {
  foreground: 0xd4d4d4,
  background: 0x1e1e1e,
  cursor: 0xaeafad,
  palette: [0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5, 0x666666, 0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xe5e5e5],
};
const LIGHT_THEME: TerminalThemeColors = {
  foreground: 0x1a1a1a,
  background: 0xf8f8f8,
  cursor: 0x333333,
  palette: [0x000000, 0xb00020, 0x007a33, 0x996600, 0x0055aa, 0x880088, 0x007788, 0x555555, 0x444444, 0xd32f2f, 0x2e7d32, 0xb28704, 0x1976d2, 0x9c27b0, 0x00838f, 0x222222],
};
function makeCore(cols = 80, rows = 24, opts?: OfficeGhosttyOptions): OfficeGhosttyCore {
  const core = new OfficeGhosttyCore(wasmModule, opts);
  return core.init(cols, rows), core;
}
function rowText(core: OfficeGhosttyCore, row: number, screen: 'active' | 'normal' | 'alternate' = 'active'): string {
  const cols = core.getCols();
  let out = '';
  for (let c = 0; c < cols; c++) {
    const cell = screen === 'active' ? core.getCell(row, c) : core.getScreenCell(screen, row, c);
    if (cell.width === 0) continue;
    out += cell.chars ?? String.fromCodePoint(cell.char);
  }
  return out.trimEnd();
}
function scrollbackRowText(core: OfficeGhosttyCore, offset: number, screen: 'active' | 'normal' | 'alternate' = 'active'): string {
  const len = screen === 'active' ? core.getScrollbackLineLen(offset) : core.getScreenScrollbackLineLen(screen, offset);
  let out = '';
  for (let c = 0; c < len; c++) {
    const cell = screen === 'active' ? core.getScrollbackCell(offset, c) : core.getScreenScrollbackCell(screen, offset, c);
    if (cell.width === 0) continue;
    out += cell.chars ?? String.fromCodePoint(cell.char);
  }
  return out.trimEnd();
}
function drainResponses(core: OfficeGhosttyCore): string {
  let out = '';
  for (let r = core.getResponse(); r !== null; r = core.getResponse()) out += r;
  return out;
}
test('constants and synchronous WebAssembly.Module constructor', () => {
  void (assert.equal(OFFICE_GHOSTTY_WASM_URL, '/terminal/ghostty-vt.wasm'), assert.equal(OFFICE_GHOSTTY_VERSION, '1.0.2'));
  const core = makeCore(40, 10, { scrollbackLines: 200 });
  try {
    void (assert.equal(core.getCols(), 40), assert.equal(core.getRows(), 10), assert.equal(core.getScrollbackCount(), 0), assert.equal(core.usingAltScreen(), false), assert.equal(core.getGraphicsState(), null));
    void (assert.equal(core.getGraphicsImage(1, 1), null), assert.deepEqual(core.getResourceState(), {}), assert.deepEqual(core.getUnhandledSequences(), []));
  } finally {
    core.dispose();
  }
});
test('cell colors distinguish ANSI palette, RGB truecolor, default, OSC 4 overrides, SGR 53 overline, wide chars, graphemes, OSC 8, and Kitty placeholders', () => {
  const core = makeCore(40, 8);
  try {
    core.setThemeColors(DARK_THEME, { quiet: true });
    core.writeString('D' + '\x1b[31;44mP' + '\x1b[38;5;196;48;5;235mX' + '\x1b[38;2;10;20;30;48;2;40;50;60mR' + '\x1b[0;1;2;3;4:3;58;2;1;2;3;7;8;9;53mO' + '\x1b[0;58;5;201;4:2mU\x1b[0m');
    const def = core.getCell(0, 0);
    void (assert.equal(def.char, 'D'.codePointAt(0)), assert.equal(def.fg, DEFAULT_COLOR), assert.equal(def.bg, DEFAULT_COLOR), assert.equal(def.fgRgb, undefined), assert.equal(def.bgRgb, undefined));
    const pal = core.getCell(0, 1);
    void (assert.equal(pal.fg, 1), assert.equal(pal.bg, 4), assert.equal(pal.fgRgb, undefined), assert.equal(pal.bgRgb, undefined));
    const pal256 = core.getCell(0, 2);
    void (assert.equal(pal256.fg, 196), assert.equal(pal256.bg, 235), assert.equal(pal256.fgRgb, undefined), assert.equal(pal256.bgRgb, undefined));
    const rgb = core.getCell(0, 3);
    void (assert.equal(rgb.fg, DEFAULT_COLOR), assert.equal(rgb.bg, DEFAULT_COLOR), assert.equal(rgb.fgRgb, 0x0a141e), assert.equal(rgb.bgRgb, 0x28323c));
    const styled = core.getCell(0, 4);
    void (assert.equal(styled.overline, true), assert.equal(styled.flags, FLAG_BOLD | FLAG_DIM | FLAG_ITALIC | FLAG_UNDERLINE | FLAG_REVERSE | FLAG_INVISIBLE | FLAG_STRIKETHROUGH | FLAG_OVERLINE));
    void (assert.equal(styled.underlineStyle, 'curly'), assert.equal(styled.underlineRgb, 0x010203));
    const ulPal = core.getCell(0, 5);
    void (assert.equal(ulPal.underlineStyle, 'double'), assert.equal(ulPal.underlineColorIndex, 201), assert.equal(typeof ulPal.underlineRgb, 'number'), core.writeString('\x1b]4;1;rgb:12/34/56\x1b\\'));
    const palOverridden = core.getCell(0, 1);
    void (assert.equal(palOverridden.fg, 1), assert.equal(palOverridden.fgRgb, 0x123456));
    const ph = `${KITTY_PLACEHOLDER_CHAR}${String.fromCodePoint(KITTY_DIACRITICS[2], KITTY_DIACRITICS[5])}`;
    void (core.writeString(`\r\n漢e\u0301\x1b]8;id=abc;https://example.org/doc\x1b\\L\x1b]8;;\x1b\\\x1b[4;38;2;0;2;3;58;2;4;5;6m${ph}\x1b[0m`), assert.equal(core.getCell(1, 0).width, 2));
    void (assert.equal(core.getCell(1, 1).width, 0), assert.equal(core.getCell(1, 2).chars, 'e\u0301'));
    const linkCell = core.getCell(1, 3);
    void (assert.equal(linkCell.linkUri, 'https://example.org/doc'), assert.ok(linkCell.linkKey));
    const phCell = core.getCell(1, 4);
    void (assert.equal(phCell.char, 0x10eeee), assert.equal(phCell.chars, ph), assert.equal(phCell.fgRgb, 0x000203), assert.equal(phCell.underlineRgb, 0x040506));
    const decoded = decodePlaceholderCell(phCell.chars!, phCell.fgRgb!, phCell.underlineRgb);
    assert.deepEqual(decoded && { id: decoded.imageId, p: decoded.placementId, r: decoded.row, c: decoded.col }, { id: 515, p: 0x040506, r: 2, c: 5 });
    const mirror = wtermAppearance(core);
    const shownLink = mirror.getCell(1, 3);
    assert.equal(shownLink.linkUri, undefined);
    const shownPh = mirror.getCell(1, 4);
    void (assert.equal(shownPh.char, 32), assert.equal(shownPh.chars, undefined), assert.equal(shownPh.underlineStyle, 'none'), assert.equal(core.getCell(1, 4).char, 0x10eeee));
  } finally {
    core.dispose();
  }
});
test('mounted history follows cell contents across scrolling, palette changes and same-size restores', () => {
  const core = makeCore(20, 3);
  const replacement = makeCore(20, 3);
  try {
    const mirror = wtermAppearance(core);
    core.writeString('a\x1b[32mb\x1b[0m界e\u0301\r\n2\r\n3\r\n4');
    const first = mirror.scrollbackSnapshot(0)!;
    core.writeString('\r\n5');
    assert.equal(mirror.scrollbackSnapshot(1, first), first);
    core.writeString('\x1b]4;2;rgb:12/34/56\x1b\\');
    const recolored = mirror.scrollbackSnapshot(1, first)!;
    assert.equal(recolored[1].fgRgb, 0x123456);
    assert.notEqual(first[1].fgRgb, 0x123456);
    replacement.writeString('a\x1b[32mb\x1b[0m界e\u0300\r\n2\r\n3\r\n4\r\n5');
    core.restore(replacement.checkpoint());
    assert.equal(mirror.scrollbackSnapshot(1, first)![4].chars, 'e\u0300');
    assert.equal(first[4].chars, 'e\u0301');
  } finally {
    core.dispose();
    replacement.dispose();
  }
});
test('same-grid resize is a strict no-op preserving pending wrap, sync output, and mode 2048', () => {
  const core = makeCore(6, 4);
  try {
    void (core.writeString('\x1b[?2048h\x1b[?2026h'), drainResponses(core), core.writeString('ABCDEF'), assert.equal(core.synchronizedOutput(), true));
    const syncGenBefore = core.synchronizedOutputGeneration();
    void (core.resize(6, 4), assert.equal(core.getResponse(), null), assert.equal(core.synchronizedOutput(), true), assert.equal(core.synchronizedOutputGeneration(), syncGenBefore), core.writeString('G'));
    void (assert.equal(rowText(core, 0), 'ABCDEF'), assert.equal(rowText(core, 1), 'G'), assert.deepEqual(core.getRowMetadata(0), { wrapsToNext: true, continuesPrevious: false }));
    void (assert.deepEqual(core.getRowMetadata(1), { wrapsToNext: false, continuesPrevious: true }), core.resize(10, 5), assert.equal(core.getCols(), 10), assert.equal(core.getRows(), 5));
    const report = drainResponses(core);
    assert.match(report, /\x1b\[48;5;10;/);
  } finally {
    core.dispose();
  }
});
test('checkpoint and restore preserve unfinished CSI/OSC/UTF-8 continuation, pending wrap, both screens, modes, and Kitty keyboard stacks without VT replay', () => {
  const src = makeCore(10, 4, { scrollbackLines: 200 });
  const dst = makeCore(80, 24, { scrollbackLines: 200 });
  const ref = makeCore(10, 4, { scrollbackLines: 200 });
  try {
    const prefix =
      'hist0\r\nhist1\r\nhist2\r\nhist3\r\nhist4\r\n' + '\x1b[>1u\x1b[>3u\x1b[>4;2m' + '\x1b[?1h\x1b[?2004h\x1b[?1002h\x1b[?1006h\x1b[?1004h\x1b[?2027h' + '\x1b[5 q' + '\x1b]2;PrimaryTitle\x07\x1b]7;file://host/repo\x07' + '0123456789';
    void (src.writeString(prefix), ref.writeString(prefix));
    const splitHead = new Uint8Array([...new TextEncoder().encode('\x1b[38;2;12;34;')]);
    const splitTail = new Uint8Array([
      ...new TextEncoder().encode('56m'),
      0xf0,
      0x9f, // first 2 bytes of 🚀
    ]);
    const splitEnd = new Uint8Array([
      0x9a,
      0x80, // last 2 bytes of 🚀
      ...new TextEncoder().encode('!'),
    ]);
    void (src.writeRaw(splitHead), ref.writeRaw(splitHead));
    const snap1 = src.checkpoint();
    dst.writeString('old content');
    const oldRowIds = new Set(Array.from({ length: dst.getRows() }, (_, r) => dst.getRowId(r)));
    const oldTracked = dst.trackPosition({ row: 0, col: 0 });
    void (assert.ok(oldTracked), assert.notEqual(oldTracked.resolve(), null), dst.restore(snap1), assert.equal(dst.getResponse(), null), assert.equal(dst.getCols(), 10), assert.equal(dst.getRows(), 4));
    assert.equal(oldTracked.resolve(), null);
    for (let r = 0; r < dst.getRows(); r++) void (assert.equal(oldRowIds.has(dst.getRowId(r)), false), assert.equal(dst.isDirtyRow(r), true));
    void (assert.equal(dst.getTitle(), 'PrimaryTitle'), assert.equal(dst.getTitle(), null), assert.equal(dst.getWorkingDirectory(), 'file://host/repo'), assert.equal(dst.getWorkingDirectory(), null));
    void (assert.equal(dst.cursorKeysApp(), true), assert.equal(dst.bracketedPaste(), true), assert.equal(dst.mouseTracking(), 1002), assert.equal(dst.mouseSgr(), true), assert.equal(dst.mouseEncoding(), 'sgr'));
    void (assert.equal(dst.focusEvents(), true), assert.equal(dst.getMode(2027), true), assert.equal(dst.kittyKeyboardFlags(), 3), assert.equal(dst.modifyOtherKeys(), 2), assert.equal(dst.getCursor().shape, 'bar'));
    void (assert.equal(dst.getCursor().blinking, true), dst.writeRaw(splitTail), ref.writeRaw(splitTail));
    const snap2 = dst.checkpoint();
    const dst2 = makeCore(20, 8);
    try {
      void (dst2.restore(snap2), dst2.writeRaw(splitEnd), ref.writeRaw(splitEnd));
      for (let r = 0; r < ref.getRows(); r++) assert.equal(rowText(dst2, r), rowText(ref, r), `row ${r} text mismatch`);
      const rocket = dst2.getCell(3, 0);
      void (assert.equal(rocket.char, 0x1f680), assert.equal(rocket.width, 2), assert.equal(rocket.fgRgb, 0x0c2238), assert.equal(dst2.getCell(3, 2).char, '!'.codePointAt(0)), dst2.writeString('\x1b[<1u'));
      void (assert.equal(dst2.kittyKeyboardFlags(), 1), dst2.writeString('\x1b[<1u'), assert.equal(dst2.kittyKeyboardFlags(), 0));
    } finally {
      dst2.dispose();
    }
  } finally {
    void (src.dispose(), dst.dispose(), ref.dispose());
  }
});
test('restore is atomic on malformed, empty, or dimension-mismatched snapshots', () => {
  const core = makeCore(20, 4);
  const other = makeCore(30, 8);
  try {
    core.writeString('KEEP ME');
    const tracked = core.trackPosition({ row: 0, col: 0 });
    assert.ok(tracked);
    const oldId = core.getRowId(0);
    void (assert.throws(() => core.restore(new Uint8Array(0))), assert.throws(() => core.restore(new Uint8Array([1, 2, 3, 4, 5]))));
    const valid = core.checkpoint();
    void (assert.throws(() => core.restore(valid.subarray(0, Math.floor(valid.byteLength / 2)))), other.writeString('OTHER'));
    const otherSnap = other.checkpoint();
    void (assert.throws(() => core.restore(otherSnap, { cols: 20, rows: 4 }), /30x8.*20x4/), assert.throws(() => core.restore(otherSnap, { cols: 30, rows: 4 }), /30x8.*30x4/), assert.equal(core.getCols(), 20));
    void (assert.equal(core.getRows(), 4), assert.equal(core.getRowId(0), oldId), assert.deepEqual(tracked.resolve(), { row: 0, col: 0 }), assert.equal(rowText(core, 0), 'KEEP ME'), core.writeString('!'));
    void (assert.equal(rowText(core, 0), 'KEEP ME!'), core.restore(otherSnap, { cols: 30, rows: 8 }), assert.equal(core.getCols(), 30), assert.equal(core.getRows(), 8), assert.equal(rowText(core, 0), 'OTHER'));
    void (assert.equal(tracked.resolve(), null), assert.notEqual(core.getRowId(0), oldId));
  } finally {
    void (core.dispose(), other.dispose());
  }
});
test('setThemeColors re-applies host defaults across restore without clobbering restored OSC 10/11/12/4 app overrides, and honors quiet mode 2031', () => {
  const server = makeCore(40, 6);
  const clientA = makeCore(40, 6);
  const clientB = makeCore(40, 6);
  try {
    server.writeString('\x1b]10;rgb:ff/00/aa\x1b\\\x1b]12;rgb:00/ff/88\x1b\\\x1b]4;2;rgb:11/22/33\x1b\\\x1b[?2031h\x1b[32mG');
    const snap = server.checkpoint();
    void (clientA.setThemeColors(LIGHT_THEME, { quiet: true }), clientA.restore(snap), assert.equal(clientA.getResponse(), null), assert.deepEqual(clientA.getColorOverrides(), { foreground: 0xff00aa, cursor: 0x00ff88 }));
    void (assert.equal(clientA.getCell(0, 0).fg, 2), assert.equal(clientA.getCell(0, 0).fgRgb, 0x112233), clientA.writeString('\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b[?996n'));
    const repliesA = drainResponses(clientA);
    assert.ok(repliesA.includes('rgb:ffff/0000/aaaa'), `expected OSC 10 override reply, got ${JSON.stringify(repliesA)}`);
    assert.ok(repliesA.includes('rgb:f8f8/f8f8/f8f8'), `expected OSC 11 light default reply, got ${JSON.stringify(repliesA)}`);
    void (assert.ok(repliesA.includes('\x1b[?997;2n'), `expected light scheme reply, got ${JSON.stringify(repliesA)}`), clientB.restore(snap), clientB.setThemeColors(LIGHT_THEME, { quiet: true }));
    void (assert.equal(clientB.getResponse(), null), assert.deepEqual(clientB.getColorOverrides(), { foreground: 0xff00aa, cursor: 0x00ff88 }), clientB.setThemeColors(DARK_THEME));
    void (assert.equal(clientB.getResponse(), '\x1b[?997;1n'), clientB.writeString('\x1b]110\x1b\\'), assert.deepEqual(clientB.getColorOverrides(), { cursor: 0x00ff88 }));
  } finally {
    void (server.dispose(), clientA.dispose(), clientB.dispose());
  }
});
test('synchronous query replies and side effects (DA1, CPR, DECRQM, CSI ? u, BEL, OSC 52, OSC 133, mode 2026)', () => {
  const core = makeCore(40, 10);
  try {
    void (core.writeString('\x1b[c'), assert.match(drainResponses(core), /^\x1b\[\?\d+(?:;\d+)*c$/), core.writeString('\x1b[3;5H\x1b[6n'), assert.equal(drainResponses(core), '\x1b[3;5R'));
    void (core.writeString('\x1b[?2026h\x1b[?2026$p\x1b[?2026l'), assert.equal(drainResponses(core), '\x1b[?2026;1$y'), assert.equal(core.synchronizedOutput(), false), assert.ok(core.synchronizedOutputGeneration() >= 1));
    void (core.writeString('\x1b[>5u\x1b[?u'), assert.equal(drainResponses(core), '\x1b[?5u'), core.writeString('\x07\x07\x07'), assert.equal(core.getBellCount(), 3), assert.equal(core.getBellCount(), 0));
    void (core.writeString(`\x1b]52;c;${Buffer.from('copied text').toString('base64')}\x1b\\`), assert.equal(core.getClipboardWrite(), 'copied text'), assert.equal(core.getClipboardWrite(), null));
    void (core.writeString('\x1b]52;c;\x1b\\'), assert.equal(core.getClipboardWrite(), ''), core.writeString('\x1b]133;A\x07$ '), assert.deepEqual(core.getShellIntegrationState(), { phase: 'prompt', exitCode: null }));
    void (assert.equal(core.getShellIntegrationState(), null), core.writeString('\x1b]133;B\x07ls\r\n\x1b]133;C\x07out\r\n\x1b]133;D;42\x07'));
    void (assert.deepEqual(core.getShellIntegrationState(), { phase: 'complete', exitCode: 42 }), core.writeString('\x1b]133;C\x07'));
    assert.deepEqual(core.getShellIntegrationState(), { phase: 'running', exitCode: null });
  } finally {
    core.dispose();
  }
});
test('scrollback, discarded count, row IDs across scrolls, trackPosition, and findPrompt', () => {
  const core = makeCore(20, 4, { scrollbackLines: 200 });
  try {
    for (let i = 0; i < 10; i++) core.writeString(`\x1b]133;A\x07prompt-${i}\r\n`);
    void (assert.equal(core.getScrollbackCount(), 7), assert.equal(scrollbackRowText(core, 0), 'prompt-6'), assert.equal(scrollbackRowText(core, 6), 'prompt-0'));
    const totalBefore = core.getScrollbackCount() + core.getRows();
    const prev = core.findPrompt(totalBefore - 1, -1);
    void (assert.equal(prev, 9), assert.equal(core.findPrompt(9, -1), 8), assert.equal(core.findPrompt(0, 1), 1), core.clearDirty());
    const idsBefore = [0, 1, 2, 3].map((r) => core.getRowId(r));
    void (assert.equal(core.isRowContentDirty(0), false), core.writeString('next-line\r\n'));
    const idsAfter = [0, 1, 2, 3].map((r) => core.getRowId(r));
    void (assert.equal(idsAfter[0], idsBefore[1]), assert.equal(idsAfter[1], idsBefore[2]), assert.equal(core.isRowContentDirty(2), true));
    const tracked = core.trackPosition({ row: core.getScrollbackCount(), col: 2 });
    assert.ok(tracked);
    const pinnedRow = tracked.resolve()!.row;
    void (core.writeString('extra1\r\nextra2\r\n'), assert.deepEqual(tracked.resolve(), { row: pinnedRow, col: 2 }), core.writeString('\x1b[?1049hALT'), assert.equal(tracked.resolve(), null));
    void (core.writeString('\x1b[?1049l'), assert.equal(tracked.resolve(), null), tracked.dispose(), assert.equal(tracked.resolve(), null));
    const beforeDiscarded = core.getScrollbackDiscardedCount();
    void (core.writeString(Array.from({ length: 3000 }, (_, i) => `prune-${i}\r\n`).join('')), assert.equal(core.getScrollbackCount(), 200));
    void (assert.ok(core.getScrollbackDiscardedCount() >= beforeDiscarded + 2800, 'expected exact logical discard count'), assert.equal(scrollbackRowText(core, 0), 'prune-2996'));
    assert.equal(scrollbackRowText(core, 199), 'prune-2797');
  } finally {
    core.dispose();
  }
});
test('exact logical scrollback cap prevents overfill and page-prune underfill, maps discarded count and tracked positions accurately', () => {
  const small = makeCore(40, 12, { scrollbackLines: 64 });
  try {
    for (let i = 1; i <= 76; i++) small.writeString(`line-${i}\r\n`);
    assert.equal(small.getScrollbackCount(), 64);
    const d76 = small.getScrollbackDiscardedCount();
    void (assert.equal(d76, 1), assert.equal(scrollbackRowText(small, 63), 'line-2'), assert.equal(scrollbackRowText(small, 0), 'line-65'));
    const oldest = small.trackPosition({ row: 0, col: 0 });
    const mid = small.trackPosition({ row: 10, col: 0 });
    void (assert.ok(oldest && mid), assert.deepEqual(oldest.resolve(), { row: 0, col: 0 }), assert.deepEqual(mid.resolve(), { row: 10, col: 0 }));
    for (let i = 77; i <= 82; i++) small.writeString(`line-${i}\r\n`);
    void (assert.equal(small.getScrollbackCount(), 64), assert.equal(small.getScrollbackDiscardedCount() - d76, 6), assert.equal(scrollbackRowText(small, 63), 'line-8'));
    void (assert.equal(scrollbackRowText(small, 0), 'line-71'), assert.equal(oldest.resolve(), null), assert.deepEqual(mid.resolve(), { row: 4, col: 0 }), oldest.dispose(), mid.dispose());
  } finally {
    small.dispose();
  }
  const large = makeCore(120, 40, { scrollbackLines: 3000 });
  try {
    void (large.writeString(Array.from({ length: 5000 }, (_, i) => `row-${i}\r\n`).join('')), assert.equal(large.getScrollbackCount(), 3000), assert.equal(large.getScrollbackDiscardedCount(), 1961));
    void (assert.equal(scrollbackRowText(large, 0), 'row-4960'), assert.equal(scrollbackRowText(large, 2999), 'row-1961'));
  } finally {
    large.dispose();
  }
  const capCore = makeCore(40, 12, { scrollbackLines: 64 });
  try {
    capCore.writeString('hello\r\nworld');
    const handles = [];
    for (let i = 0; i < 64; i++) {
      const h = capCore.trackPosition({ row: 0, col: i % 5 });
      void (assert.ok(h, `expected handle ${i} to succeed`), handles.push(h));
    }
    void (assert.equal(capCore.trackPosition({ row: 0, col: 0 }), null), handles.pop()!.dispose());
    const reopened = capCore.trackPosition({ row: 0, col: 0 });
    void (assert.ok(reopened), reopened.dispose());
    for (const h of handles) h.dispose();
  } finally {
    capCore.dispose();
  }
});
test('findPrompt forward traversal skips wrapped/continuation rows of the current prompt', () => {
  const core = makeCore(20, 10, { scrollbackLines: 200 });
  try {
    for (let i = 0; i < 100; i++)
      if (i % 20 === 0) core.writeString(`\x1b]133;A\x07prompt-${i}-0123456789abcdef\x1b]133;B\x07\r\n`);
      else core.writeString(`output-${i}\r\n`);
    const prompts: number[] = [];
    for (let r = core.findPrompt(0, 1); r !== null; r = core.findPrompt(r, 1)) void (assert.ok(!prompts.includes(r), `findPrompt looped on row ${r}`), prompts.push(r));
    assert.equal(prompts.length, 4);
    for (let i = 1; i < prompts.length; i++) assert.ok(prompts[i] > prompts[i - 1], `expected strictly increasing prompts: ${prompts}`);
    void (assert.equal(core.findPrompt(prompts[1] + 1, 1), prompts[2]), assert.equal(core.findPrompt(prompts[1] + 1, -1), prompts[1]));
  } finally {
    core.dispose();
  }
  const scrollFixture = makeCore(40, 16, { scrollbackLines: 1000 });
  try {
    const data = Array.from({ length: 220 }, (_, row) => `${row % 60 === 20 ? '\x1b]133;A\x07hit' : 'line'} ${row}\r\n`).join('');
    void (scrollFixture.writeString(data), assert.equal(scrollFixture.findPrompt(60, -1), 20), assert.equal(scrollFixture.findPrompt(60, 1), 80), assert.equal(scrollFixture.findPrompt(80, 1), 140));
    void (assert.equal(scrollFixture.findPrompt(140, 1), 200), assert.equal(scrollFixture.findPrompt(200, 1), null), assert.equal(scrollFixture.findPrompt(200, -1), 140));
  } finally {
    scrollFixture.dispose();
  }
});
test('inactive normal screen and scrollback remain readable while alternate screen is active (even mid-OSC and after restore)', () => {
  const core = makeCore(20, 4, { scrollbackLines: 200 });
  try {
    core.writeString('histA\r\nhistB\r\nhistC\r\nwrapped-line-0123456789\r\n\x1b[32mNORM\x1b[0m');
    const expectedSb = core.getScrollbackCount();
    assert.equal(expectedSb, 2);
    const expectedNewestSb = scrollbackRowText(core, 0);
    const expectedNormRows = [0, 1, 2, 3].map((r) => rowText(core, r));
    void (core.writeString('\x1b[?1049h\x1b[HALT-TOP\r\nALT-2\x1b]2;partial-alt'), assert.equal(core.usingAltScreen(), true), assert.equal(rowText(core, 0), 'ALT-TOP'), assert.equal(core.getScrollbackCount(), 0));
    void (assert.equal(core.getScreenScrollbackCount('normal'), expectedSb), assert.equal(scrollbackRowText(core, 0, 'normal'), expectedNewestSb));
    void (assert.deepEqual(
      [0, 1, 2, 3].map((r) => rowText(core, r, 'normal')),
      expectedNormRows,
    ),
    assert.equal(core.getScreenCell('normal', 3, 0).fg, 2));
    assert.deepEqual(core.getScreenRowMetadata('normal', 1), { wrapsToNext: true, continuesPrevious: false });
    assert.deepEqual(core.getScreenRowMetadata('normal', 2), { wrapsToNext: false, continuesPrevious: true });
    const snap = core.checkpoint();
    const restored = makeCore(40, 10);
    try {
      void (restored.restore(snap), assert.equal(restored.usingAltScreen(), true), assert.equal(restored.getScreenScrollbackCount('normal'), expectedSb));
      void (assert.equal(scrollbackRowText(restored, 0, 'normal'), expectedNewestSb),
      assert.deepEqual(
        [0, 1, 2, 3].map((r) => rowText(restored, r, 'normal')),
        expectedNormRows,
      ),
      restored.writeString('-title\x07'));
      assert.equal(restored.getTitle(), 'partial-alt-title');
    } finally {
      restored.dispose();
    }
  } finally {
    core.dispose();
  }
});
test('geometry-changing resize preserves open mode 2026 via TERM_OPT_MODE without VT injection or bumping sync generation', () => {
  const core = makeCore(20, 6);
  try {
    void (core.resize(16, 6), assert.equal(core.synchronizedOutput(), false), assert.equal(core.synchronizedOutputGeneration(), 0), core.writeString('\x1b[?2026hhello\x1b[38;2;'));
    void (assert.equal(core.synchronizedOutput(), true), assert.equal(core.synchronizedOutputGeneration(), 1), core.resize(12, 8), assert.equal(core.getCols(), 12), assert.equal(core.getRows(), 8));
    void (assert.equal(core.synchronizedOutput(), true), assert.equal(core.synchronizedOutputGeneration(), 1), core.writeString('10;20;30mX'));
    const cellX = core.getCell(0, 5);
    void (assert.equal(cellX.char, 'X'.codePointAt(0)), assert.equal(cellX.fgRgb, 0x0a141e), core.writeString('\x1b[?2026h\x1b[?2026$p'), assert.equal(core.synchronizedOutput(), true));
    void (assert.equal(core.synchronizedOutputGeneration(), 1), assert.equal(drainResponses(core), '\x1b[?2026;1$y'));
    const snap = core.checkpoint();
    const peer = makeCore(40, 12);
    try {
      void (peer.restore(snap, { cols: 12, rows: 8 }), assert.equal(peer.synchronizedOutput(), true), peer.writeString('\x1b[?2026l'), assert.equal(peer.synchronizedOutput(), false));
    } finally {
      peer.dispose();
    }
    void (core.writeString('\x1b[?2026l\x1b[?2026h'), assert.equal(core.synchronizedOutput(), true), assert.equal(core.synchronizedOutputGeneration(), 2), core.writeString('\x1b[?2026l'));
    void (assert.equal(core.synchronizedOutput(), false), core.writeString('\x1b[?1049h\x1b[?2026hALT\x1b]0;split-'));
    const altGen = core.synchronizedOutputGeneration();
    void (core.resize(18, 6), assert.equal(core.usingAltScreen(), true), assert.equal(core.synchronizedOutput(), true), assert.equal(core.synchronizedOutputGeneration(), altGen), core.writeString('osc\x07\x1b[?2026l'));
    void (assert.equal(core.getTitle(), 'split-osc'), assert.equal(core.synchronizedOutput(), false));
  } finally {
    core.dispose();
  }
});
test('tracked positions never resurrect after logical cap eviction + reflow, setScrollbackLines, RIS, or cross-write screen switches', () => {
  const writeEvict = makeCore(10, 4, { scrollbackLines: 4 });
  try {
    writeEvict.writeString('0123456789abcdefghij\r\n');
    const evicted = writeEvict.trackPosition({ row: 0, col: 0 });
    void (assert.ok(evicted), writeEvict.writeString('a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\n'), writeEvict.resize(24, 4), assert.equal(evicted.resolve(), null), writeEvict.setScrollbackLines(100));
    void (assert.equal(evicted.resolve(), null), evicted.dispose());
  } finally {
    writeEvict.dispose();
  }
  const reflowEvict = makeCore(20, 4, { scrollbackLines: 4 });
  try {
    reflowEvict.writeString('FIRST_LINE_123456789\r\n');
    const pin = reflowEvict.trackPosition({ row: 0, col: 0 });
    void (assert.ok(pin), reflowEvict.writeString('L2_12345678901234567\r\nL3_12345678901234567\r\nL4_12345678901234567\r\nL5'), assert.deepEqual(pin.resolve(), { row: 0, col: 0 }), reflowEvict.resize(10, 4));
    void (assert.equal(pin.resolve(), null), reflowEvict.resize(20, 4), assert.equal(pin.resolve(), null), pin.dispose());
  } finally {
    reflowEvict.dispose();
  }
  const capEvict = makeCore(20, 4, { scrollbackLines: 10 });
  try {
    for (let i = 0; i < 8; i++) capEvict.writeString(`row-${i}\r\n`);
    const pin = capEvict.trackPosition({ row: 0, col: 0 });
    void (assert.ok(pin), capEvict.setScrollbackLines(2), capEvict.setScrollbackLines(20), assert.equal(pin.resolve(), null), pin.dispose());
  } finally {
    capEvict.dispose();
  }
  const resetCore = makeCore(20, 4, { scrollbackLines: 16 });
  try {
    resetCore.writeString('hello\r\nworld');
    const handles = Array.from({ length: 64 }, () => resetCore.trackPosition({ row: 0, col: 0 }));
    void (assert.ok(handles.every(Boolean)), resetCore.writeString('\x1bc'), assert.equal(handles[0]!.resolve(), null));
    const fresh = resetCore.trackPosition({ row: 0, col: 0 });
    assert.ok(fresh);
    for (const h of handles) h!.dispose();
    void (assert.deepEqual(fresh.resolve(), { row: 0, col: 0 }), fresh.dispose());
  } finally {
    resetCore.dispose();
  }
  const altCore = makeCore(20, 4, { scrollbackLines: 16 });
  try {
    altCore.writeString('normal-row');
    const handles = Array.from({ length: 64 }, () => altCore.trackPosition({ row: 0, col: 0 }));
    void (assert.ok(handles.every(Boolean)), altCore.writeString('\x1b[?1049h'), altCore.writeString('\x1b[?1049l'), assert.equal(handles[0]!.resolve(), null));
    const fresh = altCore.trackPosition({ row: 0, col: 0 });
    assert.ok(fresh);
    for (const h of handles) h!.dispose();
    void (assert.deepEqual(fresh.resolve(), { row: 0, col: 0 }), fresh.dispose());
  } finally {
    altCore.dispose();
  }
  const slotCore = makeCore(10, 4, { scrollbackLines: 4 });
  try {
    slotCore.writeString('row0\r\n');
    const handles = Array.from({ length: 64 }, () => slotCore.trackPosition({ row: 0, col: 0 }));
    void (assert.ok(handles.every(Boolean)), slotCore.writeString('\r\n'.repeat(20)), assert.equal(handles[0]!.resolve(), null), assert.equal(slotCore.trackPosition({ row: 4, col: 0 }), null), handles[0]!.dispose());
    const reopened = slotCore.trackPosition({ row: 4, col: 0 });
    void (assert.ok(reopened), reopened.dispose());
    for (const h of handles) h!.dispose();
  } finally {
    slotCore.dispose();
  }
});
