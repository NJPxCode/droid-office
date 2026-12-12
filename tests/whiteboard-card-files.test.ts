import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import type http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { MAX_CARD_BYTES, MAX_FLOOR_BYTES, MAX_HTML_BYTES, OWNER_AUTHOR, canEditLinkedMarkdown, findCard, type Author, type Op } from '../src/shared/whiteboard.js';
import { buttonTarget } from '../src/shared/whiteboard-ping.js';
import type { WorkerInfo } from '../src/shared/protocol.js';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { cardFolder, ensureCardFolder, floorCardBases, isCardFilePath } from '../src/server/whiteboard/card-files.js';
import { createWhiteboardRuntime } from '../src/server/server-runtime/whiteboard.js';
import { ThreadWorkspace, isPrivateMachinePath } from '../src/server/thread-workspace.js';
import { clearWorkspace } from '../src/server/worker-runtime/workspace.js';
import { DropStore } from '../src/server/drops.js';
import { OfficeImageStore } from '../src/server/office-images.js';
import { carryOnFixture, hireInState, launchesOf, manager, setupLaunchTimeout, waitFor as waitUntil } from './helpers/workers-fixture.js';

const PIXEL: Author = { kind: 'worker', id: 'w1', name: 'Pixel', color: '#ff8800' };
const NIBBLE: Author = { kind: 'worker', id: 'w2', name: 'Nibble', color: '#00cc88' };
const people = [PIXEL, NIBBLE].map((a) => ({ id: a.id, name: a.name, kind: 'agent' }) as WorkerInfo);
// A 1×1 PNG, and the start of an MP4.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.from('00000018667479706d703432', 'hex');

