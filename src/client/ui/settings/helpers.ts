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
export const card = (title: SettingsCardTitle, parts: RowParts) => setting(title, parts);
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
  const paint = () => {
    const at = now();
    row.replaceChildren(
      ...options.map(([value, text]) =>
        h(
          'button.btn',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': String(at === value),
            class: at === value ? 'on' : '',
            onclick: () => {
              if (now() !== value) pick(value);
            },
          },
          text,
        ),
      ),
    );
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
  outside?: { now: string; live: boolean };
  renderer?: { remastered: () => boolean; set: (remastered: boolean) => void; hdr: () => boolean; setHdr: (on: boolean) => void; hdrNote: () => string };
};
export type SettingsOptions = { first?: SettingsPane; hireForSetup?: () => void } & ({ surface: 'office'; office: OfficeSettings } | { surface: 'companion' | 'mac-companion'; office?: undefined });
