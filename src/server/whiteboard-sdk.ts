// The script the office injects at the top of every Whiteboard artifact's page (see injectSdk in
// whiteboard.ts): the artifact JavaScript API (`window.whiteboard`), plain form fields saved into
// `state.fields` and restored, `data-wb-action` buttons (and `data-wb-ping` ones, which tell the worker
// who last edited the page, once, and are disabled while they can't), and the frame's side of the postMessage
// bridge in shared/whiteboard-bridge.ts (nonce from `#wb=`, messages only from `window.parent`).
// It runs inside the sandboxed frame and depends on nothing outside it, so it is plain browser
// JavaScript in a string. Keep the injected code ES2017, with no nested template literals.

import { COLLAPSE_ICON_SVG, EXPAND_ICON_SVG } from '../shared/svg/whiteboard-icons.js';
import { ANCHORS_SCRIPT } from './whiteboard-sdk/anchors.js';
import { FORM_FIELDS_SCRIPT } from './whiteboard-sdk/form-fields.js';
import { LEGACY_MEDIA_SCRIPT } from './whiteboard-sdk/legacy-media.js';
import { NAVIGATION_SCRIPT } from './whiteboard-sdk/navigation.js';

/** Changes whenever the script does, so cached card pages are fetched again. */
export const SDK_VERSION = '14';

