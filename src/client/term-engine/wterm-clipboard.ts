import type { WTerm } from '@wterm/dom';
import type { WTermAdapter } from './wterm';
export function attachWtermClipboard(adapter: WTermAdapter, native: WTerm, signal: AbortSignal, writable: () => boolean, writeText: (text: string) => void | Promise<void> = (text) => navigator.clipboard.writeText(text)) {
  const before = adapter.onBeforeWrite((chunk) => {
    if (!writable()) adapter.parser.suppressOscInWrite(52, chunk.length);
  });
  native.onClipboardWrite = async (text) => {
    if (!signal.aborted && writable())
      try {
        await writeText(text);
      } catch {}
  };
  signal.addEventListener('abort', () => void (before.dispose(), (native.onClipboardWrite = null)), { once: true });
}
