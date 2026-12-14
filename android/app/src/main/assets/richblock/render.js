import { BAD_ELEMENTS, doneMessage, failedMessage, fitScale, isUnsafeAttr, KATEX_OPTIONS, naturalWidth } from './logic.js';
const stage = document.getElementById('stage');
const post = (msg) => globalThis.OfficeBridge?.postMessage(JSON.stringify(msg));
const scripts = new Map();
const loadAsset = (tag, props, label) => new Promise((res, rej) => document.head.append(Object.assign(document.createElement(tag), props, { onload: res, onerror: () => rej(new Error(`couldn't load ${label}`)) })));
const load = (src) => scripts.get(src) ?? scripts.set(src, loadAsset('script', { src }, src)).get(src);
let [katexReady, mermaidReady, counter] = [undefined, undefined, 0];
const katex = () => (katexReady ??= Promise.all([load('vendor/katex.min.js'), loadAsset('link', { rel: 'stylesheet', href: 'vendor/katex.min.css' }, 'vendor/katex.min.css')]).then(() => globalThis.katex));
const mermaid = () =>
  (mermaidReady ??= Promise.all([load('vendor/mermaid.min.js'), document.fonts.load('14px Geist').catch(() => undefined)]).then(
    () => (globalThis.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark', fontFamily: 'Geist, sans-serif', htmlLabels: false, flowchart: { htmlLabels: false } }), globalThis.mermaid),
  ));
async function drawMath(tex) {
  const box = Object.assign(document.createElement('div'), { className: 'math' });
  void ((await katex()).render(tex, box, KATEX_OPTIONS), stage.replaceChildren(box), void box.offsetWidth, await document.fonts.ready);
  const st = getComputedStyle(stage);
  const scale = fitScale(stage.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight), box.scrollWidth);
  if (scale < 1) box.style.fontSize = `${scale}em`;
}
async function drawMermaid(source) {
  const id = `rb-mermaid-${++counter}`;
  try {
    return (await (await mermaid()).render(id, source.trim())).svg;
  } finally {
    void (document.getElementById(id)?.remove(), document.getElementById(`d${id}`)?.remove());
  }
}
function sanitized(markup) {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('The diagram did not draw');
  for (const bad of root.querySelectorAll(BAD_ELEMENTS)) bad.remove();
  for (const el of [root, ...root.querySelectorAll('*')]) for (const a of [...el.attributes]) if (isUnsafeAttr(a.name, a.value)) el.removeAttribute(a.name);
  root.removeAttribute('height');
  const n = naturalWidth(root.getAttribute('viewBox'));
  return root.setAttribute('width', n > 0 ? `${Math.ceil(n)}` : '100%'), document.importNode(root, true);
}
const painted = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
globalThis.richDraw = async (id, kind, source, svg, zoom) => {
  void (document.body.classList.toggle('zoom', zoom === true), document.body.classList.toggle('math', kind === 'math'));
  try {
    if (kind === 'math') return await drawMath(String(source ?? '')), await painted(), post(doneMessage(id, stage.getBoundingClientRect().height));
    if (kind !== 'mermaid') throw new Error(`can't draw ${kind}`);
    const drawing = sanitized(typeof svg === 'string' ? svg : await drawMermaid(String(source ?? '')));
    void (stage.replaceChildren(drawing), await painted(), post(doneMessage(id, stage.getBoundingClientRect().height, new XMLSerializer().serializeToString(drawing))));
  } catch (e) {
    void (stage.replaceChildren(), post(failedMessage(id, e)));
  }
};
post({ type: 'ready' });