// The raw fragments run in the same closure, in their original listener registration order.
export const SDK_SCRIPT = `(function () {
  'use strict';
  if (window.whiteboard) return;
  var CHANNEL = 'droid-office-whiteboard';
  var VERSION = 1;
  var FIELDS = 'fields';
  var ACTIONS = 'actions';
  var PINGED = 'pinged';
  var PING_LABEL_MAX = 120;
  var IDLE_MS = 1000;
  var found = /(?:^#|&)wb=([A-Za-z0-9_-]{16,128})(?:&|$)/.exec(location.hash);
  var nonce = found ? found[1] : '';
  var host = window.parent !== window ? window.parent : null;
  var state = {};
  var card = { id: '', title: '', author: null };
  var rendering = false;
  var mode = 'use';
  var started = false;
  // Who data-wb-ping buttons tell, as the host last said ({ to, reason }); null until it does.
  var buttons = null;
  var listeners = { state: [], ready: [], mode: [], seek: [], indexViewport: [] };
  var resolveReady;
  var ready = new Promise(function (r) { resolveReady = r; });

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function copy(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function toPath(p) {
    if (p === undefined || p === null || p === '') return [];
    if (Array.isArray(p)) return p.map(String);
    return String(p).split('.');
  }
  function at(obj, path) {
    var cur = obj;
    for (var i = 0; i < path.length; i++) {
      if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, path[i])) return undefined;
      cur = cur[path[i]];
    }
    return cur;
  }
  function walk(obj, path) {
    var cur = obj;
    for (var i = 0; i < path.length; i++) {
      if (!isObj(cur[path[i]])) cur[path[i]] = {};
      cur = cur[path[i]];
    }
    return cur;
  }
  function mergeInto(t, s) {
    Object.keys(s).forEach(function (k) {
      var v = s[k];
      if (isObj(v)) {
        if (!isObj(t[k])) t[k] = {};
        mergeInto(t[k], v);
      } else t[k] = v;
    });
  }
  function fire(ev, a, b) {
    listeners[ev].slice().forEach(function (fn) {
      try { fn(a, b); } catch (err) { console.error(err); }
    });
  }
  function post(msg) {
    if (!host || !nonce) return;
    msg.channel = CHANNEL;
    msg.nonce = nonce;
    host.postMessage(msg, '*');
  }

  // ---- State ----

  function applyLocal(w) {
    var last = w.path[w.path.length - 1];
    if (w.op === 'set') {
      if (!w.path.length) state = copy(w.value);
      else walk(state, w.path.slice(0, -1))[last] = copy(w.value);
    } else if (w.op === 'merge') {
      var target = state;
      if (w.path.length) {
        var parent = walk(state, w.path.slice(0, -1));
        if (!isObj(parent[last])) parent[last] = {};
        target = parent[last];
      }
      mergeInto(target, copy(w.value));
    } else {
      var p = at(state, w.path.slice(0, -1));
      if (isObj(p)) delete p[last];
    }
  }
  // The host never echoes the frame's own writes back, so the frame tells its own listeners. A write
  // made from inside a state listener doesn't fire again, so a listener that writes can't loop.
  var firing = false;
  function fireState(changes) {
    if (firing) return;
    firing = true;
    try { fire('state', api.state.get(), changes); } finally { firing = false; }
  }
  function own(path) { return [{ path: path, author: { kind: 'owner' } }]; }
  function write(w) {
    if (rendering) return;
    applyLocal(w);
    post({ type: 'write', write: w });
    fireState(own(w.path));
  }

  var api = {
    version: VERSION,
    ready: ready,
    state: {
      get: function (path) { return copy(path === undefined ? state : at(state, toPath(path))); },
      set: function (a, b) {
        if (arguments.length >= 2) {
          var path = toPath(a);
          if (!path.length) throw new TypeError('whiteboard.state.set(path, value) needs a path');
          write({ op: 'set', path: path, value: copy(b) });
          return;
        }
        if (!isObj(a)) throw new TypeError('whiteboard.state.set(value) replaces the whole state with an object; use set(path, value) for one key');
        write({ op: 'set', path: [], value: copy(a) });
      },
      merge: function (a, b) {
        var two = arguments.length >= 2;
        var value = two ? b : a;
        if (!isObj(value)) throw new TypeError('whiteboard.state.merge takes an object');
        write({ op: 'merge', path: two ? toPath(a) : [], value: copy(value) });
      },
      del: function (path) {
        var p = toPath(path);
        if (!p.length) throw new TypeError('whiteboard.state.del needs a path');
        write({ op: 'del', path: p });
      }
    },
    on: function (ev, fn) {
      if (!listeners[ev]) throw new TypeError('whiteboard.on: "' + ev + '" is not an event');
      if (typeof fn !== 'function') throw new TypeError('whiteboard.on needs a function');
      listeners[ev].push(fn);
      if (ev === 'ready' && started) fn(api);
      return function () { api.off(ev, fn); };
    },
    off: function (ev, fn) {
      var list = listeners[ev] || [];
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    action: function (name, data) { act(name, data); }
  };
  /** Records a press. With ping (a data-wb-ping button), the first press also goes to the worker, until it re-arms the button. */
  function act(name, data, ping) {
    if (typeof name !== 'string' || !name) throw new TypeError('whiteboard.action needs a name');
    if (rendering) return;
    var value = data === undefined ? null : copy(data);
    var now = Date.now();
    walk(state, [ACTIONS])[name] = { name: name, data: value, at: now };
    var msg = { type: 'action', name: name };
    if (data !== undefined) msg.data = value;
    var changes = own([ACTIONS, name]);
    if (ping) {
      msg.ping = ping.label ? { text: ping.text, label: ping.label } : { text: ping.text };
      if (!sent(name)) {
        var entry = { text: ping.text, at: now };
        if (ping.label) entry.label = ping.label;
        walk(state, [PINGED])[name] = entry;
        changes.push({ path: [PINGED, name], author: { kind: 'owner' } });
      }
    }
    post(msg);
    fireState(changes);
    syncPings();
  }
  Object.defineProperty(api, 'card', { enumerable: true, get: function () { return copy(card); } });
  Object.defineProperty(api, 'rendering', { enumerable: true, get: function () { return rendering; } });
  Object.defineProperty(api, 'mode', { enumerable: true, get: function () { return mode; } });
  Object.defineProperty(window, 'whiteboard', { value: api, enumerable: true });

${FORM_FIELDS_SCRIPT}
${NAVIGATION_SCRIPT}
  // ---- Buttons and forms ----

  function dataOf(el) {
    var raw = el.getAttribute('data-wb-data');
    if (raw === null) return undefined;
    try { return JSON.parse(raw); } catch (err) { return raw; }
  }
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-wb-action]') : null;
    if (!el) return;
    var ping = el.getAttribute('data-wb-ping');
    // A disabled <button> gets no click at all; anything else marked data-wb-ping is stopped here.
    if (ping !== null && blocked(el)) {
      e.preventDefault();
      return;
    }
    var form = el.form || (el.closest && el.closest('form'));
    if (form && !form.hasAttribute('action')) e.preventDefault();
    if (form) Array.prototype.forEach.call(form.elements, function (f) { if (isField(f)) emit(keyOf(f)); });
    act(el.getAttribute('data-wb-action'), dataOf(el), ping === null ? undefined : { text: ping, label: labelOf(el) });
  });

  // ---- Buttons that tell a worker (data-wb-ping) ----

  function sent(name) { return isObj(state[PINGED]) && Object.prototype.hasOwnProperty.call(state[PINGED], name); }
  function labelOf(el) {
    var t = el.getAttribute('aria-label') || norm(el.textContent) || (typeof el.value === 'string' ? el.value : '');
    return norm(t).slice(0, PING_LABEL_MAX);
  }
  /** Why a data-wb-ping button can't be pressed now ({ state, why }), or null when it can. */
  function blocked(el) {
    var name = el.getAttribute('data-wb-action');
    if (!name) return { state: 'unavailable', why: 'This button needs a data-wb-action name to tell a worker.' };
    if (sent(name)) return { state: 'sent', why: buttons && buttons.to ? 'Sent to ' + buttons.to + '.' : 'Sent.' };
    // A render shows what was sent; who it would go to is the window's to say.
    if (rendering) return null;
    if (!buttons) return { state: 'unavailable', why: 'Waiting for the office.' };
    if (!buttons.to) return { state: 'unavailable', why: buttons.reason || 'There is no worker to tell.' };
    return null;
  }
  // What the page itself had on a button before it was disabled here, to put back once it can be pressed.
  var held = new WeakMap();
  function restoreAttr(el, attr, value) {
    if (value === null) el.removeAttribute(attr);
    else el.setAttribute(attr, value);
  }
  var pingQueued = false;
  function syncPings() {
    pingQueued = false;
    if (!started) return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-wb-ping]'), function (el) {
      var b = blocked(el);
      el.setAttribute('data-wb-ping-state', b ? b.state : 'ready');
      var was = held.get(el);
      if (b) {
        if (!was) held.set(el, { disabled: el.disabled === true, title: el.getAttribute('title'), aria: el.getAttribute('aria-disabled') });
        if ('disabled' in el) el.disabled = true;
        el.setAttribute('aria-disabled', 'true');
        el.setAttribute('title', b.why);
      } else if (was) {
        held.delete(el);
        if ('disabled' in el) el.disabled = was.disabled;
        restoreAttr(el, 'aria-disabled', was.aria);
        restoreAttr(el, 'title', was.title);
      }
    });
  }
  function schedulePings() {
    if (pingQueued) return;
    pingQueued = true;
    setTimeout(syncPings, 0);
  }
  if (typeof MutationObserver === 'function') {
    new MutationObserver(schedulePings).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-wb-ping', 'data-wb-action'] });
  }
  // A form with nowhere to go would reload the page: its fields are saved and its submit is recorded instead.
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || form.hasAttribute('action') || e.defaultPrevented) return;
    e.preventDefault();
    Array.prototype.forEach.call(form.elements, function (f) { if (isField(f)) emit(keyOf(f)); });
    if (!(e.submitter && e.submitter.hasAttribute('data-wb-action'))) api.action('submit', { form: form.getAttribute('name') || form.id || null });
  });

${ANCHORS_SCRIPT}
  var darkMql = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var lastColorScheme;
  var watchingColorScheme = false;
  function resolveColorScheme(raw) {
    var tokens = String(raw || '').toLowerCase().trim().split(/[\\s,]+/);
    var hasDark = tokens.indexOf('dark') !== -1;
    var hasLight = tokens.indexOf('light') !== -1;
    if (hasDark && hasLight) return darkMql && darkMql.matches ? 'dark' : 'light';
    if (hasDark) return 'dark';
    if (hasLight) return 'light';
    return 'normal';
  }
  function metaColorScheme() {
    var metas = document.querySelectorAll('meta[name]');
    for (var i = 0; i < metas.length; i++) {
      var name = metas[i].getAttribute('name');
      if (name && name.toLowerCase() === 'color-scheme') {
        var content = metas[i].getAttribute('content');
        if (content && content.trim()) return content;
      }
    }
    return '';
  }
  function currentColorScheme() {
    var root = document.documentElement;
    var computed = '';
    try {
      if (root && typeof window.getComputedStyle === 'function') computed = window.getComputedStyle(root).colorScheme || '';
    } catch (err) {}
    var raw = computed && computed.trim().toLowerCase() !== 'normal' ? computed : metaColorScheme();
    return resolveColorScheme(raw);
  }
  function reportColorScheme() {
    var scheme = currentColorScheme();
    if (scheme === lastColorScheme) return;
    lastColorScheme = scheme;
    post({ type: 'colorScheme', scheme: scheme });
  }
  function watchColorScheme() {
    if (watchingColorScheme) {
      reportColorScheme();
      return;
    }
    watchingColorScheme = true;
    reportColorScheme();
    if (typeof MutationObserver === 'function') {
      if (document.documentElement) new MutationObserver(reportColorScheme).observe(document.documentElement, { attributes: true });
      if (document.head) new MutationObserver(reportColorScheme).observe(document.head, { childList: true, subtree: true, attributes: true, characterData: true });
    }
    if (darkMql) {
      if (typeof darkMql.addEventListener === 'function') darkMql.addEventListener('change', reportColorScheme);
      else if (typeof darkMql.addListener === 'function') darkMql.addListener(reportColorScheme);
    }
    window.addEventListener('load', reportColorScheme);
  }

  function watchMarkdownTheme() {
    if (!document.querySelector('.wb-shell > .md-layout > article.md-doc[data-wb-id="document"]')) return;
    const root = document.documentElement;
    let last;
    function report() {
      const theme = root.getAttribute('data-theme');
      if (theme === last || (theme !== 'dark' && theme !== 'light')) return;
      last = theme;
      post({ type: 'markdownTheme', theme: theme });
    }
    report();
    new MutationObserver(report).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  }

  // ---- Layout ----

  var queued = false;
  var scrollSeq = 0;
  function reportLayout() {
    var size = pageSize();
    post({ type: 'layout', width: size.w, height: size.h, scrollX: window.scrollX, scrollY: window.scrollY, seq: scrollSeq });
  }
  function layout() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      reportLayout();
    });
  }
  window.addEventListener('scroll', layout, { passive: true });
  window.addEventListener('resize', layout);
  window.addEventListener('load', layout);
  if (typeof ResizeObserver === 'function') {
    var ro = new ResizeObserver(layout);
    ro.observe(document.documentElement);
    document.addEventListener('DOMContentLoaded', function () { if (document.body) ro.observe(document.body); });
  }

  function primaryMedia() {
    var v = document.getElementById('wb-video');
    if (v && (v.tagName === 'VIDEO' || v.tagName === 'AUDIO')) return v;
    return document.querySelector('video, audio');
  }

  function currentMediaTime() {
    var media = primaryMedia();
    if (!media || media.readyState < 1 || !num(media.currentTime) || media.currentTime < 0) return undefined;
    return Math.round(media.currentTime * 10) / 10;
  }

  function callFs(fn, onFail) {
    try {
      var p = fn();
      if (p && typeof p.catch === 'function') p.catch(onFail || function () {});
    } catch (err) {
      if (onFail) onFail();
    }
  }

  var EXPAND_SVG = ${JSON.stringify(EXPAND_ICON_SVG)};
  var COLLAPSE_SVG = ${JSON.stringify(COLLAPSE_ICON_SVG)};

${LEGACY_MEDIA_SCRIPT}
  // ---- The bridge ----

  function num(v) { return typeof v === 'number' && isFinite(v); }
  function isPoint(v) { return isObj(v) && num(v.x) && num(v.y); }
  function isAnchor(v) { return isObj(v) && isPoint(v.point) && (v.kind === 'point' || (v.kind === 'element' && (typeof v.wbId === 'string' || typeof v.selector === 'string'))); }
  window.addEventListener('message', function (e) {
    if (!host || e.source !== host) return;
    var d = e.data;
    if (!isObj(d) || d.channel !== CHANNEL || !nonce || d.nonce !== nonce) return;
    if (d.type === 'init') {
      if (!isObj(d.card) || typeof d.card.id !== 'string' || !isObj(d.state)) return;
      card = { id: d.card.id, title: String(d.card.title || ''), author: isObj(d.card.author) ? d.card.author : null };
      rendering = d.rendering === true;
      mode = d.mode === 'markup' ? 'markup' : 'use';
      document.documentElement.setAttribute('data-wb-mode', mode);
      upgradeLegacyMedia();
      var before = state;
      state = copy(d.state);
      showRemote(before, []);
      var first = !started;
      started = true;
      fireState([]);
      syncPings();
      if (first) {
        resolveReady(api);
        fire('ready', api);
        watchMarkdownTheme();
      }
      reportColorScheme();
      // The host waits for layout before revealing the frame. Chromium can suspend animation frames until then.
      reportLayout();
      reportFocus();
    } else if (d.type === 'state') {
      if (!isObj(d.state)) return;
      var was = state;
      var changes = Array.isArray(d.changes) ? d.changes : [];
      state = copy(d.state);
      showRemote(was, changes);
      fireState(changes);
      syncPings();
    } else if (d.type === 'buttons') {
      if (d.to !== null && !(typeof d.to === 'string' && d.to)) return;
      buttons = { to: d.to, reason: typeof d.reason === 'string' ? d.reason : '' };
      syncPings();
    } else if (d.type === 'anchorAt') {
      if (Number.isSafeInteger(d.req) && isPoint(d.point)) {
        var mt = currentMediaTime();
        var ans = { type: 'anchor', req: d.req, anchor: anchorAt(d.point) };
        if (mt !== undefined) ans.mediaTime = mt;
        post(ans);
      }
    } else if (d.type === 'locate') {
      if (!Number.isSafeInteger(d.req) || !Array.isArray(d.anchors)) return;
      var items = d.anchors.filter(function (x) { return isObj(x) && typeof x.id === 'string' && isAnchor(x.anchor); });
      post({ type: 'positions', req: d.req, positions: items.map(locate) });
    } else if (d.type === 'mode') {
      if (d.mode !== 'use' && d.mode !== 'markup') return;
      mode = d.mode;
      document.documentElement.setAttribute('data-wb-mode', mode);
      fire('mode', mode);
    } else if (d.type === 'indexViewport') {
      if (num(d.x) && d.x >= 0 && num(d.y) && d.y >= 0 && num(d.width) && d.width > 0 && num(d.height) && d.height > 0 && num(d.zoom) && d.zoom > 0) fire('indexViewport', { x: d.x, y: d.y, width: d.width, height: d.height, zoom: d.zoom });
    } else if (d.type === 'scrollTo') {
      if (num(d.x) && num(d.y)) {
        if (Number.isSafeInteger(d.seq) && d.seq >= 0) scrollSeq = d.seq;
        window.scrollTo({ left: d.x, top: d.y, behavior: 'instant' });
        layout();
      }
    } else if (d.type === 'focus') {
      if (isObj(d.field) && !rendering) restoreFocus(d.field);
    } else if (d.type === 'seekMedia') {
      if (num(d.seconds) && d.seconds >= 0 && !rendering) {
        var media = primaryMedia();
        if (media) {
          var applySeek = function () {
            try {
              media.pause();
              var target = isFinite(media.duration) && media.duration > 0 ? Math.min(media.duration, d.seconds) : d.seconds;
              media.currentTime = Math.max(0, target);
            } catch (err) {}
          };
          if (media.readyState >= 1) applySeek();
          else media.addEventListener('loadedmetadata', applySeek, { once: true });
          try { if (media.scrollIntoView) media.scrollIntoView({ block: 'nearest' }); } catch (err) {}
        }
        fire('seek', d.seconds);
      }
    }
  });

  function hello() {
    post({ type: 'ready', version: VERSION });
    watchColorScheme();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hello);
  else hello();
})();
`;
