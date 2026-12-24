import { store } from '../../state';
import type { Settings } from '../../state';
import type { DesktopNotifier } from '../../notify';
import type { AgentChoice, SubagentSettings } from '../../../shared/protocol';
import type { SettingsCardTitle, SettingsPane } from '../../../shared/settings-nav';
import { h } from '../dom';
import { toggle as kitToggle } from '../kit';
import { modelBadge } from '../models';
export type RowParts = { desc?: Node | null; control?: Node | null; below?: Node[] };
export const setting = (title: string, { desc, control, below = [] }: RowParts) =>
  h('div.group-row', { class: below.length ? 'block' : '' }, h('div.group-label', {}, h('b', {}, title), desc), control ? h('div.setting-control', {}, control) : null, ...below);
export function card(title: SettingsCardTitle, parts: RowParts) {
  const row = setting(title, parts);
  row.dataset.setting = title;
  return row;
}
export const group = (title: string | null, ...rows: Node[]) => h('div.settings-group', {}, title ? h('h4.group-title', {}, title) : null, h('div.group', {}, ...rows));
export const nest = (...rows: Node[]) => h('div.group-nest', {}, ...rows);
export const desc = (text = '') => h('small', {}, text);
export function toggle(label: string, now: () => boolean, pick: (on: boolean) => void) {
  const el = kitToggle({
    label,
    bare: true,
    onChange: (on) => {
      if (on !== now()) pick(on);
    },
  });
  return { el, paint: () => (el.input.checked = now()) };
}
export function radios<T>(label: string, options: readonly (readonly [T, string])[], now: () => T, pick: (value: T) => void) {
  const row = h('div.seg', { role: 'radiogroup', 'aria-label': label });
  const buttons = options.map(([value, text], index) => {
    const button = h('button.btn', { type: 'button', role: 'radio' }, text);
    button.addEventListener('click', () => {
      if (now() === value) return;
      pick(value);
      row.dispatchEvent(new Event('change', { bubbles: true }));
    });
    button.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const next = buttons[(index + step + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
    return button;
  });
  row.append(...buttons);
  const paint = () => {
    const at = now();
    buttons.forEach((button, i) => {
      const active = options[i][0] === at;
      button.classList.toggle('on', active);
      button.setAttribute('aria-checked', String(active));
      button.tabIndex = active ? 0 : -1;
    });
  };
  return { row, paint };
}
export function choiceLabel(c: AgentChoice): string {
  const badge = modelBadge(c.model, c.effort);
  return badge ? `Droid on ${badge}` : 'Droid on its default model';
}
export function subagentSettings(): SubagentSettings {
  const { officeMcp, on, worktree, maxPerLead, wakeLead, visits, denyTask, appCardBuilds, presentCards, agent, models } = store.subagents;
  return {
    officeMcp: officeMcp ?? true,
    on,
    worktree,
    maxPerLead,
    wakeLead,
    visits: visits ?? true,
    denyTask: denyTask ?? true,
    memoryChecks: store.subagents.memoryChecks ?? 'off',
    appCardBuilds: appCardBuilds ?? true,
    presentCards: presentCards ?? true,
    ...(agent ? { agent } : {}),
    ...(models?.length ? { models } : {}),
  };
}
export type OfficeSettings = {
  settings: Settings;
  onChange: (s: Settings) => void;
  onCharacter: () => void;
  previewSound: () => void;
  previewAlerts: () => void;
  notifier: DesktopNotifier;
  renderer?: { hdr: () => boolean; setHdr: (on: boolean) => void; hdrNote: () => string };
};
export type SettingsOptions = { first?: SettingsPane; focusCard?: SettingsCardTitle; hireForSetup: () => void; office?: OfficeSettings };