function rig(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-card-files-'));
  const checkout = path.join(root, 'checkout');
  const work = path.join(root, 'work');
  mkdirSync(checkout, { recursive: true });
  mkdirSync(work, { recursive: true });
  const patches: { ops: Op[] }[] = [];
  const store = new WhiteboardStore(checkout, { linkPollMs: 40, linkDebounceMs: 20, onPatch: (p) => patches.push(p) });
  store.start();
  t.after(() => {
    store.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const folder = ensureCardFolder(checkout, PIXEL.id);
  let seq = 0;
  const epoch = store.issueEpoch();
  const apply = (actor: Author, ...ops: unknown[]) => store.apply({ epoch, seq: ++seq, ops: ops as Op[] }, actor, actor === OWNER_AUTHOR ? 'window' : 'agent');
  const link = (card: string, file: string, extra: Record<string, unknown> = {}, actor = PIXEL, title?: string) => {
    const out = apply(actor, { op: 'card.create', card, kind: 'html', title: title ?? card, content: { load: { path: file, ...extra } } });
    assert.equal(out.kind, 'ack', JSON.stringify(out));
  };
  const card = (id: string) => findCard(store.board, id)!;
  const page = (id: string) => store.serve(store.cardCap(id), '')!.body.toString();
  return { root, checkout, work, folder, store, patches, apply, link, card, page };
}

async function waitFor(check: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Counts the reads of files under `dir` while `fn` runs (the loaders read with readFileSync). */
async function readsUnder(dir: string, fn: () => Promise<void>): Promise<string[]> {
  const real = fs.readFileSync;
  const seen: string[] = [];
  fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (typeof file === 'string' && file.startsWith(dir)) seen.push(file);
    return (real as (...a: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync;
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fs.readFileSync = real;
    syncBuiltinESMExports();
  }
  return seen;
}

test('with twenty cards in one folder, saving one file reads and re-renders only that card', async (t) => {
  const r = rig(t);
  for (let i = 0; i < 20; i++) {
    writeFileSync(path.join(r.folder, `card-${i}.md`), `# Card ${i}\n\nv1`);
    r.link(`c${i}`, path.join(r.folder, `card-${i}.md`));
  }
  await settle();
  r.patches.length = 0;
  const reads = await readsUnder(r.folder, async () => {
    writeFileSync(path.join(r.folder, 'card-7.md'), '# Card 7\n\nv2');
    await waitFor(() => r.page('c7').includes('v2'));
    await settle();
  });
  assert.deepEqual([...new Set(reads.map((f) => path.basename(f)))], ['card-7.md']);
  const touched = r.patches.flatMap((p) => p.ops.filter((o) => o.op === 'card.content').map((o) => (o as { card: string }).card));
  assert.deepEqual([...new Set(touched)], ['c7']);
});

test("a missing image and a video's poster are picked up when they appear, and a rename re-renders the header only", async (t) => {
  const r = rig(t);
  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan\n\n![shot](shot.png)');
  r.link('md', md, {}, PIXEL, 'Plan');
  assert.ok(r.card('md').content!.missing?.some((m) => m.ref === 'shot.png'));
  writeFileSync(path.join(r.folder, 'shot.png'), PNG);
  await waitFor(() => Object.keys(r.card('md').content!.files).includes('shot.png'));
  assert.equal(r.card('md').content!.missing, undefined);

  writeFileSync(path.join(r.folder, 'clip.mp4'), MP4);
  r.link('video', path.join(r.folder, 'clip.mp4'), { caption: 'Demo' });
  assert.ok(!Object.keys(r.card('video').content!.files).some((f) => f.startsWith('poster.')));
  writeFileSync(path.join(r.folder, 'clip.poster.png'), PNG);
  await waitFor(() => Object.keys(r.card('video').content!.files).some((f) => f.startsWith('poster.')));
  assert.deepEqual(r.card('video').link?.render, { caption: 'Demo' }, 'render options survive the reload');

  const bytes = readFileSync(md);
  const mtime = fs.statSync(md).mtimeMs;
  assert.equal(r.apply(OWNER_AUTHOR, { op: 'card.title', card: 'md', title: 'Renamed plan' }).kind, 'ack');
  await waitFor(() => r.page('md').includes('Renamed plan'));
  assert.deepEqual(readFileSync(md), bytes);
  assert.equal(fs.statSync(md).mtimeMs, mtime, 'the file is never written');
});

test('checkout exports Markdown with its assets and buttons, moves the buttons to the new worker, and is a no-op once it is theirs', async (t) => {
  const r = rig(t);
  mkdirSync(path.join(r.work, 'img'));
  writeFileSync(path.join(r.work, 'img', 'a.png'), PNG);
  const doc = '# Plan\n\n![a](img/a.png)\n\n```wb-actions\n[{"action":"ship","label":"Ship it","ping":"Ship"}]\n```\n';
  writeFileSync(path.join(r.work, 'plan.md'), doc);
  r.link('md', path.join(r.work, 'plan.md'));
  const stamp = r.card('md').stamps.content;
  const nibbleFolder = cardFolder(r.checkout, NIBBLE.id);
  const out = r.store.checkout('md', { folder: nibbleFolder, actor: NIBBLE });
  assert.ok(out.ok, JSON.stringify(out));
  const dest = path.join(nibbleFolder, 'md');
  assert.equal(out.path, path.join(dest, 'document.md'));
  assert.deepEqual(readdirSync(dest, { recursive: true }).map(String).sort(), ['document.md', 'img', path.join('img', 'a.png')].sort());
  assert.equal(readFileSync(out.path, 'utf8'), doc);
  assert.deepEqual(out.notes, []);
  const card = r.card('md');
  assert.deepEqual([card.link?.path, card.link?.author.id, card.link?.status], [out.path, NIBBLE.id, 'ok']);
  assert.deepEqual(card.stamps.content, stamp, 'byte-identical: the content stamp stays');
  assert.deepEqual(buttonTarget(card, people), { ok: true, id: NIBBLE.id, name: NIBBLE.name }, 'the buttons tell the new worker');

  const again = r.store.checkout('md', { folder: nibbleFolder, actor: NIBBLE });
  assert.deepEqual(again, { ok: true, path: out.path, noop: true, notes: [] });
  // Broken in the caller's folder: a fresh export next to the old name.
  rmSync(dest, { recursive: true });
  await waitFor(() => r.card('md').link?.status === 'broken');
  mkdirSync(dest);
  const fresh = r.store.checkout('md', { folder: nibbleFolder, actor: NIBBLE });
  assert.ok(fresh.ok && !fresh.noop, JSON.stringify(fresh));
  assert.equal(fresh.path, path.join(nibbleFolder, 'md-2', 'document.md'));
  await waitFor(() => r.card('md').link?.status === 'ok');
});

test('checkout links a nested HTML package as a folder and media with its poster, which outlives the old folder', async (t) => {
  const r = rig(t);
  const site = path.join(r.work, 'site');
  mkdirSync(path.join(site, 'js'), { recursive: true });
  writeFileSync(path.join(site, 'home.html'), '<script src="js/app.js"></script><p>home</p>');
  writeFileSync(path.join(site, 'js', 'app.js'), 'console.log(1)');
  r.link('site', site, { entry: 'home.html' });
  writeFileSync(path.join(r.work, 'clip.mp4'), MP4);
  writeFileSync(path.join(r.work, 'cover.png'), PNG);
  r.link('video', path.join(r.work, 'clip.mp4'), { poster: path.join(r.work, 'cover.png'), caption: 'Demo', theme: 'light' });

  // Another worker's link: the owner's card, say, or a worker's that left.
  const pkg = r.store.checkout('site', { folder: r.folder, actor: NIBBLE });
  assert.ok(pkg.ok);
  assert.equal(pkg.path, path.join(r.folder, 'site'));
  assert.ok(existsSync(path.join(pkg.path, 'js', 'app.js')));
  assert.deepEqual([r.card('site').link?.dir, r.card('site').content?.entry], [true, 'home.html']);

  const media = r.store.checkout('video', { folder: r.folder, actor: NIBBLE });
  assert.ok(media.ok);
  const dest = path.join(r.folder, 'video');
  assert.equal(media.path, path.join(dest, 'video.mp4'));
  const render = r.card('video').link?.render;
  assert.equal(path.dirname(render?.poster ?? ''), dest);
  assert.deepEqual({ ...render, poster: undefined }, { caption: 'Demo', theme: 'light', poster: undefined });
  rmSync(r.work, { recursive: true });
  assert.equal(r.apply(OWNER_AUTHOR, { op: 'card.title', card: 'video', title: 'Clip' }).kind, 'ack');
  await waitFor(() => r.page('video').includes('Clip'));
  assert.equal(r.card('video').link?.status, 'ok');
  assert.ok(Object.keys(r.card('video').content!.files).some((f) => f.startsWith('poster.')));
});

test("checkout refuses a canvas, says what an old card's page held, and refuses a card changed while it exports", (t) => {
  const r = rig(t);
  assert.equal(r.apply(OWNER_AUTHOR, { op: 'card.create', card: 'sketch', kind: 'canvas', title: 'Sketch' }).kind, 'ack');
  const canvas = r.store.checkout('sketch', { folder: r.folder, actor: PIXEL });
  assert.ok(!canvas.ok && /canvas/.test(canvas.error));
  assert.deepEqual(readdirSync(r.folder), []);

  const old = { op: 'card.create', card: 'old', kind: 'html', title: 'Old', content: { load: { markdown: '# Old', theme: 'light', actions: [{ action: 'ok', label: 'Approve', ping: 'Approved' }] } } };
  assert.equal(r.apply(NIBBLE, old).kind, 'ack');
  const hinted = r.store.checkout('old', { folder: r.folder, actor: PIXEL });
  assert.ok(hinted.ok);
  assert.equal(hinted.notes.length, 2);
  assert.match(hinted.notes[0], /```wb-actions\n[\s\S]*"label": "Approve"[\s\S]*```/);
  assert.match(hinted.notes[1], /theme: light/);

  assert.equal(r.apply(NIBBLE, { op: 'card.create', card: 'raced', kind: 'html', title: 'Raced', content: { load: { markdown: '# One' } } }).kind, 'ack');
  const pin = r.store.pin.bind(r.store);
  r.store.pin = (id: string) => {
    const pinned = pin(id);
    r.apply(NIBBLE, { op: 'card.content', card: 'raced', content: { load: { markdown: '# Two' } } });
    return pinned;
  };
  const raced = r.store.checkout('raced', { folder: r.folder, actor: PIXEL });
  r.store.pin = pin;
  assert.ok(!raced.ok && /changed while it was being exported/.test(raced.error));
  assert.ok(!existsSync(path.join(r.folder, 'raced')), 'its export is removed');
  assert.equal(r.card('raced').link, undefined);
});

test('a refused checkout batch removes its export; a commit that throws keeps it', (t) => {
  const r = rig(t);
  assert.equal(r.apply(NIBBLE, { op: 'card.create', card: 'c', kind: 'html', title: 'C', content: { load: { markdown: '# C' } } }).kind, 'ack');
  const apply = r.store.apply.bind(r.store);
  r.store.apply = () => ({ kind: 'rejected', reason: 'invalid', error: { index: 0, reason: 'refused for the test', message: 'Operation 0 (card.linkTo) failed: refused for the test' } }) as never;
  const refused = r.store.checkout('c', { folder: r.folder, actor: PIXEL });
  assert.ok(!refused.ok && /refused for the test/.test(refused.error));
  assert.deepEqual(readdirSync(r.folder), []);
  r.store.apply = () => {
    throw new Error('disk full');
  };
  assert.throws(() => r.store.checkout('c', { folder: r.folder, actor: PIXEL }), /disk full/);
  r.store.apply = apply;
  assert.ok(existsSync(path.join(r.folder, 'c', 'document.md')), 'a link that may have landed never dangles');
});

test("the owner's Markdown edit saves as the owner's, keeps the worker's buttons, and the watcher doesn't commit it again", async (t) => {
  const r = rig(t);
  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan\n\nv1\n\n```wb-actions\n[{"action":"go","label":"Go","ping":"Go"}]\n```\n');
  r.link('md', md);
  assert.equal(canEditLinkedMarkdown(r.card('md')), true);
  const bases = floorCardBases(r.checkout);
  const base = { card: 'md', baseLink: { path: md, author: PIXEL }, baseHash: sha(md) };
  const saved = r.store.writeLinkedMarkdown({ ...base, markdown: '# Plan\n\nowner edit\n' }, bases);
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(readFileSync(md, 'utf8'), '# Plan\n\nowner edit\n');
  assert.match(r.page('md'), /owner edit/);
  assert.equal(r.card('md').stamps.content?.author.kind, 'owner', 'the worker sees it as CHANGED');
  assert.deepEqual(buttonTarget(r.card('md'), people), { ok: true, id: PIXEL.id, name: PIXEL.name });
  const rev = r.store.board.rev;
  await settle(400);
  assert.equal(r.store.board.rev, rev, 'the rename the watcher sees commits nothing');
  assert.equal(r.card('md').stamps.content?.author.kind, 'owner');

  const stale = r.store.writeLinkedMarkdown({ ...base, markdown: '# Plan\n\nstale\n' }, bases);
  assert.deepEqual([stale.status, stale.stale], [409, true]);
  assert.equal(readFileSync(md, 'utf8'), '# Plan\n\nowner edit\n');
});

test("the owner's Markdown edit is refused outside a card folder, on a broken or moved link, and for text the card can't take", async (t) => {
  const r = rig(t);
  const bases = floorCardBases(r.checkout);
  const tracked = path.join(r.work, 'design.md');
  writeFileSync(tracked, '# Design');
  r.link('tracked', tracked);
  assert.equal(canEditLinkedMarkdown(r.card('tracked')), false);
  const outside = r.store.writeLinkedMarkdown({ card: 'tracked', baseLink: { path: tracked, author: PIXEL }, baseHash: sha(tracked), markdown: '# Mine' }, bases);
  assert.equal(outside.status, 403);
  assert.equal(readFileSync(tracked, 'utf8'), '# Design');

  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan');
  r.link('md', md);
  const base = () => ({ card: 'md', baseLink: { path: md, author: PIXEL }, baseHash: sha(md) });
  for (const [markdown, status] of [
    ['  \n', 400],
    ['x'.repeat(MAX_HTML_BYTES + 1), 413],
    [`# Big\n\n${'word '.repeat(Math.floor(MAX_HTML_BYTES / 5) - 4)}`, 400],
  ] as const) {
    const out = r.store.writeLinkedMarkdown({ ...base(), markdown }, bases);
    assert.equal(out.status, status, `${markdown.length} bytes: ${out.error}`);
    assert.equal(readFileSync(md, 'utf8'), '# Plan', 'the file is never touched');
  }
  assert.deepEqual(readdirSync(r.folder).sort(), ['plan.md'], 'no temp file is left');

  // A byte-identical takeover since the dialog opened.
  const opened = base();
  assert.equal(r.apply(NIBBLE, { op: 'card.linkTo', card: 'md', path: md }).kind, 'ack');
  const moved = r.store.writeLinkedMarkdown({ ...opened, markdown: '# Late' }, bases);
  assert.deepEqual([moved.status, moved.stale], [409, true]);

  // Not a regular file any more (checked before the watcher notices), then broken.
  const now = { card: 'md', baseLink: { path: md, author: NIBBLE }, baseHash: sha(md) };
  rmSync(md);
  mkdirSync(md);
  assert.equal(r.store.writeLinkedMarkdown({ ...now, markdown: '# Dir' }, bases).status, 400);
  await waitFor(() => r.card('md').link?.status === 'broken');
  assert.equal(r.store.writeLinkedMarkdown({ ...now, markdown: '# Dir' }, bases).status, 409);
});

test('the linked-Markdown route is for the owner only', async (t) => {
  const r = rig(t);
  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan');
  r.link('md', md);
  const floor = { id: 'f', dir: r.checkout, whiteboard: r.store } as never;
  const floors = new Map([['f', floor]]);
  const runtime = createWhiteboardRuntime({ floors, prompts: {} as never, sendTo() {}, warn() {}, sees: () => true });
  const call = async (own: boolean, body: unknown) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;
    const out = { status: 0, body: '' };
    const res = {
      writeHead(status: number) {
        out.status = status;
      },
      end(body: string) {
        out.body = body;
      },
    } as unknown as http.ServerResponse;
    const p = '/api/whiteboard/linked-markdown';
    await runtime.whiteboardRequest(req, res, p, new URL(`http://x${p}?floor=f`), floor, own);
    return out;
  };
  const body = { card: 'md', baseLink: { path: md, author: PIXEL }, baseHash: sha(md), markdown: '# Owner' };
  assert.equal((await call(false, body)).status, 403);
  assert.equal(readFileSync(md, 'utf8'), '# Plan');
  assert.equal((await call(true, { card: 'md' })).status, 400);
  assert.equal((await call(true, body)).status, 200);
  assert.equal(readFileSync(md, 'utf8'), '# Owner');
  floors.clear();
  assert.equal((await call(true, { ...body, baseHash: sha(md), markdown: '# Late' })).status, 404);
  assert.equal(readFileSync(md, 'utf8'), '# Owner');
});

test('card folders stay out of git status in a worktree, a floor checkout and a plain floor inside a parent repo', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-card-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  writeFileSync(path.join(repo, 'README.md'), 'hi');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  const tree = path.join(root, 'tree');
  git(repo, 'worktree', 'add', '-q', tree);
  const parent = path.join(root, 'parent');
  const floor = path.join(parent, 'floor');
  mkdirSync(floor, { recursive: true });
  git(parent, 'init', '-q');
  writeFileSync(path.join(floor, 'notes.md'), 'tracked');
  git(parent, 'add', '.');
  git(parent, 'commit', '-qm', 'init');
  for (const [cwd, status] of [
    [repo, repo],
    [tree, tree],
    [floor, parent],
  ]) {
    const folder = ensureCardFolder(cwd, 'w1');
    assert.equal(git(status, 'status', '--porcelain', '--untracked-files=all'), '', `${cwd} right after launch`);
    writeFileSync(path.join(folder, 'plan.md'), '# Plan');
    assert.equal(git(status, 'status', '--porcelain', '--untracked-files=all'), '', `${cwd} with a card file`);
    // An adopting restart makes it again without touching what's there.
    writeFileSync(path.join(cwd, '.droid-office', 'cards', '.gitignore'), '*\n# kept\n');
    ensureCardFolder(cwd, 'w1');
    assert.equal(readFileSync(path.join(cwd, '.droid-office', 'cards', '.gitignore'), 'utf8'), '*\n# kept\n');
    assert.equal(readFileSync(path.join(folder, 'plan.md'), 'utf8'), '# Plan');
  }
  assert.equal(existsSync(ensureCardFolder(path.join(root, 'not-yet'), 'w1')), false, 'a working folder git has not made stays empty');
});

test('thread previews and the predicate accept card files at a card root only, and clearing a workspace removes its card folder', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-card-gates-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = ensureCardFolder(root, 'w1');
  writeFileSync(path.join(folder, 'plan.md'), '# Plan\n');
  for (const dir of ['.droid-office/whiteboard', 'src/.droid-office/cards/w1', '.droid-office/x/cards/w1']) {
    mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, dir, 'plan.md'), '# Not a card file\n');
  }
  writeFileSync(path.join(folder, '.env'), 'KEY=1\n');
  const ws = new ThreadWorkspace();
  const ok = await ws.readPreview(root, '.droid-office/cards/w1/plan.md');
  assert.ok(!('error' in ok) && ok.text === '# Plan\n');
  for (const refused of ['.droid-office/whiteboard/plan.md', 'src/.droid-office/cards/w1/plan.md', '.droid-office/x/cards/w1/plan.md', '.droid-office/cards/w1/.env', '.droid-office/cards/.gitignore']) {
    const res = await ws.readPreview(root, refused);
    assert.ok('error' in res && res.status === 403, refused);
  }
  assert.equal(isPrivateMachinePath(path.join(folder, 'plan.md')), false);
  assert.equal(isPrivateMachinePath(path.join(root, '.droid-office', 'whiteboard', 'plan.md')), true);
  assert.equal(isPrivateMachinePath(path.join(root, '.droid-office', 'cards', '.gitignore')), true);
  assert.equal(isCardFilePath(path.join(folder, 'plan.md'), [root]), true);
  assert.equal(isCardFilePath(path.join(root, 'src', '.droid-office', 'cards', 'w1', 'plan.md'), [root]), false);
  assert.equal(isCardFilePath(path.join(folder, 'plan.md'), [path.join(root, 'src')]), false);

  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(path.join(ensureCardFolder(workspace, 'w1'), 'plan.md'), '# Plan');
  clearWorkspace(workspace);
  assert.equal(existsSync(workspace), false);
});

