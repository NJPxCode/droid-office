#!/usr/bin/env node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { browserStatus } from '../src/server/whiteboard-browser.js';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
function parseArgs(argv) {
  const args = { suite: 'all', dom: '', trials: 3, headed: false, officeCss: false };
  for (const arg of argv)
    if (arg.startsWith('--suite=')) args.suite = arg.slice('--suite='.length);
    else if (arg.startsWith('--dom=')) args.dom = resolve(ROOT, arg.slice('--dom='.length));
    else if (arg.startsWith('--trials=')) args.trials = Math.max(1, Number(arg.slice('--trials='.length)) || 1);
    else if (arg === '--headed') args.headed = true;
    else if (arg === '--office-css') args.officeCss = true;
  return args;
}
function decodePng(buffer) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buffer[i] !== sig[i]) throw new Error('Invalid PNG signature');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') void ((width = data.readUInt32BE(0)), (height = data.readUInt32BE(4)), (bitDepth = data[8]), (colorType = data[9]));
    else if (type === 'IDAT') idatChunks.push(data);
    else if (type === 'IEND') break;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const out = new Uint8Array(width * height * bpp);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcStart + x];
      const a = x >= bpp ? out[dstStart + x - bpp] : 0;
      const b = y > 0 ? out[dstStart - stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[dstStart - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff;
      out[dstStart + x] = recon;
    }
  }
  return { width, height, bpp, data: out };
}
function analyzeBand(png, rect, bgRgb = [0x1e, 0x1e, 0x1e], threshold = 24) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(png.width, Math.floor(rect.x + rect.width));
  const y1 = Math.min(png.height, Math.floor(rect.y + rect.height));
  const topBandEnd = Math.min(y1, y0 + 120);
  const bottomBandStart = Math.max(y0, y1 - 120);
  let topFg = 0;
  let bottomFg = 0;
  let totalFg = 0;
  let firstRowWithFg = -1;
  let lastRowWithFg = -1;
  const { data, width, bpp } = png;
  for (let y = y0; y < y1; y++) {
    let rowFg = 0;
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * bpp;
      const dr = Math.abs(data[idx] - bgRgb[0]);
      const dg = Math.abs(data[idx + 1] - bgRgb[1]);
      const db = Math.abs(data[idx + 2] - bgRgb[2]);
      if (dr + dg + db > threshold) rowFg++;
    }
    if (rowFg > 0) {
      totalFg += rowFg;
      if (y < topBandEnd) topFg += rowFg;
      if (y >= bottomBandStart) bottomFg += rowFg;
      if (firstRowWithFg < 0) firstRowWithFg = y - y0;
      lastRowWithFg = y - y0;
    }
  }
  const height = Math.max(0, y1 - y0);
  return { topFg, bottomFg, totalFg, leadingBlankPx: firstRowWithFg < 0 ? height : firstRowWithFg, trailingBlankPx: lastRowWithFg < 0 ? height : height - 1 - lastRowWithFg };
}
export async function startFixtureServer(domPath) {
  const cacheDir = await mkdtemp(resolve(tmpdir(), 'wterm-bench-vite-'));
  const alias = domPath
    ? [
        { find: '@wterm/dom/css', replacement: resolve(domPath, 'src/terminal.css') },
        { find: '@wterm/dom', replacement: resolve(domPath, 'dist/index.js') },
        { find: '@wterm/core', replacement: resolve(ROOT, 'node_modules/@wterm/core/dist/index.js') },
      ]
    : [];
  const fixtures = new Map();
  const server = await createServer({
    root: ROOT,
    configFile: false,
    cacheDir,
    logLevel: 'error',
    appType: 'custom',
    resolve: { alias },
    optimizeDeps: { exclude: ['@wterm/dom', '@wterm/core'] },
    plugins: [
      {
        name: 'bench-fixtures',
        configureServer(srv) {
          srv.middlewares.use(async (req, res, next) => {
            const url = (req.url || '').split('?')[0];
            if (!fixtures.has(url)) return next();
            try {
              const entry = fixtures.get(url);
              if (url.endsWith('.js')) {
                const mod = await srv.transformRequest(url);
                void ((res.statusCode = 200), res.setHeader('Content-Type', 'application/javascript'), res.end(mod ? mod.code : entry));
              } else {
                const transformed = await srv.transformIndexHtml(url, entry);
                void ((res.statusCode = 200), res.setHeader('Content-Type', 'text/html'), res.end(transformed));
              }
            } catch (err) {
              void ((res.statusCode = 500), res.end(String(err)));
            }
          });
        },
        resolveId(id) {
          if (fixtures.has(id)) return id;
        },
        load(id) {
          if (fixtures.has(id)) return fixtures.get(id);
        },
      },
    ],
    server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: domPath ? [ROOT, domPath] : [ROOT] } },
  });
  await server.listen();
  const addr = server.httpServer.address();
  return {
    port: addr.port,
    setFixture(url, content) {
      fixtures.set(url, content);
    },
    close: async () => void (await server.close(), await rm(cacheDir, { recursive: true, force: true })),
  };
}
function summarize305Trace(events) {
  let layoutTotal = 0;
  let layoutDurationUs = 0;
  let forcedLayouts = 0;
  let forcedDurationUs = 0;
  let setScrollTopLayouts = 0;
  let setScrollTopDurationUs = 0;
  let partialLayouts = 0;
  let updateLayoutTreeCount = 0;
  let updateLayoutTreeUs = 0;
  let paintCount = 0;
  let paintUs = 0;
  let rafCount = 0;
  let rafUs = 0;
  const topStacks = new Map();
  for (const ev of events) {
    const dur = ev.dur || 0;
    if (ev.name === 'Layout' && ev.ph === 'X') {
      void (layoutTotal++, (layoutDurationUs += dur));
      const begin = ev.args?.beginData;
      const end = ev.args?.endData;
      if (begin?.partialLayout) partialLayouts++;
      const stack = begin?.stackTrace;
      if (Array.isArray(stack) && stack.length > 0) {
        void (forcedLayouts++, (forcedDurationUs += dur));
        const top = stack
          .slice(0, 3)
          .map((f) => f.functionName || '(anon)')
          .join(' < ');
        topStacks.set(top, (topStacks.get(top) || 0) + 1);
        if (stack.some((f) => f.functionName === '_setScrollTop' || f.functionName === '_scrollRender')) void (setScrollTopLayouts++, (setScrollTopDurationUs += dur));
      } else {
        const root = end?.layoutRoots?.[0]?.nodeId ? 'lifecycle' : 'lifecycle';
        topStacks.set(root, (topStacks.get(root) || 0) + 1);
      }
    } else if (ev.name === 'UpdateLayoutTree' && ev.ph === 'X') void (updateLayoutTreeCount++, (updateLayoutTreeUs += dur));
    else if (ev.name === 'Paint' && ev.ph === 'X') void (paintCount++, (paintUs += dur));
    else if (ev.name === 'FireAnimationFrame' && ev.ph === 'X') void (rafCount++, (rafUs += dur));
  }
  return {
    layoutTotal,
    layoutMs: +(layoutDurationUs / 1000).toFixed(2),
    partialLayouts,
    forcedLayouts,
    forcedMs: +(forcedDurationUs / 1000).toFixed(2),
    setScrollTopLayouts,
    setScrollTopMs: +(setScrollTopDurationUs / 1000).toFixed(2),
    layoutSources: Object.fromEntries(topStacks),
    updateLayoutTreeCount,
    updateLayoutTreeMs: +(updateLayoutTreeUs / 1000).toFixed(2),
    paintCount,
    paintMs: +(paintUs / 1000).toFixed(2),
    rafCount,
    rafMs: +(rafUs / 1000).toFixed(2),
  };
}
async function run305Trial(browser, server, { officeCss }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const script = `
import { WTerm } from '@wterm/dom';
import { OfficeGhosttyCore } from '/src/shared/office-ghostty/index.ts';
import '@wterm/dom/css';

const wasmModule = await WebAssembly.compileStreaming(fetch('/src/client/public/terminal/ghostty-vt.wasm'));
document.body.style.cssText = 'display:grid;grid-template-columns:566px 566px;gap:8px;margin:0;padding:0;background:#141416';
const terminals = [];
for (let i = 0; i < 3; i++) {
  const pane = document.body.appendChild(document.createElement('div'));
  pane.style.cssText = i ? 'width:566px;height:358px' : 'grid-row:span 2;width:566px;height:769px';
  const el = pane.appendChild(document.createElement('div'));
  if (${JSON.stringify(officeCss)}) {
    el.className = 'office-wterm';
    el.style.cssText = 'box-sizing:border-box;width:100%;height:100%!important;--term-font-size:14px;--term-row-height:19px';
  } else {
    el.style.cssText = 'box-sizing:border-box;width:100%;height:100%!important;--term-font-size:14px;--term-row-height:19px';
  }
  const core = new OfficeGhosttyCore(wasmModule);
  const term = new WTerm(el, { core, cols: 67, rows: i ? 18 : 39, autoResize: false, renderer: 'dom', cursorBlink: false });
  await term.init();
  terminals.push(term);
}
const hot = terminals[0];
hot.write('\\x1b[?1049h\\x1b[2J\\x1b[?25l');
await new Promise((r) => setTimeout(r, 300));
window.__run305 = (frames = 360) => new Promise((resolve) => {
  let i = 0;
  const start = performance.now();
  function update() {
    hot.write(Array.from({ length: 18 }, (_, j) =>
      \`\\x1b[\${j + 1};1H\\x1b[\${32 + (j + i) % 5}m\${String(j).padStart(2, '0')} step \${String(i).padStart(4, '0')} │ file-\${String((i + j) % 97).padStart(3, '0')}.ts: compile ✓ 界\\x1b[0m\`
    ).join(''));
    if (++i < frames) {
      requestAnimationFrame(update);
    } else {
      requestAnimationFrame(() => {
        const el = hot.element;
        resolve({
          elapsedMs: +(performance.now() - start).toFixed(2),
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          row0Text: el.querySelector('.term-row')?.textContent ?? '',
        });
      });
    }
  }
  requestAnimationFrame(update);
});
window.__ready = true;
`;
  const html = `<!doctype html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: #141416; }
  ${
    officeCss
      ? `
  .office-wterm.wterm { height: round(nearest, 100%, 1px) !important; box-sizing: border-box; width: 100%; padding: 8px 4px 5px 10px; --term-font-size: 14px; --term-row-height: 19px; }
  .office-wterm > .term-grid { margin-bottom: -1px; }
  `
      : ''
  }
</style>
<body><script type="module" src="/repro-305.js"></script></body>`;
  void (server.setFixture('/repro-305.js', script), server.setFixture('/repro-305.html', html), await page.goto(`http://127.0.0.1:${server.port}/repro-305.html`));
  await page.waitForFunction(() => window.__ready === true);
  if (errors.length) throw new Error(`pageerror in 305: ${errors.join('; ')}`);
  const traceEvents = [];
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const ev of value) traceEvents.push(ev);
  });
  const traceDone = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  const metricsBefore = new Map((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline.stack,blink.user_timing', transferMode: 'ReportEvents' });
  const runResult = await page.evaluate(() => window.__run305(360));
  void (await cdp.send('Tracing.end'), await traceDone);
  const metricsAfter = new Map((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const delta = (name) => +((metricsAfter.get(name) ?? 0) - (metricsBefore.get(name) ?? 0)).toFixed(4);
  const perf = {
    layoutCount: delta('LayoutCount'),
    layoutDurationMs: +(delta('LayoutDuration') * 1000).toFixed(2),
    recalcStyleCount: delta('RecalcStyleCount'),
    recalcStyleDurationMs: +(delta('RecalcStyleDuration') * 1000).toFixed(2),
    scriptDurationMs: +(delta('ScriptDuration') * 1000).toFixed(2),
    taskDurationMs: +(delta('TaskDuration') * 1000).toFixed(2),
  };
  const trace = summarize305Trace(traceEvents);
  return await page.close(), { runResult, perf, trace };
}
export async function run310Trial(browser, server, { officeCss = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  const script = `
import { WTerm } from '@wterm/dom';
import { OfficeGhosttyCore } from '/src/shared/office-ghostty/index.ts';
import '@wterm/dom/css';

const wasmModule = await WebAssembly.compileStreaming(fetch('/src/client/public/terminal/ghostty-vt.wasm'));
const el = document.querySelector('#term');
const stamp = document.querySelector('#stamp');
const core = new OfficeGhosttyCore(wasmModule, { scrollbackLines: 3000 });
const term = new WTerm(el, { core, rows: 30, cols: 80, autoResize: false, scrollbackLines: 3000, renderer: 'dom', cursorBlink: false });
await term.init();
term.write(Array.from({ length: 1600 }, (_, i) => \`\${i.toString().padStart(4, '0')} \${'history '.repeat(8)}\\r\\n\`).join(''));
await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
let frameNo = 0;
function tickStamp() {
  stamp.textContent = String(++frameNo);
  requestAnimationFrame(tickStamp);
}
requestAnimationFrame(tickStamp);
let streamTimer = null;
let streamSeq = 1600;
window.__setStreaming = (on) => {
  if (streamTimer) { clearInterval(streamTimer); streamTimer = null; }
  if (on) {
    streamTimer = setInterval(() => {
      const chunk = Array.from({ length: 3 }, () => \`\${String(streamSeq++).padStart(4, '0')} \${'stream  '.repeat(8)}\\r\\n\`).join('');
      term.write(chunk);
    }, 32);
  }
};
window.__term = term;
window.__el = el;
window.__ready = true;
`;
  const html = `<!doctype html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: #111; }
  #term { width: 740px; overflow-y: scroll; padding: 0; --term-font-size: 14px; --term-row-height: 19px; ${officeCss ? 'border-radius: 0; box-shadow: none;' : ''} }
  #term::-webkit-scrollbar { width: 14px; }
  #term::-webkit-scrollbar-thumb { background: #888; }
  #stamp { position: fixed; right: 6px; top: 6px; font: 12px monospace; color: #eee; background: #222; padding: 2px 6px; }
</style>
<div id="term"></div>
<div id="stamp">0</div>
<script type="module" src="/repro-310.js"></script>`;
  void (server.setFixture('/repro-310.js', script), server.setFixture('/repro-310.html', html), await page.goto(`http://127.0.0.1:${server.port}/repro-310.html`));
  void (await page.waitForFunction(() => window.__ready === true), await new Promise((r) => setTimeout(r, 200)));
  if (errors.length) throw new Error(`pageerror in 310: ${errors.join('; ')}`);
  const box = await page.locator('#term').boundingBox();
  const textRect = { x: box.x + 2, y: box.y + 2, width: box.width - 20, height: box.height - 4 };
  const captureGesture = async (fn) => {
    const frames = [];
    const onFrame = async (params) => {
      frames.push({ data: params.data, metadata: params.metadata });
      try {
        await cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId });
      } catch {
        // Page closed or screencast stopped.
      }
    };
    void (cdp.on('Page.screencastFrame', onFrame), await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 }));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const beforeScrollTop = await page.evaluate(() => window.__el.scrollTop);
    const maxMountedRows = { peak: 0 };
    await page.evaluate(() => {
      void ((window.__peakRows = 0), (window.__polling = true));
      const tick = () => {
        const count = window.__el.querySelectorAll('.term-scrollback-row').length;
        if (count > window.__peakRows) window.__peakRows = count;
        if (window.__polling) requestAnimationFrame(tick);
      };
      return requestAnimationFrame(tick), true;
    });
    void (await fn(), await page.evaluate(() => new Promise((r) => setTimeout(r, 120))));
    const afterState = await page.evaluate(() => {
      window.__polling = false;
      return {
        scrollTop: window.__el.scrollTop,
        scrollHeight: window.__el.scrollHeight,
        clientHeight: window.__el.clientHeight,
        peakScrollbackRows: window.__peakRows,
        finalScrollbackRows: window.__el.querySelectorAll('.term-scrollback-row').length,
      };
    });
    void (await cdp.send('Page.stopScreencast'), cdp.off('Page.screencastFrame', onFrame), (maxMountedRows.peak = afterState.peakScrollbackRows));
    const analyses = frames.map((f, idx) => {
      const png = decodePng(Buffer.from(f.data, 'base64'));
      return { idx, ...analyzeBand(png, textRect) };
    });
    const topBlankFrames = analyses.filter((a) => a.topFg === 0 && a.totalFg > 0);
    const bottomBlankFrames = analyses.filter((a) => a.bottomFg === 0 && a.totalFg > 0);
    const fullBlankFrames = analyses.filter((a) => a.totalFg === 0);
    const maxLeadingBlankPx = analyses.reduce((m, a) => Math.max(m, a.leadingBlankPx), 0);
    const maxTrailingBlankPx = analyses.reduce((m, a) => Math.max(m, a.trailingBlankPx), 0);
    return {
      frameCount: frames.length,
      scrollDeltaPx: +(afterState.scrollTop - beforeScrollTop).toFixed(1),
      beforeScrollTop,
      afterScrollTop: afterState.scrollTop,
      peakScrollbackRows: afterState.peakScrollbackRows,
      finalScrollbackRows: afterState.finalScrollbackRows,
      topBlankFrameCount: topBlankFrames.length,
      bottomBlankFrameCount: bottomBlankFrames.length,
      fullBlankFrameCount: fullBlankFrames.length,
      maxLeadingBlankPx,
      maxTrailingBlankPx,
      sampleBlankFrames: topBlankFrames.slice(0, 5),
    };
  };
  const sbMetrics = await page.evaluate(() => {
    const el = window.__el;
    return { scrollbarWidth: el.offsetWidth - el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
  const thumbX = box.x + box.width - Math.max(4, sbMetrics.scrollbarWidth / 2);
  const thumbStartY = box.y + box.height - 8;
  const dragUp = await captureGesture(async () => {
    void (await page.mouse.move(thumbX, thumbStartY), await page.mouse.down());
    for (let step = 1; step <= 14; step++) void (await page.mouse.move(thumbX, thumbStartY - step * 9), await new Promise((r) => setTimeout(r, 22)));
    await page.mouse.up();
  });
  const dragDown = await captureGesture(async () => {
    const startY = thumbStartY - 14 * 9;
    void (await page.mouse.move(thumbX, startY), await page.mouse.down());
    for (let step = 1; step <= 10; step++) void (await page.mouse.move(thumbX, startY + step * 9), await new Promise((r) => setTimeout(r, 22)));
    await page.mouse.up();
  });
  const resetToBottom = async () => void (await page.evaluate(() => void (window.__el.scrollTop = window.__el.scrollHeight)), await new Promise((r) => setTimeout(r, 200)));
  await resetToBottom();
  const wheel420 = await captureGesture(async () => {
    await page.mouse.move(box.x + 200, box.y + 200);
    for (let step = 0; step < 6; step++) void (await page.mouse.wheel(0, -420), await new Promise((r) => setTimeout(r, 80)));
  });
  await resetToBottom();
  const wheel680 = await captureGesture(async () => {
    await page.mouse.move(box.x + 200, box.y + 200);
    for (let step = 0; step < 6; step++) void (await page.mouse.wheel(0, -680), await new Promise((r) => setTimeout(r, 80)));
  });
  void (await resetToBottom(), await page.evaluate(() => window.__setStreaming(true)), await new Promise((r) => setTimeout(r, 100)));
  const dragUpStreaming = await captureGesture(async () => {
    void (await page.mouse.move(thumbX, thumbStartY), await page.mouse.down());
    for (let step = 1; step <= 14; step++) void (await page.mouse.move(thumbX, thumbStartY - step * 9), await new Promise((r) => setTimeout(r, 22)));
    await page.mouse.up();
  });
  void (await page.evaluate(() => window.__setStreaming(false)), await new Promise((r) => setTimeout(r, 350)));
  const settledScrollbackRows = await page.evaluate(() => window.__el.querySelectorAll('.term-scrollback-row').length);
  return await page.close(), { dragUp, dragDown, wheel420, wheel680, dragUpStreaming, settledScrollbackRows };
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const status = browserStatus();
  if (!status.installed) throw new Error(`Chromium not installed at ${status.path}`);
  const server = await startFixtureServer(args.dom);
  const browser = await chromium.launch({ executablePath: status.executable, headless: !args.headed, chromiumSandbox: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const out = { dom: args.dom || 'node_modules/@wterm/dom', chromium: status.version, officeCss: args.officeCss };
    if (args.suite === 'all' || args.suite === '305') {
      out.issue305 = [];
      for (let i = 0; i < args.trials; i++) out.issue305.push(await run305Trial(browser, server, { officeCss: args.officeCss }));
    }
    if (args.suite === 'all' || args.suite === '310') {
      out.issue310 = [];
      for (let i = 0; i < args.trials; i++) out.issue310.push(await run310Trial(browser, server, { officeCss: args.officeCss }));
    }
    console.log(JSON.stringify(out, null, 2));
  } finally {
    void (await browser.close(), await server.close());
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((err) => void (console.error(err), process.exit(1)));
