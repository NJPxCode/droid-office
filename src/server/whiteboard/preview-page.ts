import { BRIDGE_CHANNEL, CARD_FRAME } from '../../shared/whiteboard-bridge.js';
import { CANONICAL_WIDTH } from '../../shared/whiteboard.js';
import type { PinnedCard } from './render-contract.js';

export const MAX_ERRORS = 12;
export const MAX_MESSAGE = 480;

/** Injected before the app, only in the preview frame. Never intercept the owner's console. */
export const PREVIEW_DIAGNOSTICS = `(() => {
  const nonce = new URLSearchParams(location.hash.slice(1)).get('wb');
  let count = 0;
  function report(kind, value) {
    if (!nonce || ++count > ${MAX_ERRORS}) return;
    let text;
    try { text = String(value).slice(0, ${MAX_MESSAGE}); } catch { text = 'Unknown error'; }
    parent.postMessage({channel: '${BRIDGE_CHANNEL}', nonce, type: 'diagnostic', text: kind + ': ' + text}, '*');
  }
  addEventListener('error', e => {
    if (e.target === window) report('Exception', e.message + (e.lineno ? ' at ' + e.lineno + ':' + e.colno : ''));
    else {
      const url = e.target.getAttribute?.('src') || e.target.getAttribute?.('href');
      report('Failed asset', url ? url.split(/[?#]/)[0] : e.target.tagName);
    }
  }, true);
  addEventListener('unhandledrejection', e => report('Unhandled rejection', e.reason));
  const original = console.error;
  console.error = function (...args) {
    original.apply(console, args);
    try { report('Console', args.slice(0, 6).join(' ')); } catch { report('Console', 'Unknown error'); }
  };
})();`;