test('render options survive a file edit, a restart, and a link that breaks and comes back', async (t) => {
  const r = rig(t);
  const shot = path.join(r.folder, 'shot.png');
  writeFileSync(shot, PNG);
  r.link('img', shot, { caption: 'Hero', theme: 'light' });
  const render = { caption: 'Hero', theme: 'light' };
  assert.deepEqual(r.card('img').link?.render, render);
  assert.match(r.page('img'), /Hero/);
  const rev = r.card('img').revs.content;
  writeFileSync(shot, Buffer.concat([PNG, Buffer.from([0])]));
  await waitFor(() => r.card('img').revs.content !== rev);
  assert.deepEqual(r.card('img').link?.render, render);
  assert.match(r.page('img'), /Hero/);
  r.store.stop();
  const again = new WhiteboardStore(r.checkout, { linkPollMs: 40, linkDebounceMs: 20 });
  again.start();
  t.after(() => again.stop());
  const card = () => findCard(again.board, 'img')!;
  assert.deepEqual(card().link?.render, render);
  rmSync(shot);
  await waitFor(() => card().link?.status === 'broken');
  writeFileSync(shot, PNG);
  await waitFor(() => card().link?.status === 'ok');
  assert.deepEqual(card().link?.render, render);
  assert.match(again.serve(again.cardCap('img'), '')!.body.toString(), /Hero/);
});

