import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { retainedRows } from '../src/client/term-engine/wterm-links-lines.js';
import { periodicTail, screenBuffer, ScrollbackStore, searchTerminal, terminalTail } from '../src/server/history.js';
import { ServerTerminal } from '../src/server/screen.js';
import { OfficeGhosttyCore } from '../src/shared/office-ghostty/index.js';
import { findLine, searchKey } from '../src/shared/search.js';
function dataDir(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'droid-office-history-'));
  return t.after(() => rmSync(dir, { recursive: true, force: true })), dir;
}
function terminal(cols = 80, rows = 10) {
  const term = new ServerTerminal({ cols, rows, scrollback: 3000 });
  const write = (data: string) => term.write(data);
  return { term, write };
}
test('plain scrollback matches rendered cells for styled links, graphemes and wide wraps', (t) => {
  const { term, write } = terminal(8, 4);
  t.after(() => term.dispose());
  write('1234567漢\r\n\x1b[44m A\x1b[0m e\u0301👩‍💻\r\n\x1b]8;;https://example.org\x07link\x1b]8;;\x07\r\n1\r\n2\r\n3\r\n4');
  const core = term.core;
  assert.ok(core instanceof OfficeGhosttyCore);
  assert.ok(core.getScrollbackCount() >= 4);
  for (const alt of [false, true]) {
    if (alt) write('\x1b[?1049h\x1b[Halt');
    const normal = term.screenView('normal');
    for (let i = 0; i < normal.getScrollbackCount(); i++) {
      const rendered = Array.from({ length: normal.getScrollbackLineLen(i) }, (_, col) => normal.getScrollbackCell(i, col))
        .filter((c) => c.width && !c.spacerHead)
        .map((c) => c.chars || String.fromCodePoint(c.char || 32))
        .join('');
      assert.equal(core.getScrollbackText(i, 'normal'), rendered);
    }
    assert.deepEqual(
      searchTerminal(term, '7漢', 5).hits.map((hit) => hit.text),
      ['1234567漢'],
    );
  }
});
test('server and browser searches distinguish a wide wrap spacer from a typed space', (t) => {
  const { term, write } = terminal(8, 5);
  t.after(() => term.dispose());
  write('1234567漢\r\n1234567 漢');
  assert.ok(term.core instanceof OfficeGhosttyCore);
  const browser = retainedRows(term.core);
  for (const [needle, row] of [
    ['7漢', 0],
    ['7 漢', 2],
  ] as const) {
    const { hits } = searchTerminal(term, needle, 5);
    assert.deepEqual(
      hits.map((hit) => hit.row),
      [row],
    );
    assert.equal(findLine(browser, needle, hits[0].rows - row), row);
  }
});
test('search counts distinct logical lines and jumps to the nearest start after output shifts', (t) => {
  const { term, write } = terminal(8, 4);
  t.after(() => term.dispose());
  write('hit old\r\nhit mid\r\nother\r\nhit new\r\nHIT  new\r\nwrapped hit');
  const { hits, more } = searchTerminal(term, 'hit', 3);
  assert.equal(more, true);
  assert.deepEqual(
    hits.map(({ text, row }) => [text, row]),
    [
      ['wrapped hit', 5],
      ['HIT new', 4],
      ['hit mid', 1],
    ],
  );
  assert.equal(searchTerminal(term, 'hit', 4).more, false);
  const buf = screenBuffer(term.screenView('active'));
  assert.equal(findLine(buf, 'hit', buf.length - 2), 1, 'equal distances favor the older row');
  assert.equal(findLine(buf, 'wrapped hit', 1), 5, 'a continuation is not a new match');
  assert.equal(findLine(buf, 'missing', 2), undefined);
  write('\r\nnext');
  assert.equal(findLine(screenBuffer(term.screenView('active')), 'wrapped hit', hits[0].rows - hits[0].row), 5);
});
test('a terminal tail restores its lines, colors and wrapping into a new terminal of another width', (t) => {
  const a = terminal(120);
  t.after(() => a.term.dispose());
  let out = '';
  for (let i = 1; i <= 50; i++) out += `\x1b[32mline ${i}\x1b[0m\r\n`;
  void ((out += `wrapped ${'y'.repeat(150)} END\r\n`), a.write(`${out}\x1b[5A`));
  const tail = terminalTail(a.term, 20);
  assert.ok(tail.includes('\x1b[32m'), 'keeps colors');
  const b = terminal(100);
  void (t.after(() => b.term.dispose()), b.write(`${tail}\r\nNEXT\r\n`));
  const buf = screenBuffer(b.term.screenView('normal'));
  const text: string[] = [];
  for (let y = 0; y < buf.length; y++) text.push(buf.getLine(y)!.translateToString(true));
  void (assert.ok(!text.includes('line 30'), 'only the last 20 lines'), assert.ok(text.includes('line 50')));
  const next = text.indexOf('NEXT');
  assert.ok(text[next - 1].endsWith(' END'), 'what follows comes right after the old last line');
  assert.equal(searchTerminal(b.term, searchKey('yyy end'), 5).hits.length, 1, 'a wrapped line is found as one line');
});
test('scrollback saved across a restart replays into a new terminal and stays searchable', (t) => {
  const dir = dataDir(t);
  const a = terminal(120);
  void (t.after(() => a.term.dispose()), a.write('first boot: all green\r\nfirst boot: disk full\r\n'), new ScrollbackStore(dir).save('w1', terminalTail(a.term, 500)));
  const kept = new ScrollbackStore(dir).load('w1');
  assert.ok(kept?.includes('disk full'));
  const b = terminal(100);
  void (t.after(() => b.term.dispose()),
  b.write(`${kept}\r\nsecond boot: running\r\n`),
  assert.deepEqual(
    searchTerminal(b.term, searchKey('disk full'), 10).hits.map((h) => h.text),
    ['first boot: disk full'],
  ));
  void (new ScrollbackStore(dir).remove('w1'), assert.equal(new ScrollbackStore(dir).load('w1'), undefined));
});
test('periodic scrollback freezes styled wraps and both screens while output continues', async (t) => {
  const { term, write } = terminal(13, 6);
  t.after(() => term.dispose());
  write('123456789012漢\x1b[44m  A\x1b[0m   e\u0301\r\n'.repeat(170));
  write('\x1b[?1049h\x1b[Halt screen');
  const expected = terminalTail(term, 3000);
  const saving = periodicTail(term, 3000);
  write('\x1b[?1049lnew output\r\n');
  assert.match(expected, /alt screen/);
  assert.equal(await saving, expected);
  assert.match(await periodicTail(term, 3000), /new output/);
});
test('terminalTail and searchTerminal read both alternate and normal screens while on alt screen', (t) => {
  const { term, write } = terminal(80, 6);
  void (t.after(() => term.dispose()), write('\x1b[32mnormal history line\x1b[0m\r\n\x1b[?1049h\x1b[Halt screen banner'));
  const tail = terminalTail(term, 50);
  void (assert.ok(tail.includes('normal history line')), assert.ok(tail.includes('\x1b[32m')), assert.ok(tail.includes('alt screen banner')));
  assert.deepEqual(
    searchTerminal(term, searchKey('normal history'), 5).hits.map((h) => h.text),
    ['normal history line'],
  );
  assert.deepEqual(
    searchTerminal(term, searchKey('alt screen'), 5).hits.map((h) => h.text),
    ['alt screen banner'],
  );
});
test('scrollback files are per worker, and pruning keeps only workers still at a desk', (t) => {
  const store = new ScrollbackStore(dataDir(t));
  void (store.save('aaa', 'one'), store.save('bbb', 'two'), store.save('../evil', 'nope'), store.prune(new Set(['aaa'])), assert.equal(store.load('aaa'), 'one'), assert.equal(store.load('bbb'), undefined));
  void (assert.equal(store.load('../evil'), undefined), store.remove('aaa'), assert.equal(store.load('aaa'), undefined));
});
