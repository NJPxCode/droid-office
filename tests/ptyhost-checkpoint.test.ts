import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PtyHost, type Pty } from '../src/server/ptys.js';
import { TERMINAL_CHECKPOINT_FORMAT } from '../src/shared/terminal-snapshot.js';
import { VtScanner } from '../src/shared/vt-scanner.js';
function collect(pty: Pty, consume?: (data: string) => void) {
  let output = '';
  let update = () => {};
  pty.onData((data) => void (consume?.(data), (output += data), update()));
  return (marker: string) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Live PTY output did not reach ${JSON.stringify(marker)}`)), 5_000);
      void ((update = () => {
        if (!output.includes(marker)) return;
        void (clearTimeout(timer), resolve(output));
      }),
      update());
    });
}
test('an office restart adopts the same PTY with both screens and split control state', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'office-pty-checkpoint-'));
  let host = new PtyHost(dir, () => {});
  void (t.after(async () => void (host.stop(), await rm(dir, { force: true, recursive: true }))), assert.equal(await host.connect(), true));
  const pty = host.spawn({
    file: '/bin/sh',
    cwd: dir,
    args: [
      '-c',
      `stty -echo
       for i in 1 2 3 4 5 6 7 8 9 10; do printf 'old shell %s\\n' "$i"; done
       printf 'normal screen\\n\\033[?1049h\\033[>3u\\033[Halternate screen\\n\\033[38;2;'
       IFS= read -r line
       printf '17;34;51mcontinued\\033[0m'
       IFS= read -r line
       printf '\\033[?1049l\\nnormal again'
       IFS= read -r line`,
    ],
    env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' },
    cols: 36,
    rows: 6,
  });
  void (assert.ok(pty.id), await collect(pty)('\x1b[38;2;'));
  const pid = pty.pid;
  void (assert.ok(pid > 0), host.detach(), (host = new PtyHost(dir, () => {})), assert.equal(await host.connect(), true));
  const adopted = await host.attach(pty.id);
  void (assert.ok(adopted), assert.equal(adopted.pty.pid, pid));
  const snapshot = adopted.snapshot;
  void (assert.equal(snapshot.format, TERMINAL_CHECKPOINT_FORMAT, 'a live attach must not replay reconstructed ANSI'), assert.deepEqual([snapshot.cols, snapshot.rows], [36, 6]));
  const { OfficeGhosttyCore } = await import('../src/shared/office-ghostty/index.js');
  const wasm = await readFile(new URL('../src/client/public/terminal/ghostty-vt.wasm', import.meta.url));
  const core = new OfficeGhosttyCore(new WebAssembly.Module(wasm), { scrollbackLines: 3_000 });
  void (core.init(36, 6), t.after(() => core.dispose()), core.restore(Buffer.from(snapshot.data, 'base64')));
  const scan = new VtScanner();
  scan.restore(snapshot.continuation);
  const boundary: string[] = [];
  void (assert.ok(adopted.pty.onResize), adopted.pty.onResize((cols, rows) => void (boundary.push(`${cols}x${rows}`), core.resize(cols, rows))));
  const next = collect(adopted.pty, (chunk) => void (boundary.push(chunk), scan.write(chunk, (text) => core.writeString(text))));
  void (assert.ok(core.usingAltScreen()), assert.equal(core.kittyKeyboardFlags(), 3), assert.equal(core.getCell(0, 0).char, 'a'.charCodeAt(0)), adopted.pty.resize(46, 8), adopted.pty.write('\r'));
  const continued = await next('continued\x1b[0m');
  void (assert.equal(continued, '17;34;51mcontinued\x1b[0m'), assert.equal(boundary[0], '46x8', 'the resize arrives before program output on the new grid'), assert.deepEqual([core.getCols(), core.getRows()], [46, 8]));
  void (assert.equal(core.getCell(1, 0).char, 'c'.charCodeAt(0)), assert.equal(core.getCell(1, 0).fgRgb, 0x112233), adopted.pty.write('\r'), await next('normal again'), assert.equal(core.usingAltScreen(), false));
  assert.ok(core.getScrollbackCount() >= 5);
  const read = (row: number) => Array.from({ length: core.getCols() }, (_, col) => String.fromCodePoint(core.getCell(row, col).char || 32)).join('');
  assert.match(Array.from({ length: core.getRows() }, (_, row) => read(row)).join('\n'), /normal screen[\s\S]+normal again/);
});