/** Runs `fn` while the first `readFileSync` of `file` returns its bytes and then calls `after` (a save mid-read). */
function afterFirstRead(file: string, after: () => void, fn: () => void) {
  const real = fs.readFileSync;
  let done = false;
  fs.readFileSync = ((f: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    const out = (real as (...a: unknown[]) => unknown)(f, ...rest);
    if (!done && f === file) {
      done = true;
      after();
    }
    return out;
  }) as typeof fs.readFileSync;
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    fs.readFileSync = real;
    syncBuiltinESMExports();
  }
  assert.ok(done, 'the file was read');
}

/** Until it happens, the first `statSync` of `file` that finds nothing calls `after` before saying so (a file that appears right after a load looked). */
async function afterFirstMiss(file: string, after: () => void, fn: () => void) {
  const real = fs.statSync;
  let done = false;
  fs.statSync = ((f: fs.PathLike, ...rest: unknown[]) => {
    try {
      return (real as (...a: unknown[]) => unknown)(f, ...rest);
    } catch (e) {
      if (!done && f === file) {
        done = true;
        after();
      }
      throw e;
    }
  }) as typeof fs.statSync;
  syncBuiltinESMExports();
  try {
    fn();
    await waitFor(() => done);
  } finally {
    fs.statSync = real;
    syncBuiltinESMExports();
  }
}

