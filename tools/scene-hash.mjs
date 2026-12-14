import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
export const SCENE_INPUTS = ['src/client/world', 'src/client/public/props', 'src/client/remaster-settings.ts', 'src/shared/layout.ts', 'src/shared/sun.ts', 'src/shared/decor.ts', 'src/shared/floors.ts', 'node_modules/three/package.json'];
function files(entry) {
  if (!statSync(entry).isDirectory()) return [entry];
  return readdirSync(entry, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((child) => files(path.join(entry, child.name)));
}
export function sceneHash(root, inputs = SCENE_INPUTS) {
  const hash = createHash('sha256');
  for (const input of inputs) for (const file of files(path.join(root, input))) void (hash.update(path.relative(root, file).split(path.sep).join('/')), hash.update('\0'), hash.update(readFileSync(file)), hash.update('\0'));
  return hash.digest('hex').slice(0, 12);
}
