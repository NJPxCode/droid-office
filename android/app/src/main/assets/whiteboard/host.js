import * as M from './marks.js';
import { CARD_ALLOW, CARD_SANDBOX } from './marks.js';
const [TYPING_IDLE_MS, LOCATE_DEBOUNCE_MS, RESOLVE_SETTLE_MS, HOLD_MS, SLOP_DP, SETTLE_MS, SILENT_MS] = [1000, 150, 800, 500, 10, 3000, 3000];
const root = document.documentElement;
const boardEl = document.getElementById('board');
const send = (msg) => window.OfficeBridge?.postMessage(JSON.stringify(msg));
const h = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text !== undefined ? { textContent: text } : {});
const button = (text, onClick) => {
  const b = Object.assign(h('button', '', text), { type: 'button' });
  return b.addEventListener('click', onClick), b;
};
const place = (el, x, y, w, ht) => Object.assign(el.style, { left: `${x}px`, top: `${y}px`, ...(w !== undefined ? { width: `${w}px` } : {}), ...(ht !== undefined ? { height: `${ht}px` } : {}) });
const randomId = (prefix) => prefix + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const makeNonce = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
const toSet = (list) => new Set(Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []);
let [card, latest, cap, secret, mode, live, widthDp, changed, draft, picking, selected, flashId, buttons] = [null, null, null, '', 'use', false, 400, new Set(), null, null, null, null, null];
let [opSeq, inflight, need, settleTimer] = [0, 0, 0, 0];
let [page, catcher, marks, stage, canvasBox, draftEl] = [null, null, null, null, null, null];
const [banner, placeholder] = [h('div', 'banner hidden'), h('div', 'placeholder hidden')];
let [slot, incoming, frameState, scrollY, viewH, lastSize, reqSeq, locateTimer, resolveTimer, reloadWait] = [null, null, {}, 0, 720, { w: 0, h: 0 }, 0, 0, 0, null];
const [located, reqs, sentResolve, markEls] = [new Map(), new Map(), new Map(), new Map()];
const forReadySlots = (fn) => [slot, incoming].forEach((s) => s?.ready && fn(s));
const zoom = () => ((window.visualViewport?.width ?? window.innerWidth) > 0 ? widthDp / (window.visualViewport?.width ?? window.innerWidth) : 1);
const slop = () => SLOP_DP / zoom();
const applyTheme = (s) => (root.dataset.markdownTheme = M.isMarkdown(card) ? (s?.theme ?? '') : '');
const applyZoom = () => (root.style.setProperty('--unzoom', String(Math.max(1, Math.min(6, 1 / zoom())))), sendIndexViewport());
function sendIndexViewport() {
  if (!M.isMarkdown(card)) return;
  const vv = window.visualViewport;
  forReadySlots((s) => {
    const r = s.iframe.getBoundingClientRect();
    const v = M.indexViewport(r.top, r.height, vv?.offsetTop ?? 0, vv?.height ?? window.innerHeight);
    post(s, { type: 'indexViewport', ...M.indexViewport(r.left, r.width, vv?.offsetLeft ?? 0, vv?.width ?? window.innerWidth), y: v.x, height: v.width, zoom: zoom() });
  });
}
window.visualViewport?.addEventListener('resize', applyZoom);
window.visualViewport?.addEventListener('scroll', sendIndexViewport);
const handlers = {
  open: (m) => open(m),
  card: (m) => {
    if (!card || !M.isObj(m.card) || m.card.id !== card.id) return;
    if (typeof m.cap === 'string') cap = m.cap;
    void ((changed = toSet(m.changed)), offer(m.card, M.isNum(m.rev) ? m.rev : 0));
  },
  mode: (m) => setMode(m.mode === 'markup' ? 'markup' : 'use'),
  live: (m) => ((live = m.live === true), live && scheduleLocate()),
  draft: (m) => ((draft = M.isPoint(m.point) ? m.point : null), drawDraft()),
  focus: (m) => typeof m.id === 'string' && focusMark(m.id),
  width: (m) => (M.isNum(m.widthDp) && m.widthDp > 0 && (widthDp = m.widthDp), applyZoom()),
  done: (m) => settled(m.ok === true, M.isNum(m.rev) ? m.rev : 0),
  pick: (m) => ['thread', 'sticky', 'picture'].includes(m.kind) && typeof m.id === 'string' && startPicking(m.kind, m.id),
  picture: (m) => M.isObj(m.file) && /^[0-9a-f]{64}$/.test(m.file.hash) && M.isNum(m.w) && M.isNum(m.h) && addPicture(m.file, m.w, m.h),
  buttons: (m) => void ((buttons = typeof m.to === 'string' && m.to ? { to: m.to } : { to: null, ...(typeof m.reason === 'string' ? { reason: m.reason } : {}) }), forReadySlots((s) => post(s, { type: 'buttons', ...buttons }))),
  seek: (m) => M.isNum(m.seconds) && m.seconds >= 0 && forReadySlots((s) => post(s, { type: 'seekMedia', seconds: m.seconds })),
};
const receive = (m) => M.isObj(m) && handlers[m.t]?.(m);
function open(m) {
  if (!M.isObj(m.card) || typeof m.card.id !== 'string') return;
  void ((card = M.normalize(M.copy(m.card))), (cap = typeof m.cap === 'string' ? m.cap : null), (secret = typeof m.secret === 'string' ? m.secret : ''), (mode = m.mode === 'markup' ? 'markup' : 'use'), (live = m.live === true));
  changed = toSet(m.changed);
  if (M.isNum(m.widthDp) && m.widthDp > 0) widthDp = m.widthDp;
  void ((need = M.isNum(m.rev) ? m.rev : 0), (frameState = card.state));
  const canvas = card.kind === 'canvas';
  void (root.classList.toggle('canvas', canvas), root.classList.toggle('html', !canvas), root.classList.toggle('markup', mode === 'markup'), applyTheme(null), boardEl.replaceChildren(), (marks = h('div', 'marks')));
  if (canvas) void ((stage = h('div', 'canvas-stage')), stage.append(marks), boardEl.append(stage), stage.addEventListener('pointerdown', (e) => e.target === stage && press(e, stage, false)));
  else void ((page = h('div', 'page')), (catcher = h('div', 'catcher')), page.append(catcher, marks), boardEl.append(page), catcher.addEventListener('pointerdown', (e) => press(e, catcher, true)), measure(), load());
  void (document.body.append(placeholder, banner), applyZoom(), renderMarks());
}
function offer(c, rev) {
  const next = { card: M.normalize(M.copy(c)), rev };
  if (inflight > 0 || rev < need) {
    if (!latest || rev >= latest.rev) latest = next;
    if (inflight === 0) armSettle();
    return;
  }
  void ((latest = null), adopt(next.card));
}
const armSettle = () => (clearTimeout(settleTimer), (settleTimer = setTimeout(() => inflight === 0 && latest && adoptLatest(), SETTLE_MS)));
const adoptLatest = () => {
  const l = latest;
  void ((latest = null), adopt(l.card));
};
function settled(ok, rev) {
  inflight = Math.max(0, inflight - 1);
  if (ok) need = Math.max(need, rev);
  if (inflight > 0) return;
  if (latest && (!ok || latest.rev >= need)) adoptLatest();
  else armSettle();
}
function adopt(next) {
  const before = card;
  card = next;
  if (card.kind !== 'canvas') {
    const rev = M.contentRev(card);
    if (slot && rev !== slot.contentRev && (!incoming || incoming.contentRev !== rev)) requestReload();
    else if (!slot && !incoming) load();
    if (!M.jsonEqual(card.state, frameState)) pushState(before, card);
  }
  void (renderMarks(), scheduleLocate());
}
function apply(ops, what, action, ping) {
  if (!ops.length) return;
  void (inflight++, clearTimeout(settleTimer));
  for (const op of ops) M.applyLocal(card, op);
  send({ t: 'ops', id: ++opSeq, ops, what, ...(action ? { action } : {}), ...(ping ? { ping } : {}) });
}
function setMode(next) {
  if (mode === next) return;
  void ((mode = next), root.classList.toggle('markup', mode === 'markup'), forReadySlots((s) => post(s, { type: 'mode', mode })));
}
function cardUrl(nonce) {
  const entry = card.content?.entry;
  return cap && typeof entry === 'string' && entry ? `/card/${cap}/${entry.split('/').map(encodeURIComponent).join('/')}#wb=${encodeURIComponent(nonce)}` : null;
}
function measure() {
  const hgt = Math.max(160, root.clientHeight || window.innerHeight || 720);
  if (hgt === viewH && page?.style.height) return;
  viewH = hgt;
  if (!page) return;
  page.style.height = `${viewH}px`;
  for (const s of [slot, incoming]) if (s) s.iframe.style.height = `${viewH}px`;
  scheduleLocate();
}
window.addEventListener('resize', () => card && (card.kind === 'canvas' ? layoutCanvas() : measure(), applyZoom()));
function load() {
  const nonce = makeNonce();
  const url = cardUrl(nonce);
  if (!url) return showPlaceholder('Waiting for the office to send this card…');
  const iframe = h('iframe', 'frame incoming');
  void (iframe.setAttribute('sandbox', CARD_SANDBOX), iframe.setAttribute('allow', CARD_ALLOW), iframe.setAttribute('referrerpolicy', 'no-referrer'), (iframe.title = card.title || 'Card'));
  Object.assign(iframe.style, { width: `${M.CANONICAL_WIDTH}px`, height: `${viewH}px` });
  const s = { iframe, nonce, contentRev: M.contentRev(card), ready: false, scheme: null, swapReady: false, loadedAt: performance.now(), typedAt: 0, layout: null, scrollSeq: 0, focus: null, sendFocus: null, restore: null };
  if (!slot) {
    void ((slot = s), showPlaceholder('Loading…'), (s.restore = { x: 0, y: scrollY }), iframe.addEventListener('load', () => setTimeout(() => slot === s && !s.ready && notLoaded(s), SILENT_MS), { once: true }));
    setTimeout(() => slot === s && s.ready && s.iframe.classList.contains('incoming') && revealInitial(s), 5000);
  } else void ((incoming = s), (s.restore = { x: slot.layout?.scrollX ?? 0, y: slot.layout?.scrollY ?? scrollY }), setTimeout(() => incoming === s && swapIn(s), 5000));
  void ((iframe.src = url), page.insertBefore(iframe, catcher));
}
function applyColorScheme(s, raw) {
  const a = M.frameAppearance(raw);
  void ((s.scheme = a.scheme), (s.iframe.dataset.colorScheme = a.scheme), (s.iframe.style.colorScheme = a.frameColorScheme));
  if (s === slot && page) page.dataset.colorScheme = a.transparent ? 'dark' : a.scheme;
}
function revealInitial(s) {
  if (slot !== s) return;
  if (s.scheme === null) applyColorScheme(s, 'normal');
  else if (page) page.dataset.colorScheme = s.scheme === 'dark' ? 'dark' : s.scheme;
  void (s.iframe.classList.remove('incoming'), hidePlaceholder());
}
function notLoaded(s) {
  const retry = button('Try again', () => slot === s && (s.iframe.remove(), (slot = null), load()));
  void (placeholder.replaceChildren(h('span', '', "This card didn't load. The office may be out of reach."), retry), placeholder.classList.remove('hidden'));
}
function requestReload() {
  if (incoming) void (incoming.iframe.remove(), (incoming = null));
  if (reloadWait) return;
  if (!typing()) return load();
  void ((reloadWait = { poll: setInterval(() => !typing() && reloadNow(), 200) }), showReloadBanner());
}
const showReloadBanner = () => showBanner('This card changed. It reloads when you stop typing.', button('Reload now', reloadNow));
const reloadNow = () => (reloadWait && clearInterval(reloadWait.poll), (reloadWait = null), hideBanner(), load());
const typing = () => !!slot && document.activeElement === slot.iframe && !!slot.focus && (slot.focus.composing || (slot.focus.value !== undefined && performance.now() - slot.typedAt < TYPING_IDLE_MS));
function swapIn(s) {
  if (incoming !== s) return;
  const old = slot;
  const hadFocus = !!old && document.activeElement === old.iframe;
  void ((incoming = null), (slot = s), applyTheme(s), applyColorScheme(s, s.scheme ?? 'normal'), s.iframe.classList.remove('incoming'), old?.iframe.remove());
  if (hadFocus) {
    s.iframe.focus({ preventScroll: true });
    if (old.focus) refocus(s, old.focus);
  }
  if (s.layout) onLayout(s, s.layout, true);
  scheduleLocate();
}
function saveTyped(f) {
  if (f?.key === undefined || f.value === undefined) return;
  if (M.jsonEqual(M.isObj(frameState.fields) ? frameState.fields[f.key] : undefined, f.value)) return;
  const op = M.writeOp(card.id, { op: 'set', path: ['fields', f.key], value: f.value });
  void ((frameState = M.stateWith(frameState, op)), apply([op], 'Saving the form'));
}
const refocus = (s, f) => (saveTyped(f), s.ready ? post(s, { type: 'focus', field: f }) : (s.sendFocus = f));
const post = (s, msg) => s.iframe.contentWindow?.postMessage({ ...msg, channel: M.BRIDGE_CHANNEL, nonce: s.nonce }, '*');
window.addEventListener('message', (e) => {
  const s = [slot, incoming].find((x) => x && e.source === x.iframe.contentWindow);
  const d = e.data;
  if (s && M.isObj(d) && d.channel === M.BRIDGE_CHANNEL && typeof d.nonce === 'string' && d.nonce === s.nonce) onFrame(s, d);
});
const frameHandlers = {
  ready: (s, d) => {
    if (!M.isNum(d.version)) return;
    void ((s.ready = true), post(s, { type: 'init', card: { id: card.id, title: card.title ?? '', author: card.author ?? { kind: 'owner' } }, state: card.state, rendering: false, mode, width: M.CANONICAL_WIDTH }));
    sendIndexViewport();
    if (buttons) post(s, { type: 'buttons', ...buttons });
    if (s === slot) frameState = card.state;
    if (s.sendFocus) void (post(s, { type: 'focus', field: s.sendFocus }), (s.sendFocus = null));
  },
  colorScheme: (s, d) => {
    applyColorScheme(s, d.scheme);
    if (s === slot && s.layout) revealInitial(s);
    else if (s === incoming && s.swapReady) swapIn(s);
  },
  markdownTheme: (s, d) => {
    if (d.theme !== 'dark' && d.theme !== 'light') return;
    s.theme = d.theme;
    if (s === slot) applyTheme(s);
  },
  focus: (s, d) => {
    const f = M.isObj(d.field) ? d.field : null;
    if (f?.value !== s.focus?.value || f?.composing !== s.focus?.composing) s.typedAt = performance.now();
    s.focus = f;
  },
  layout: (s, d) => {
    if (!M.isNum(d.width) || !M.isNum(d.height) || !M.isNum(d.scrollX) || !M.isNum(d.scrollY)) return;
    const first = !s.layout;
    s.layout = { width: d.width, height: d.height, scrollX: d.scrollX, scrollY: d.scrollY, seq: Number.isSafeInteger(d.seq) ? d.seq : 0 };
    if (first && s.restore && (s.restore.y > 0 || s.restore.x > 0)) post(s, { type: 'scrollTo', x: s.restore.x, y: s.restore.y });
    if (s === incoming) {
      if (first) void ((frameState = card.state), setTimeout(() => incoming === s && ((s.swapReady = true), s.scheme !== null && swapIn(s)), 120));
      return;
    }
    if (first && s.scheme !== null) revealInitial(s);
    onLayout(s, s.layout, first);
  },
  write: (s, d) => {
    const op = s === slot ? M.writeOp(card.id, d.write) : null;
    if (!op) return;
    void ((frameState = M.stateWith(frameState, op)), apply([op], 'Saving the form'));
  },
  action: (s, d) => {
    const ping = M.pingOf(d.ping);
    if (s !== slot || typeof d.name !== 'string' || !d.name || ping === null) return;
    const op = M.actionOp(card.id, d.name, d.data, ping);
    const fresh = ping && !M.pinged(frameState, d.name) ? ping.label?.trim() || d.name : undefined;
    void ((frameState = M.stateWith(frameState, op)), apply([op], 'Recording the action', d.name, fresh));
  },
  wheel: (s, d) => s === slot && !d.zoom && M.isNum(d.dy) && scrollFrame(scrollY + d.dy * (d.deltaMode === 1 ? 16 : d.deltaMode === 2 ? viewH : 1)),
  shortcut: (s, d) => s === slot && (d.key === 'm' || d.key === 'f') && send({ t: 'shortcut', key: d.key }),
};
const resolveReq = (_, d) => {
  const done = reqs.get(d.req);
  if (done) void (reqs.delete(d.req), done(d));
};
frameHandlers.anchor = frameHandlers.positions = resolveReq;
const onFrame = (s, d) => frameHandlers[d.type]?.(s, d);
const pushState = (before, next) => ((frameState = next.state), slot?.ready && post(slot, { type: 'state', state: next.state, changes: M.stateChanges(before, next) }));
const positionMarks = () => card && card.kind !== 'canvas' && marks && (marks.style.transform = `translate(${-(slot?.layout?.scrollX ?? 0)}px, ${-scrollY}px)`);
function onLayout(s, l, first) {
  if ((l.seq ?? 0) >= (s.scrollSeq ?? 0)) scrollY = l.scrollY;
  positionMarks();
  if (first || l.width !== lastSize.w || l.height !== lastSize.h) void ((lastSize = { w: l.width, h: l.height }), scheduleLocate());
}
function scrollFrame(y) {
  if (!slot) return;
  scrollY = Math.max(0, Math.min(Math.max(0, (slot.layout?.height ?? 0) - viewH), y));
  if (slot.ready) post(slot, { type: 'scrollTo', x: slot.layout?.scrollX ?? 0, y: scrollY, seq: ++slot.scrollSeq });
  positionMarks();
}
function anchorAt(p) {
  const point = { x: Math.round(p.x), y: Math.round(p.y) };
  const fallback = { kind: 'point', point };
  if (card.kind === 'canvas' || !slot?.ready) return Promise.resolve(fallback);
  return new Promise((resolve) => {
    const req = ++reqSeq;
    const timer = setTimeout(() => (reqs.delete(req), resolve(fallback)), 1500);
    void (reqs.set(req, (msg) => (clearTimeout(timer), resolve(msg.type === 'anchor' && M.isAnchor(msg.anchor) ? msg.anchor : fallback))), post(slot, { type: 'anchorAt', req, point }));
  });
}
const allMarks = () => [...card.threads, ...card.stickies, ...card.pictures];
const scheduleLocate = () => (clearTimeout(locateTimer), (locateTimer = setTimeout(locate, LOCATE_DEBOUNCE_MS)));
function locate() {
  const s = slot;
  if (!card || card.kind === 'canvas' || !s?.ready || !s.layout) return;
  const items = allMarks().flatMap((m) => (M.isAnchor(m.anchor) ? [{ id: m.id, anchor: m.anchor }] : []));
  if (!items.length) return;
  const keys = new Map(items.map((i) => [i.id, M.anchorKey(i.anchor)]));
  const req = ++reqSeq;
  const timer = setTimeout(() => reqs.delete(req), 2000);
  reqs.set(req, (msg) => {
    clearTimeout(timer);
    if (msg.type !== 'positions' || !Array.isArray(msg.positions) || s !== slot) return;
    for (const p of msg.positions) {
      const key = M.isObj(p) && keys.get(p.id);
      if (key) located.set(p.id, { point: M.isPoint(p.point) ? p.point : (located.get(p.id)?.point ?? { x: 0, y: 0 }), detached: p.detached === true || !M.isPoint(p.point), key });
    }
    void (renderMarks(), clearTimeout(resolveTimer), (resolveTimer = setTimeout(resolveMarks, Math.max(0, RESOLVE_SETTLE_MS - (performance.now() - s.loadedAt)) + 200)));
  });
  post(s, { type: 'locate', req, anchors: items });
}
function resolveMarks() {
  if (!live || !card) return;
  const out = allMarks().flatMap((m) => {
    const l = located.get(m.id);
    return l && l.key === M.anchorKey(m.anchor) && l.detached !== !!m.detached && sentResolve.get(m.id) !== l.detached ? [{ id: m.id, detached: l.detached }] : [];
  });
  if (!out.length) return;
  for (const m of out) sentResolve.set(m.id, m.detached);
  apply([{ op: 'marks.resolve', card: card.id, marks: out }], 'Placing the marks');
}
const isDetached = (m) => {
  const l = located.get(m.id);
  return l && l.key === M.anchorKey(m.anchor) ? l.detached : !!m.detached;
};
function markPoint(m) {
  if (!M.isPoint(m.anchor?.point)) return { x: 0, y: 0 };
  if (m.anchor.kind === 'point' || card.kind === 'canvas') return m.anchor.point;
  const l = located.get(m.id);
  return l && l.key === M.anchorKey(m.anchor) && !l.detached ? l.point : m.anchor.point;
}
function layoutCanvas() {
  if (!stage) return;
  const b = M.canvasBounds(card, undefined, markPoint);
  const x0 = Math.min(b.x, 0, canvasBox?.x ?? 0);
  const y0 = Math.min(b.y, 0, canvasBox?.y ?? 0);
  const x1 = Math.max(b.x + b.w, M.CANONICAL_WIDTH, canvasBox ? canvasBox.x + canvasBox.w : 0);
  const y1 = Math.max(b.y + b.h, root.clientHeight || 720, canvasBox ? canvasBox.y + canvasBox.h : 0);
  const [sx, sy] = canvasBox ? [canvasBox.x - x0, canvasBox.y - y0] : [0, 0];
  void ((canvasBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }), Object.assign(stage.style, { width: `${canvasBox.w}px`, height: `${canvasBox.h}px` }), (marks.style.transform = `translate(${-x0}px, ${-y0}px)`));
  if (sx || sy) window.scrollBy(sx, sy);
}
function pagePoint(cx, cy) {
  const r = (card.kind === 'canvas' ? stage : page).getBoundingClientRect();
  return card.kind === 'canvas' ? { x: cx - r.left + canvasBox.x, y: cy - r.top + canvasBox.y } : { x: cx - r.left + (slot?.layout?.scrollX ?? 0), y: cy - r.top + scrollY };
}
function viewCenter() {
  const vv = window.visualViewport;
  const p = pagePoint(vv ? vv.offsetLeft + vv.width / 2 : window.innerWidth / 2, vv ? vv.offsetTop + vv.height / 2 : window.innerHeight / 2);
  if (card.kind !== 'canvas') p.x = Math.max(0, Math.min(M.CANONICAL_WIDTH, p.x));
  return p;
}
function press(e, target, scrolls) {
  if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || (mode !== 'markup' && !picking)) return;
  if (scrolls) void (e.preventDefault(), target.setPointerCapture(e.pointerId));
  const [start, startScroll, at] = [{ x: e.clientX, y: e.clientY }, scrollY, pagePoint(e.clientX, e.clientY)];
  let [moved, held, done] = [false, false, false];
  const hold = picking ? 0 : setTimeout(() => !moved && !done && ((held = true), placeSticky(at)), HOLD_MS);
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId || (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < slop())) return;
    void ((moved = true), clearTimeout(hold));
    if (scrolls) scrollFrame(startScroll - (ev.clientY - start.y));
  };
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    void ((done = true), clearTimeout(hold));
    for (const [t, fn] of [
      ['pointermove', move],
      ['pointerup', end],
      ['pointercancel', end],
    ])
      target.removeEventListener(t, fn);
    if (ev.type === 'pointercancel' || moved || held) return;
    if (picking) pickAt(at);
    else if (mode === 'markup') comment(at);
  };
  for (const [t, fn] of [
    ['pointermove', move],
    ['pointerup', end],
    ['pointercancel', end],
  ])
    target.addEventListener(t, fn);
}
document.addEventListener('contextmenu', (e) => e.preventDefault());
const comment = async (at) => ((draft = { x: Math.round(at.x), y: Math.round(at.y) }), drawDraft(), send({ t: 'comment', anchor: await anchorAt(at) }));
async function placeSticky(at) {
  const id = randomId('s');
  void (apply([{ op: 'sticky.add', card: card.id, id, anchor: await anchorAt(at), box: { x: 0, y: 0, ...M.STICKY_SIZE }, text: '', color: 'yellow' }], 'Adding the sticky'), renderMarks(), send({ t: 'sticky', id }));
}
async function addPicture(file, w, ht) {
  const size = M.pictureSize({ w, h: ht });
  const c = viewCenter();
  apply(
    [{ op: 'picture.add', card: card.id, id: randomId('p'), file: { hash: file.hash, size: file.size ?? 0, mime: file.mime ?? '' }, anchor: await anchorAt({ x: c.x - size.w / 2, y: c.y - size.h / 2 }), box: { x: 0, y: 0, ...size } }],
    'Adding the picture',
  );
  renderMarks();
}
const startPicking = (kind, id) => ((picking = { kind, id }), root.classList.add('picking'), showBanner(`Tap the new spot for this ${kind === 'thread' ? 'comment' : kind}.`, button('Cancel', stopPicking)));
const stopPicking = () => ((picking = null), root.classList.remove('picking'), hideBanner());
async function pickAt(p) {
  const pick = picking;
  if (!pick) return;
  stopPicking();
  const anchor = await anchorAt(p);
  const mark = M.findMark(card, pick.kind, pick.id);
  if (!mark) return;
  void (sentResolve.delete(pick.id), located.delete(pick.id), apply(M.reattachMarkOps({ card: card.id, kind: pick.kind, id: pick.id, anchor, box: mark.box }), 'Reattaching'), renderMarks(), scheduleLocate());
}
function focusMark(id) {
  const kind = M.kindOf(card, id);
  if (!kind) return;
  const mark = M.findMark(card, kind, id);
  selected = id;
  const p = markPoint(mark);
  const box = kind === 'thread' ? { x: 0, y: 0, w: 1, h: 1 } : mark.box;
  const [cx, cy] = [p.x + box.x + box.w / 2, p.y + box.y + box.h / 2];
  const [vw, vh] = [window.visualViewport?.width ?? window.innerWidth, window.visualViewport?.height ?? window.innerHeight];
  if (card.kind === 'canvas') window.scrollTo({ left: cx - canvasBox.x - vw / 2, top: cy - canvasBox.y - vh / 2, behavior: 'smooth' });
  else {
    if (cy < scrollY || cy > scrollY + viewH) scrollFrame(Math.max(0, cy - viewH / 3));
    if (vw < M.CANONICAL_WIDTH - 1) window.scrollTo({ left: cx - vw / 2, top: Math.max(0, cy - scrollY - vh / 2), behavior: 'smooth' });
  }
  void ((flashId = id), renderMarks(), setTimeout(() => (flashId === id && (flashId = null), renderMarks()), 1400));
}
function renderMarks() {
  if (!card || !marks) return;
  const keep = new Set();
  void (card.pictures.forEach((p) => (keep.add(p.id), drawPicture(p))), card.stickies.forEach((s) => (keep.add(s.id), drawSticky(s))), card.threads.forEach((t, i) => (keep.add(t.id), drawPin(t, i + 1))));
  for (const [id, el] of markEls) if (!keep.has(id)) void (el.remove(), markEls.delete(id));
  drawDraft();
  if (card.kind === 'canvas') layoutCanvas();
}
function flags(el, mark, resolved = false) {
  void (el.classList.toggle('resolved', resolved), el.classList.toggle('detached', isDetached(mark)), el.classList.toggle('changed', changed.has(mark.id)), el.classList.toggle('on', selected === mark.id));
  el.classList.toggle('flash', flashId === mark.id);
}
function drawPin(t, n) {
  let el = markEls.get(t.id);
  if (!el) void ((el = button('', (e) => (e.stopPropagation(), (selected = t.id), renderMarks(), send({ t: 'thread', id: t.id })))), (el.className = 'pin'), (el.dataset.mark = t.id), marks.append(el), markEls.set(t.id, el));
  const p = markPoint(t);
  void (place(el, p.x, p.y), (el.textContent = String(n)));
  const first = t.messages?.[0];
  void (el.setAttribute('aria-label', `Comment ${n}${first ? `, ${M.authorName(first.author)}: ${first.text}` : ''}`), el.style.setProperty('--who', first ? M.authorColor(first.author) : '#eee'));
  flags(el, t, !!t.resolved);
}
function drawDraft() {
  if (!marks) return;
  if (!draft) return void (draftEl?.remove(), (draftEl = null));
  if (!draftEl) void ((draftEl = h('div', 'pin draft', '+')), draftEl.setAttribute('aria-hidden', 'true'));
  void (place(draftEl, draft.x, draft.y), marks.append(draftEl));
}
function drawSticky(s) {
  let el = markEls.get(s.id);
  if (!el) {
    void ((el = h('div', 'sticky')), (el.dataset.mark = s.id));
    const bar = h('div', 'sticky-bar');
    bar.append(h('span', 'dot'), h('span', 'who'));
    const grip = h('div', 'resize');
    void (el.append(bar, h('div', 'sticky-text'), grip), dragMark(el, el, 'sticky', s.id, 'move'), dragMark(grip, el, 'sticky', s.id, 'resize'), marks.append(el), markEls.set(s.id, el));
  }
  if (el.classList.contains('dragging')) return;
  const p = markPoint(s);
  void (place(el, p.x + s.box.x, p.y + s.box.y, s.box.w, s.box.h), el.style.setProperty('--sticky', M.STICKY_COLORS[s.color] ?? M.STICKY_COLORS.yellow));
  const text = el.querySelector('.sticky-text');
  void ((text.textContent = s.text ?? ''), text.classList.toggle('blank', !s.text));
  const author = s.stamps?.text?.author;
  void ((el.querySelector('.dot').style.background = M.authorColor(author)), (el.querySelector('.who').textContent = M.authorName(author)), el.setAttribute('aria-label', `Sticky note: ${s.text || 'empty'}`), flags(el, s));
}
function drawPicture(p) {
  let el = markEls.get(p.id);
  if (!el) {
    void ((el = h('div', 'picture')), (el.dataset.mark = p.id));
    const img = Object.assign(h('img'), { alt: 'Picture', draggable: false });
    const del = button('✕', (e) => (e.stopPropagation(), apply([{ op: 'picture.rm', card: card.id, id: p.id }], 'Deleting the picture'), renderMarks()));
    void ((del.className = 'mark-x'), del.setAttribute('aria-label', 'Delete the picture'));
    const grip = h('div', 'resize');
    void (el.append(img, del, grip), dragMark(el, el, 'picture', p.id, 'move'), dragMark(grip, el, 'picture', p.id, 'resize'), marks.append(el), markEls.set(p.id, el));
  }
  if (el.classList.contains('dragging')) return;
  const img = el.querySelector('img');
  const src = /^[0-9a-f]{64}$/.test(p.file?.hash ?? '') && secret ? `/file/${secret}/${p.file.hash}` : '';
  if (img.getAttribute('src') !== src) img.setAttribute('src', src);
  const at = markPoint(p);
  void (place(el, at.x + p.box.x, at.y + p.box.y, p.box.w, p.box.h), el.setAttribute('aria-label', `Picture from ${M.authorName(p.stamps?.file?.author)}`), flags(el, p));
}
function dragMark(handle, el, kind, id, what) {
  handle.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('button') || (what === 'move' && e.target.classList.contains('resize'))) return;
    e.stopPropagation();
    const mark = M.findMark(card, kind, id);
    if (!mark) return;
    const [start, box, origin] = [{ x: e.clientX, y: e.clientY }, { ...mark.box }, markPoint(mark)];
    let moved = false;
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId || (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < slop())) return;
      void ((moved = true), el.classList.add('dragging'));
      const next = M.dragPreview(origin, box, ev.clientX - start.x, ev.clientY - start.y, what);
      place(el, next.x, next.y, next.w, next.h);
    };
    const end = async (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      for (const [t, fn] of [
        ['pointermove', move],
        ['pointerup', end],
        ['pointercancel', end],
      ])
        handle.removeEventListener(t, fn);
      if (!moved || ev.type === 'pointercancel') {
        el.classList.remove('dragging');
        if (ev.type === 'pointercancel') renderMarks();
        else if (kind === 'sticky' && !picking) void ((selected = id), renderMarks(), send({ t: 'sticky', id }));
        return;
      }
      const [dx, dy] = [ev.clientX - start.x, ev.clientY - start.y];
      const anchor = what === 'move' && card.kind !== 'canvas' && mark.anchor.kind !== 'point' ? await anchorAt(M.dragPreview(origin, box, dx, dy, 'move')) : undefined;
      if (anchor) located.delete(id);
      void (apply(M.dragMarkOps({ card: card.id, kind, id, what, box, dx, dy, anchor }), what === 'move' ? `Moving the ${kind}` : `Resizing the ${kind}`), el.classList.remove('dragging'), renderMarks(), scheduleLocate());
    };
    for (const [t, fn] of [
      ['pointermove', move],
      ['pointerup', end],
      ['pointercancel', end],
    ])
      handle.addEventListener(t, fn);
  });
}
const showPlaceholder = (text) => (placeholder.replaceChildren(h('div', 'spinner'), h('span', '', text)), placeholder.classList.remove('hidden'));
const hidePlaceholder = () => placeholder.classList.add('hidden');
const showBanner = (text, extra) => (banner.replaceChildren(h('span', '', text), extra), banner.classList.remove('hidden'));
const hideBanner = () => (reloadWait ? showReloadBanner() : banner.classList.add('hidden'));
window.board = { receive };
applyZoom();
send({ t: 'ready' });