test('a link settles only on what it read: a save during the first read and a picture that appears just after a read are both picked up', async (t) => {
  const r = rig(t);
  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan\n\nv1\n');
  afterFirstRead(
    md,
    () => writeFileSync(md, '# Plan\n\nv2, saved while the card was reading\n'),
    () => r.link('md', md),
  );
  assert.match(r.page('md'), /v1/);
  await waitFor(() => r.page('md').includes('v2, saved while'));

  const pic = path.join(r.folder, 'pic.png');
  await afterFirstMiss(
    pic,
    () => writeFileSync(pic, PNG),
    () => writeFileSync(md, '# Plan\n\n![p](pic.png)\n'),
  );
  await waitFor(() => Object.keys(r.card('md').content!.files).includes('pic.png'));
  assert.equal(r.card('md').content!.missing, undefined);
});

test('a folder card follows files at any depth, and a reference that was a folder is picked up once it is a file', async (t) => {
  const r = rig(t);
  const pkg = path.join(r.folder, 'pkg');
  const deepRel = 'a/b/c/d/e/f/g/h/i/j/deep.js';
  mkdirSync(path.join(pkg, path.dirname(deepRel)), { recursive: true });
  writeFileSync(path.join(pkg, 'index.html'), '<!doctype html><script type="module" src="a/b/c/d/e/f/g/h/i/j/deep.js"></script>');
  writeFileSync(path.join(pkg, deepRel), 'export const v = 1;');
  r.link('pkg', pkg);
  const first = r.card('pkg').content!.files[deepRel].hash;
  await settle();
  writeFileSync(path.join(pkg, deepRel), 'export const v = 2; // edited ten folders down');
  await waitFor(() => r.card('pkg').content!.files[deepRel].hash !== first);

  const page = path.join(r.folder, 'page.html');
  mkdirSync(path.join(r.folder, 'pic.png'));
  writeFileSync(page, '<!doctype html><img src="pic.png">');
  r.link('page', page);
  assert.ok(r.card('page').content!.missing?.some((m) => m.ref === 'pic.png'));
  await settle();
  rmSync(path.join(r.folder, 'pic.png'), { recursive: true });
  writeFileSync(path.join(r.folder, 'pic.png'), PNG);
  await waitFor(() => Object.keys(r.card('page').content!.files).includes('pic.png'));
});

