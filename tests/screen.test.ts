import test from 'node:test';
import assert from 'node:assert/strict';
import { KITTY_CELL_PX_H, KITTY_CELL_PX_W, KITTY_DIACRITICS, KITTY_PLACEHOLDER_CHAR } from '../src/shared/kitty.js';
import { TERMINAL_CHECKPOINT_FORMAT, type TerminalCheckpoint } from '../src/shared/terminal-snapshot.js';
import { getTerminalKitty, ServerTerminal, setTerminalResponder } from '../src/server/screen.js';
function terminal(cols = 80, rows = 10) {
  const term = new ServerTerminal({ cols, rows, scrollback: 100 });
  const write = (data: string) => term.write(data);
  const checkpoint = () => term.checkpoint();
  return { term, checkpoint, write };
}
function restored(snapshot: TerminalCheckpoint) {
  const t = terminal(snapshot.cols, snapshot.rows);
  return t.term.restore(snapshot), t;
}
test('a checkpoint keeps the SGR mouse encoding and alt screen OpenCode switches on across two hops', (t) => {
  const hop1 = terminal();
  void (t.after(() => hop1.term.dispose()), hop1.write('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006hhello'));
  const snap1 = hop1.checkpoint();
  void (assert.equal(snap1.format, TERMINAL_CHECKPOINT_FORMAT), assert.equal(snap1.cols, 80), assert.equal(snap1.rows, 10));
  const hop2 = restored(snap1);
  void (t.after(() => hop2.term.dispose()), assert.equal(hop2.term.usingAltScreen, true), assert.equal(hop2.term.core.getMode(1003), true), assert.equal(hop2.term.core.getMode(1006), true));
  const hop3 = restored(hop2.checkpoint());
  void (t.after(() => hop3.term.dispose()), assert.equal(hop3.term.usingAltScreen, true), assert.equal(hop3.term.core.getMode(1003), true));
  assert.equal(hop3.term.core.getMode(1006), true, 'the encoding survives a second hop (pty host, then office, then browser)');
});
test('switching the encoding off, or a full reset, clears mouse modes in the checkpoint', (t) => {
  const off = terminal();
  void (t.after(() => off.term.dispose()), off.write('\x1b[?1000h\x1b[?1006h\x1b[?1006l'));
  const offRestored = restored(off.checkpoint());
  void (t.after(() => offRestored.term.dispose()), assert.equal(offRestored.term.core.getMode(1006), false), assert.equal(offRestored.term.core.getMode(1000), true));
  const reset = terminal();
  void (t.after(() => reset.term.dispose()), reset.write('\x1b[?1000h\x1b[?1006h\x1bc'));
  const resetRestored = restored(reset.checkpoint());
  void (t.after(() => resetRestored.term.dispose()), assert.equal(resetRestored.term.core.getMode(1000), false), assert.equal(resetRestored.term.core.getMode(1006), false));
});
test('a terminal without the mouse leaves mouse modes off in the checkpoint', (t) => {
  const { term, write, checkpoint } = terminal();
  void (t.after(() => term.dispose()), write('plain output\r\n'));
  const r = restored(checkpoint());
  t.after(() => r.term.dispose());
  for (const mode of [1000, 1002, 1003, 1005, 1006, 1015, 1016]) assert.equal(r.term.core.getMode(mode), false, `mode ${mode} stays off`);
});
test('answers Droid capability probes in exact stream order before DA1 and ignores restored preludes', (t) => {
  const { term, write } = terminal();
  t.after(() => term.dispose());
  const replies: string[] = [];
  void (term.write('\x1b[?u\x1b[c'), setTerminalResponder(term, (d) => replies.push(d)), write('\x1b[?u\x1b]11;?\x07\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b_Ga=q,i=32,e=T,U=1\x1b\\\x1b[16t\x1b[14t\x1b[>0q\x1b[c'));
  void (assert.equal(replies.length, 8), assert.equal(replies[0], '\x1b[?0u'), assert.match(replies[1], /^\x1b\]11;rgb:0000\/0000\/0000(?:\x07|\x1b\\)$/), assert.equal(replies[2], '\x1b_Gi=31;OK\x1b\\'));
  void (assert.equal(replies[3], '\x1b_Gi=32,U=1;OK\x1b\\'), assert.equal(replies[4], '\x1b[6;36;18t'), assert.equal(replies[5], '\x1b[4;360;1440t'), assert.equal(replies[6], '\x1bP>|droid-office(1.0)\x1b\\'));
  assert.match(replies[7], /^\x1b\[\?[\d;]+c$/);
});
test('OSC 10/11 queries report server defaults first and reflect app color overrides afterward', (t) => {
  const { term, write } = terminal();
  t.after(() => term.dispose());
  const replies: string[] = [];
  void (setTerminalResponder(term, (d) => replies.push(d)), write('\x1b]10;?\x1b\\\x1b]11;?\x1b\\'), write('\x1b]10;#112233\x1b\\\x1b]11;#445566\x1b\\\x1b]10;?\x1b\\\x1b]11;?\x1b\\'));
  void (assert.equal(replies[0], '\x1b]10;rgb:e6e6/eded/f3f3\x1b\\'), assert.equal(replies[1], '\x1b]11;rgb:0000/0000/0000\x1b\\'), assert.equal(replies[2], '\x1b]10;rgb:1111/2222/3333\x1b\\'));
  assert.equal(replies[3], '\x1b]11;rgb:4444/5555/6666\x1b\\');
});
test('reports Retina device-pixel cells, so image CLIs send inline images at twice the old resolution', (t) => {
  const { term, write } = terminal();
  t.after(() => term.dispose());
  const replies: string[] = [];
  void (setTerminalResponder(term, (d) => replies.push(d)), write('\x1b[16t'));
  const [, h, w] = /^\x1b\[6;(\d+);(\d+)t$/.exec(replies[0] ?? '') ?? [];
  void (assert.deepEqual([Number(w), Number(h)], [18, 36]), assert.ok(12 * Number(h) >= 2 * 12 * 18, 'a 12-row image gets at least 2× the 1× cell height in pixels'));
});
test('a direct placement without c/r takes its cells from the reported cell size, as every mirror does', (t) => {
  const { term, write } = terminal();
  void (t.after(() => term.dispose()), write(`\x1b_Ga=T,f=32,s=${KITTY_CELL_PX_W * 3},v=${KITTY_CELL_PX_H * 2},i=5;AAAA\x1b\\`));
  const p = getTerminalKitty(term).directPlacements[0];
  void (assert.deepEqual([p?.cols, p?.rows], [3, 2]), assert.deepEqual([term.core.getCursor().col, term.core.getCursor().row], [3, 1], 'cursor lands just past the image on its last row'));
});
test('a direct placement with explicit c/r keeps exactly those cells whatever its pixel size', (t) => {
  const { term, write } = terminal();
  void (t.after(() => term.dispose()), write('\x1b_Ga=T,f=32,s=900,v=900,c=5,r=3,i=6;AAAA\x1b\\'));
  const p = getTerminalKitty(term).directPlacements[0];
  void (assert.deepEqual([p?.cols, p?.rows], [5, 3]), assert.deepEqual([term.core.getCursor().col, term.core.getCursor().row], [5, 2]));
});
test('direct Kitty cursor movement still runs on the alternate screen even without a pinned anchor', (t) => {
  const { term, write } = terminal();
  void (t.after(() => term.dispose()), write('\x1b[?1049h\x1b[H\x1b_Ga=T,f=32,s=18,v=36,c=4,r=2,i=8;AAAA\x1b\\'));
  assert.equal(getTerminalKitty(term).directPlacements.length, 0, 'alt screen does not pin normal-buffer direct placements');
  assert.deepEqual([term.core.getCursor().col, term.core.getCursor().row], [4, 1], 'cursor still advances past the image');
});
test('Kitty keyboard stack and U=1 inline graphics survive two checkpoint hops and clear on RIS', (t) => {
  const hop1 = terminal();
  t.after(() => hop1.term.dispose());
  const d0 = String.fromCodePoint(KITTY_DIACRITICS[0]);
  const d1 = String.fromCodePoint(KITTY_DIACRITICS[1]);
  hop1.write(`\x1b[>1u\x1b_Ga=T,U=1,q=2,f=32,s=2,v=1,i=515,c=2,r=1;//8AAP//\x1b\\\x1b[38;2;0;2;3m${KITTY_PLACEHOLDER_CHAR}${d0}${d0}${KITTY_PLACEHOLDER_CHAR}${d0}${d1}\x1b[39m\r\n`);
  const hop2 = restored(hop1.checkpoint());
  t.after(() => hop2.term.dispose());
  const replies2: string[] = [];
  void (setTerminalResponder(hop2.term, (d) => replies2.push(d)), hop2.write('\x1b[?u'), assert.deepEqual(replies2, ['\x1b[?1u']), assert.equal(getTerminalKitty(hop2.term).graphics.get(515)?.data, '//8AAP//'));
  const hop3 = restored(hop2.checkpoint());
  t.after(() => hop3.term.dispose());
  const replies3: string[] = [];
  void (setTerminalResponder(hop3.term, (d) => replies3.push(d)), hop3.write('\x1b[?u'), assert.deepEqual(replies3, ['\x1b[?1u']), assert.equal(getTerminalKitty(hop3.term).graphics.get(515)?.data, '//8AAP//'));
  void (hop3.write('\x1bc\x1b[?u'), assert.equal(replies3.at(-1), '\x1b[?0u'), assert.equal(getTerminalKitty(hop3.term).graphics.size, 0));
});
test('checkpoint preserves partial VtScanner sequences, chunked Kitty transfers, and alt-screen saved placements', (t) => {
  const hop1 = terminal(80, 10);
  void (t.after(() => hop1.term.dispose()), hop1.write('row0\r\n\x1b_Ga=T,f=32,s=36,v=36,i=10,c=2,r=1;AAAA\x1b\\\r\n'), hop1.write('\x1b[?1049h\x1b_Ga=t,f=32,s=2,v=1,i=11,m=1;AA'));
  const snap1 = hop1.checkpoint();
  void (assert.ok(snap1.continuation, 'partial APC sequence is captured in continuation'), assert.ok(snap1.graphics, 'stored images and saved placements are captured in graphics'));
  const hop2 = restored(snap1);
  t.after(() => hop2.term.dispose());
  const replies: string[] = [];
  void (setTerminalResponder(hop2.term, (d) => replies.push(d)), hop2.write('AA\x1b\\\x1b_Gm=0;BBBB\x1b\\\x1b[?1049l\x1b[16t'), assert.equal(getTerminalKitty(hop2.term).graphics.get(11)?.data, 'AAAABBBB'));
  void (assert.equal(getTerminalKitty(hop2.term).directPlacements.length, 1), assert.equal(getTerminalKitty(hop2.term).directPlacements[0].imageId, 10));
  void (assert.equal(getTerminalKitty(hop2.term).directPlacements[0].marker.line, 1), assert.equal(replies.at(-1), '\x1b[6;36;18t'));
});
test('same-grid resize preserves parked alt-screen anchors and invalid restore leaves state unchanged', (t) => {
  const { term, write, checkpoint } = terminal(80, 10);
  void (t.after(() => term.dispose()), write('row0\r\n\x1b_Ga=T,f=32,s=36,v=36,i=21,c=2,r=1;AAAA\x1b\\\r\n\x1b[?1049h'), term.resize(80, 10));
  const valid = checkpoint();
  void (assert.throws(() => term.restore({ ...valid, cols: 99 })), assert.throws(() => term.restore({ ...valid, data: Buffer.from('not-a-checkpoint').toString('base64') })), write('\x1b[?1049l'));
  void (assert.equal(getTerminalKitty(term).graphics.get(21)?.data, 'AAAA'), assert.equal(getTerminalKitty(term).directPlacements.length, 1), assert.equal(getTerminalKitty(term).directPlacements[0].marker.line, 1));
});
test('resize drains mode 2048 in-band resize reports immediately without waiting for another write', (t) => {
  const { term, write } = terminal(80, 10);
  t.after(() => term.dispose());
  const replies: string[] = [];
  void (setTerminalResponder(term, (d) => replies.push(d)), write('\x1b[?2048h'), (replies.length = 0), term.resize(80, 10), assert.deepEqual(replies, []), term.resize(90, 12), assert.equal(replies.length, 1));
  assert.match(replies[0], /^\x1b\[48;12;90;\d+;\d+t$/);
});
