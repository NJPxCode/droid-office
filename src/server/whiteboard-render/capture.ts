import { randomBytes } from 'node:crypto';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { CANONICAL_WIDTH } from '../../shared/whiteboard.js';
import { newIsolatedContext } from '../whiteboard-browser.js';
import type { PinnedCard } from '../whiteboard.js';
import { FRAME_FONTS, FRAME_HEIGHT_OF_PAGE, FRAME_QUIET_FOR, FRAME_TWO_FRAMES, FRAME_WATCH, answer, harnessPage } from './harness.js';
import { canvasPlan, drawn, drawsFor, locate } from './marks.js';
import { DOM_QUIET_MS, FRAME_HEIGHT, HARNESS_HOST, HARNESS_ORIGIN, LONG_REQUEST_MS, NET_QUIET_MS, THUMB_SOURCE, THUMB_WIDTH, TIMEOUT, sleep, within, type Capture, type CaptureOptions, type Draw, type HarnessWindow } from './types.js';

/**
 * Renders a pinned card in a fresh isolated context of `browser`. Every pin it serves from is the
 * caller's; the context is closed whatever happens, including when `o.signal` aborts it.
 */
export async function capture(browser: Browser, pin: PinnedCard, o: CaptureOptions): Promise<Capture> {
  const canvas = pin.card.kind === 'canvas' || !pin.card.content;
  const plan = canvas ? canvasPlan(pin.card) : undefined;
  const viewportW = plan ? Math.max(1, Math.round(plan.w * plan.scale)) : CANONICAL_WIDTH;
  const context = await newIsolatedContext(browser, { viewport: { width: viewportW, height: o.tileHeight }, deviceScaleFactor: 1, colorScheme: 'light' });
  const close = () => void context.close().catch(() => {});
  o.signal.addEventListener('abort', close, { once: true });
  try {
    const nonce = randomBytes(18).toString('base64url');
    const net = watchNetwork(context);
    // Chromium treats the routed harness as a public page, so without this a card couldn't reach
    // the owner's localhost or LAN as it can in the window (the office's page is local itself).
    // The office's own addresses stay blocked below.
    await context.grantPermissions(['local-network-access'], { origin: HARNESS_ORIGIN });
    await context.route(
      (u) => u.host === HARNESS_HOST,
      (route) => answer(route, pin, harnessPage(pin, nonce, plan)),
    );
    if (o.blocked) {
      const blocked = o.blocked;
      await context.route(
        (u) => u.host !== HARNESS_HOST && blocked(u),
        (route) => route.abort('blockedbyclient'),
      );
      await context.routeWebSocket(
        (u) => blocked(u),
        (ws) => ws.close(),
      );
    }
    const page = await context.newPage();
    // allow-popups lets a card open windows; a render has no use for them.
    context.on('page', (p) => {
      if (p !== page) void p.close().catch(() => {});
    });
    aborted(o.signal);
    await page.goto(`${HARNESS_ORIGIN}/`, { waitUntil: 'domcontentloaded', timeout: o.settleMs + 5000 });
    let marks: Draw[];
    let verdicts: Capture['verdicts'] = [];
    let height: number;
    if (plan) {
      marks = plan.marks;
      height = plan.h;
    } else {
      const settled = await settle(page, net, o);
      const located = settled.sdk ? await locate(page, pin.card, nonce) : undefined;
      verdicts = located ? [...located.values()].filter((p) => p.element).map((p) => ({ id: p.id, detached: p.detached })) : [];
      height = await growFrame(page, o, settled.height);
      marks = drawsFor(pin.card, located);
    }
    aborted(o.signal);
    const scale = plan?.scale ?? 1;
    const bottom = Math.max(height, ...marks.map((m) => m.y + m.h));
    const total = Math.ceil(bottom * scale);
    const cap = o.tileHeight * o.maxTiles;
    const covered = Math.min(total, cap);
    const count = Math.max(1, Math.ceil(covered / o.tileHeight));
    await page.evaluate(([m, pad]) => (globalThis as unknown as HarnessWindow).__wb.draw(m as Draw[], pad as number), [marks, count * o.tileHeight] as const);
    await within(
      page.evaluate(() => (globalThis as unknown as HarnessWindow).__wb.images()),
      5000,
    );
    const tiles: Buffer[] = [];
    let thumb: Buffer | undefined;
    for (let i = 0; i < count; i++) {
      aborted(o.signal);
      const y = i * o.tileHeight;
      await within(
        page.evaluate((top) => (globalThis as unknown as HarnessWindow).__wb.scrollTo(top), y),
        2000,
      );
      if (!plan) await quiet(net, NET_QUIET_MS, 1500);
      const h = Math.min(o.tileHeight, covered - y);
      if (i === 0) thumb = await thumbnail(page, viewportW, h);
      tiles.push(await page.screenshot({ clip: { x: 0, y: 0, width: viewportW, height: h }, caret: 'hide', timeout: 10_000 }));
    }
    return {
      width: plan ? plan.w : CANONICAL_WIDTH,
      height: plan ? plan.h : Math.ceil(bottom),
      tiles,
      tileHeight: o.tileHeight,
      ...(total > cap ? { capped: { capPx: plan ? Math.floor(cap / scale) : cap } } : {}),
      ...(thumb ? { thumb } : {}),
      ...(plan ? { origin: { x: plan.x, y: plan.y }, scale } : {}),
      marks: marks.map((m) => drawn(m, plan)),
      verdicts,
    };
  } finally {
    o.signal.removeEventListener('abort', close);
    await within(
      context.close().catch(() => {}),
      5000,
    );
  }
}