test("the owner's Markdown edit is refused for a file that only looks like it's in a card folder", (t) => {
  const r = rig(t);
  const elsewhere = path.join(r.work, 'elsewhere');
  mkdirSync(elsewhere);
  writeFileSync(path.join(elsewhere, 'plan.md'), '# Theirs');
  // A folder in the card folder that is really somewhere else.
  symlinkSync(elsewhere, path.join(r.folder, 'sub'));
  const viaSub = path.join(r.folder, 'sub', 'plan.md');
  r.link('sub', viaSub);
  const write = (card: string, file: string, bases: string[]) => r.store.writeLinkedMarkdown({ card, baseLink: { path: file, author: PIXEL }, baseHash: sha(file), markdown: '# Mine' }, bases);
  assert.equal(write('sub', viaSub, floorCardBases(r.checkout)).status, 403);
  assert.equal(readFileSync(path.join(elsewhere, 'plan.md'), 'utf8'), '# Theirs');

  // A working folder whose card root is redirected out of it.
  const other = path.join(r.root, 'other');
  mkdirSync(path.join(other, '.droid-office'), { recursive: true });
  mkdirSync(path.join(r.work, 'cards', 'w1'), { recursive: true });
  writeFileSync(path.join(r.work, 'cards', 'w1', 'plan.md'), '# Redirected');
  symlinkSync(path.join(r.work, 'cards'), path.join(other, '.droid-office', 'cards'));
  const viaRoot = path.join(other, '.droid-office', 'cards', 'w1', 'plan.md');
  r.link('root', viaRoot);
  assert.equal(write('root', viaRoot, floorCardBases(r.checkout, [other])).status, 403);
  assert.equal(readFileSync(path.join(r.work, 'cards', 'w1', 'plan.md'), 'utf8'), '# Redirected');
  assert.equal(isCardFilePath(viaSub, [r.checkout]), false);
  assert.equal(isCardFilePath(viaRoot, [other]), false);

  // A base named through a symlink still counts: what matters is where the file really is.
  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan');
  r.link('md', md);
  const alias = path.join(r.root, 'alias');
  symlinkSync(r.checkout, alias);
  assert.equal(write('md', md, [alias]).status, 200);
  assert.equal(readFileSync(md, 'utf8'), '# Mine');
});

