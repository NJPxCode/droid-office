import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import type { Surface } from '../src/client/ui/whiteboard-surface.js';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import { capture } from '../src/server/whiteboard-render/capture.js';
import { injectSdk } from '../src/server/whiteboard/http.js';
import type { PinnedCard } from '../src/server/whiteboard.js';
import { CARD_HEADERS } from '../src/server/whiteboard.js';
import { FACTORY_ARTIFACT_CSS } from '../src/shared/whiteboard/artifact-css.js';
import { renderImageArtifact } from '../src/shared/whiteboard/image-artifact.js';
import { renderMarkdownArtifact } from '../src/shared/whiteboard/markdown-artifact.js';
import { OWNER_AUTHOR, applyOps, emptyBoard, type Card, type CardContent } from '../src/shared/whiteboard.js';
const browser = browserStatus();
const skip = !browser.installed && `Chromium is not installed in ${browser.path}`;
function readPngPixel(png: Buffer, x: number, y: number): [number, number, number, number] {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  let off = 8;
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString('ascii');
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') void ((width = data.readUInt32BE(0)), (height = data.readUInt32BE(4)), (bitDepth = data[8]), (colorType = data[9]));
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  assert.equal(bitDepth, 8);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  void (assert.ok(bpp > 0, `Unsupported PNG colorType ${colorType}`), assert.ok(x >= 0 && x < width && y >= 0 && y < height, `Pixel (${x},${y}) outside ${width}x${height}`));
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rows = Buffer.alloc(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let r = 0; r < height; r++) {
    const filter = raw[r * (stride + 1)];
    const src = r * (stride + 1) + 1;
    const dst = r * stride;
    for (let i = 0; i < stride; i++) {
      const xByte = raw[src + i];
      const a = i >= bpp ? rows[dst + i - bpp] : 0;
      const b = r > 0 ? rows[dst - stride + i] : 0;
      const c = r > 0 && i >= bpp ? rows[dst - stride + i - bpp] : 0;
      let val = xByte;
      if (filter === 1) val = (xByte + a) & 0xff;
      else if (filter === 2) val = (xByte + b) & 0xff;
      else if (filter === 3) val = (xByte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (xByte + paeth(a, b, c)) & 0xff;
      rows[dst + i] = val;
    }
  }
  const idx = y * stride + x * bpp;
  return [rows[idx], rows[idx + 1], rows[idx + 2], bpp === 4 ? rows[idx + 3] : 255];
}
const isWallpaperBlend = ([r, g, b]: [number, number, number, number]): boolean => r > 150 && b > 100 && g < 40;
const TRANSPARENT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64');
function makePin(html: string, opts?: { inject?: boolean; extraFiles?: Record<string, { body: Buffer; mime: string }>; format?: 'markdown' | 'html' }): PinnedCard {
  const body = Buffer.from(opts?.inject === false ? html : injectSdk(html), 'utf8');
  const files: CardContent['files'] = { 'index.html': { hash: 'a'.repeat(64), size: body.length, mime: 'text/html' } };
  for (const [k, v] of Object.entries(opts?.extraFiles ?? {})) files[k] = { hash: 'b'.repeat(64), size: v.body.length, mime: v.mime };
  const content: CardContent = { entry: 'index.html', files, ...(opts?.format ? { format: opts.format } : {}) };
  const res = applyOps(emptyBoard(), [{ op: 'card.create', card: 'c1', kind: 'html', title: 'Test', content }], OWNER_AUTHOR, 1, 1);
  assert.ok(res.ok);
  const card = res.board.cards[0];
  return {
    card,
    files,
    key: 'k1',
    blob: () => undefined,
    async serve(rel) {
      const target = rel || 'index.html';
      if (target === 'index.html') return { status: 200, headers: { ...CARD_HEADERS, 'content-type': 'text/html; charset=utf-8' }, body };
      const extra = opts?.extraFiles?.[target];
      if (extra) return { status: 200, headers: { ...CARD_HEADERS, 'content-type': extra.mime }, body: extra.body };
      return { status: 404, headers: { ...CARD_HEADERS, 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.from('Not found') };
    },
  };
}
test('companion pixels: wallpaper shows through dark artifacts only under artwork+wallpaper, solid/light/undeclared/OG stay opaque', { skip }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser(), { viewport: { width: 900, height: 600 }, deviceScaleFactor: 1, colorScheme: 'light' });
  const url = 'http://office.test';
  let servedHtml = '';
  let lastNonce = '';
  await ctx.route(`${url}/card`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: servedHtml }));
  await ctx.route(`${url}/pixel.png`, (route) => route.fulfill({ contentType: 'image/png', body: TRANSPARENT_PNG }));
  await ctx.route(`${url}/`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><style>
        :root { color-scheme: dark; }
        html, body { margin: 0; padding: 0; background: #ff0099; }
        .pane { width: 800px; height: 500px; background: rgba(0, 40, 80, 0.25); }
        .wb-surface { width: 800px; height: 500px; }
        .hidden { display: none !important; }
      </style></head><body class="themed companion-artwork"><div class="pane modal wb inline"></div></body></html>`,
    }),
  );
  const page = await ctx.newPage();
  void (await page.goto(url), await page.addStyleTag({ path: path.resolve('src/client/styles/whiteboard.css') }));
  const bundle = buildSync({ entryPoints: ['src/client/ui/whiteboard-surface.ts'], bundle: true, format: 'iife', globalName: 'WB', write: false });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const waitFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const openCard = async (html: string, opts?: { kind?: 'html' | 'canvas'; format?: 'markdown' | 'html'; inject?: boolean }) => {
    servedHtml = opts?.inject === false ? html : injectSdk(html);
    const kind = opts?.kind ?? 'html';
    const content: CardContent | undefined =
      kind === 'canvas' ? undefined : { entry: 'index.html', files: { 'index.html': { hash: 'a'.repeat(64), size: servedHtml.length, mime: 'text/html' } }, ...(opts?.format ? { format: opts.format } : {}) };
    const board = applyOps(emptyBoard(), [{ op: 'card.create', card: 'doc', kind, title: 'Card', ...(content ? { content } : {}) }], OWNER_AUTHOR, 1, 1);
    assert.ok(board.ok);
    const card: Card = board.board.cards[0];
    lastNonce = await page.evaluate((c) => {
      const win = window as typeof window & { WB: { Surface: typeof Surface }; surface?: Surface; lastNonce?: string };
      void (win.surface?.dispose(), (win.lastNonce = ''));
      const surface = new win.WB.Surface(
        {
          floor: 'test',
          readOnly: true,
          ephemeralView: true,
          cardUrl(nonce) {
            return (win.lastNonce = nonce), `/card#wb=${nonce}`;
          },
          buttons() {
            return { ok: false, reason: 'read only' };
          },
          async apply() {
            return false;
          },
          changed() {},
          located() {},
          view() {},
          render() {
            return undefined;
          },
          live() {
            return false;
          },
          changedMarks() {
            return new Set();
          },
          acted() {},
          selectMark() {},
          fileUrl() {
            return '';
          },
          notify() {},
        },
        c,
      );
      return document.querySelector('.pane')!.replaceChildren(surface.el), (win.surface = surface), win.lastNonce;
    }, card);
    if (kind === 'html') void (await page.locator('.wb-placeholder.hidden').waitFor({ state: 'attached', timeout: 5000 }), await page.locator('.wb-frame:not(.incoming)').waitFor({ state: 'visible', timeout: 5000 }), await waitFrame());
  };
  const darkMd = renderMarkdownArtifact('# Hello\n\n- [ ] open\n- [x] done\n\n> quoted block\n\n> [!NOTE]\n> Callout body\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst a = 1;\n```\n', {
    title: 'Hello',
    actions: [{ action: 'ok', label: 'OK', primary: true }],
  });
  await openCard(darkMd, { format: 'markdown' });
  let px = readPngPixel(await page.screenshot(), 650, 350);
  assert.ok(isWallpaperBlend(px), `Expected magenta wallpaper blended through dark Markdown, got rgba(${px})`);
  const mdFrame = page.frames().find((f) => f.url().includes('/card'));
  assert.ok(mdFrame);
  const selectors: Record<string, string> = {
    band: '.wb-band',
    code: '.md-code',
    codeBar: '.md-code-bar',
    tableWrap: '.md-table-wrap',
    th: '.wb-table th',
    quote: '.md-quote',
    callout: '.wb-callout',
    unchecked: '.md-task-label input[type="checkbox"]:not(:checked)',
    checked: '.md-task-label input[type="checkbox"]:checked',
    actions: '.md-actions',
    btn: '.wb-btn',
  };
  const mdStyles = await mdFrame.evaluate((sels) => {
    const out: Record<string, string> = {};
    for (const [k, sel] of Object.entries(sels)) {
      const el = document.querySelector(sel);
      out[k] = el ? getComputedStyle(el).backgroundColor : 'missing';
    }
    return out;
  }, selectors);
  for (const key of ['band', 'code', 'codeBar', 'tableWrap', 'th', 'quote', 'callout', 'unchecked', 'actions'] as const) assert.equal(mdStyles[key], 'rgba(0, 0, 0, 0)', `Expected dark Markdown ${key} transparent, got ${mdStyles[key]}`);
  void (assert.notEqual(mdStyles.checked, 'rgba(0, 0, 0, 0)', 'Checked checkbox keeps its fill'), assert.notEqual(mdStyles.btn, 'rgba(0, 0, 0, 0)', '.wb-btn keeps its fill'));
  const kitDark = `<!doctype html><html><head><style>${FACTORY_ARTIFACT_CSS}</style></head><body><p>Dark kit</p></body></html>`;
  void (await openCard(kitDark), (px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(isWallpaperBlend(px), `Expected wallpaper through dark kit page, got rgba(${px})`));
  const kitLight = `<!doctype html><html data-theme="light"><head><style>${FACTORY_ARTIFACT_CSS}</style></head><body><p>Light kit</p></body></html>`;
  void (await openCard(kitLight), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [245, 245, 245]));
  const metaOnlyDark = '<!doctype html><html><head><meta name="color-scheme" content="dark"></head><body><p style="color:#eee">Meta dark</p></body></html>';
  void (await openCard(metaOnlyDark), (px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(isWallpaperBlend(px), `Expected wallpaper through meta-only dark page, got rgba(${px})`));
  const customBgDark = '<!doctype html><html style="color-scheme:dark;background:#123456"><body style="background:#123456;color:#eee"><p>Custom bg</p></body></html>';
  void (await openCard(customBgDark), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [0x12, 0x34, 0x56]));
  const solidMd = renderMarkdownArtifact('---\nbackground: solid\n---\n# Solid\n', { title: 'Solid' });
  void (await openCard(solidMd, { format: 'markdown' }), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [2, 2, 2]));
  const lightMd = renderMarkdownArtifact('---\ntheme: light\n---\n# Light\n', { title: 'Light' });
  void (await openCard(lightMd, { format: 'markdown' }), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [245, 245, 245]));
  const lightTransparent = '<!doctype html><html style="color-scheme:light;background:transparent"><body style="background:transparent"><p>Light</p></body></html>';
  void (await openCard(lightTransparent), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]));
  const undeclaredHtml = '<!doctype html><html><body><p>Plain page</p></body></html>';
  void (await openCard(undeclaredHtml), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]));
  await openCard('<!doctype html><html style="color-scheme:light;background:transparent"><head><meta name="color-scheme" content="dark"></head><body style="background:transparent">CSS light wins</body></html>');
  assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]);
  await openCard('<!doctype html><html style="color-scheme:dark;background:transparent"><head><meta name="color-scheme" content="light"></head><body style="background:transparent;color:#eee">CSS dark wins</body></html>');
  void ((px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(isWallpaperBlend(px), `Expected CSS dark overriding meta light to show wallpaper, got rgba(${px})`));
  const lightDarkHtml = '<!doctype html><html style="color-scheme:light dark;background:transparent"><body style="background:transparent">Adaptive</body></html>';
  void (await page.emulateMedia({ colorScheme: 'light' }), await openCard(lightDarkHtml), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]));
  await page.emulateMedia({ colorScheme: 'dark' });
  void (await page.waitForFunction(() => (document.querySelector('.wb-frame:not(.incoming)') as HTMLElement | null)?.dataset.colorScheme === 'dark', undefined, { timeout: 3000 }), await waitFrame());
  void ((px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(isWallpaperBlend(px), `Expected light-dark page under dark preference to show wallpaper, got rgba(${px})`), await openCard(lightDarkHtml));
  void ((px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(isWallpaperBlend(px), `Expected freshly opened light-dark page under dark preference to show wallpaper, got rgba(${px})`));
  await page.emulateMedia({ colorScheme: 'light' });
  const imgHtml = renderImageArtifact({ title: 'Dot', imageSrc: `data:image/png;base64,${TRANSPARENT_PNG.toString('base64')}`, imageMime: 'image/png', sizeBytes: TRANSPARENT_PNG.length, width: 600, height: 400 });
  void (await openCard(imgHtml), (px = readPngPixel(await page.screenshot(), 400, 160)), assert.ok(isWallpaperBlend(px), `Expected wallpaper through transparent image stage, got rgba(${px})`));
  void (await page.frameLocator('iframe').locator('[data-bg-opt="dark"]').click(), await waitFrame(), assert.deepEqual(readPngPixel(await page.screenshot(), 400, 160).slice(0, 3), [2, 2, 2]));
  void (await page.frameLocator('iframe').locator('[data-bg-opt="light"]').click(), await waitFrame(), assert.deepEqual(readPngPixel(await page.screenshot(), 400, 160).slice(0, 3), [245, 245, 245]));
  void (await page.frameLocator('iframe').locator('[data-bg-opt="none"]').click(), await waitFrame(), (px = readPngPixel(await page.screenshot(), 400, 160)));
  void (assert.ok(isWallpaperBlend(px), `Expected wallpaper restored on None backdrop, got rgba(${px})`), await openCard('', { kind: 'canvas' }), await waitFrame());
  void (assert.deepEqual(readPngPixel(await page.screenshot(), 400, 260).slice(0, 3), [20, 20, 20]), await openCard(undeclaredHtml));
  assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]);
  await page.evaluate((nonce) => {
    const impostor = document.createElement('iframe');
    void ((impostor.id = 'impostor'), (impostor.srcdoc = `<script>parent.postMessage({ channel: 'droid-office-whiteboard', nonce: ${JSON.stringify(nonce)}, type: 'colorScheme', scheme: 'dark' }, '*');</script>`));
    document.body.appendChild(impostor);
  }, lastNonce);
  const cardFrame = page.frames().find((f) => f.url().includes('/card'));
  void (assert.ok(cardFrame), await cardFrame.evaluate(() => void window.parent.postMessage({ channel: 'droid-office-whiteboard', nonce: 'wrong-nonce-0000000', type: 'colorScheme', scheme: 'dark' }, '*')));
  void (await waitFrame(), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255], 'Forged colorScheme messages must not alter frame backdrop'));
  void (await page.evaluate(() => document.getElementById('impostor')?.remove()), await openCard(undeclaredHtml, { inject: false }));
  assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]);
  await openCard(
    `<!doctype html><html style="color-scheme:dark;background:transparent"><body style="background:transparent;color:#eee"><p>Late report</p><script>
      window.addEventListener('message', function (e) {
        if (e.data === 'send-late') {
          var nonce = location.hash.slice('#wb='.length);
          window.parent.postMessage({ channel: 'droid-office-whiteboard', nonce: nonce, type: 'colorScheme', scheme: 'dark' }, '*');
        }
      });
    </script></body></html>`,
    { inject: false },
  );
  void ((px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(!isWallpaperBlend(px), `Expected no-SDK dark page to stay opaque before late report, got rgba(${px})`));
  await page.evaluate(() => {
    const f = document.querySelector('.wb-frame:not(.incoming)') as HTMLIFrameElement | null;
    f?.contentWindow?.postMessage('send-late', '*');
  });
  void (await page.waitForFunction(() => (document.querySelector('.wb-frame:not(.incoming)') as HTMLElement | null)?.dataset.colorScheme === 'dark', undefined, { timeout: 3000 }), await waitFrame());
  void ((px = readPngPixel(await page.screenshot(), 650, 350)), assert.ok(isWallpaperBlend(px), `Expected late colorScheme report to switch backdrop to wallpaper, got rgba(${px})`));
  void (await page.evaluate(() => document.body.classList.remove('companion-artwork')), await openCard(darkMd, { format: 'markdown' }));
  void (assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [2, 2, 2]), await openCard(metaOnlyDark), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [2, 2, 2]));
  void (await openCard(kitDark), assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [2, 2, 2]), await openCard(lightTransparent));
  void (assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]), await openCard(undeclaredHtml));
  void (assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [255, 255, 255]), await openCard(customBgDark));
  assert.deepEqual(readPngPixel(await page.screenshot(), 650, 350).slice(0, 3), [0x12, 0x34, 0x56]);
});
test('renderer pixels: #020202 behind dark pages and white behind light, undeclared, and no-SDK pages', { skip }, async (t) => {
  t.after(closeBrowser);
  const b = await launchBrowser();
  const opts = () => ({ signal: new AbortController().signal, settleMs: 6000, tileHeight: 800, maxTiles: 2 });
  const darkMdCap = await capture(b, makePin(renderMarkdownArtifact('# Dark Doc\n\nBody text.', { title: 'Dark' }), { format: 'markdown' }), opts());
  assert.deepEqual(readPngPixel(darkMdCap.tiles[0], 1100, 500).slice(0, 3), [2, 2, 2]);
  const darkCustomCap = await capture(b, makePin('<!doctype html><html style="color-scheme:dark;background:transparent"><body style="background:transparent;color:#eee">Hi</body></html>'), opts());
  assert.deepEqual(readPngPixel(darkCustomCap.tiles[0], 1100, 500).slice(0, 3), [2, 2, 2]);
  const metaDarkCap = await capture(b, makePin('<!doctype html><html><head><meta name="color-scheme" content="dark"></head><body style="color:#eee">Meta dark</body></html>'), opts());
  assert.deepEqual(readPngPixel(metaDarkCap.tiles[0], 1100, 500).slice(0, 3), [2, 2, 2]);
  const cssOverridesMetaCap = await capture(
    b,
    makePin('<!doctype html><html style="color-scheme:light;background:transparent"><head><meta name="color-scheme" content="dark"></head><body style="background:transparent">Light wins</body></html>'),
    opts(),
  );
  assert.deepEqual(readPngPixel(cssOverridesMetaCap.tiles[0], 1100, 500).slice(0, 3), [255, 255, 255]);
  const lightCustomCap = await capture(b, makePin('<!doctype html><html style="color-scheme:light;background:transparent"><body style="background:transparent;color:#111">Hi</body></html>'), opts());
  assert.deepEqual(readPngPixel(lightCustomCap.tiles[0], 1100, 500).slice(0, 3), [255, 255, 255]);
  const plainCap = await capture(b, makePin('<!doctype html><html><body><p>Undeclared</p></body></html>'), opts());
  assert.deepEqual(readPngPixel(plainCap.tiles[0], 1100, 500).slice(0, 3), [255, 255, 255]);
  const noSdkCap = await capture(b, makePin('<!doctype html><html><body><p>No SDK</p></body></html>', { inject: false }), opts());
  assert.deepEqual(readPngPixel(noSdkCap.tiles[0], 1100, 500).slice(0, 3), [255, 255, 255]);
});
test('SDK color-scheme report handles CSS, meta, CSS winning over meta, light dark preference, undeclared, unknown values, and live toggles', { skip }, async (t) => {
  t.after(closeBrowser);
  const b = await launchBrowser();
  const nonce = 'sdk-scheme-nonce-0001';
  const runProbe = async (html: string, mediaScheme: 'dark' | 'light' = 'light', afterLoad?: (page: import('playwright-core').Page) => Promise<void>) => {
    const ctx = await newIsolatedContext(b, { colorScheme: mediaScheme });
    try {
      const url = 'http://sdk-probe.test';
      await ctx.route(`${url}/card`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: injectSdk(html) }));
      await ctx.route(`${url}/`, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html><body><iframe id="f" sandbox="allow-scripts" src="/card#wb=${nonce}"></iframe><script>
            window.schemes = [];
            window.addEventListener('message', function (e) {
              if (e.data && e.data.channel === 'droid-office-whiteboard' && e.data.nonce === '${nonce}' && e.data.type === 'colorScheme') {
                window.schemes.push(e.data.scheme);
              }
            });
          </script></body></html>`,
        }),
      );
      const page = await ctx.newPage();
      void (await page.goto(url), await page.waitForFunction(() => (window as unknown as { schemes: string[] }).schemes.length >= 1, undefined, { timeout: 3000 }));
      if (afterLoad) await afterLoad(page);
      return await page.evaluate(() => (window as unknown as { schemes: string[] }).schemes);
    } finally {
      await ctx.close();
    }
  };
  assert.deepEqual(await runProbe('<!doctype html><html style="color-scheme:dark"><body></body></html>'), ['dark']);
  assert.deepEqual(await runProbe('<!doctype html><html style="color-scheme:light"><body></body></html>'), ['light']);
  assert.deepEqual(await runProbe('<!doctype html><html><head><meta name="color-scheme" content="dark"></head><body></body></html>'), ['dark']);
  assert.deepEqual(await runProbe('<!doctype html><html><head><meta name="color-scheme" content="bogus"></head><body></body></html>'), ['normal']);
  assert.deepEqual(await runProbe('<!doctype html><html style="color-scheme:light"><head><meta name="color-scheme" content="dark"></head><body></body></html>'), ['light']);
  assert.deepEqual(await runProbe('<!doctype html><html style="color-scheme:light dark"><body></body></html>', 'dark'), ['dark']);
  assert.deepEqual(
    await runProbe(
      '<!doctype html><html style="color-scheme:light dark"><body></body></html>',
      'light',
      async (page) => void (await page.emulateMedia({ colorScheme: 'dark' }), await page.waitForFunction(() => (window as unknown as { schemes: string[] }).schemes.length >= 2, undefined, { timeout: 3000 })),
    ),
    ['light', 'dark'],
  );
  assert.deepEqual(await runProbe('<!doctype html><html><body><p>plain</p></body></html>'), ['normal']);
  assert.deepEqual(
    await runProbe(
      '<!doctype html><html data-theme="dark"><head><style>html{color-scheme:dark}html[data-theme="light"]{color-scheme:light}</style></head><body><button id="t" onclick="document.documentElement.setAttribute(\'data-theme\',\'light\')">Toggle</button></body></html>',
      'light',
      async (page) => void (await page.frameLocator('#f').locator('#t').click(), await page.waitForFunction(() => (window as unknown as { schemes: string[] }).schemes.length >= 2, undefined, { timeout: 3000 })),
    ),
    ['dark', 'light'],
  );
});
test('mobile whiteboard wrapper matches frame color-scheme and lets the native backdrop show through dark pages', { skip }, async (t) => {
  t.after(closeBrowser);
  const b = await launchBrowser();
  const ctx = await newIsolatedContext(b, { viewport: { width: 420, height: 700 }, deviceScaleFactor: 1 });
  const origin = 'http://mobile-wb.test';
  const assetsDir = path.resolve('android/app/src/main/assets/whiteboard');
  const { readFileSync } = await import('node:fs');
  let cardHtml = '';
  await ctx.route(`${origin}/assets/whiteboard/*`, (route) => {
    const file = path.basename(new URL(route.request().url()).pathname);
    const mime = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
    return route.fulfill({ contentType: `${mime}; charset=utf-8`, body: readFileSync(path.join(assetsDir, file)) });
  });
  await ctx.route(`${origin}/card/cap/index.html`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: cardHtml }));
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    (window as unknown as { OfficeBridge: { postMessage(s: string): void }; bridgeMsgs: unknown[] }).bridgeMsgs = [];
    (window as unknown as { OfficeBridge: { postMessage(s: string): void }; bridgeMsgs: unknown[] }).OfficeBridge = {
      postMessage(s: string) {
        (window as unknown as { bridgeMsgs: unknown[] }).bridgeMsgs.push(JSON.parse(s));
      },
    };
  });
  void (await page.goto(`${origin}/assets/whiteboard/index.html`), await page.evaluate(() => void (document.documentElement.style.backgroundImage = 'linear-gradient(#00ccaa, #00ccaa)')));
  const openMobile = async (html: string, format: 'markdown' | 'html' = 'html') => {
    cardHtml = injectSdk(html);
    await page.evaluate(
      ({ fmt, size }) => {
        const w = window as unknown as { board: { receive(m: unknown): void } };
        w.board.receive({
          t: 'open',
          rev: 1,
          cap: 'cap',
          mode: 'use',
          widthDp: 420,
          card: {
            id: 'c1',
            kind: 'html',
            title: 'Card',
            content: { entry: 'index.html', format: fmt, files: { 'index.html': { hash: 'a'.repeat(64), size, mime: 'text/html' } } },
            state: {},
            threads: [],
            stickies: [],
            pictures: [],
            stamps: { content: { rev: 1 } },
          },
        });
      },
      { fmt: format, size: cardHtml.length },
    );
    void (await page.locator('.frame:not(.incoming)').waitFor({ state: 'visible', timeout: 5000 }), await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)))));
  };
  await openMobile(renderMarkdownArtifact('# Mobile Dark\n\nBody copy.', { title: 'Mobile Dark' }), 'markdown');
  let info = await page.evaluate(() => {
    const f = document.querySelector('.frame') as HTMLIFrameElement;
    const p = document.querySelector('.page') as HTMLElement;
    return { scheme: f.dataset.colorScheme, cssScheme: f.style.colorScheme, frameBg: getComputedStyle(f).backgroundColor, pageBg: getComputedStyle(p).backgroundColor };
  });
  assert.deepEqual(info, { scheme: 'dark', cssScheme: 'dark', frameBg: 'rgba(0, 0, 0, 0)', pageBg: 'rgba(0, 0, 0, 0)' });
  let shot = await page.screenshot();
  let [r, g, bl] = readPngPixel(shot, 300, 350);
  void (assert.deepEqual([r, g, bl], [0, 204, 170]), await openMobile('<!doctype html><html><body><p>Undeclared mobile</p></body></html>'));
  info = await page.evaluate(() => {
    const f = document.querySelector('.frame') as HTMLIFrameElement;
    const p = document.querySelector('.page') as HTMLElement;
    return { scheme: f.dataset.colorScheme, cssScheme: f.style.colorScheme, frameBg: getComputedStyle(f).backgroundColor, pageBg: getComputedStyle(p).backgroundColor };
  });
  void (assert.deepEqual(info, { scheme: 'normal', cssScheme: 'light', frameBg: 'rgb(255, 255, 255)', pageBg: 'rgb(255, 255, 255)' }), (shot = await page.screenshot()), ([r, g, bl] = readPngPixel(shot, 300, 350)));
  assert.deepEqual([r, g, bl], [255, 255, 255]);
});
