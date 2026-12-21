import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser } from '../src/server/whiteboard-browser.js';

test('GPU fit presents the cursor before the next frame without a resize loop', { skip: !browserStatus().installed }, async (t) => {
  t.after(closeBrowser);
  const page = await (await launchBrowser()).newPage();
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