test('previews and report images count card files only in a working folder the office makes', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-card-roots-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inState = path.join(root, '.droid-office', 'whiteboard', '.droid-office', 'cards', 'w1', 'shot.png');
  assert.equal(isPrivateMachinePath(inState), true);
  assert.equal(isPrivateMachinePath(path.join(root, '.droid-office', 'worktrees', 'tree', '.droid-office', 'cards', 'w1', 'plan.md')), false);
  assert.equal(isPrivateMachinePath(path.join(root, '.droid-office', 'orchestrator', '.droid-office', 'cards', 'orchestrator', 'plan.md')), false);
  assert.equal(isPrivateMachinePath(path.join(root, '.droid-office', 'worktrees', 'tree', '.droid-office', 'scrollback', '.droid-office', 'cards', 'w1', 'x.md')), true);

  const images = new OfficeImageStore(path.join(root, 'office-data'));
  const drops = new DropStore(path.join(root, '.droid-office'));
  const whiteboard = new WhiteboardStore(root);
  t.after(() => whiteboard.stop());
  mkdirSync(path.dirname(inState), { recursive: true });
  writeFileSync(inState, PNG);
  const own = path.join(ensureCardFolder(root, 'w1'), 'shot.png');
  writeFileSync(own, PNG);
  const ingest = (file: string) => images.ingestWorkerReportImages({ explicit: [file], cwd: root, floorDir: root, workerId: 'w1', drops, whiteboard });
  assert.equal(ingest(own).ok, true);
  const refused = ingest(inState);
  assert.ok(!refused.ok && /internal \.droid-office state files/.test(refused.error));
});

