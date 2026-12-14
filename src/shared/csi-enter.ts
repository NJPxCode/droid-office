import type { WorkerInfo } from './protocol.js';
export const CTRL_ENTER = '\x1b[13;5u';
export const SHIFT_ENTER = '\x1b[13;2u';
export const wantsCsiEnter = (kind: WorkerInfo['kind'] | undefined): boolean => kind === 'agent';
export type KeyMods = { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean };
export const modifiedEnter = (csiEnter: boolean, mods: KeyMods): string | undefined => (!csiEnter || mods.alt || mods.meta ? undefined : mods.ctrl && !mods.shift ? CTRL_ENTER : mods.shift && !mods.ctrl ? SHIFT_ENTER : undefined);
export type KeyEventLike = { type: string; key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; isComposing?: boolean };
export type KeyAction = { do: 'send'; data: string } | { do: 'swallow' } | { do: 'default' };
export function enterKeyAction(csiEnter: boolean, e: KeyEventLike): KeyAction {
  if (e.key !== 'Enter' || e.isComposing) return { do: 'default' };
  const data = modifiedEnter(csiEnter, { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey });
  return data === undefined ? { do: 'default' } : e.type === 'keydown' ? { do: 'send', data } : { do: 'swallow' };
}
