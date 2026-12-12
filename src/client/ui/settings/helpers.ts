import { store } from '../../state';
import type { Settings } from '../../state';
import type { DesktopNotifier } from '../../notify';
import type { AgentChoice, SubagentSettings } from '../../../shared/protocol';
import type { SettingsCardTitle, SettingsPane } from '../../../shared/settings-nav';
import { h } from '../dom';
import { toggle as kitToggle } from '../kit';
import { modelBadge } from '../models';

/** What a settings row holds besides its title: a description under it, a control on its right, and anything wide (a form, a picker) full width under the label. */
export interface RowParts {
  desc?: Node | null;
  control?: Node | null;
  below?: Node[];
}

/** One setting as a row: its name and a description on the left, whatever sets it on the right. */
export const setting = (title: string, { desc, control, below = [] }: RowParts) =>
  h('div.group-row', { class: below.length ? 'block' : '' }, h('div.group-label', {}, h('b', {}, title), desc), control ? h('div.setting-control', {}, control) : null, ...below);

/** A card from SETTINGS_CARDS, so a setting can't show up without a category (and search can find it). */
export const card = (title: SettingsCardTitle, parts: RowParts) => setting(title, parts);

/** Rows under an eyebrow, in one bordered block. */
export const group = (title: string | null, ...rows: Node[]) => h('div.settings-group', {}, title ? h('h4.group-title', {}, title) : null, h('div.group', {}, ...rows));

/** Rows that only mean something with the row above them: indented under it, and hidden with it. */
export const nest = (...rows: Node[]) => h('div.group-nest', {}, ...rows);

/** A setting's description, its text set by whoever paints it. */
export const desc = (text = '') => h('small', {}, text);

/** An on/off switch for one setting; `paint` sets it from `now`. */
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

/** A row of radio buttons for one setting; `paint` redraws it from `now`. */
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

/** A worker choice in words: "Droid on Opus 5.5 · High", or Droid's own default. */
export function choiceLabel(c: AgentChoice): string {
  const badge = modelBadge(c.model, c.effort);
  return badge ? `Droid on ${badge}` : 'Droid on its default model';
}

/** The Subagents settings as the office keeps them, without who set them. */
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

/** What only the 3D office's Settings has: you, your sound, how it draws, Jira, the sky and source hot reload. */
export interface OfficeSettings {
  /** This browser's own settings; `onChange` saves and applies them. */
  settings: Settings;
  onChange: (s: Settings) => void;
  onCharacter: () => void;
  previewSound: () => void;
  /** Plays the three worker tones, so the mute can be checked by ear. */
  previewAlerts: () => void;
  notifier: DesktopNotifier;
  /** The sky over the office (see describeSky), once the server has said. */
  outside?: { now: string; live: boolean };
  renderer?: { remastered: () => boolean; set: (remastered: boolean) => void; hdr: () => boolean; setHdr: (on: boolean) => void; hdrNote: () => string };
}

export type SettingsOptions = {
  /** Opens on this category instead of the last one, when the surface has it. */
  first?: SettingsPane;
  /** Opens the hire window with a task to write the repository's worktree setup. */
  hireForSetup?: () => void;
} & ({ surface: 'office'; office: OfficeSettings } | { surface: 'companion' | 'mac-companion'; office?: undefined });
