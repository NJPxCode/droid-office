import type { Route } from 'playwright-core';
import { BRIDGE_CHANNEL } from '../../shared/whiteboard-bridge.js';
import { CANONICAL_WIDTH } from '../../shared/whiteboard.js';
import { CARD_HEADERS, CARD_SANDBOX, type PinnedCard } from '../whiteboard.js';
import { FRAME_HEIGHT, RENDER_MEDIA_CHUNK_BYTES, type CanvasPlan } from './types.js';

const CANVAS_BACKGROUND = 'background-color:#141414;background-image:radial-gradient(rgba(255,255,255,.12) 1px,transparent 1.5px);background-size:24px 24px';

/** Caps open-ended `bytes=<start>-` Range headers for media streams during headless renders so Chromium reads headers/frames without buffering whole 80+ MB clips over CDP. */
export function capRenderMediaRange(range: string | undefined, mime: string | undefined, chunkBytes = RENDER_MEDIA_CHUNK_BYTES): string | undefined {
  if (!mime || !/^(?:video|audio)\//i.test(mime)) return range;
  if (!range) return `bytes=0-${chunkBytes - 1}`;
  const open = /^\s*bytes\s*=\s*(\d+)\s*-\s*$/i.exec(range);
  if (!open) return range;
  const start = Number(open[1]);
  return Number.isSafeInteger(start) && start >= 0 ? `bytes=${start}-${start + chunkBytes - 1}` : range;
}

/** The harness's answers: its page, the card's files from the pinned snapshot, and the snapshot's pictures. */
export async function answer(route: Route, pin: PinnedCard, harness: string) {
  const req = route.request();
  const url = new URL(req.url());
  try {
    // Only the top page is the harness: a card navigating its own frame to it would nest harnesses.
    if (url.pathname === '/' && req.isNavigationRequest() && !req.frame().parentFrame()) {
      return await route.fulfill({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: harness });
    }
    if (url.pathname.startsWith('/c/')) {
      let rel: string;
      try {
        rel = url.pathname.slice(3).split('/').map(decodeURIComponent).join('/');
      } catch {
        rel = '\0';
      }
      const h = req.headers();
      const ref = rel === '' ? (pin.card.content ? pin.files[pin.card.content.entry] : undefined) : Object.hasOwn(pin.files, rel) ? pin.files[rel] : undefined;
      const range = capRenderMediaRange(h.range, ref?.mime);
      const out = await pin.serve(rel, { method: req.method(), range, ifRange: h['if-range'] });
      return await route.fulfill({ status: out.status, headers: out.headers, body: out.body });
    }
    const pic = /^\/pic\/([0-9a-f]{64})$/.exec(url.pathname);
    const ref = pic && pin.card.pictures.find((p) => p.file.hash === pic[1])?.file;
    const bytes = ref && pin.blob(ref.hash);
    if (ref && bytes) return await route.fulfill({ status: 200, headers: { 'content-type': ref.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }, body: bytes });
    return await route.fulfill({ status: 404, headers: { ...CARD_HEADERS, 'content-type': 'text/plain; charset=utf-8' }, body: 'Not found' });
  } catch {
    // The context closed under it (a timeout), or the request came from no frame.
    await route.abort().catch(() => {});
  }
}

/** The page a render loads first: the card's frame, as the window makes it, and the layer marks are drawn on. */
export function harnessPage(pin: PinnedCard, nonce: string, plan?: CanvasPlan): string {
  const c = pin.card;
  const init = JSON.stringify({ nonce, width: CANONICAL_WIDTH, card: { id: c.id, title: c.title, author: c.author }, state: c.state }).replace(/</g, '\\u003c');
  const entry = c.content ? c.content.entry.split('/').map(encodeURIComponent).join('/') : '';
  const frame = plan ? '' : `<iframe id="wb-card" title="card" sandbox="${CARD_SANDBOX}" allow="" referrerpolicy="no-referrer" src="/c/${entry}#wb=${nonce}"></iframe>`;
  const stage = plan ? `width:${Math.round(plan.w)}px;height:${Math.round(plan.h)}px;transform:scale(${plan.scale});transform-origin:0 0;${CANVAS_BACKGROUND}` : `width:${CANONICAL_WIDTH}px`;
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>render</title>
<style>
html,body{margin:0;padding:0;background:${plan ? '#141414' : '#fff'};overflow:hidden}
html[data-color-scheme="dark"],html[data-color-scheme="dark"] body{background:#020202}
#stage{position:relative;${stage}}
#wb-card{display:block;border:0;margin:0;padding:0;width:${CANONICAL_WIDTH}px;height:${FRAME_HEIGHT}px;background:#fff;color-scheme:light;visibility:hidden}
#wb-card[data-color-scheme="dark"]{background:#020202;color-scheme:dark}
#wb-card.revealed{visibility:visible}
#marks{position:absolute;left:0;top:0;width:0;height:0;overflow:visible}
.m{position:absolute;box-sizing:border-box}
.sticky{padding:10px 12px;font:15px/1.35 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1d1d1d;border-radius:3px;box-shadow:0 2px 8px rgba(0,0,0,.28);overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
.picture{object-fit:fill;box-shadow:0 2px 8px rgba(0,0,0,.28);background:#fff}
.pin{border-radius:50%;background:#ef6f2e;color:#fff;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45);font:700 13px/24px -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-align:center}
.pin.resolved{background:#8a8a8a;opacity:.55}
.detached{opacity:.6;outline:2px dashed #d33;outline-offset:2px}
</style></head>
<body><div id="stage">${frame}<div id="marks"></div></div><div id="pad"></div>
<script type="application/json" id="wb-init">${init}</script>
<script>${HARNESS_SCRIPT}</script>
</body></html>`;
}

/**
 * The harness's side of the bridge (shared/whiteboard-bridge.ts), as the window's: a message counts
 * only from the card frame's own window with this load's nonce. Writes and actions are dropped,
 * since a render never changes the board.
 */
const HARNESS_SCRIPT = `(function () {
  'use strict';
  var CHANNEL = ${JSON.stringify(BRIDGE_CHANNEL)};
  var cfg = JSON.parse(document.getElementById('wb-init').textContent);
  var frame = document.getElementById('wb-card');
  var st = { ready: false, loaded: !frame, scheme: null, height: 0 };
  var req = 0;
  var waiting = {};
  function applyScheme(raw) {
    var scheme = raw === 'dark' || raw === 'light' ? raw : 'normal';
    st.scheme = scheme;
    document.documentElement.dataset.colorScheme = scheme;
    if (frame) {
      frame.dataset.colorScheme = scheme;
      frame.style.colorScheme = scheme === 'dark' ? 'dark' : 'light';
      frame.classList.add('revealed');
    }
  }
  function post(msg) {
    msg.channel = CHANNEL;
    msg.nonce = cfg.nonce;
    frame.contentWindow.postMessage(msg, '*');
  }
  if (frame) frame.addEventListener('load', function () { st.loaded = true; });
  window.addEventListener('message', function (e) {
    if (!frame || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || d.channel !== CHANNEL || d.nonce !== cfg.nonce) return;
    if (d.type === 'ready') {
      st.ready = true;
      post({ type: 'init', card: cfg.card, state: cfg.state, rendering: true, mode: 'use', width: cfg.width });
    } else if (d.type === 'colorScheme') {
      applyScheme(d.scheme);
    } else if (d.type === 'layout') {
      if (typeof d.height === 'number' && isFinite(d.height)) st.height = d.height;
    } else if (d.type === 'positions') {
      var w = waiting[d.req];
      if (w) {
        delete waiting[d.req];
        w(d.positions);
      }
    }
  });
  window.__wb = {
    state: function () { return { ready: st.ready, loaded: st.loaded, scheme: st.scheme, height: st.height }; },
    reveal: function () {
      if (st.scheme === null) applyScheme('normal');
      else if (frame) frame.classList.add('revealed');
    },
    locate: function (anchors) {
      return new Promise(function (resolve) {
        var r = ++req;
        waiting[r] = resolve;
        post({ type: 'locate', req: r, anchors: anchors });
        setTimeout(function () {
          if (waiting[r]) {
            delete waiting[r];
            resolve(null);
          }
        }, 3000);
      });
    },
    setHeight: function (h) { frame.style.height = h + 'px'; },
    // The marks, from plain data, pictures under stickies under pins; then the page is padded to whole tiles.
    draw: function (marks, padTo) {
      var layer = document.getElementById('marks');
      var order = { picture: 0, sticky: 1, thread: 2 };
      marks.slice().sort(function (a, b) { return order[a.kind] - order[b.kind]; }).forEach(function (m) {
        var el = document.createElement(m.kind === 'picture' ? 'img' : 'div');
        el.className = 'm ' + (m.kind === 'thread' ? 'pin' : m.kind) + (m.resolved ? ' resolved' : '') + (m.detached ? ' detached' : '');
        el.style.left = m.x + 'px';
        el.style.top = m.y + 'px';
        el.style.width = m.w + 'px';
        el.style.height = m.h + 'px';
        if (m.kind === 'sticky') {
          el.style.background = m.color || '#ffd866';
          el.textContent = m.text || '';
        } else if (m.kind === 'picture') el.src = m.src || '';
        else el.textContent = String(m.n || '');
        layer.appendChild(el);
      });
      var stage = document.getElementById('stage');
      document.getElementById('pad').style.height = Math.max(0, padTo - stage.getBoundingClientRect().height) + 'px';
    },
    images: function () {
      return Promise.all(Array.prototype.map.call(document.querySelectorAll('#marks img'), function (i) { return i.decode().catch(function () {}); }));
    },
    // Scrolls to a tile and waits two frames, so what's in it is painted.
    scrollTo: function (y) {
      window.scrollTo(0, y);
      return new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { r(true); }); }); });
    },
    shrink: function (b64, w, h) {
      var img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      return img.decode().then(function () {
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, w, h);
        return c.toDataURL('image/png').slice('data:image/png;base64,'.length);
      });
    }
  };
})();`;

/** Run in the card's frame (strings, since tsx would wrap a function's inner names in a helper the page lacks). */
export const FRAME_FONTS = 'document.fonts.ready.then(function () { return true; })';
export const FRAME_TWO_FRAMES = 'new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { r(true); }); }); })';
/** The page's full height (at least the frame's own height). */
export const FRAME_HEIGHT_OF_PAGE = 'Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)';
/** When the card's DOM last changed. A card can lie about it, and only delays its own render. */
export const FRAME_WATCH = `(function () {
  if (window.__wbQuietFor) return true;
  var last = performance.now();
  new MutationObserver(function () { last = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  window.__wbQuietFor = function () { return performance.now() - last; };
  return true;
})()`;
export const FRAME_QUIET_FOR = "typeof window.__wbQuietFor === 'function' ? window.__wbQuietFor() : 1e9";
