import type { WTermAdapter } from './wterm';
const open = new Set<WTermAdapter>();
export const registerTerminalReader = (adapter: WTermAdapter, signal: AbortSignal) => void void (open.add(adapter), signal.addEventListener('abort', () => open.delete(adapter), { once: true }));
async function captureVisible() {
  const results = await Promise.allSettled(
    [...open].map(async (adapter) => {
      const t = adapter.native;
      if (!t?.element.isConnected || t.element.closest('[inert]') || !t.element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
      const signal = adapter.paintSignal;
      if (!signal) return;
      const workerId = t.element.closest<HTMLElement>('[data-worker-id]')?.dataset.workerId;
      return { ...(workerId && { workerId }), text: await t.readText({ signal }) };
    }),
  );
  return results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
}
let ready = Promise.resolve();
export function readTerminal() {
  const result = ready.then(captureVisible);
  return (
    (ready = result.then(
      () => {},
      () => {},
    )),
    result
  );
}
