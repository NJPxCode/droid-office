import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createFloorHttp, isFloorHttpPath } from '../src/server/server-runtime/floor-http.js';
import { isEnvSecretPath, ThreadWorkspace, WorkspaceTexts } from '../src/server/thread-workspace.js';
import { ORCHESTRATOR_ID } from '../src/shared/mission-control.js';
async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  return t.after(() => rm(dir, { recursive: true, force: true })), dir;
}
test('isEnvSecretPath blocks .env and .env.* secrets while allowing .env.example/.sample/.template', () => {
  for (const secret of ['.env', '.env.local', '.env.production', 'apps/api/.env.test', '.envrc']) assert.equal(isEnvSecretPath(secret), true, secret);
  for (const allowed of ['.env.example', '.env.sample', '.env.template', 'config/.env.example', 'src/env.ts', 'tests/env-example.test.ts']) assert.equal(isEnvSecretPath(allowed), false, allowed);
});
test('ThreadWorkspace.listFiles caches per root, derives folders, ranks fuzzy queries and falls back to bounded walk', async (t) => {
  const root = await tempDir(t, 'office-thread-ws-');
  void (await mkdir(path.join(root, 'src/shared'), { recursive: true }), await mkdir(path.join(root, 'src/server'), { recursive: true }), await mkdir(path.join(root, 'node_modules/pkg'), { recursive: true }));
  void (await mkdir(path.join(root, 'dist'), { recursive: true }), await mkdir(path.join(root, '.git'), { recursive: true }), await writeFile(path.join(root, '.env'), 'SECRET=1\n'));
  void (await writeFile(path.join(root, '.env.local'), 'SECRET=2\n'), await writeFile(path.join(root, '.env.example'), 'PORT=4600\n'));
  void (await writeFile(path.join(root, 'src/shared/thread-diff.ts'), 'export const x = 1;\n'), await writeFile(path.join(root, 'src/server/thread-watch.ts'), 'export const y = 2;\n'));
  void (await writeFile(path.join(root, 'node_modules/pkg/index.js'), 'ignored\n'), await writeFile(path.join(root, 'dist/bundle.js'), 'ignored\n'), await writeFile(path.join(root, '.git/config'), 'ignored\n'));
  const outside = await tempDir(t, 'office-thread-outside-');
  void (await writeFile(path.join(outside, 'secret.txt'), 'outside\n'), await symlink(path.join(outside, 'secret.txt'), path.join(root, 'src/escaped.txt')));
  let now = 1000;
  let gitCalls = 0;
  const fallbackWs = new ThreadWorkspace({ now: () => now, gitFiles: async () => (gitCalls++, undefined) });
  const listed = await fallbackWs.listFiles(root);
  assert.equal('error' in listed, false);
  if ('error' in listed) return;
  void (assert.deepEqual(listed.files, ['.env.example', 'src/server/thread-watch.ts', 'src/shared/thread-diff.ts']), assert.deepEqual(listed.dirs, ['src/', 'src/server/', 'src/shared/']));
  void (assert.equal(listed.truncated, false), assert.equal(gitCalls, 1), (now += 2000), await fallbackWs.listFiles(root, 'tdiff'), assert.equal(gitCalls, 1));
  const fuzzy = await fallbackWs.listFiles(root, 'sthreaddiff');
  assert.equal('error' in fuzzy, false);
  if (!('error' in fuzzy)) assert.equal(fuzzy.files[0], 'src/shared/thread-diff.ts');
  const manyGitWs = new ThreadWorkspace({ now: () => now, gitFiles: async () => ['.env', '.env.production', '.env.sample', ...Array.from({ length: 260 }, (_, i) => `src/item-${i}.ts`)] });
  const capped = await manyGitWs.listFiles(root, 'item');
  assert.equal('error' in capped, false);
  if (!('error' in capped)) void (assert.equal(capped.files.length, 200), assert.equal(capped.truncated, true));
  const allGit = await manyGitWs.listFiles(root);
  if (!('error' in allGit)) void (assert.equal(allGit.files.includes('.env'), false), assert.equal(allGit.files.includes('.env.production'), false), assert.equal(allGit.files.includes('.env.sample'), true));
});
test('ThreadWorkspace.readPreview enforces realpath containment, .env* rejection, binary check and size caps', async (t) => {
  const root = await tempDir(t, 'office-thread-preview-');
  const outside = await tempDir(t, 'office-thread-preview-out-');
  void (await mkdir(path.join(root, 'src'), { recursive: true }), await writeFile(path.join(root, 'src/hello.ts'), 'const a = 1;\nconst b = 2;\n'), await writeFile(path.join(root, '.env'), 'API_KEY=topsecret\n'));
  void (await writeFile(path.join(root, '.env.local'), 'API_KEY=local\n'), await writeFile(path.join(root, '.env.template'), 'API_KEY=\n'), await writeFile(path.join(outside, 'outside.txt'), 'secret outside\n'));
  void (await symlink(path.join(outside, 'outside.txt'), path.join(root, 'src/escape-link.txt')), await symlink(path.join(root, '.env'), path.join(root, 'src/env-alias.txt')));
  await writeFile(path.join(root, 'src/icon.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  const mediumLine = `const emoji = "🚀✨"; // ${'x'.repeat(80)}\n`;
  const mediumCount = 6500;
  void (await writeFile(path.join(root, 'src/medium.ts'), mediumLine.repeat(mediumCount)), await writeFile(path.join(root, 'src/huge.log'), Buffer.alloc(2 * 1024 * 1024 + 64, 0x61)));
  const ws = new ThreadWorkspace();
  const ok = await ws.readPreview(root, 'src/hello.ts');
  assert.deepEqual(ok, { path: 'src/hello.ts', text: 'const a = 1;\nconst b = 2;\n', totalLines: 2, truncated: false });
  const tpl = await ws.readPreview(root, '.env.template');
  assert.equal('error' in tpl, false);
  for (const forbidden of ['.env', '.env.local', 'src/env-alias.txt', '../outside.txt', '/etc/passwd', 'src/escape-link.txt', '.git/HEAD', '.droid-office/state.json']) {
    const res = await ws.readPreview(root, forbidden);
    void (assert.ok('error' in res, forbidden), assert.equal(res.status, 403, forbidden));
  }
  const missing = await ws.readPreview(root, 'src/does-not-exist.ts');
  assert.ok('error' in missing && missing.status === 404);
  const dirRes = await ws.readPreview(root, 'src');
  assert.ok('error' in dirRes && dirRes.status === 404);
  const binary = await ws.readPreview(root, 'src/icon.bin');
  void (assert.ok('error' in binary), assert.equal(binary.status, 415), assert.equal(binary.binary, true));
  const tooBig = await ws.readPreview(root, 'src/huge.log');
  assert.ok('error' in tooBig && tooBig.status === 413);
  const truncated = await ws.readPreview(root, 'src/medium.ts');
  assert.equal('error' in truncated, false);
  if (!('error' in truncated)) {
    void (assert.equal(truncated.truncated, true), assert.equal(truncated.totalLines, mediumCount), assert.ok(Buffer.byteLength(truncated.text, 'utf8') <= 512 * 1024));
    assert.equal(truncated.text.includes('\uFFFD'), false, 'UTF-8 boundary never splits a multi-byte character');
  }
});
test('floor-http serves /api/thread/files and /api/thread/file for local and orchestrator workers and 404s shells/cloud', async (t) => {
  const worktreeDir = await tempDir(t, 'office-http-wt-');
  const floorDir = await tempDir(t, 'office-http-floor-');
  const orchDir = await tempDir(t, 'office-http-orch-');
  void (await writeFile(path.join(worktreeDir, 'index.ts'), 'export const ready = true;\n'), await writeFile(path.join(floorDir, 'floor-file.ts'), 'export const floor = true;\n'));
  await writeFile(path.join(orchDir, 'notes.md'), '# Mission\n');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a6a1b6a10000000049454e44ae426082', 'hex');
  void (await writeFile(path.join(worktreeDir, 'chart.png'), png), assert.equal(isFloorHttpPath('/api/thread/files', 'GET'), true), assert.equal(isFloorHttpPath('/api/thread/file', 'GET'), true));
  assert.equal(isFloorHttpPath('/api/thread/file', 'POST'), false);
  const fakeFloor = { id: 'f1', dir: floorDir, workers: { agentFolder: (id: string) => (id === 'agent-1' ? worktreeDir : undefined) } };
  const floors = new Map([['f1', fakeFloor as never]]);
  const handler = createFloorHttp({
    floors,
    orchestrator: { cwd: orchDir } as never,
    workerFloor: (id: string) => (id === 'agent-1' ? (fakeFloor as never) : undefined),
    workerThreads: {} as never,
    factory: {} as never,
    setup: {} as never,
    whiteboardRequest: (() => {}) as never,
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void handler(req, res, url.pathname, url, () => true);
  });
  void (await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)), t.after(() => server.close()));
  const port = (server.address() as AddressInfo).port;
  const get = async (urlPath: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`);
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
  };
  const filesRes = await get('/api/thread/files?worker=agent-1');
  void (assert.equal(filesRes.status, 200), assert.equal(filesRes.cache, 'no-store'), assert.ok(filesRes.body.files.includes('index.ts')));
  const fileRes = await get('/api/thread/file?floor=f1&worker=agent-1&path=index.ts');
  void (assert.equal(fileRes.status, 200), assert.equal(fileRes.cache, 'no-store'), assert.equal(fileRes.body.text, 'export const ready = true;\n'));
  const image = await fetch(`http://127.0.0.1:${port}/api/thread/file?floor=f1&worker=agent-1&path=chart.png&raw=image`);
  void (assert.equal(image.status, 200), assert.equal(image.headers.get('content-type'), 'image/png'), assert.match(image.headers.get('content-security-policy') ?? '', /sandbox/));
  void (assert.deepEqual(Buffer.from(await image.arrayBuffer()), png), assert.equal((await get('/api/thread/file?floor=f1&worker=agent-1&path=index.ts&raw=image')).status, 415));
  assert.equal((await get('/api/thread/file?floor=f1&worker=agent-1&path=../chart.png&raw=image')).status, 403);
  assert.equal((await get('/api/thread/file?floor=f1&worker=agent-1&path=missing.png&raw=image')).status, 404);
  const orchRes = await get(`/api/thread/file?worker=${ORCHESTRATOR_ID}&path=notes.md`);
  void (assert.equal(orchRes.status, 200), assert.equal(orchRes.body.text, '# Mission\n'));
  const floorFilesRes = await get('/api/thread/files?floor=f1');
  void (assert.equal(floorFilesRes.status, 200), assert.ok(floorFilesRes.body.files.includes('floor-file.ts')), assert.equal((await get('/api/thread/files?floor=missing')).status, 404));
  assert.equal((await get('/api/thread/file?floor=f1&path=floor-file.ts')).status, 404);
  for (const unsupported of ['shell-1', 'cloud-1', 'unknown-1', '']) {
    const r = await get(`/api/thread/files?floor=f1&worker=${unsupported}`);
    assert.equal(r.status, 404, unsupported);
  }
});
test('WorkspaceTexts reads edited files only inside the workspace and re-keys when one changes', async (t) => {
  const root = await tempDir(t, 'office-thread-anchor-');
  const outside = await tempDir(t, 'office-thread-anchor-out-');
  void (await mkdir(path.join(root, 'src'), { recursive: true }), await writeFile(path.join(root, 'src/a.ts'), 'one\ntwo\n'), await writeFile(path.join(root, '.env'), 'SECRET=1\n'));
  void (await writeFile(path.join(root, 'src/bin.dat'), Buffer.from([0, 1, 2, 0, 3])), await writeFile(path.join(outside, 'secret.ts'), 'outside\n'));
  await symlink(path.join(outside, 'secret.ts'), path.join(root, 'src/escaped.ts'));
  const texts = new WorkspaceTexts();
  const abs = path.join(root, 'src/a.ts');
  const named = [abs, 'src/a.ts', path.join(root, '.env'), path.join(outside, 'secret.ts'), 'src/escaped.ts', '../outside.ts', 'src/bin.dat', 'src/missing.ts'];
  const first = await texts.read(root, named);
  void (assert.equal(first.text(abs), 'one\ntwo\n'), assert.equal(first.text('src/a.ts'), 'one\ntwo\n'));
  for (const refused of named.slice(2)) assert.equal(first.text(refused), undefined, refused);
  const again = await texts.read(root, named);
  void (assert.equal(again.key, first.key, 'an unchanged file keeps its key'), await writeFile(abs, 'one\ntwo\nthree\n'));
  const changed = await texts.read(root, named);
  void (assert.notEqual(changed.key, first.key), assert.equal(changed.text(abs), 'one\ntwo\nthree\n'));
});
test('ThreadWorkspace.readImage serves absolute and ~/ image paths: workspace rules inside, real raster pictures outside', async (t) => {
  const root = await tempDir(t, 'office-thread-image-');
  const outside = await tempDir(t, 'office-thread-image-out-');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
  void (await mkdir(path.join(root, 'Pictures'), { recursive: true }), await mkdir(path.join(root, '.git'), { recursive: true }), await writeFile(path.join(root, 'Pictures/den.png'), png));
  void (await writeFile(path.join(root, 'Pictures/plan.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'), await writeFile(path.join(root, '.git/leak.png'), png));
  for (const dir of ['designs', '.ssh', '.AWS', '.droid-office/drops/w1', '.droid-office/worktrees/nibble']) await mkdir(path.join(outside, dir), { recursive: true });
  void (await writeFile(path.join(outside, '.AWS/creds.png'), png), await writeFile(path.join(outside, 'designs/02-cozy-media-den.png'), png), await writeFile(path.join(outside, 'designs/notes.png'), 'not a picture\n'));
  void (await writeFile(path.join(outside, 'designs/plan.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'), await writeFile(path.join(outside, '.ssh/key.png'), png));
  void (await writeFile(path.join(outside, '.droid-office/drops/w1/a.png'), png), await writeFile(path.join(outside, '.droid-office/worktrees/nibble/shot.png'), png));
  const home = process.env.HOME;
  void ((process.env.HOME = outside), t.after(() => void (process.env.HOME = home)));
  const ws = new ThreadWorkspace();
  const read = (p: string) => ws.readImage(root, p, { allowOutside: true });
  const status = async (p: string) => {
    const r = await read(p);
    return 'error' in r ? r.status : 200;
  };
  const inside = await read(path.join(root, 'Pictures/den.png'));
  assert.ok(!('error' in inside) && inside.type === 'image/png' && inside.body.equals(png));
  void (assert.equal(await status(path.join(root, 'Pictures/plan.svg')), 200, 'an SVG inside the workspace is shown as a workspace file is'), assert.equal(await status(path.join(root, '.git/leak.png')), 403));
  const den = await read(path.join(outside, 'designs/02-cozy-media-den.png'));
  void (assert.ok(!('error' in den) && den.type === 'image/png' && den.body.equals(png)), assert.equal(await status('~/designs/02-cozy-media-den.png'), 200));
  assert.equal(await status(path.join(outside, '.droid-office/worktrees/nibble/shot.png')), 200);
  void (assert.equal(await status(path.join(outside, 'designs/notes.png')), 415, 'outside the workspace the bytes must be a picture'), assert.equal(await status(path.join(outside, 'designs/plan.svg')), 415));
  void (assert.equal(await status(path.join(outside, '.ssh/key.png')), 403), assert.equal(await status(path.join(outside, '.AWS/creds.png')), 403, 'secret folders are matched whatever their case'));
  void (assert.equal(await status(path.join(outside, '.droid-office/drops/w1/a.png')), 403), assert.equal(await status(path.join(outside, 'designs/missing.png')), 404));
  void (assert.equal(await status(path.join(outside, 'designs')), 415), assert.equal(await status('/etc/passwd'), 415));
  const guestImg = await ws.readImage(root, path.join(outside, 'designs/02-cozy-media-den.png'));
  assert.ok('error' in guestImg && guestImg.status === 403);
});
test('ThreadWorkspace.readPreview allows non-private absolute and ~/ paths outside workspace when allowOutside is true', async (t) => {
  const root = await tempDir(t, 'office-thread-ext-ws-');
  const outside = await tempDir(t, 'office-thread-ext-out-');
  void (await mkdir(path.join(root, 'src'), { recursive: true }), await writeFile(path.join(root, 'src/in.ts'), 'export const inside = 1;\n'));
  void (await writeFile(path.join(outside, 'graded-answers.html'), '<h1>Graded</h1>\n'), await mkdir(path.join(outside, '.ssh'), { recursive: true }), await writeFile(path.join(outside, '.ssh/id_rsa'), 'PRIVATE\n'));
  void (await mkdir(path.join(outside, '.droid-office/worktrees/w1'), { recursive: true }), await writeFile(path.join(outside, '.droid-office/state.json'), '{"secret":true}\n'));
  void (await writeFile(path.join(outside, '.droid-office/worktrees/w1/out.txt'), 'worktree ok\n'), await writeFile(path.join(outside, '.env'), 'SECRET=1\n'));
  await writeFile(path.join(outside, '.npmrc'), 'registry=https://example.test/\n');
  const home = process.env.HOME;
  void ((process.env.HOME = outside), t.after(() => void (process.env.HOME = home)));
  const ws = new ThreadWorkspace();
  const htmlPath = path.join(outside, 'graded-answers.html');
  const denied = await ws.readPreview(root, htmlPath);
  assert.ok('error' in denied && denied.status === 403);
  const html = await ws.readPreview(root, htmlPath, { allowOutside: true });
  assert.deepEqual(html, { path: htmlPath, text: '<h1>Graded</h1>\n', totalLines: 1, truncated: false });
  const homeHtml = await ws.readPreview(root, '~/graded-answers.html', { allowOutside: true });
  assert.deepEqual(homeHtml, { path: '~/graded-answers.html', text: '<h1>Graded</h1>\n', totalLines: 1, truncated: false });
  const insideAbs = await ws.readPreview(root, path.join(root, 'src/in.ts'), { allowOutside: true });
  assert.deepEqual(insideAbs, { path: 'src/in.ts', text: 'export const inside = 1;\n', totalLines: 1, truncated: false });
  const wtFile = await ws.readPreview(root, path.join(outside, '.droid-office/worktrees/w1/out.txt'), { allowOutside: true });
  assert.ok(!('error' in wtFile) && wtFile.text === 'worktree ok\n');
  for (const secret of [path.join(outside, '.ssh/id_rsa'), path.join(outside, '.droid-office/state.json'), path.join(outside, '.env'), path.join(outside, '.npmrc'), '~/.ssh/id_rsa']) {
    const r = await ws.readPreview(root, secret, { allowOutside: true });
    assert.ok('error' in r && r.status === 403, secret);
  }
  const fakeFloor = { id: 'f1', dir: root, workers: { agentFolder: (id: string) => (id === 'agent-1' ? root : undefined) } };
  const handler = createFloorHttp({
    floors: new Map([['f1', fakeFloor as never]]),
    orchestrator: { cwd: root } as never,
    workerFloor: () => fakeFloor as never,
    workerThreads: {} as never,
    factory: {} as never,
    setup: {} as never,
    whiteboardRequest: (() => {}) as never,
  });
  let isOwner = true;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void handler(
      req,
      res,
      url.pathname,
      url,
      () => true,
      () => false,
      isOwner,
    );
  });
  void (await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)), t.after(() => server.close()));
  const port = (server.address() as AddressInfo).port;
  const q = new URLSearchParams({ floor: 'f1', worker: 'agent-1', path: htmlPath });
  const ownerRes = await fetch(`http://127.0.0.1:${port}/api/thread/file?${q}`);
  void (assert.equal(ownerRes.status, 200), assert.equal((await ownerRes.json()).text, '<h1>Graded</h1>\n'), (isOwner = false));
  const guestRes = await fetch(`http://127.0.0.1:${port}/api/thread/file?${q}`);
  assert.equal(guestRes.status, 403);
});
