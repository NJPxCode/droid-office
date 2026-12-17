import { LAYOUT_ORDER, type LayoutMode } from './dashboard-workspace';
export type WorkspaceCommand =
  | { action: 'layout'; mode: LayoutMode }
  | { action: 'auto' | 'maximize' | 'hire' | 'board' | 'sidebar' | 'settings' | 'orchestrator' | 'call' | 'floors' }
  | { action: 'pane' | 'worker' | 'floor'; direction: -1 | 1 }
  | { action: 'floorIndex'; index: number };
type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'defaultPrevented' | 'repeat' | 'preventDefault' | 'stopImmediatePropagation'> & { code?: string };
export const autoLayoutKey = (nativeCompanion: boolean) => (nativeCompanion ? '⌘ 9 / ⌘ `' : '⌘ 9');
export const workspaceKeyHints = (nativeCompanion: boolean): [string, string][] => [
  ['⌘ K', 'floors'],
  ['⇧ ⌘ 1–0', 'jump to floor'],
  ['⌘ 1–8', 'layout'],
  [autoLayoutKey(nativeCompanion), 'auto layout'],
  ['⌘ ↵', 'maximize / restore'],
  ['⌘ ← →', 'panes'],
  ['⌘ ↑ ↓', 'workers'],
  ['⌘ N', 'hire'],
  ['⌘ B', 'board'],
  ['⌘ \\', 'sidebar'],
  ['⌘ ,', 'settings'],
  ['⌘ O', 'Orchestrator'],
  ['⇧ ⌘ O', 'call the Orchestrator'],
  ...(nativeCompanion
    ? ([
        ['⌘ − +', 'step floor'],
        ['⌘ W', 'close pane'],
        ['⇧ ⌘ W', 'send home'],
      ] as [string, string][])
    : []),
];
function shiftedFloorIndex(e: ShortcutEvent): number | undefined {
  if (e.code) {
    const match = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
    if (!match) return undefined;
    const digit = Number(match[1]);
    return digit === 0 ? 9 : digit - 1;
  }
  if (/^[1-9]$/.test(e.key)) return Number(e.key) - 1;
  if (e.key === '0') return 9;
  const shifted = '!@#$%^&*()'.indexOf(e.key);
  return shifted >= 0 ? shifted : undefined;
}
export function workspaceCommand(e: ShortcutEvent, nativeCompanion = false): WorkspaceCommand | undefined {
  if (e.defaultPrevented || !e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (nativeCompanion) {
    if (e.key === '+' || (e.key === '=' && !e.shiftKey)) return { action: 'floor', direction: 1 };
    if (e.key === '-' && !e.shiftKey) return { action: 'floor', direction: -1 };
  }
  if (e.shiftKey) {
    if (e.code === 'KeyO' || e.key.toLowerCase() === 'o') return { action: 'call' };
    const index = shiftedFloorIndex(e);
    return index === undefined ? undefined : { action: 'floorIndex', index };
  }
  const mode = LAYOUT_ORDER[Number(e.key) - 1];
  if (/^[1-8]$/.test(e.key) && mode) return { action: 'layout', mode };
  if (e.key === '9') return { action: 'auto' };
  switch (e.key.toLowerCase()) {
    case 'k':
      return { action: 'floors' };
    case 'enter':
      return { action: 'maximize' };
    case 'arrowleft':
    case 'arrowright':
      return { action: 'pane', direction: e.key === 'ArrowLeft' ? -1 : 1 };
    case 'arrowup':
    case 'arrowdown':
      return { action: 'worker', direction: e.key === 'ArrowUp' ? -1 : 1 };
    case 'n':
      return { action: 'hire' };
    case 'b':
      return { action: 'board' };
    case '\\':
      return { action: 'sidebar' };
    case ',':
      return { action: 'settings' };
    case 'o':
      return { action: 'orchestrator' };
  }
}
export function workspaceShortcut(e: ShortcutEvent, run: (command: WorkspaceCommand) => void, nativeCompanion = false, scope: 'workspace' | 'directory' = 'workspace'): boolean {
  const command = workspaceCommand(e, nativeCompanion);
  if (!command) return false;
  if (scope === 'directory' && ['layout', 'auto', 'maximize', 'pane', 'worker', 'sidebar'].includes(command.action)) return false;
  void (e.preventDefault(), e.stopImmediatePropagation());
  if (!e.repeat) run(command);
  return true;
}
export function sideStep<T extends { id: string; button?: unknown }>(rows: readonly T[], from: unknown, focused: string, direction: -1 | 1): T | undefined {
  if (!rows.length) return undefined;
  let at = from ? rows.findIndex((r) => r.button === from) : -1;
  if (at < 0) at = rows.findIndex((r) => r.id === focused);
  return at < 0 ? rows[direction > 0 ? 0 : rows.length - 1] : rows[(at + direction + rows.length) % rows.length];
}
export function adjacentFloor(floors: readonly { id: string }[], current: string | null, direction: -1 | 1): string | undefined {
  const at = floors.findIndex((floor) => floor.id === current);
  if (floors.length < 2 || at < 0) return;
  return floors[(at + direction + floors.length) % floors.length]?.id;
}
