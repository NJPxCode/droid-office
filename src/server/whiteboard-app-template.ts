import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FACTORY_ARTIFACT_CSS } from '../shared/whiteboard/artifact-css.js';
import { sourceAppDir } from './hot-reload.js';

/** Names the shipped template never carries: install and build output. */
const SKIP = new Set(['node_modules', 'dist', '.office-build', '.office-installed']);
const FONTS = ['Geist-Variable.woff2', 'GeistMono-Variable.woff2', 'OFL-LICENSE.txt'];
/**
 * The shipped template's lockfile name. electron-builder drops every file named `package-lock.json`
 * from the Mac app with no way to keep one, so the template ships it under this name and `init`
 * renames it back in the card's folder.
 */
export const TEMPLATE_LOCK = 'template-lock.json';

/** The app template's generated stylesheet: the bundled fonts, then the Factory kit. */
export function appTemplateCss(): string {
  return `@font-face {
  font-family: Geist;
  src: url('./fonts/Geist-Variable.woff2') format('woff2');
  font-weight: 100 900;
  font-style: normal;
  font-display: block;
}
@font-face {
  font-family: 'Geist Mono';
  src: url('./fonts/GeistMono-Variable.woff2') format('woff2');
  font-weight: 100 900;
  font-style: normal;
  font-display: block;
}
${FACTORY_ARTIFACT_CSS}
/* App cards run at the actual pane width in the companion. */
html, body, .wb-shell { width: 100%; }
`;
}

function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) copyTree(src, dst);
    else if (e.isFile()) copyFileSync(src, dst);
  }
}

/**
 * Writes the shipped app-card template: the hand-written `templates/whiteboard-app/` plus
 * `src/factory.css` from the kit and the Geist fonts with their license, so the tracked source never
 * holds generated files.
 */
export function writeAppTemplate(appDir: string, outDir: string): void {
  rmSync(outDir, { recursive: true, force: true });
  copyTree(path.join(appDir, 'templates', 'whiteboard-app'), outDir);
  renameSync(path.join(outDir, 'package-lock.json'), path.join(outDir, TEMPLATE_LOCK));
  writeFileSync(path.join(outDir, 'src', 'factory.css'), appTemplateCss());
  const fonts = path.join(outDir, 'src', 'fonts');
  mkdirSync(fonts, { recursive: true });
  for (const f of FONTS) copyFileSync(path.join(appDir, 'src', 'client', 'public', 'fonts', f), path.join(fonts, f));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const appDir = sourceAppDir();
  if (!appDir) throw new Error("Can't find the droid-office checkout to build the app template from");
  writeAppTemplate(appDir, path.join(appDir, 'dist', 'templates', 'whiteboard-app'));
}
