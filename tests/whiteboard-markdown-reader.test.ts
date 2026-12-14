import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import { cardResponse } from '../src/server/whiteboard/http.js';
import { wrap, type HostMsg } from '../src/shared/whiteboard-bridge.js';
import { renderMarkdownArtifact } from '../src/shared/whiteboard-markdown.js';
test('a served Markdown index floats over the full-width article and moves without activating a link', { skip: !browserStatus().installed && 'Whiteboard Chromium is not installed' }, async (t) => {
  const html = Buffer.from(renderMarkdownArtifact(readFileSync(new URL('../docs/guide/models-and-prompts.md', import.meta.url), 'utf8'), { title: 'Models and prompts' }));
  const response = cardResponse({ format: 'markdown', entry: 'index.html', files: { 'index.html': { hash: 'a'.repeat(64), size: html.length, mime: 'text/html' } } }, '', () => html);
  const browser = await launchBrowser();
  t.after(closeBrowser);
  const context = await newIsolatedContext(browser, { viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.setContent(response.body.toString());
  const badge = page.getByRole('button', { name: 'Document index' });
  const links = page.getByRole('navigation', { name: 'Document sections' });
  const article = page.locator('article');
  const initial = await article.boundingBox();
  assert(initial && initial.x === 12 && initial.width === 1256);
  const start = await badge.boundingBox();
  void (assert(start && start.x === 12 && 720 - start.y - start.height === 12), assert.equal(await links.isVisible(), false), await badge.hover(), assert.equal(await links.isVisible(), true));
  void (assert.deepEqual(await article.boundingBox(), initial), await page.mouse.down(), await page.mouse.move(1240, 30, { steps: 4 }), await page.mouse.up(), assert.equal(await links.isVisible(), false));
  assert.equal(await page.evaluate(() => scrollY), 0);
  const end = await badge.boundingBox();
  void (assert(end && end.x > 1100 && end.y < 50), await badge.focus(), await page.keyboard.press('Enter'));
  const menu = await links.boundingBox();
  void (assert(menu && menu.x >= 0 && menu.x + menu.width <= 1280 && menu.y > end.y), await page.keyboard.press('Escape'), assert.equal(await links.isVisible(), false), await page.keyboard.press('Enter'));
  void (await links.getByRole('link').nth(1).click(), await page.waitForFunction(() => scrollY > 0), assert.equal(await links.isVisible(), false));
  const nonce = 'reader-navigation-1234';
  await page.route('http://reader.test/card', (route) => route.fulfill({ contentType: 'text/html', body: response.body }));
  await page.setContent(
    `<div style="position:relative;width:280px;height:200px;overflow:hidden"><iframe title="Markdown card" src="http://reader.test/card#wb=${nonce}" style="position:absolute;left:-800px;transform-origin:0 0;transform:scale(4);width:1280px;height:50px;border:0"></iframe></div>`,
  );
  const frame = page.frameLocator('iframe');
  const control = frame.getByRole('button', { name: 'Document index' });
  await control.waitFor();
  const send = async (msg: HostMsg) => page.evaluate((data) => document.querySelector('iframe')!.contentWindow!.postMessage(data, '*'), wrap(msg, nonce));
  await send({ type: 'indexViewport', x: 200, y: 0, width: 70, height: 50, zoom: 4 });
  const screenRect = () => control.evaluate((el) => ({ x: el.getBoundingClientRect().x, w: el.getBoundingClientRect().width }));
  await frame.locator('body').evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
  const atZoom = await screenRect();
  void (assert(atZoom.x >= 200 && atZoom.x + atZoom.w <= 270 && atZoom.w * 4 >= 64), await control.focus(), await control.press('Enter'));
  const sectionLink = frame.getByRole('link', { name: /Choosing a model/ });
  const sectionRect = await sectionLink.evaluate((el) => el.getBoundingClientRect().toJSON());
  assert(sectionRect.x >= 200 && sectionRect.right <= 270 && sectionRect.y >= 0 && sectionRect.bottom <= 50);
  const custom = Buffer.from('<!doctype html><style>body{width:470px}</style><body>Custom page</body>');
  const withSidecar = cardResponse(
    { entry: 'index.html', files: { 'index.html': { hash: 'a'.repeat(64), size: custom.length, mime: 'text/html' }, 'document.md': { hash: 'b'.repeat(64), size: 1, mime: 'text/markdown' } } },
    '',
    () => custom,
  );
  void (await page.setContent(withSidecar.body.toString()), assert.equal(await page.locator('body').evaluate((el) => getComputedStyle(el).width), '470px'));
});
