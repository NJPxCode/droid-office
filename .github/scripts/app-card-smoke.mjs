// The packaged app-card check: from an app folder (the signed app's Resources/app, or a built checkout),
// `init` an app card with the shipped template and wait for its first build and one rebuild. It runs on
// whatever Node runs it, so CI runs it on the app's Helper with ELECTRON_RUN_AS_NODE=1, as the office does,
// and the builds use the `node` and `npm` the office finds on PATH and the login shell's.
//
//   node .github/scripts/app-card-smoke.mjs <app folder>

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const app = path.resolve(process.argv[2] ?? '.');
const { WhiteboardStore } = await import(pathToFileURL(path.join(app, 'dist', 'server', 'server', 'whiteboard.js')).href);
const checkout = mkdtempSync(path.join(tmpdir(), 'app-card-smoke-'));
const folder = path.join(checkout, '.droid-office', 'cards', 'smoke');
mkdirSync(folder, { recursive: true });
const author = { kind: 'worker', id: 'smoke', name: 'Smoke', color: '#888888' };
const store = new WhiteboardStore(checkout, {});
store.start();
const link = () => store.board.cards.find((c) => c.id === 'smoke')?.link;
const started = Date.now();

async function until(what, check, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const build = link()?.app?.build;
    if (check()) return;
    if (build?.state === 'failed') throw new Error(`${what} failed:\n${build.log ?? ''}`);
    if (Date.now() > end) throw new Error(`${what} took over ${ms / 1000} s (state: ${build?.state ?? 'none'})`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

let code = 0;
try {
  const out = await store.apps.init({ card: 'smoke', title: 'Smoke', folder, author });
  console.log(`init: ${out.dir} in ${Date.now() - started} ms`);
  await until('the first build', () => link()?.app?.build?.state === 'ok', 240_000);
  const first = link().app.builtSig;
  console.log(`first build: ${Date.now() - started} ms`);
  const file = path.join(out.dir, 'src', 'App.tsx');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n// rebuilt\n`);
  const at = Date.now();
  await until('the rebuild', () => link()?.app?.build?.state === 'ok' && link().app.builtSig !== first, 120_000);
  console.log(`rebuild: ${Date.now() - at} ms`);
  console.log('app-card-smoke ok');
} catch (e) {
  console.error(`app-card-smoke failed: ${e.message}`);
  code = 1;
} finally {
  store.stop();
  rmSync(checkout, { recursive: true, force: true });
}
process.exit(code);
