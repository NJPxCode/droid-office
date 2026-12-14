export const BAD_ELEMENTS = 'script, foreignObject, iframe, object, embed';
const SCRIPT_URL = /^\s*(?:javascript|data|vbscript):/i;
export const KATEX_OPTIONS = Object.freeze({ displayMode: true, throwOnError: true, trust: false, strict: 'ignore', output: 'html', maxSize: 50, maxExpand: 1000 });
export function isUnsafeAttr(name, value) {
  const n = String(name).toLowerCase();
  return n.startsWith('on') || (['href', 'xlink:href', 'src', 'action', 'formaction'].includes(n) && SCRIPT_URL.test(String(value ?? '')));
}
export function naturalWidth(viewBox) {
  const w = Number(
    String(viewBox ?? '')
      .trim()
      .split(/[\s,]+/)[2],
  );
  return Number.isFinite(w) && w > 0 ? w : 0;
}
export const fitScale = (avail, width) => (avail > 0 && width > avail ? Math.max(0.4, avail / width) : 1);
export const doneMessage = (id, height, svg) => ({ type: 'done', id, ok: true, height: Math.ceil(height), svg });
export const failedMessage = (id, err) => ({ type: 'done', id, ok: false, error: (err instanceof Error ? err.message : String(err ?? '')).split('\n')[0] || 'unknown error' });
