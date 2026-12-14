import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = path.join(root, 'android/app/src/main/assets');
export const VENDORED = [
  ['mermaid/dist/mermaid.min.js', 'richblock/vendor/mermaid.min.js'],
  ['mermaid/LICENSE', 'licenses/mermaid-LICENSE.txt'],
  ['katex/dist/katex.min.js', 'richblock/vendor/katex.min.js'],
  ['katex/dist/katex.min.css', 'richblock/vendor/katex.min.css'],
  ...readdirSync(path.join(root, 'node_modules/katex/dist/fonts'))
    .filter((f) => f.endsWith('.woff2'))
    .sort()
    .map((f) => [`katex/dist/fonts/${f}`, `richblock/vendor/fonts/${f}`]),
  ['katex/LICENSE', 'licenses/katex-LICENSE.txt'],
];
export const vendoredPaths = () => VENDORED.map(([from, to]) => [path.join(root, 'node_modules', from), path.join(assets, to)]);
if (process.argv[1] === fileURLToPath(import.meta.url)) for (const [from, to] of vendoredPaths()) void (mkdirSync(path.dirname(to), { recursive: true }), copyFileSync(from, to), console.log(path.relative(root, to)));
