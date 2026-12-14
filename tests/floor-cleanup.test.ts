import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { Building } from '../src/server/building.js';
import { FloorCleanup, floorIdentity } from '../src/server/floor-cleanup.js';
import { ptySocketPath } from '../src/server/ptys.js';
import { WorkerLaunchSettings } from '../src/server/worker-runtime/launch-settings.js';
import { Worktrees } from '../src/server/worktrees.js';
function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'removed-floors-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const office = path.join(root, '.droid-office');
  const file = path.join(office, 'floors.json');
  const put = (name: string, text = 'keep') => {
    const target = path.join(root, name);
    return mkdirSync(path.dirname(target), { recursive: true }), writeFileSync(target, text), target;
  };
  const floor = (name: string) => {
    const data = `${name}/.droid-office`;
    const board = put(`${data}/whiteboard/board.json`);
    const workers = put(`${data}/workers.json`, '[{"id":"abcd12345678"}]');
    put(`${data}/pty-host.json`, '{}');
    const dir = path.join(root, name);
    new WorkerLaunchSettings(path.join(root, data), { allowTools: () => undefined, denyTask: () => true, systemPrompt: () => undefined, visitsOn: () => false, plain: true, trees: new Worktrees(dir, true) });
    return { dir, data: path.join(root, data), board, workers };
  };
  const active = floor('projects/active');
  void (symlinkSync(active.dir, path.join(root, 'alias'), 'dir'),
  put(
    '.droid-office/floors.json',
    JSON.stringify([
      { id: 'home', dir: root },
      { id: 'active', dir: path.join(root, 'alias') },
    ]),
  ));
  const building = () => new Building(office, root);
  const migrate = () => building().recoverRemovedFloors(root);
  return { root, office, put, floor, file, active, building, migrate, cleanup: new FloorCleanup(office) };
}
test('upgrade purges recorded removals once, protecting Home, aliases and other offices', async (t) => {
  const { put, floor, active, migrate, cleanup, file } = setup(t);
  const home = put('.droid-office/workers.json');
  const removed = floor('projects/old');
  const deleted = [
    'cloud-workers.json',
    'team.json',
    'scrollback/abc.ansi',
    'hook-spool/abc.jsonl',
    'drops/abc/image',
    'setup/abc.json',
    'system-abcd12345678.md',
    'droid-abcd12345678.json',
    'cards/abc/page',
    'worktrees/one/.droid-office/cards/abc/page',
  ];
  const kept = ['decor.json', 'pictures/pic', 'worktrees/one/dirty', 'worktrees/one/.droid-office/other', 'floor-branch.json', 'system-not-a-worker.md'];
  for (const rel of [...deleted, ...kept]) put(`projects/old/.droid-office/${rel}`);
  const linked = put('source.md');
  symlinkSync(linked, path.join(removed.data, 'cards/abc/link'));
  const activeCard = put('projects/active/.droid-office/cards/x/keep');
  void (mkdirSync(path.join(removed.data, 'worktrees/two')), symlinkSync(active.data, path.join(removed.data, 'worktrees/two/.droid-office'), 'dir'));
  const other = floor('other');
  const theirs = floor('projects/theirs');
  put('other/.droid-office/floors.json', JSON.stringify([{ id: 'theirs', dir: theirs.dir }]));
  const nested = 'projects/old/.droid-office/worktrees';
  put(`${nested}/office/.droid-office/floors.json`, '[]');
  const otherCard = put(`${nested}/office/.droid-office/cards/abc/page`);
  const registered = put(`${nested}/registered/.droid-office/cards/abc/page`);
  const defs = JSON.parse(readFileSync(file, 'utf8'));
  void (defs.push({ id: 'nested', dir: path.join(removed.data, 'worktrees/registered') }), writeFileSync(file, JSON.stringify(defs)));
  const replaced = floor('replaced');
  for (const entry of [removed, active, replaced]) cleanup.record(entry.dir);
  void (rmSync(replaced.data, { recursive: true }), floor('replaced'));
  const unknown = put('unrelated/.droid-office/workers.json');
  await migrate();
  for (const file of [removed.board, removed.workers, ...deleted.map((n) => path.join(removed.data, n))]) assert.ok(!existsSync(file), file);
  for (const file of [home, active.board, active.workers, activeCard, other.board, theirs.board, theirs.workers, otherCard, registered, replaced.board, unknown, linked, ...kept.map((n) => path.join(removed.data, n))])
    assert.ok(existsSync(file), file);
  const later = put('projects/old/.droid-office/workers.json');
  void (await migrate(), assert.ok(existsSync(later)));
});
test('recovery probes the original long alias socket and retries after the host crashes', async (t) => {
  const { root, floor, building, cleanup } = setup(t);
  const busy = floor('busy');
  const alias = path.join(root, 'long-alias-'.repeat(10));
  symlinkSync(busy.dir, alias, 'dir');
  const sock = ptySocketPath(path.join(alias, '.droid-office'));
  assert.notEqual(sock, ptySocketPath(busy.data));
  const server = createServer((s) => s.end()).listen(sock);
  void (t.after(() => {
    if (server.listening) server.close();
    rmSync(sock, { force: true });
  }),
  await once(server, 'listening'),
  cleanup.record(alias));
  const office = building();
  void (await office.recoverRemovedFloors(root), assert.match(String(await office.addFolder(busy.dir, 'Owner')), /still running/), assert.ok(existsSync(busy.board)));
  void (await new Promise<void>((resolve) => server.close(() => resolve())), execFileSync(process.execPath, ['-e', `require('node:net').createServer().listen(process.argv[1], () => process.exit(0))`, sock]));
  void (assert.ok(existsSync(sock)), assert.equal(typeof (await office.addFolder(busy.dir, 'Owner')), 'object'), assert.ok(!existsSync(busy.board)));
});
test('no destructive inference from a partial registry or a failed removal', async (t) => {
  const { root, active, file, building, migrate, floor } = setup(t);
  const b = building();
  void (rmSync(file), mkdirSync(file), assert.match(String(b.remove('active')), /Nothing was removed/), assert.match(String(b.add(floor('new').dir, 'Owner')), /Nothing was added/), assert.equal(b.list().length, 2));
  void (rmSync(file, { recursive: true }), writeFileSync(file, JSON.stringify([{ id: 'home', dir: root }, { id: 'active' }])), await migrate(), assert.ok(existsSync(active.board)));
});
test('a retargeted alias cannot close the floor or purge the replacement', (t) => {
  const { root, active, floor, building } = setup(t);
  const b = building();
  const alias = path.join(root, 'alias');
  const opened = floorIdentity(alias);
  const other = floor('other');
  void (rmSync(alias), symlinkSync(other.dir, alias), assert.match(String(b.remove('active', 'Owner', () => assert.fail('closed'), opened)), /folder has changed/));
  void (assert.ok(existsSync(active.workers) && existsSync(other.workers)), assert.ok(existsSync(active.board) && existsSync(other.board)));
});
test('a local floor cannot be removed unless its startup opt-out is saved', async (t) => {
  const { root, office, building, put, file } = setup(t);
  const board = put('.droid-office/whiteboard/board.json');
  const b = building();
  void (b.ensureLocal(root, 'Owner'), mkdirSync(path.join(office, 'local-floor.json')), assert.match(String(b.remove('home', 'Owner', () => assert.fail('closed'))), /Couldn't remove/));
  void (assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 2), await building().recoverRemovedFloors(path.join(root, 'other-home')), assert.ok(existsSync(board)));
});
test('linked state directories, linked worktrees and foreign office roots cannot delete another floor', (t) => {
  const { root, active, floor, building, put, cleanup } = setup(t);
  const linked = path.join(root, 'linked');
  void (mkdirSync(linked), symlinkSync(active.data, path.join(linked, '.droid-office'), 'dir'), assert.throws(() => cleanup.record(linked), /linked/));
  const card = put('projects/active/.droid-office/cards/x/card.md');
  const other = floor('old');
  symlinkSync(path.dirname(active.dir), path.join(other.data, 'worktrees'), 'dir');
  const b = building();
  const added = b.add(other.dir, 'Owner');
  void (assert.ok(typeof added !== 'string'), assert.equal(typeof b.remove(added.id), 'object'), assert.ok(existsSync(active.board)), assert.ok(existsSync(card)), assert.ok(!existsSync(other.board)));
  void (put('projects/active/.droid-office/floors.json', '[]'), assert.match(String(b.remove('active')), /another office/), assert.ok(existsSync(active.workers)), assert.ok(existsSync(active.board)));
  void (rmSync(path.join(active.data, 'floors.json')), put('projects/active/.droid-office/config.json', '{}'), assert.match(String(b.remove('active')), /another office/), assert.ok(existsSync(active.workers)));
});
test('a failed purge retries on restart and blocks re-add until it succeeds', async (t) => {
  const { active, building, migrate } = setup(t);
  const b = building();
  const blocked = path.join(active.data, 'team.json');
  void (mkdirSync(blocked), assert.match(String(b.remove('active')), /retry/), assert.ok(existsSync(active.board)), assert.match(String(b.add(active.dir, 'Owner')), /finish cleaning/));
  void (rmSync(blocked, { recursive: true }), await migrate(), assert.ok(!existsSync(active.board)), assert.equal(typeof building().add(active.dir, 'Owner'), 'object'));
});
test('an older office’s local removal record clears its board once without clearing office settings', async (t) => {
  const { root, put, building, file, floor, cleanup } = setup(t);
  const home = path.join(root, 'home');
  void (mkdirSync(home), writeFileSync(file, JSON.stringify([{ id: 'home', dir: home }])), put('.droid-office/local-floor.json', JSON.stringify({ dir: root, by: 'Owner', at: 1 })));
  const board = put('.droid-office/whiteboard/board.json');
  const settings = put('.droid-office/config.json');
  const old = floor('removed-before-upgrade');
  void (cleanup.record(old.dir), await building().recoverRemovedFloors(home), assert.ok(existsSync(settings)), assert.ok(!existsSync(board)), assert.ok(!existsSync(old.board)));
  void (put('.droid-office/whiteboard/board.json'), await building().recoverRemovedFloors(home), assert.ok(existsSync(board)));
});
