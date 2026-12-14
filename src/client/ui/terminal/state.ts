import type { TerminalFind } from '../../term-engine/types';
import type { ServerMsg } from '../../../shared/protocol';
import { hintToast, type Modal } from '../dom';
export type CurrentTerminal = { workerId: string; modal: Modal; find(f: TerminalFind): void; streams(): boolean };
export type InlineTerminal = { mount: HTMLElement; onLeave?: () => void; focus?: boolean; hideTeam?: boolean; readOnly?: boolean; externalFind?: boolean; onFindChange?: (open: boolean) => void };
export type InlineTerminalHandle = { workerId: string; close(): void; focus(): void; toggleFind(): void; attach(): void };
let current: CurrentTerminal | null = null;
export const threadDrafts = new Map<string, string>();
export const THREAD_VIEW_KEY = 'droid-office.desk-thread-view.v2:';
let openTeammateFn: (workerId: string) => void = () => {};
export const onOpenTeammate = (fn: (workerId: string) => void) => void (openTeammateFn = fn);
export const openTeammate = (workerId: string) => void openTeammateFn(workerId);
let escHinted = false;
export const terminalEscCloses =
  (host: HTMLElement): ((e: KeyboardEvent) => boolean) =>
  (e) => {
    if (e.shiftKey || !host.contains(document.activeElement)) return true;
    if (!escHinted) void ((escHinted = true), hintToast('Esc went to the terminal. Shift+Esc or Ctrl+] leaves it'));
    return false;
  };
const listeners = new Set<(msg: ServerMsg) => void>();
export const addTerminalListener = (fn: (msg: ServerMsg) => void): (() => void) => (listeners.add(fn), () => listeners.delete(fn));
export const routeTerminalMessage = (msg: ServerMsg) => void listeners.forEach((fn) => fn(msg));
export const getCurrentTerminal = (): CurrentTerminal | null => current;
export const setCurrentTerminal = (next: CurrentTerminal) => void (current = next);
export function clearCurrentTerminal(modal: Modal) {
  if (current?.modal === modal) current = null;
}
export const openTerminalFor = (): string | null => current?.workerId ?? null;
export const openTerminalStreams = (): boolean => current?.streams() ?? false;
export function terminalOnTop(): boolean {
  const backdrop = current?.modal.backdrop;
  return !!backdrop && backdrop.parentElement?.lastElementChild === backdrop;
}
export const closeTerminal = () => void current?.modal.close();
