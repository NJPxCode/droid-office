import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const addon = path.join(root, 'native', 'presenter');
const output = path.join(addon, 'build', 'Release', 'presenter.node');
if (process.platform !== 'darwin') void (console.log(`native: skipped the Metal presenter (macOS only; this is ${process.platform})`), process.exit(0));
const gyp = path.join(root, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js');
if (!existsSync(gyp)) void (console.error('native: node-gyp is missing; run npm ci'), process.exit(1));
const run = spawnSync(process.execPath, [gyp, 'rebuild', '--arch=arm64', '--directory', addon], { cwd: root, stdio: 'inherit' });
if (run.status !== 0 || !existsSync(output)) void (console.error(`native: building the Metal presenter failed${run.status === null ? ` (${run.signal})` : ''}`), process.exit(run.status || 1));
console.log(`native: built ${path.relative(root, output)}`);

const quick = path.join(root, 'native', 'quick-send');
const bundle = 'build/Droid Quick Send.app';
const contents = `${bundle}/Contents`;
const iconset = 'build/QuickSend.iconset';
for (const dir of [`${contents}/MacOS`, `${contents}/Resources`, iconset]) mkdirSync(path.join(quick, dir), { recursive: true });
copyFileSync(path.join(quick, 'Info.plist'), path.join(quick, contents, 'Info.plist'));
copyFileSync(path.join(root, 'skills', 'whiteboard-guide', 'assets', 'rotor-white.svg'), path.join(quick, contents, 'Resources', 'Rotor.svg'));
const build = (tool, args) => execFileSync(tool, args, { cwd: quick, stdio: 'inherit' });
build('swiftc', ['-O', '-target', 'arm64-apple-macos14', 'main.swift', 'Office.swift', 'QuickCall.swift', '-o', `${contents}/MacOS/Droid Quick Send`]);
build('swift', ['icon.swift', `${contents}/Resources`, iconset]);
build('iconutil', ['-c', 'icns', iconset, '-o', `${contents}/Resources/QuickSend.icns`]);
// The checkout launches this bundle directly. The release packager signs it again with Developer ID.
build('codesign', ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', 'entitlements.plist', bundle]);
