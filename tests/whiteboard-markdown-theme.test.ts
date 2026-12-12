import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import type { Surface } from '../src/client/ui/whiteboard-surface.js';
import { appTemplateCss } from '../src/server/whiteboard-app-template.js';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import { cardResponse } from '../src/server/whiteboard/http.js';
import { renderMarkdownArtifact } from '../src/shared/whiteboard-markdown.js';
import { OWNER_AUTHOR, applyOps, emptyBoard, type CardContent } from '../src/shared/whiteboard.js';

const browser = browserStatus();

test('Fit reflows Markdown and apps only in the pane, preserving the document theme and wide app controls', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const md = `---
theme: light
---
# A document

${'longpath'.repeat(20)}

| A | B | C | D |
| --- | --- | --- | --- |
| 1 | 2 | 3 | 4 |`;
  const html = Buffer.from(renderMarkdownArtifact(md, { title: 'Document' }));
  const url = 'http://office.test';
  await ctx.route(`${url}/`, (route) => route.fulfill({ contentType: 'text/html', body: '<div class="modal wb inline"></div>' }));
  const page = await ctx.newPage();
  await page.goto(url);
  await page.addStyleTag({ path: path.resolve('src/client/styles/whiteboard.css') });
  await page.addStyleTag({ content: '.wb-surface { width: 800px; height: 480px } .hidden { display:none }' });
  const bundle = buildSync({ entryPoints: ['src/client/ui/whiteboard-surface.ts'], bundle: true, format: 'iife', globalName: 'WB', write: false });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const pageFile = { hash: 'a'.repeat(64), size: html.length, mime: 'text/html' };
  const mdFile = { hash: 'b'.repeat(64), size: md.length, mime: 'text/markdown' };
  const open = async (content: CardContent, { saved, inline = true, source = html }: { saved?: 'dark'; inline?: boolean; source?: Buffer } = {}) => {
    const response = cardResponse(content, '', () => source);
    await page.route(`${url}/card`, (route) => route.fulfill(response), { times: 1 });
    const board = applyOps(emptyBoard(), [{ op: 'card.create', card: 'doc', kind: 'html', title: 'Document', content }], OWNER_AUTHOR, 1, 1);
    assert.ok(board.ok);
    await page.evaluate(
      ({ card, saved, inline }) => {
        const win = window as typeof window & { WB: { Surface: typeof Surface }; surface?: Surface };
        win.surface?.dispose();
        const surface = new win.WB.Surface(
          {
            floor: 'test',
            readOnly: true,
            ephemeralView: inline,
            cardUrl(nonce) {
              return `/card#wb=${nonce}`;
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
          { ...card, state: saved ? { theme: saved } : {} },
        );
        document.querySelector('.inline')!.replaceChildren(surface.el);
        win.surface = surface;
      },
      { card: board.board.cards[0], saved, inline },
    );
    await page.locator('.wb-placeholder.hidden').waitFor({ state: 'attached' });
  };
  const background = async (color: string) => {
    await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.wb-surface')!).backgroundColor === expected, color, { timeout: 3000 });
  };
  // Saved cards need not have a format stamp or a persisted theme at all.
  const markdown = { entry: 'index.html', files: { 'index.html': pageFile, 'document.md': mdFile } };
  // A hidden iframe may not get an animation frame until the host receives its first layout.
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await open(markdown);
  await page.clock.resume();
  const frame = page.locator('iframe');
  assert.equal(await frame.evaluate((el) => el.clientWidth), 800);
  await page.locator('.wb-surface').evaluate((el) => (el.style.width = '360px'));
  await page.waitForFunction(() => document.querySelector('iframe')?.clientWidth === 360);
  assert.equal((await frame.boundingBox())?.width, 360);
  const reader = page.frameLocator('iframe');
  const root = reader.locator('html');
  const table = reader.locator('.md-table-wrap');
  assert.equal(await root.evaluate((el) => el.scrollWidth), 360);
  assert.ok(await table.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto'));
  await page.evaluate(() => (window as typeof window & { surface: Surface }).surface.zoomTo(0.25));
  assert.equal((await frame.boundingBox())?.width, 90);
  await background('rgb(255, 255, 255)');
  await reader.getByRole('button', { name: 'DARK MODE' }).click();
  await background('rgb(2, 2, 2)');
  await open(markdown, { saved: 'dark' });
  await background('rgb(2, 2, 2)');
  await page.evaluate(() => (window as typeof window & { surface: Surface }).surface.toggleFullscreen());
  await page.locator('.wb-surface:fullscreen').waitFor();
  await page.evaluate(() => (window as typeof window & { surface: Surface }).surface.zoomTo(0.25));
  await background('rgb(2, 2, 2)');
  await reader.getByRole('button', { name: 'LIGHT MODE' }).click();
  await background('rgb(255, 255, 255)');
  await page.getByRole('button', { name: /Exit full screen/ }).click();
  // The Whiteboard window keeps the same coordinate system as marks and renders.
  await open(markdown, { inline: false });
  assert.equal(await frame.evaluate((el) => el.clientWidth), 1280);
  // An HTML card with the exact same document markup is still an HTML card.
  await open({ entry: 'index.html', files: { 'index.html': pageFile } });
  assert.equal(await frame.evaluate((el) => el.clientWidth), 1280);
  await background('rgb(26, 26, 26)');

  const source = Buffer.from(`<!doctype html><style>${appTemplateCss()}</style><main class="wb-shell"><div style="width:1200px;height:900px"></div></main>`);
  const app: CardContent = { format: 'app', entry: 'index.html', files: { 'index.html': { ...pageFile, size: source.length } } };
  await open(app, { source });
  await page.locator('.wb-surface').evaluate((el) => (el.style.width = '161px'));
  await page.waitForFunction(() => document.querySelector('iframe')?.clientWidth === 161);
  assert.equal(await reader.locator('main').evaluate((el) => el.clientWidth), 161);
  const appFrame = page.frames()[1];
  await frame.hover();
  await page.mouse.wheel(150, 0);
  await appFrame.waitForFunction(() => scrollX === 150);
  await page.mouse.wheel(0, 125);
  await appFrame.waitForFunction(() => scrollY > 0);
  assert.equal(await appFrame.evaluate(() => scrollX), 150, 'vertical scrolling should not snap the app back to the first column');
  await open(app, { source, inline: false });
  assert.equal(await reader.locator('main').evaluate((el) => el.clientWidth), 1280);
});
