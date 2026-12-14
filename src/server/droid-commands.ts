import { homedir } from 'node:os';
import type { DroidSlashCommand } from '../shared/slash-commands.js';
import { askDroid, DROID_LIST } from './droid-rpc.js';
export const DROID_COMMANDS_TTL_MS = 60_000;
const NAME = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const MAX_COMMANDS = 500;
export type DroidCommandLister = (command: string, cwd: string) => Promise<DroidSlashCommand[]>;
const line = (v: unknown, max: number) => (typeof v === 'string' ? v.split('\n')[0].trim().slice(0, max) : '');
export function parseDroidCommands(commands: unknown, skills: unknown): DroidSlashCommand[] {
  const out: DroidSlashCommand[] = [];
  const seen = new Set<string>();
  const add = (e: unknown, source: DroidSlashCommand['source']) => {
    if (!e || typeof e !== 'object') return;
    const r = e as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!NAME.test(name) || seen.has(name.toLowerCase()) || out.length >= MAX_COMMANDS) return;
    if (source === 'skill' && (r.enabled === false || r.userInvocable === false)) return;
    seen.add(name.toLowerCase());
    const hint = line(r.argumentHint, 80);
    out.push({ name, description: line(r.description, 300), source, ...(hint ? { argumentHint: hint } : {}) });
  };
  const list = (v: unknown, key: string) => {
    const arr = v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
    return Array.isArray(arr) ? arr : [];
  };
  for (const c of list(commands, 'commands')) add(c, 'command');
  for (const s of list(skills, 'skills')) add(s, 'skill');
  return out;
}
export const listDroidCommands: DroidCommandLister = async (command, cwd) => {
  const [commands, skills] = await askDroid(command, cwd, [DROID_LIST.commands, DROID_LIST.skills]);
  if (commands === undefined && skills === undefined) throw new Error('droid refused to list its commands');
  return parseDroidCommands(commands, skills);
};
export type DroidCommandCatalogueOptions = { command?: string | (() => string); lister?: DroidCommandLister; now?: () => number };
export type DroidCommandCatalogue = { get(cwd?: string): Promise<DroidSlashCommand[]>; forget(): void };
export function createDroidCommandCatalogue(options: DroidCommandCatalogueOptions = {}): DroidCommandCatalogue {
  const { command = 'droid', lister = listDroidCommands, now = Date.now } = options;
  const cached = new Map<string, { commands: DroidSlashCommand[]; expiresAt: number }>();
  const pending = new Map<string, Promise<DroidSlashCommand[]>>();
  let generation = 0;
  return {
    get(cwd = homedir()) {
      const hit = cached.get(cwd);
      if (hit && now() < hit.expiresAt) return Promise.resolve(hit.commands);
      const running = pending.get(cwd);
      if (running) return running;
      const started = generation;
      const load = lister(typeof command === 'function' ? command() : command, cwd)
        .then((commands) => {
          if (started === generation) {
            for (const [key, entry] of cached) if (now() >= entry.expiresAt) cached.delete(key);
            cached.set(cwd, { commands, expiresAt: now() + DROID_COMMANDS_TTL_MS });
          }
          return commands;
        })
        .catch(() => [] as DroidSlashCommand[])
        .finally(() => {
          if (pending.get(cwd) === load) pending.delete(cwd);
        });
      return pending.set(cwd, load), load;
    },
    forget() {
      void (cached.clear(), pending.clear(), generation++);
    },
  };
}