function aborted(signal: AbortSignal) {
  if (signal.aborted) throw new Error('the render was stopped');
}

/** A small PNG of the top of the page: THUMB_SOURCE scaled to THUMB_WIDTH, drawn by the harness's own canvas. */
async function thumbnail(page: Page, width: number, tileH: number): Promise<Buffer | undefined> {
  const srcW = Math.min(width, THUMB_SOURCE.w);
  const srcH = Math.max(1, Math.min(tileH, Math.round((srcW * THUMB_SOURCE.h) / THUMB_SOURCE.w)));
  const top = await page.screenshot({ clip: { x: 0, y: 0, width: srcW, height: srcH }, caret: 'hide', timeout: 10_000 });
  const outW = Math.min(THUMB_WIDTH, srcW);
  const outH = Math.max(1, Math.round((srcH * outW) / srcW));
  if (outW === srcW) return top;
  const b64 = await within(
    page.evaluate(([b, w, h]) => (globalThis as unknown as HarnessWindow).__wb.shrink(b as string, w as number, h as number), [top.toString('base64'), outW, outH] as const),
    5000,
  );
  return typeof b64 === 'string' ? Buffer.from(b64, 'base64') : undefined;
}

interface NetWatch {
  /** How long since a request that isn't long-lived started or ended; 0 while one is in flight. */
  quietFor(): number;
}

function watchNetwork(context: BrowserContext): NetWatch {
  const inflight = new Map<object, number>();
  let last = Date.now();
  const end = (r: object) => {
    inflight.delete(r);
    last = Date.now();
  };
  context.on('request', (r) => {
    if (r.url().startsWith('data:')) return;
    inflight.set(r, Date.now());
    last = Date.now();
  });
  context.on('requestfinished', end);
  context.on('requestfailed', end);
  return {
    quietFor() {
      const now = Date.now();
      for (const at of inflight.values()) if (now - at < LONG_REQUEST_MS) return 0;
      return now - last;
    },
  };
}

async function quiet(net: NetWatch, ms: number, limit: number) {
  const end = Date.now() + limit;
  while (Date.now() < end && net.quietFor() < ms) await sleep(50);
}

/** The card's frame, as Playwright reaches it (it may have navigated). */
async function cardFrame(page: Page): Promise<Frame | null> {
  const el = await page.$('#wb-card');
  return el ? el.contentFrame() : null;
}

/**
 * Waits for the page to settle, at most `o.settleMs`: the SDK said ready (or the frame loaded
 * without one), its fonts are in, nothing has been fetched for a while, and its DOM has stopped
 * changing. A page that never settles (a ticking clock) is captured as it is when the limit comes.
 */
async function settle(page: Page, net: NetWatch, o: CaptureOptions): Promise<{ sdk: boolean; height: number }> {
  const end = Date.now() + o.settleMs;
  const left = () => Math.max(0, end - Date.now());
  const state = () =>
    within(
      page.evaluate(() => (globalThis as unknown as HarnessWindow).__wb.state()),
      2000,
    );
  let s = await state();
  while (left() > 0 && (s === TIMEOUT || !(s.ready || s.loaded))) {
    aborted(o.signal);
    await sleep(50);
    s = await state();
  }
  // The SDK says ready once the page has parsed, which can be just after the frame's load event.
  const wait = Date.now() + Math.min(500, left());
  while (Date.now() < wait && s !== TIMEOUT && !(s.ready && s.scheme !== null)) {
    await sleep(50);
    s = await state();
  }
  let frame = await cardFrame(page);
  if (frame) await within(frame.evaluate(FRAME_FONTS), Math.min(left(), 5000));
  frame = await cardFrame(page);
  if (frame) await within(frame.evaluate(FRAME_WATCH), 2000);
  while (left() > 0) {
    aborted(o.signal);
    frame = await cardFrame(page);
    const dom = frame ? await within(frame.evaluate(FRAME_QUIET_FOR), 1000) : 1e9;
    const st = await state();
    const loaded = st !== TIMEOUT && st.loaded;
    if (loaded && typeof dom === 'number' && dom >= DOM_QUIET_MS && net.quietFor() >= NET_QUIET_MS) break;
    await sleep(100);
  }
  await within(
    page.evaluate(() => (globalThis as unknown as HarnessWindow).__wb.reveal()),
    2000,
  );
  const fin = await state();
  return { sdk: fin !== TIMEOUT && fin.ready, height: fin !== TIMEOUT ? fin.height : 0 };
}

/**
 * Grows the frame to the page's height, up to the cap, so the whole page is laid out as one: a few
 * rounds, since a page that sizes itself by the frame (100vh) grows with it.
 */
async function growFrame(page: Page, o: CaptureOptions, reported: number): Promise<number> {
  const cap = o.tileHeight * o.maxTiles;
  const measure = async () => {
    const frame = await cardFrame(page);
    const h = frame ? await within(frame.evaluate(FRAME_HEIGHT_OF_PAGE), 2000) : TIMEOUT;
    return typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : 0;
  };
  let height = Math.max(FRAME_HEIGHT, (await measure()) || reported || FRAME_HEIGHT);
  let frameH = FRAME_HEIGHT;
  for (let round = 0; round < 3 && height > frameH && frameH < cap; round++) {
    aborted(o.signal);
    frameH = Math.min(Math.ceil(height), cap);
    await page.evaluate((h) => (globalThis as unknown as HarnessWindow).__wb.setHeight(h), frameH);
    const frame = await cardFrame(page);
    if (frame) await within(frame.evaluate(FRAME_TWO_FRAMES), 1000);
    const next = await measure();
    if (!next || next <= height) break;
    height = next;
  }
  return Math.max(height, frameH);
}
