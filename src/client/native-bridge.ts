type NativePresenterBridge = { stats(reset: boolean, plannedMs: number, samples: boolean): Promise<unknown>; setHdr(on: boolean): void };
function bridge(): NativePresenterBridge | null {
  if (typeof window === 'undefined') return null;
  const native = (window as unknown as { droidOfficeNative?: { presenter?: NativePresenterBridge } }).droidOfficeNative;
  return native?.presenter ?? null;
}
export const hasNativePresenter = () => !!bridge();
let reportedHdr: boolean | null = null;
export function reportHdr(on: boolean) {
  if (on === reportedHdr) return;
  void ((reportedHdr = on), bridge()?.setHdr(on));
}
export async function presenterStats(reset: boolean, plannedMs: number, samples: boolean): Promise<unknown | null> {
  const native = bridge();
  return native ? await native.stats(reset, plannedMs, samples) : null;
}
