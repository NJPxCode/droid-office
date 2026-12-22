import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser } from '../src/server/whiteboard-browser.js';

// tsx names functions through a helper that page functions do not carry along.
async function openPage() {
  const page = await (await launchBrowser()).newPage();
  await page.addInitScript('globalThis.__name = (fn) => fn');
  await page.goto('about:blank');
  return page;
}

test('GPU fit presents the cursor before the next frame without a resize loop', { skip: !browserStatus().installed }, async (t) => {
  t.after(closeBrowser);
  const page = await openPage();
  const { outputFiles } = buildSync({ entryPoints: ['vendor/wterm-dom/dist/gpu-renderer.js'], bundle: true, format: 'iife', globalName: 'gpu', write: false });
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const { GpuGrid } = (window as unknown as { gpu: typeof import('../vendor/wterm-dom/dist/gpu-renderer.js') }).gpu;
    const grid = GpuGrid.create();
    if (!grid) return null;
    const errors: string[] = [];
    window.addEventListener('error', (event) => errors.push(event.message));
    const root = document.body.appendChild(document.createElement('div'));
    root.appendChild(grid.canvas);
    await new Promise<void>((resolve) => {
      const fit = new ResizeObserver(() => {
        fit.disconnect();
        requestAnimationFrame(() => resolve());
        grid.configure(1, 1, { charWidth: 8, rowHeight: 16, fontFamily: 'monospace', fontSize: 12 }, { fg: 0xffffff, bg: 0, cursor: 0xff0000, ansi: [] });
        grid.updateRow(
          {
            getCell() {
              return { char: 32, width: 1, fg: 256, bg: 256, flags: 0 };
            },
          } as import('@wterm/core').TerminalCore,
          0,
        );
        grid.setCursor({ row: 0, col: 0, shape: 'bar', visible: true, focused: true });
        grid.draw();
      });
      fit.observe(root);
    });
    const pixel = [...grid.canvas.getContext('2d')!.getImageData(0, 8, 1, 1).data];
    grid.destroy();
    return { errors, pixel };
  });
  if (!result) return t.skip('WebGL2 unavailable');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.pixel, [255, 0, 0, 255]);
});

test('GPU text keeps glyph ink that leaves its cell and the cell color of symbols', { skip: !browserStatus().installed }, async (t) => {
  t.after(closeBrowser);
  const page = await openPage();
  const { outputFiles } = buildSync({ entryPoints: ['vendor/wterm-dom/dist/gpu-renderer.js'], bundle: true, format: 'iife', globalName: 'gpu', write: false });
  await page.addScriptTag({ content: outputFiles[0].text });
  const font = readFileSync('src/client/public/fonts/GeistMono-Variable.woff2', 'base64');
  const result = await page.evaluate(async (source) => {
    const { GpuGrid } = (window as unknown as { gpu: typeof import('../vendor/wterm-dom/dist/gpu-renderer.js') }).gpu;
    document.fonts.add(await new FontFace('Test', `url(data:font/woff2;base64,${source})`).load());
    const grid = GpuGrid.create();
    if (!grid) return null;
    const cell = { width: 9, height: 20, font: 'Test' };
    const draw = (char: string, flags: number, cursor = -1) => {
      grid.configure(4, 1, { charWidth: cell.width, rowHeight: cell.height, fontFamily: cell.font, fontSize: 15 }, { fg: 0xff0000, bg: 0, cursor: 0x0000ff, ansi: [] });
      grid.updateRow({ getCell: (_row: number, col: number) => ({ char: col === 1 ? char.codePointAt(0) : 32, width: 1, fg: 256, bg: 256, flags: col === 1 ? flags : 0 }) } as import('@wterm/core').TerminalCore, 0);
      grid.setCursor({ row: 0, col: Math.max(0, cursor), shape: 'block', visible: cursor >= 0, focused: true });
      grid.draw();
    };
    const read = (col: number) => [...grid.canvas.getContext('2d')!.getImageData(col * cell.width, 0, cell.width, cell.height).data];
    const settle = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const alpha = (pixels: number[]) => pixels.reduce((sum, value, i) => (i % 4 === 3 ? sum + value : sum), 0);
    const ink: Record<string, { drawn: number; expected: number }> = {};
    for (const char of ['d', 'T', 'W', 'j']) {
      draw(char, 4);
      await settle();
      const reference = new OffscreenCanvas(cell.width * 4, cell.height).getContext('2d')!;
      reference.font = `italic 15px ${cell.font}`;
      reference.fillStyle = '#fff';
      const metrics = reference.measureText('M');
      const [ascent, descent] = [Math.round(metrics.fontBoundingBoxAscent), Math.round(metrics.fontBoundingBoxDescent)];
      reference.fillText(char, cell.width, Math.floor((cell.height - ascent - descent) / 2) + ascent);
      const outside = (at: (col: number) => number[]) => alpha(at(0)) + alpha(at(2)) + alpha(at(3));
      ink[char] = { drawn: outside(read), expected: outside((col) => [...reference.getImageData(col * cell.width, 0, cell.width, cell.height).data]) };
    }
    draw('d', 4, 2);
    await settle();
    const cursor = read(2);
    draw('\u21a9', 0);
    await settle();
    const symbol = read(1);
    grid.destroy();
    return { ink, cursor, symbol };
  }, font);
  if (!result) return t.skip('WebGL2 unavailable');
  for (const [char, { drawn, expected }] of Object.entries(result.ink)) assert.ok(Math.abs(drawn - expected) <= expected * 0.02, `${char}: drew ${drawn} of ${expected} outside its cell`);
  assert.ok(result.ink.d.expected > 0, 'the slanted d leans out of its cell');
  const pixels = (data: number[]) => Array.from({ length: data.length / 4 }, (_, i) => data.slice(i * 4, i * 4 + 4));
  assert.ok(
    pixels(result.cursor).every((pixel) => pixel.join() === '0,0,255,255'),
    'a block cursor covers ink from the cell before it',
  );
  const painted = pixels(result.symbol).filter((pixel) => pixel[3] > 127);
  assert.ok(painted.length > 0 && painted.every(([r, g, b]) => r > 250 && g === 0 && b === 0), 'a text symbol with an emoji form takes the cell color');
});

