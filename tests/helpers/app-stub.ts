import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE_LOCK } from '../../src/server/whiteboard-app-template.js';
import type { ToolchainResult } from '../../src/server/whiteboard-apps.js';

/** A stub npm for app-card job rules: `ci` runs the folder's install.sh, `run build -- …` its build.sh. */
const STUB_NPM = `#!/bin/sh
echo "$@" >> "$PWD/.npm-args"
case "$1" in
  ci) exec sh ./install.sh ;;
  run) shift 3; exec sh ./build.sh "$@" ;;
esac
exit 9
`;

/** A tiny app template under `root` whose build copies index.html, and a toolchain that runs it with the stub npm. */
export function stubTemplate(root: string) {
  const dir = path.join(root, 'stub-template');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'stub', private: true, scripts: { build: 'vite build' } }));
  writeFileSync(path.join(dir, TEMPLATE_LOCK), JSON.stringify({ name: 'stub', lockfileVersion: 3, packages: { '': {} } }));
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>App</title><p>v1</p>');
  writeFileSync(path.join(dir, 'install.sh'), 'mkdir -p node_modules\necho installed\n');
  writeFileSync(path.join(dir, 'build.sh'), 'mkdir -p "$2"\ncp index.html "$2/index.html"\n/usr/bin/env > .seen-env\necho built\n');
  const npm = path.join(root, 'npm');
  writeFileSync(npm, STUB_NPM);
  chmodSync(npm, 0o755);
  const toolchain = async (): Promise<ToolchainResult> => ({
    ok: true,
    tools: { node: process.execPath, npm, nodeVersion: process.versions.node, env: { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`, OFFICE_SECRET_SETTING: 'kept' } },
  });
  return { dir, toolchain };
}
