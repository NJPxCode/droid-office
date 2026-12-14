import './helpers/neutral-shell.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeCheckoutSafety, buildOtherFloorWorkers, formatOtherFloorWorkers, pickUniqueForkName, pickUniqueSeat, pickUniqueWorkerName, readHeadBranch, workerLocation } from '../src/server/floor-watch.js';
import { type OwnerFloor, roster } from '../src/server/office-mcp/owner.js';
import { NAMES } from '../src/server/workers.js';
import { nextFreeSeat } from '../src/shared/layout.js';
import type { WorkerInfo } from '../src/shared/protocol.js';
const makeWorker = (id: string, name: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id,
  name,
  kind: 'agent',
  deskId: 'desk-1',
  color: '#ff6600',
  status: 'working',
  acked: true,
  createdAt: 1000,
  createdBy: 'Owner',
  cols: 100,
  rows: 30,
  open: false,
  ...extra,
});
test('readHeadBranch, workerLocation and analyzeCheckoutSafety detect shared trees and main-branch writers', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'floor-watch-unit-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const repo = path.join(root, 'survive');
  void (mkdirSync(repo, { recursive: true }), execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo }), execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo }));
  void (execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo }), writeFileSync(path.join(repo, 'README.md'), 'hello\n'), execFileSync('git', ['add', 'README.md'], { cwd: repo }));
  void (execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo }), assert.deepEqual(readHeadBranch(repo), { found: true, branch: 'main' }));
  const wtRel = path.join('.droid-office', 'worktrees', 'nibble-1234');
  const wtAbs = path.join(repo, wtRel);
  void (execFileSync('git', ['worktree', 'add', '-q', '-b', 'office/nibble-1234', wtAbs, 'HEAD'], { cwd: repo }), assert.deepEqual(readHeadBranch(wtAbs), { found: true, branch: 'office/nibble-1234' }));
  const plain = path.join(root, 'notes');
  void (mkdirSync(plain, { recursive: true }), assert.deepEqual(readHeadBranch(plain), { found: false }));
  const w1 = makeWorker('w1', 'Pixel', { deskId: 'desk-1', status: 'working' });
  const w2 = makeWorker('w2', 'Nova', { deskId: 'desk-2', status: 'idle' });
  const w3 = makeWorker('w3', 'Nibble', { deskId: 'desk-3', status: 'working', worktree: { path: wtRel, branch: 'office/nibble-1234', base: 'abc' } });
  const asleep = makeWorker('w4', 'Sprocket', { deskId: 'desk-4', status: 'exited' });
  const shell = makeWorker('w5', 'Sandy 🐚', { deskId: 'desk-5', kind: 'shell', status: 'working' });
  const floorCtx = { id: 'survive', name: 'survive', dir: repo, baseBranch: 'main' };
  assert.deepEqual(workerLocation(w1, floorCtx), { cwd: path.resolve(repo), branch: 'main', sharedCheckout: true });
  assert.deepEqual(workerLocation(w3, floorCtx), { cwd: path.resolve(wtAbs), branch: 'office/nibble-1234' });
  const safety = analyzeCheckoutSafety([
    { ...floorCtx, workers: [w1, w2, w3, asleep, shell] },
    { id: 'home', name: 'Home', dir: plain, plain: true, workers: [makeWorker('h1', 'Byte'), makeWorker('h2', 'Bolt')] },
  ]);
  void (assert.equal(safety.warnings.length, 2, 'one shared_tree warning and one on_main_branch warning on git floor; none on plain floor'), assert.equal(safety.warnings[0].kind, 'shared_tree'));
  void (assert.match(safety.warnings[0].message, /Pixel \(w1\), Nova \(w2\) share working tree .* without isolated worktrees on main/), assert.equal(safety.warnings[1].kind, 'on_main_branch'));
  void (assert.match(safety.warnings[1].message, /Pixel \(w1\), Nova \(w2\) are on main in shared checkout/), assert.equal(safety.perWorker.get('w3'), undefined, 'isolated worktree on feature branch has no warning'));
  void (assert.equal(safety.perWorker.get('w4'), undefined, 'exited worker does not count as live writer'), assert.equal(safety.perWorker.get('w5'), undefined, 'shell does not count as agent writer'));
  const others = buildOtherFloorWorkers({ ...floorCtx, workers: [w1, w2, w3] }, 'grokbot', new Set(['w3']));
  assert.deepEqual(
    others.map((o) => [o.id, o.sharedCheckout, o.branch]),
    [
      ['w1', true, 'main'],
      ['w2', true, 'main'],
    ],
  );
  assert.match(formatOtherFloorWorkers(others, false).join('\n'), /call team_watch to follow[\s\S]*Pixel \(w1\).*\(no worktree\), branch main.*Warning:/);
});
test('pickUniqueWorkerName, pickUniqueForkName and pickUniqueSeat avoid live names and desks across floors', () => {
  assert.equal(pickUniqueWorkerName(NAMES, [], ['Pixel', 'Byte'], ['Pixel', 'Byte', 'Nova']), 'Nibble');
  const allExceptPixelAsleep = NAMES.slice(1);
  void (assert.equal(pickUniqueWorkerName(NAMES, [], ['Pixel'], NAMES), 'Byte'), assert.ok(allExceptPixelAsleep.includes('Byte')));
  void (assert.equal(pickUniqueWorkerName(NAMES, ['Worker 1'], [...NAMES, 'Worker 2'], []), 'Worker 3'), assert.equal(pickUniqueForkName('Pixel', [], ['Pixel ⑂'], ['Pixel ⑂ 2']), 'Pixel ⑂ 3'));
  const seat = pickUniqueSeat(
    (taken) => nextFreeSeat(taken),
    (id) => id === 'desk-1',
    (id) => id === 'desk-2',
  );
  assert.equal(seat?.id, 'desk-3');
  const fallback = pickUniqueSeat(
    (taken) => nextFreeSeat(taken),
    (id) => id !== 'desk-2',
    (id) => id === 'desk-2',
  );
  assert.equal(fallback?.id, 'desk-2');
});
test('roster helper preserves backwards-compatible worktree shape while adding cwd, branch and warnings', () => {
  const floors: OwnerFloor[] = [
    {
      id: 'f1',
      name: 'survive',
      dir: '/tmp/fake-survive',
      branch: 'main',
      baseBranch: 'main',
      watchedBy: (lead, wid) => lead === 'grok' && wid === 'w1',
      workers: [makeWorker('w1', 'Pixel', { deskId: 'desk-1', status: 'working' }), makeWorker('w2', 'Nova', { deskId: 'desk-2', status: 'working' })],
    },
  ];
  const out = roster(floors, 'grok');
  void (assert.equal(out[0].watching, true), assert.equal(out[0].cwd, path.resolve('/tmp/fake-survive')), assert.equal(out[0].branch, 'main'), assert.equal(out[0].sharedCheckout, true));
  assert.equal(out[0].warnings?.length, 2);
});
