import { WTerm } from '@wterm/dom';
import { OfficeGhosttyCore } from '../../shared/office-ghostty/index';
import type { WTermAdapter, WTermFeature } from './wterm';
import { wtermAppearance } from './wterm-appearance';
declare const __OFFICE_GHOSTTY_WASM_URL__: string;
const wasmPath = typeof __OFFICE_GHOSTTY_WASM_URL__ === 'string' ? __OFFICE_GHOSTTY_WASM_URL__ : '/terminal/ghostty-vt.wasm';
let wasmModule: Promise<WebAssembly.Module> | undefined;
const compileWasm = () =>
  (wasmModule ??= fetch(wasmPath)
    .then((res) => {
      if (!res.ok) throw new Error(`Ghostty WASM request failed (${res.status})`);
      return typeof WebAssembly.compileStreaming === 'function' && res.headers.get('content-type')?.startsWith('application/wasm') ? WebAssembly.compileStreaming(res) : res.arrayBuffer().then((bytes) => WebAssembly.compile(bytes));
    })
    .catch((err: unknown) => {
      wasmModule = undefined;
      throw err;
    }));
export const warmWterm = async () => void (await compileWasm());
export async function loadWterm(adapter: WTermAdapter, element: HTMLElement, onData: (data: string) => void, features: readonly WTermFeature[], onPaint: (discarded: number) => void) {
  const core = new OfficeGhosttyCore(await compileWasm(), { scrollbackLines: adapter.options.scrollback });
  try {
    const mirror = wtermAppearance(core);
    void ((mirror.clearDirty = () => void (onPaint(core.getScrollbackDiscardedCount()), core.clearDirty())),
    (mirror.getResponse = () => {
      while (core.getResponse() !== null) {}
      return null;
    }));
    const native = new WTerm(element, {
      core: mirror,
      cols: 80,
      rows: 24,
      autoResize: false,
      cursorBlink: adapter.options.cursorBlink,
      renderer: adapter.options.renderer,
      onData,
      onBinary: (bytes) => {
        if (bytes.every((b) => b < 0x80)) onData(String.fromCharCode(...bytes));
      },
    });
    return {
      native,
      core,
      attachFeatures: () => {
        for (const attach of features) attach(adapter);
      },
    };
  } catch (error) {
    core.dispose();
    throw error;
  }
}
