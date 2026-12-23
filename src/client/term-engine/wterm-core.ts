import { WTerm } from '@wterm/dom';
import { OfficeGhosttyCore } from '../../shared/office-ghostty/index';
import type { WTermAdapter, WTermFeature } from './wterm';
import { wtermAppearance } from './wterm-appearance';
import { compileWasm } from './wasm';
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