test('GPU text stays up while the wheel pushes past the end and yields once the reader leaves it', { skip: !browserStatus().installed }, async (t) => {
  t.after(closeBrowser);
  const page = await openPage();
  const { outputFiles } = buildSync({ entryPoints: ['vendor/wterm-dom/dist/index.js'], bundle: true, format: 'iife', globalName: 'wterm', write: false });
  await page.addStyleTag({ path: 'vendor/wterm-dom/src/terminal.css' });
  await page.addScriptTag({ content: outputFiles[0].text });
  const drawing = await page.evaluate(async () => {
    const { WTerm } = (window as unknown as { wterm: typeof import('../vendor/wterm-dom/dist/index.js') }).wterm;
    const host = document.body.appendChild(document.createElement('div'));
    const term = new WTerm(host, { cols: 40, rows: 10, autoResize: false, renderer: 'webgl' });
    await term.init();
    host.style.height = `${host.clientHeight}px`;
    let line = 0;
    const stream = () => {
      term.write(`line ${line++}\r\n`);
      requestAnimationFrame(stream);
    };
    stream();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const canvas = host.querySelector<HTMLCanvasElement>('.term-gpu-canvas');
    const state = { hides: 0 };
    if (canvas) new MutationObserver(() => (state.hides += canvas.hidden ? 1 : 0)).observe(canvas, { attributeFilter: ['hidden'] });
    Object.assign(window, { gpuState: state });
    return !!canvas && !canvas.hidden;
  });
  if (!drawing) return t.skip('WebGL2 unavailable');
  const hides = () => page.evaluate(() => (window as unknown as { gpuState: { hides: number } }).gpuState.hides);
  await page.mouse.move(60, 60);
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, 40);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  assert.equal(await hides(), 0);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>('.term-gpu-canvas')?.hidden);
  await page.waitForTimeout(100);
  assert.equal(await hides(), 1);
  const text = await page.evaluate(() => {
    const host = document.querySelector('.wterm')!;
    const { left, top } = host.getBoundingClientRect();
    return document.elementFromPoint(left + 20, top + 40)?.closest('.term-row')?.textContent;
  });
  assert.match(text ?? '', /^line \d+/);
});
