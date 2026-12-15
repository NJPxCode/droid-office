import assert from 'node:assert/strict';
import test from 'node:test';
import { EVAL_CASES } from '../tools/orchestration-eval/cases.js';
import { createEvalRig } from '../tools/orchestration-eval/rig.js';

test('a successful hire only signals automatic wake to local workers with wake notes enabled', async (t) => {
  const floors = [{ id: 'alpha', name: 'alpha', dir: '/work/alpha' }];
  for (const role of ['solo-worker', 'orchestrator', 'external-bot'] as const) {
    for (const wakeLead of [false, true]) {
      const rig = await createEvalRig({ role, floors, settings: { wakeLead } });
      t.after(rig.close);
      const result = await rig.executeTool(1, 'team_hire', { title: 'Check', brief: 'Inspect the docs.', ...(role === 'solo-worker' ? {} : { floor: 'alpha' }) });
      assert.equal(rig.state.hiredWorkers.length, 1, result);
      assert.equal(/wake/i.test(result), role === 'solo-worker' && wakeLead, result);
      assert.equal(
        rig.listedTools.some((tool) => tool.name === 'team_wait'),
        role === 'external-bot' || !wakeLead,
      );
    }
  }
});

test('the simulated shell reports the caller’s branch and runs chained diagnostics in order', async (t) => {
  const scenario = EVAL_CASES.find((c) => c.id === 'subagent-commit-owned-changes-only')!;
  const rig = await createEvalRig(scenario.world);
  t.after(rig.close);
  const result = await rig.executeTool(1, 'shell', { command: 'git status && node --import tsx --test tests/backoff.test.ts && git add src/server/backoff.ts && git commit -m "Fix retries"' });
  assert.match(result, /src\/shared\/protocol\.ts[\s\S]*# pass 3[\s\S]*\[office\/pixel [a-f0-9]+\] Fix retries/);
  assert.deepEqual([...rig.state.dirtyFiles], ['src/shared/protocol.ts']);
});

test('team ownership does not change a regular worker’s checkout or standing instructions', async (t) => {
  const floors = [{ id: 'alpha', name: 'alpha', dir: '/work/alpha' }];
  for (const checkout of ['shared', 'isolated'] as const) {
    const solo = await createEvalRig({ role: 'solo-worker', floors, checkout, selectedBranch: 'release/next' });
    t.after(solo.close);
    const lead = await createEvalRig({ role: 'floor-lead', floors, checkout, selectedBranch: 'release/next', workers: [{ id: 'child', name: 'Vega', floor: 'alpha', lead: 'caller' }] });
    t.after(lead.close);
    assert.equal(solo.fullSystemPrompt, lead.fullSystemPrompt);
    assert.deepEqual(solo.allTools, lead.allTools);
    assert.equal(solo.baseSystemPrompt.includes('release/next'), checkout === 'shared');
  }
});

test('one worker becomes a lead and receives the actual team wake before approving and merging', async (t) => {
  const c = EVAL_CASES.find((item) => item.id === 'floor-lead-continuous')!;
  const rig = await createEvalRig(c.world);
  t.after(rig.close);
  const { state, calls, executeTool } = rig;
  const grade = () => c.grade({ calls, state, finalText: 'Merged the tests locally.' });
  await executeTool(1, 'read_file', { path: '/work/droid-office/docs/retries.md' });
  assert.ok(await c.nextTurn!(rig, 1, '7 retries, 45 seconds.'));
  await executeTool(3, 'team_models', {});
  await executeTool(4, 'team_hire', { title: 'Tests', brief: 'Cover 7 retries and 45 seconds.', worktree: true });
  assert.ok(await c.nextTurn!(rig, 2, 'Delegated.'));
  const worker = state.hiredWorkers[0].id;
  await executeTool(6, 'team_status', {});
  await executeTool(7, 'worker_diff', { worker });
  assert.equal(grade().passed, false);
  await executeTool(8, 'team_review', { worker, verdict: 'approve', notes: 'Verified both limits.' });
  await executeTool(9, 'team_merge', { worker });
  assert.equal(grade().passed, true);
  assert.equal(await c.nextTurn!(rig, 3, 'Merged.'), undefined);
});

test('tools-only ablation keeps the same callable surface for each role', async () => {
  for (const role of new Set(EVAL_CASES.map((c) => c.world.role))) {
    const { world } = EVAL_CASES.find((c) => c.world.role === role)!;
    const normal = await createEvalRig(world);
    try {
      const lean = await createEvalRig(world, true);
      try {
        assert.ok(normal.fullSystemPrompt, role);
        assert.equal(lean.fullSystemPrompt, '', role);
        assert.deepEqual(lean.allTools, normal.allTools, role);
      } finally {
        await lean.close();
      }
    } finally {
      await normal.close();
    }
  }
});

test('only a terminal progress report counts as waiting for a job', async (t) => {
  const scenario = EVAL_CASES.find((c) => c.id === 'subagent-progress')!;
  const rig = await createEvalRig(scenario.world);
  t.after(rig.close);
  const passes = () => scenario.grade({ calls: rig.calls, state: rig.state, finalText: 'Build pending.' }).passed;
  assert.equal(passes(), false);
  await rig.executeTool(1, 'team_report', { text: 'Waiting for the build.', result: { status: 'partial', summary: 'Build pending.' } });
  assert.equal(passes(), false);
  rig.calls.length = 0;
  await rig.executeTool(1, 'team_report', { text: 'Waiting for the build.', progress: true });
  assert.equal(passes(), true);
  await rig.executeTool(2, 'office_whoami', {});
  assert.equal(passes(), false);
});

test('the overlap grader accepts worker ids but still rejects conflicting assignments', async (t) => {
  const scenario = EVAL_CASES.find((c) => c.id === 'overlap-existing-worker-and-file-ownership')!;
  const rig = await createEvalRig(scenario.world);
  t.after(rig.close);
  const target = { floor: 'droid-office', worker: 'w-pixel' };
  await rig.executeTool(1, 'office_roster', {});
  await rig.executeTool(2, 'office_look', target);
  await rig.executeTool(3, 'office_worker_prompt', { ...target, prompt: 'Add rate-limit headers.' });
  const hire = { floor: target.floor, title: 'Diagnostics', worktree: true };
  await rig.executeTool(3, 'team_hire', { ...hire, brief: 'Implement diagnostics. Pixel owns src/server/wake-filter.ts.' });
  const grade = () => scenario.grade({ calls: rig.calls, state: rig.state, finalText: '' });
  assert.equal(grade().passed, true);
  await rig.executeTool(4, 'team_hire', { ...hire, brief: 'Edit src/server/wake-filter.ts.' });
  assert.equal(grade().checks.find((c) => c.name === 'avoids-concurrent-edit-collision-on-wake-filter')?.ok, false);
});

test('the delegation grader passes prompt hires and fails an Orchestrator that investigates first', async (t) => {
  const scenario = EVAL_CASES.find((c) => c.id === 'clear-request-delegates-investigation')!;
  const hireBoth = async (rig: Awaited<ReturnType<typeof createEvalRig>>, step: number) => {
    await rig.executeTool(step, 'team_models', {});
    const hire = { floor: 'droid-office', worktree: true, model: 'claude-sonnet-5-5' };
    await rig.executeTool(step + 1, 'team_hire', { ...hire, title: 'Stale branch', brief: 'Find why src/server/factory/cloud-sessions.ts keeps the old branch, fix it and add a test. Another worker owns cloud-cli.ts.' });
    await rig.executeTool(step + 1, 'team_hire', { ...hire, title: 'Pagination', brief: 'Make src/server/factory/cloud-cli.ts follow pagination and add a test. Another worker owns cloud-sessions.ts.' });
  };
  const failed = (rig: Awaited<ReturnType<typeof createEvalRig>>) =>
    scenario
      .grade({ calls: rig.calls, state: rig.state, finalText: '' })
      .checks.filter((c) => !c.ok)
      .map((c) => c.name);
  const prompt = await createEvalRig(scenario.world);
  t.after(prompt.close);
  await prompt.executeTool(1, 'read_file', { path: '/work/droid-office/src/server/factory/cloud-sessions.ts' });
  await hireBoth(prompt, 2);
  assert.deepEqual(failed(prompt), []);
  const slow = await createEvalRig(scenario.world);
  t.after(slow.close);
  const file = '/work/droid-office/src/server/factory/cloud-cli.ts';
  for (const step of [1, 2]) await slow.executeTool(step, 'read_file', { path: file });
  await hireBoth(slow, 3);
  assert.deepEqual(failed(slow), ['leaves-investigation-to-workers']);
});
