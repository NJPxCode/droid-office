import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const integrationDirs = ['../../bin/', '../../../bin/'].map((base) => fileURLToPath(new URL(`${base}shell-integration/`, import.meta.url)));
function completeBundle(dir: string) {
  try {
    return ['launch-zsh', 'zsh/.zshenv', 'zsh/_office_prompt'].every((name) => {
      const file = path.join(dir, name);
      return accessSync(file, constants.R_OK), statSync(file).isFile();
    });
  } catch {
    return false;
  }
}
export function interactiveShell(file: string, args: string[], enabled: boolean, dirs = integrationDirs) {
  if (enabled && process.platform !== 'win32' && path.basename(file) === 'zsh') {
    const dir = dirs.find(completeBundle);
    if (dir) return { file: '/bin/sh', args: [path.join(dir, 'launch-zsh'), file, ...args] };
  }
  return { file, args };
}
