import path from 'node:path';
import { syncDroidProfile } from '../workers.js';
import { Sky } from '../sky.js';
import { LeaveOnMerge } from '../leave-on-merge.js';
import { FreshMain, SavedSwitch } from '../saved-switch.js';
import { Subagents, removeBundledSkills } from '../subagents.js';
import { BundledSkills } from '../bundled-skills.js';
import { syncOfficeMcpConnection } from '../office-mcp/index.js';
import { OfficePrompts } from '../prompts.js';

import type { Config } from '../config.js';
import type { Floor } from '../floor.js';
import type { ClientTransport } from './runtime-types.js';
import type { DroidCommandCatalogue } from '../droid-commands.js';

interface OfficePreferencesDependencies {
  transport: Pick<ClientTransport, 'broadcast'>;
  cfg: Config;
  droidCommands: DroidCommandCatalogue;
  floors: Map<string, Floor>;
  hookUrl: string;
  missionChanged: () => void;
  onPresentCardsOff?: () => void;
}

export function createOfficePreferences({ transport: { broadcast }, cfg, droidCommands, floors, hookUrl, missionChanged, onPresentCardsOff }: OfficePreferencesDependencies) {
  // Day, night and the weather outside the windows, the same for everyone.
  const sky = new Sky({ city: cfg.city, weather: cfg.weather }, (state) => broadcast({ t: 'sky', state }));
  sky.start();
  // Whether a worker whose pull request merged goes home by itself, on every floor (⚙️ Settings).
  const leaveOnMerge = new LeaveOnMerge(cfg.dataDir, (state) => broadcast({ t: 'leaveOnMerge', state }));
  // Whether a fresh worker starts from the latest of the default branch, on every floor (⚙️ Settings).
  const freshMain = new FreshMain(cfg.dataDir, (state) => broadcast({ t: 'freshMain', state }));
  const shellIntegration = new SavedSwitch(cfg.dataDir, 'shell-integration.json', true, (state) => broadcast({ t: 'shellIntegration', state }));
  // The prompts the office writes for workers by itself, and the worker a new one starts on when nobody picks (Settings).
  const prompts = new OfficePrompts(cfg.dataDir, (state) => {
    broadcast({ t: 'prompts', state });
    missionChanged();
  });
  // Office tools and how workers hire subagents, on every floor (Settings).
  for (const problem of removeBundledSkills(cfg.skillsDir)) console.warn(problem);
  const bundledSkills = new BundledSkills(cfg.dataDir, cfg.skillsDir, (state) => {
    droidCommands.forget();
    broadcast({ t: 'bundledSkills', state });
  });
  for (const problem of bundledSkills.sync()) console.warn(problem);
  const droidSettingsFile = cfg.skillsDir ? path.join(path.dirname(cfg.skillsDir), 'settings.json') : undefined;
  const syncDroidSettings = () => {
    const problem = syncDroidProfile(droidSettingsFile, { extraPaths: [cfg.dir, cfg.projectsDir, ...[...floors.values()].map((f) => f.dir)] });
    if (problem) console.warn(problem);
  };
  syncDroidSettings();
  let mcpProfile = Promise.resolve();
  const syncOfficeMcp = (on: boolean) => {
    mcpProfile = mcpProfile.then(async () => {
      const problem = await syncOfficeMcpConnection(cfg.skillsDir ? path.join(path.dirname(cfg.skillsDir), 'mcp.json') : undefined, hookUrl, on);
      if (problem) console.warn(problem);
    });
  };
  let wasPresentCardsOn = true;
  const subagents = new Subagents(cfg.dataDir, (state) => {
    if (wasPresentCardsOn && !state.presentCards) onPresentCardsOff?.();
    wasPresentCardsOn = state.presentCards;
    syncOfficeMcp(state.officeMcp);
    broadcast({ t: 'subagents', state });
    missionChanged();
    for (const floor of floors.values()) floor.whiteboard.apps.settingsChanged();
  });
  wasPresentCardsOn = subagents.settings.presentCards;
  syncOfficeMcp(subagents.settings.officeMcp);
  // Another office that held the shared profile entry may stop: take it over then, and re-verify Droid's trust/autonomy defaults.
  setInterval(() => {
    syncDroidSettings();
    syncOfficeMcp(subagents.settings.officeMcp);
  }, 30_000).unref();

  return { sky, leaveOnMerge, freshMain, shellIntegration, prompts, bundledSkills, subagents, syncDroidSettings, droidSettingsFile };
}
