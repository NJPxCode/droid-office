import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OfficeGhosttyCore } from '../src/shared/office-ghostty/index.js';
import test from 'node:test';
import { VtScanner } from '../src/shared/vt-scanner.js';
const esc = '\x1b';
test('ESC and CSI hooks match native actions across C0, DEL and transport splits', async (t) => {
  const binary = await readFile(new URL('../src/client/public/terminal/ghostty-vt.wasm', import.meta.url));
  const core = new OfficeGhosttyCore(new WebAssembly.Module(binary));
  void (core.init(20, 8), t.after(() => core.dispose()));
  const controls = [...Array.from({ length: 32 }, (_, i) => i), 0x7f];
  let checked = 0;
  for (const [name, prefix, suffix] of [
    ['width', '\x1b[?20', '27h'],
    ['region', '\x1b[2;', '5r'],
    ['reset', '\x1b', 'c'],
  ] as const)
    for (const n of controls) {
      const byte = String.fromCharCode(n);
      const stream = `${prefix}${byte}${suffix}`;
      for (const chunks of [[stream], [prefix, `${byte}${suffix}`], [`${prefix}${byte}`, suffix]]) {
        const scanner = new VtScanner();
        const hits: string[] = [];
        const hit = (id: string) => (hits.push(id), true);
        void (scanner.registerCsiHandler({ prefix: '?', final: 'h' }, (p) => hit(`width:${p.join(';')}`)), scanner.registerCsiHandler({ final: 'r' }, (p) => hit(`region:${p.join(';')}`)));
        void (scanner.registerEscHandler({ final: 'c' }, () => hit('reset')), core.writeString(name === 'reset' ? '\x1bc\x1b[?1049h' : '\x1bc\x1b[?2027l'));
        for (const chunk of chunks) void (core.writeString(chunk), scanner.write(chunk, () => {}));
        let acted: boolean;
        if (name === 'width') void (core.writeString('\r👩‍💻'), (acted = core.getCursor().col === 2));
        else if (name === 'reset') acted = !core.usingAltScreen();
        else void (core.writeString('\x1b[5;1H\n'), (acted = core.getCursor().row === 4));
        const context = `${name}, byte ${n}, chunks ${chunks.length}`;
        if (n === 0x18 || n === 0x1a || n === 0x1b) assert.equal(acted, n === 0x1b && name === 'reset', context);
        const id = { width: 'width:2027', region: 'region:2;5', reset: 'reset' }[name];
        void (assert.deepEqual(hits, acted ? [id] : [], context), checked++);
      }
    }
  void (assert.equal(checked, 297), t.diagnostic(`${checked} native/scanner comparisons`));
});
test('C0 inside a split CSI executes in order without defeating CAN or SUB', () => {
  for (const cancel of ['\x18', '\x1a']) {
    const parser = new VtScanner();
    const params: unknown[] = [];
    parser.registerCsiHandler({ final: 'h', prefix: '?' }, (p) => (params.push(p), true));
    let native = '';
    const put = (s: string) => void (native += s);
    void (parser.write(`x${esc}[?20\r`, put), assert.equal(native, 'x\r'), parser.write(`27${cancel}${esc}[?20\x0727h`, put), assert.deepEqual(params, [[2027]]), assert.equal(native, `x\r${esc}[?2027${cancel}\x07`));
  }
});
test('split VT hooks observe the previous text, newest first; true swallows only that sequence', () => {
  const stream = `before${esc}[?1;2:3::4h${esc}]8;;https://example.org${esc}\\${esc}P1$qhello${esc}\\${esc}_G;data${esc}\\${esc}(B${esc}[31mafter`;
  for (let split = 0; split <= stream.length; split++) {
    const scanner = new VtScanner();
    let output = '';
    const events: unknown[] = [];
    void (scanner.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => (events.push(params), true)), scanner.registerCsiHandler({ prefix: '?', final: 'h' }, () => (events.push(output), false)));
    void (scanner.registerOscHandler(8, (data) => (events.push(data), true)), scanner.registerDcsHandler({ intermediates: '$', final: 'q' }, (data, p) => (events.push(data, p), true)));
    void (scanner.registerApcHandler((data) => (events.push(data), true)), scanner.registerEscHandler({ intermediates: '(', final: 'B' }, () => (events.push('charset'), false)));
    for (const chunk of [stream.slice(0, split), stream.slice(split)]) scanner.write(chunk, (s) => void (output += s));
    void (assert.deepEqual(events, ['before', [1, 2, [3, -1, 4]], ';https://example.org', 'hello', [1], 'G;data', 'charset']), assert.equal(output, `before${esc}(B${esc}[31mafter`));
  }
});
test('OSC replay cutoff follows the introducing ESC even when it replaces a string', () => {
  const osc = ']52;c;eA==\x07';
  const title = `${esc}]0;caption`;
  const color = `${esc}]4;1;red\x07`;
  const cases = [
    { replay: title + esc, live: osc, expected: `${title}\x18` },
    { replay: title, live: esc + osc, expected: `${title}\x18${esc}${osc}` },
    { replay: esc, live: esc + osc, expected: `${esc}\x18${esc}${osc}` },
    { replay: '😀\x9d52;c;', live: 'eA==\x9c', expected: '😀' },
    { replay: color.slice(0, -1), live: color.slice(-1), expected: color },
  ];
  for (const { replay, live, expected } of cases) {
    const parser = new VtScanner();
    let output = '';
    const emit = (chunk: string) => void (output += chunk);
    void (parser.suppressOscInWrite(52, replay.length), parser.write(replay, emit), parser.write(live + esc + osc, emit), assert.equal(output, expected + esc + osc));
  }
});
test('bounded partial strings discard to ST; cancellations and reset do not leak into following text', () => {
  const scanner = new VtScanner();
  let output = '';
  const put = (s: string) => void (output += s);
  const hook = scanner.registerApcHandler(() => {
    throw Error('cancelled APC was dispatched');
  });
  void (scanner.write(`${esc}_large${'x'.repeat(8 * 1024 * 1024)}`, put), scanner.write(esc, put), scanner.write('\\ok', put), assert.equal(output, 'ok'), scanner.write(`${esc}_interrupted`, put), scanner.reset());
  void (scanner.write('again', put), assert.equal(output, 'okagain'), scanner.write(`${esc}_abort\x18`, put), hook.dispose(), scanner.write(`${esc}_untouched${esc}\\`, put));
  assert.equal(output, `okagain${esc}_abort\x18${esc}_untouched${esc}\\`);
});
test('Kitty APC accepts BEL, C1 ST and split ESC-ST; BEL inside another APC stays data', () => {
  for (const intro of [`${esc}_`, '\x9f'])
    for (const terminator of ['\x07', '\x9c', `${esc}\\`]) {
      const stream = `a${intro}Gx${terminator}b${intro}other\x07stuff${esc}\\c`;
      for (let split = 0; split <= stream.length; split++) {
        const scanner = new VtScanner();
        const payloads: string[] = [];
        scanner.registerApcHandler((body) => (payloads.push(body), true));
        let text = '';
        for (const part of [stream.slice(0, split), stream.slice(split)]) scanner.write(part, (s) => void (text += s));
        void (assert.deepEqual(payloads, ['Gx', 'other\x07stuff']), assert.equal(text, 'abc'));
      }
    }
});
test('the 16 Mi Kitty bound counts only the body after G, not the introducer or split terminator', () => {
  const body = 'z'.repeat(16 * 1024 * 1024);
  for (const intro of [`${esc}_`, '\x9f']) {
    const scanner = new VtScanner();
    const lengths: number[] = [];
    scanner.registerApcHandler((data) => (lengths.push(data.length - 1), true));
    let text = '';
    const put = (s: string) => void (text += s);
    for (const part of [intro, 'G', body, esc, '\\', 'a', intro, 'G', body, 'x', '\x07', 'b']) scanner.write(part, put);
    void (assert.deepEqual(lengths, [body.length]), assert.equal(text, 'ab'));
  }
});