test("the owner's Markdown edit the board can't hold is refused before the file is touched", (t) => {
  const r = rig(t);
  const md = path.join(r.folder, 'plan.md');
  writeFileSync(md, '# Plan');
  r.link('md', md);
  // Fill the floor's storage to a few bytes short of its limit with sparse files the board holds.
  const blobs = path.join(r.checkout, '.droid-office', 'whiteboard', 'blobs');
  const used = () => {
    const seen = new Map<string, number>();
    for (const c of r.store.board.cards) for (const f of Object.values(c.content?.files ?? {})) seen.set(f.hash, f.size);
    return [...seen.values()].reduce((a, b) => a + b, 0);
  };
  const page = Buffer.from('<!doctype html><p>filler</p>');
  const pageHash = createHash('sha256').update(page).digest('hex');
  writeFileSync(path.join(blobs, pageHash), page);
  for (let i = 0; used() + page.length < MAX_FLOOR_BYTES - 64; i++) {
    const size = Math.min(MAX_CARD_BYTES - 1024, MAX_FLOOR_BYTES - 64 - used() - page.length);
    const hash = createHash('sha256').update(`filler ${i}`).digest('hex');
    writeFileSync(path.join(blobs, hash), '');
    truncateSync(path.join(blobs, hash), size);
    const files = { 'index.html': { hash: pageHash, size: page.length, mime: 'text/html; charset=utf-8' }, 'fill.bin': { hash, size, mime: 'application/octet-stream' } };
    assert.equal(r.apply(OWNER_AUTHOR, { op: 'card.create', card: `fill-${i}`, kind: 'html', title: `Fill ${i}`, content: { entry: 'index.html', files } }).kind, 'ack');
  }
  const out = r.store.writeLinkedMarkdown({ card: 'md', baseLink: { path: md, author: PIXEL }, baseHash: sha(md), markdown: '# Plan\n\nA longer plan than the board has room for.\n' }, floorCardBases(r.checkout));
  assert.equal(out.status, 409, JSON.stringify(out));
  assert.match(out.error!, /limit per floor/);
  assert.equal(readFileSync(md, 'utf8'), '# Plan');
  assert.deepEqual(readdirSync(r.folder), ['plan.md']);
});

test("a worker hired into a worktree gets its card folder before it starts, and an adopting restart makes a lost one again, both out of git's sight", async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  git(f.root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(f.root, '.gitignore'), 'data/\nbin/\nhome/\nconfig/\nxdg-*/\n*.jsonl\n');
  git(f.root, 'add', '.gitignore');
  git(f.root, 'commit', '-qm', 'init');
  const cardsIn = (status: string) => status.split('\n').filter((l) => l.includes('/cards/') || l.endsWith('cards/'));

  const before = manager(f, []);
  await before.start();
  const hired = before.spawn('desk-1', 'test', 'write a plan', true);
  if (typeof hired === 'string') throw new Error(hired);
  const tree = path.join(f.root, hired.worktree!.path);
  const launch = (
    await waitUntil(
      () => launchesOf(f),
      (x) => x.length > 0,
      setupLaunchTimeout,
    )
  )[0];
  assert.ok(existsSync(cardFolder(tree, hired.id)), 'the card folder is there when the agent starts');
  writeFileSync(path.join(cardFolder(tree, hired.id), 'plan.md'), '# Plan');
  assert.equal(git(tree, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.deepEqual(cardsIn(git(f.root, 'status', '--porcelain', '--untracked-files=all')), []);

  const local = await hireInState(f, before, 'desk-2', 'floor-worker', 'working');
  rmSync(path.join(f.root, '.droid-office', 'cards'), { recursive: true, force: true });
  before.shutdown(true);
  const after = manager(f, []);
  t.after(() => after.shutdown());
  await after.start();
  assert.equal(launchesOf(f).length, 2, 'both terminals are adopted, not relaunched');
  assert.ok(existsSync(cardFolder(f.root, local.id)), 'the adopted worker has its card folder again');
  writeFileSync(path.join(cardFolder(f.root, local.id), 'plan.md'), '# Plan');
  assert.deepEqual(cardsIn(git(f.root, 'status', '--porcelain', '--untracked-files=all')), []);
  assert.equal(launch.env.workerId, hired.id);
});
