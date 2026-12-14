import type { StartupFailure } from './startup-failure.js';
export const MIN_MACOS = 14;
export const MIN_DARWIN = 23;
export type Machine = { platform: NodeJS.Platform; arch: string; release: string };
export function darwinMajor(release: string): number | undefined {
  const major = Number.parseInt(release, 10);
  return Number.isFinite(major) ? major : undefined;
}
export function checkRequirements(machine: Machine): StartupFailure | undefined {
  if (machine.platform !== 'darwin') return { kind: 'platform', title: 'Droid Office is a Mac app', detail: `This build runs on macOS only (it is running on ${machine.platform}).` };
  const darwin = darwinMajor(machine.release);
  if (darwin === undefined || darwin < MIN_DARWIN)
    return {
      kind: 'macos',
      title: `Droid Office needs macOS ${MIN_MACOS} or later`,
      detail: `Update macOS in System Settings → General → Software Update, then open Droid Office again. (Darwin ${machine.release}; macOS ${MIN_MACOS} is Darwin ${MIN_DARWIN}.)`,
    };
  if (machine.arch !== 'arm64')
    return { kind: 'chip', title: 'Droid Office needs an Apple silicon Mac', detail: `Intel Macs are not supported. This Mac runs the app as ${machine.arch}. Droid Office needs an Apple M-series chip (M1 or later).` };
  return undefined;
}
