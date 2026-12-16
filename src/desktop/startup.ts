import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { app, dialog } from 'electron';
import { reportDesktopError } from './office.js';
import { checkRequirements, type Machine } from './requirements.js';
import { formatStartupFailure, nativeModuleFailure, type StartupFailure } from './startup-failure.js';
const require = createRequire(import.meta.url);
export const PRESENTER_MODULE = path.join('native', 'presenter', 'build', 'Release', 'presenter.node');
export const requirePresenter = (appPath: string) => require(path.join(appPath, PRESENTER_MODULE)) as Record<string, unknown>;
export const isStartupCheck = (argv: readonly string[] = process.argv) => argv.includes('--startup-check');
const readMachine = (): Machine => ({ platform: process.platform, arch: process.arch, release: os.release() });
const chipBrand = () => {
  try {
    return execFileSync('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return undefined;
  }
};
export class StartupAborted extends Error {
  constructor(readonly failure: StartupFailure) {
    super(`startup failed: ${failure.kind}`);
  }
}
export function logStartupFailure(failure: StartupFailure): void {
  try {
    const logs = app.getPath('logs');
    void (mkdirSync(logs, { recursive: true }), appendFileSync(path.join(logs, 'startup.log'), `${new Date().toISOString()} [${failure.kind}] ${formatStartupFailure(failure)}\n\n`));
  } catch {}
}
export function failStartup(failure: StartupFailure): never {
  const text = formatStartupFailure(failure);
  reportDesktopError('mac', failure.kind, text, failure.cause);
  logStartupFailure(failure);
  if (isStartupCheck()) process.stderr.write(`startup failure [${failure.kind}]: ${text}\n`);
  else dialog.showMessageBoxSync({ type: 'error', message: failure.title, detail: failure.detail, buttons: ['Quit'], defaultId: 0 });
  app.exit(1);
  throw new StartupAborted(failure);
}
export function enforceRequirements(machine: Machine = readMachine()): void {
  const failure = checkRequirements(machine);
  if (failure) failStartup(failure);
}
export function loadNative<T>(load: () => T): T {
  try {
    return load();
  } catch (err) {
    return failStartup(nativeModuleFailure(err));
  }
}
export function runStartupCheck(): void {
  const machine = readMachine();
  const presenter = loadNative(() => {
    const exports = requirePresenter(app.getAppPath());
    if (typeof exports.probe !== 'function') throw new Error('the presenter module has no probe()');
    return { exports: Object.keys(exports).sort(), probe: (exports.probe as () => unknown)() };
  });
  void (process.stdout.write(`startup-check ok: ${JSON.stringify({ chip: chipBrand() ?? null, arch: machine.arch, darwin: machine.release, electron: process.versions.electron, presenter })}\n`), app.exit(0));
}
