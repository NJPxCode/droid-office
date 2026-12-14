import { existsSync } from 'node:fs';
import path from 'node:path';
export function officeRuntime(execPath: string, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string {
  if (platform !== 'darwin') return execPath;
  const macOS = path.dirname(execPath);
  if (path.basename(macOS) !== 'MacOS') return execPath;
  const name = path.basename(execPath);
  const helper = path.join(macOS, '..', 'Frameworks', `${name} Helper.app`, 'Contents', 'MacOS', `${name} Helper`);
  return exists(helper) ? path.normalize(helper) : execPath;
}
