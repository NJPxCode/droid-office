import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type CompanionBounds, parseCompanionBounds } from './companion-bounds.js';
export type WindowMode = 'office' | 'companion';
export type DesktopSettings = { mode?: WindowMode; companionBounds?: CompanionBounds; officeDir?: string; port?: number; menuBarExplained?: boolean; notify?: boolean };
export const DEFAULT_PORT = 4600;
export function loadSettings(file: string): DesktopSettings {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const out: DesktopSettings = {};
    if (typeof raw.officeDir === 'string' && raw.officeDir) out.officeDir = raw.officeDir;
    if (Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) <= 65535) out.port = raw.port as number;
    if (raw.menuBarExplained === true) out.menuBarExplained = true;
    if (typeof raw.notify === 'boolean') out.notify = raw.notify;
    if (raw.mode === 'office' || raw.mode === 'companion') out.mode = raw.mode;
    const bounds = parseCompanionBounds(raw.companionBounds);
    if (bounds) out.companionBounds = bounds;
    return out;
  } catch {
    return {};
  }
}
export const saveSettings = (file: string, settings: DesktopSettings) => void void (mkdirSync(path.dirname(file), { recursive: true }), writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`));
export const defaultOfficeDir = (home = os.homedir()) => path.join(home, 'droid-office');
export const isolatedPortOk = (port: number, state: 'office' | 'free' | 'other') => state === 'office' && port !== DEFAULT_PORT;
export function startedInProject(dir: string): boolean {
  const data = path.join(dir, '.droid-office');
  if (existsSync(path.join(data, 'local-floor.json'))) return true;
  try {
    const floors = JSON.parse(readFileSync(path.join(data, 'floors.json'), 'utf8')) as unknown;
    const abs = path.resolve(dir);
    return Array.isArray(floors) && floors.some((f) => typeof f?.dir === 'string' && path.resolve(f.dir) === abs);
  } catch {
    return false;
  }
}
export function officeArgs(dir: string, port: number, home = os.homedir()): string[] {
  const asProject = path.resolve(dir) !== defaultOfficeDir(home) && startedInProject(dir);
  return [...(asProject ? [dir] : ['--home', dir]), '--port', String(port)];
}