export function previewPage(pin: PinnedCard, src: string, nonce: string, stale: boolean, expiresAt: number) {
  const { id, title, author, state } = pin.card;
  const config = JSON.stringify({ card: { id, title, author }, state, src, stale, expiresAt }).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Whiteboard preview</title>
<style>
* { box-sizing:border-box }
body { margin:0; height:100dvh; display:flex; flex-direction:column; background:#101010; color:#eee; color-scheme:dark; font:14px system-ui,sans-serif }
header,footer { display:flex; align-items:center; flex-wrap:wrap; gap:10px 18px; padding:10px 16px; background:#0a0a0a }
header { border-bottom:1px solid #ffffff29 }
strong { flex:1; min-width:8em; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
nav { display:flex; gap:4px }
small,button,summary { font:600 11px/1.5 ui-monospace,monospace; letter-spacing:.08em; text-transform:uppercase; color:#aaa }
button { border:1px solid #ffffff30; padding:5px 10px; background:#101010; color:#eee; cursor:pointer; border-radius:3px }
button[aria-pressed=true] { background:#eee; color:#020202 }
button:hover,button:focus-visible,summary:focus-visible { outline:1px solid #ee6018 }
main { flex:1; overflow:auto }
iframe { display:block; height:100%; margin:auto; width:min(100%,${CANONICAL_WIDTH}px); border:none; background:#020202 }
footer { border-top:1px solid #ffffff29; justify-content:space-between }
details { background:#0a0a0a; max-height:30vh; overflow:auto; padding:0 16px 10px }
summary { cursor:pointer; width:fit-content }
li { font:13px/1.6 ui-monospace,monospace; overflow-wrap:anywhere; white-space:pre-wrap }
.accent,details:has(li) summary { color:#ef6f2e }
</style></head>
<body>
<header><small class="accent">Preview</small><strong></strong><small>Build r${pin.key.content}</small>
<nav aria-label="Pane width">${['Fit', '360', '640', String(CANONICAL_WIDTH)].map((v) => `<button aria-pressed="${v === 'Fit'}">${v}</button>`).join('')}</nav></header>
<main><iframe title="App preview" sandbox="${CARD_FRAME.sandbox}" allow="${CARD_FRAME.allow}" referrerpolicy="${CARD_FRAME.referrerpolicy}"></iframe></main>
<footer><small id="state" role="status">Connecting</small><small id="size"></small><small>Local only · Reload resets changes</small></footer>
<details><summary>Runtime errors (0)</summary><ol></ol></details>
<script type="application/json" id="config">${config}</script>
<script nonce="${nonce}">
const cfg = JSON.parse(document.getElementById('config').textContent);
const frame = document.querySelector('iframe');
const statusEl = document.getElementById('state');
const errors = document.querySelector('ol');
const channel = '${BRIDGE_CHANNEL}';
const nonce = crypto.randomUUID();
let connected = false, expired = false, scrollYInFrame = 0, scrollXInFrame = 0;
document.querySelector('strong').textContent = cfg.card.title;
document.title = cfg.card.title + ' · Whiteboard preview';
function status() {
  statusEl.textContent = expired ? 'Expired · Request a new preview' : cfg.stale ? 'Stale build · Request a new preview' : connected ? 'Bridge connected' : 'Connecting';
  statusEl.classList.toggle('accent', expired || cfg.stale);
}
function expire() {
  expired = true;
  clearInterval(poll);
  clearTimeout(deadline);
  frame.remove();
  status();
}
async function sync(report) {
  if (expired) return;
  try {
    const res = report
      ? await fetch(location.pathname, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(report)})
      : await fetch('?status');
    if (res.status === 404) return expire();
    if (res.ok) cfg.stale = (await res.json()).stale;
    status();
  } catch { if (!expired) statusEl.textContent = 'Office unreachable'; }
}
function error(text) {
  if (errors.children.length >= ${MAX_ERRORS} || typeof text !== 'string') return;
  const item = document.createElement('li');
  item.textContent = text.slice(0, ${MAX_MESSAGE});
  errors.append(item);
  document.querySelector('summary').textContent = 'Runtime errors (' + errors.children.length + ')';
  sync({error:item.textContent});
}
function post(msg) { frame.contentWindow.postMessage({...msg, channel, nonce}, '*'); }
window.addEventListener('message', event => {
  const d = event.data;
  if (expired || event.source !== frame.contentWindow || !d || d.channel !== channel || d.nonce !== nonce) return;
  if (d.type === 'diagnostic') error(d.text);
  if (d.type === 'ready' && !connected) {
    connected = true;
    post({type:'init', card:cfg.card, state:cfg.state, rendering:false, mode:'use', width:frame.clientWidth});
    post({type:'buttons', to:null, reason:'Pings are disabled in previews.'});
    status();
    sync({connected:true});
  }
  if (d.type === 'colorScheme') {
    frame.style.colorScheme = d.scheme === 'dark' ? 'dark' : 'light';
    frame.style.background = d.scheme === 'dark' ? '#020202' : '#fff';
  }
  if (d.type === 'layout' && Number.isFinite(d.width)) {
    const w = frame.clientWidth, size = document.getElementById('size');
    size.textContent = w + ' px' + (d.width > w ? ' · ' + (d.width - w) + ' px horizontal overflow' : '');
    size.classList.toggle('accent', d.width > w);
    scrollXInFrame = d.scrollX;
    scrollYInFrame = d.scrollY;
  }
  if (d.type === 'wheel' && !d.zoom && Number.isFinite(d.dx) && Number.isFinite(d.dy)) {
    const shift = d.shift && !d.dx;
    const unit = d.deltaMode === 1 ? 16 : d.deltaMode === 2 ? frame.clientHeight : 1;
    frame.parentElement.scrollLeft += (shift ? d.dy : d.dx) * unit;
    if (shift || !d.dy) return;
    scrollYInFrame = Math.max(0, scrollYInFrame + d.dy * unit);
    post({type:'scrollTo', x:scrollXInFrame, y:scrollYInFrame});
  }
});
const buttons = document.querySelectorAll('nav button');
for (const button of buttons) button.onclick = () => {
  for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
  frame.style.width = button.textContent === 'Fit' ? '' : button.textContent + 'px';
};
const poll = setInterval(() => sync(), 10000);
const deadline = setTimeout(expire, Math.max(0, cfg.expiresAt - Date.now()));
setTimeout(() => { if (!connected && !expired) error('Whiteboard bridge did not connect within 10 seconds.'); }, 10000);
status();
frame.src = cfg.src + '#wb=' + nonce;
</script></body></html>`;
}
