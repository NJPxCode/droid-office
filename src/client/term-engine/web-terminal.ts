import type { KittyTerminalOptions } from '../term-kitty-overlay';
import type { TerminalPaths } from '../ui/terminal-path-links';
import type { ClientTerminalOptions, TerminalFind, WtermSearchOptions } from './types';
import { WTermAdapter } from './wterm';
export type WebTerminalFeatures = { keyException(event: KeyboardEvent, agent: boolean): boolean; handleKey(event: KeyboardEvent): boolean; find(hit: TerminalFind): string | undefined; toggleSearch(): void };
export function createWebTerminal(options: ClientTerminalOptions, images?: KittyTerminalOptions, paths?: TerminalPaths, search?: WtermSearchOptions) {
  let pendingSearch = false;
  const features: WebTerminalFeatures = { keyException: () => false, handleKey: () => false, find: () => undefined, toggleSearch: () => void (pendingSearch = !pendingSearch) };
  const term = new WTermAdapter(options, async () => [
    ...(await import('./wterm-runtime')).webFeatures(features, images, paths, search),
    () => {
      if (pendingSearch) void ((pendingSearch = false), features.toggleSearch());
    },
  ]);
  return { term, features };
}
