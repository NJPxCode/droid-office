import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVoiceOfficeSnapshot, matchFloor, readVoiceTerminal, stopVoiceWork, trimTerminal, type VoiceOfficeSource } from '../src/server/voice-office.js';
import { ORCHESTRATOR_ID, type MissionControlState } from '../src/shared/mission-control.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

function worker(overrides: Partial<WorkerInfo> & { id: string; name: string }): WorkerInfo {
  return { kind: 'agent', deskId: 'd1', color: '#fff', status: 'working', acked: true, createdBy: 'owner', createdAt: 1, cols: 100, rows: 30, open: true, ...overrides };
}
function mission(o: Partial<WorkerInfo> = {}): MissionControlState {
  return {
    orchestrator: { settings: { on: true }, agent: { worker: worker({ id: ORCHESTRATOR_ID, name: 'Orchestrator', status: 'idle', ...o }), team: [] }, team: [], choice: {} },
    bots: [],
  };
}
type Rig = VoiceOfficeSource & { interrupts: number; cancels: string[] };
function rig(opts: { tails?: Record<string, string>; mission?: MissionControlState; cancel?: boolean; interrupt?: boolean } = {}): Rig {
  const tails = opts.tails ?? {};
  const r: Rig = {
    interrupts: 0,
    cancels: [],
    now: () => 10_000,
    mission: () => opts.mission ?? mission(),
    floors: () => [
      {
        id: 'f-office',
        name: 'droid-office',
        branch: 'main',
        workers: [
          worker({ id: 'w-kai', name: 'Kai', status: 'working', activity: 'Execute: npm test', task: { name: 'Voice escalation', summary: 'Switch voice tools' }, lead: ORCHESTRATOR_ID }),
          worker({ id: 'w-luna', name: 'Luna', status: 'done', title: 'Fix login redirect', task: { name: 'Fix login redirect', summary: 'Long summary nobody needs' }, activity: 'Idle' }),
          worker({ id: 'w-sh', name: 'zsh', kind: 'shell', status: 'working' }),
        ],
      },
      {
        id: 'f-web',
        name: 'Website Redesign',
        branch: 'feat/hero',
        workers: [
          worker({ id: 'w-kai-2', name: 'Kai', status: 'needs_input', ask: { kind: 'permission', tool: 'Execute', command: 'rm -rf dist' } }),
          worker({ id: 'w-nyxie', name: 'Nyxie', status: 'working' }),
          worker({ id: 'w-cloud', name: 'Cloudy', kind: 'cloud', status: 'working', cloud: { sessionId: 'c1', url: 'https://example.com' } as WorkerInfo['cloud'] }),
        ],
      },
    ],
    tail: (id) => tails[id],
    interrupt: () => (r.interrupts++, opts.interrupt ?? true),
    cancelTurn: (id, floorId) => (r.cancels.push(`${floorId}:${id}`), opts.cancel ?? true),
  };
  return r;
}

test('check_office lists agent workers only, without floor ids, compacting idle and stopped workers', () => {
  const m = mission({ status: 'working', activity: 'droid-office__team_hire', workingSince: 3_000 });
  const snap = buildVoiceOfficeSnapshot(rig({ mission: m }));
  assert.ok(!('error' in snap));
  assert.deepEqual(snap.orchestrator, { status: 'working', doing: 'Hiring a worker', workingForSeconds: 7 });
  assert.deepEqual(snap.floors[0], {
    name: 'droid-office',
    branch: 'main',
    workers: [
      { name: 'Kai', status: 'working', title: 'Voice escalation', summary: 'Switch voice tools', doing: 'Running a command', team: true },
      { name: 'Luna', status: 'turn ended', title: 'Fix login redirect' },
    ],
  });
  assert.equal(JSON.stringify(snap).includes('f-office'), false, 'no internal floor id');
  assert.equal(JSON.stringify(snap).includes('zsh'), false, 'no shells');
  assert.deepEqual(snap.floors[1].workers[0], { name: 'Kai', status: 'waiting for the owner', waitingOn: 'permission to use Execute (rm -rf dist)' });
});
test('the Orchestrator’s waitingOn is the plain fact of what it waits on', () => {
  const snap = buildVoiceOfficeSnapshot(rig({ mission: mission({ status: 'needs_input', ask: { kind: 'question', questions: [{ question: 'Which target?', options: ['Staging', 'Prod'], multiSelect: false }] } }) }));
  assert.ok(!('error' in snap));
  assert.deepEqual(snap.orchestrator, { status: 'waiting for the owner', waitingOn: 'Which target? Options: Staging; Prod.' });
});
test('floors match by name, id, spoken number or a unique part of a name', () => {
  const floors = rig().floors();
  const names = (ref: string) => matchFloor(floors, ref).map((f) => f.name);
  for (const ref of ['droid-office', 'F-OFFICE', '1', 'floor 1', 'floor one', 'the first floor', 'office']) assert.deepEqual(names(ref), ['droid-office'], ref);
  for (const ref of ['2', 'Floor Two', 'second', '2nd floor', 'website', 'redesign floor']) assert.deepEqual(names(ref), ['Website Redesign'], ref);
  for (const ref of ['3', 'floor three', 'e', '']) assert.deepEqual(names(ref), [], `${ref} matches nothing`);
  const missing = buildVoiceOfficeSnapshot(rig(), 'mobile');
  assert.ok('error' in missing);
  assert.match(missing.error, /No open floor matches mobile\. Open floors: 1\. droid-office, 2\. Website Redesign\./);
  const one = buildVoiceOfficeSnapshot(rig(), 'floor two');
  assert.ok(!('error' in one));
  assert.deepEqual(
    one.floors.map((f) => f.name),
    ['Website Redesign'],
  );
});
test('terminal text is trimmed on whole lines to the cap and reports the lines it returns', () => {
  assert.deepEqual(trimTerminal('a\r\nb\n\n'), { terminal: 'a\nb', lines: 2 });
  assert.deepEqual(trimTerminal('  \n'), { terminal: '', lines: 0 });
  const line = 'y'.repeat(99);
  const long = trimTerminal(Array.from({ length: 60 }, (_, i) => `${i}:${line}`).join('\n'));
  assert.ok(long.terminal.length <= 4000 && long.truncated);
  assert.equal(long.terminal.split('\n').length, long.lines);
  assert.ok(long.terminal.startsWith(`${60 - long.lines}:`), 'starts on a whole line');
  assert.ok(long.terminal.endsWith(`59:${line}`));
  const one = trimTerminal('z'.repeat(5000));
  assert.deepEqual([one.terminal.length, one.lines, one.truncated, one.terminal.startsWith('…')], [4000, 1, true, true]);
});
test('read_terminal reaches agent workers and the Orchestrator, never shells, and asks which one when a name is ambiguous', () => {
  const r = rig({ tails: { 'w-luna': 'line 1\nline 2\n\n', 'w-kai': 'kai here', 'w-nyxie': 'nyx', [ORCHESTRATOR_ID]: 'orch output', 'w-sh': '$ ls' } });
  assert.deepEqual(readVoiceTerminal(r, 'Luna', undefined, 25), { worker: 'Luna', floor: 'droid-office', status: 'turn ended', title: 'Fix login redirect', terminal: 'line 1\nline 2', lines: 2 });
  const amb = readVoiceTerminal(r, 'Kai');
  assert.ok('error' in amb);
  assert.match(amb.error, /More than one worker named Kai: Kai on droid-office, Kai on Website Redesign/);
  const kai = readVoiceTerminal(r, 'kai', 'floor 1', 999);
  assert.ok(!('error' in kai));
  assert.equal(kai.terminal, 'kai here');
  const nyx = readVoiceTerminal(r, 'nyx');
  assert.ok(!('error' in nyx) && nyx.worker === 'Nyxie', 'a unique part of a name');
  const orch = readVoiceTerminal(r, 'Orchestrator');
  assert.ok(!('error' in orch) && orch.terminal === 'orch output');
  for (const name of ['zsh', 'shell', 'office-shell']) assert.ok('error' in readVoiceTerminal(r, name), name);
  assert.match((readVoiceTerminal(r, 'zsh') as { error: string }).error, /zsh is a shell/);
  assert.match((readVoiceTerminal(r, 'Cloudy') as { error: string }).error, /cloud worker without a local terminal/);
  assert.match((readVoiceTerminal(r, 'Nobody') as { error: string }).error, /No worker named Nobody in the office\. Workers: Kai \(droid-office\)/);
});
test('stop_work stops the Orchestrator’s working turn and refuses cleanly when it waits on the owner or rests', () => {
  const working = rig({ mission: mission({ status: 'working' }) });
  for (const name of [undefined, '', 'Orchestrator', 'yourself']) assert.deepEqual(stopVoiceWork(working, name), { stopped: 'Orchestrator', result: 'I stopped the Orchestrator’s current turn.' }, String(name));
  assert.equal(working.interrupts, 4);
  const asking = rig({ mission: mission({ status: 'needs_input', ask: { kind: 'permission', tool: 'Execute' } }) });
  assert.match((stopVoiceWork(asking) as { error: string }).error, /waiting on the owner’s answer on screen: answer or dismiss it there/);
  const idle = rig();
  assert.match((stopVoiceWork(idle) as { error: string }).error, /isn’t in the middle of a turn/);
  assert.equal(asking.interrupts + idle.interrupts, 0);
  assert.match((stopVoiceWork(rig({ mission: mission({ status: 'working' }), interrupt: false })) as { error: string }).error, /^Nothing was stopped/);
});
test('stop_work cancels a named agent worker’s turn on any floor, even while the Orchestrator waits on the owner', () => {
  const r = rig({ mission: mission({ status: 'needs_input', ask: { kind: 'permission', tool: 'Execute' } }) });
  assert.deepEqual(stopVoiceWork(r, 'Nyxie'), { stopped: 'Nyxie', floor: 'Website Redesign', result: 'I stopped Nyxie’s current turn on Website Redesign. Nyxie is still hired.' });
  assert.deepEqual(stopVoiceWork(r, 'kai', '1'), { stopped: 'Kai', floor: 'droid-office', result: 'I stopped Kai’s current turn on droid-office. Kai is still hired.' });
  assert.deepEqual(r.cancels, ['f-web:w-nyxie', 'f-office:w-kai']);
  const refusals: [string | undefined, string | undefined, RegExp][] = [
    ['Kai', undefined, /^Nothing was stopped\. More than one worker named Kai/],
    ['Kai', 'website', /^Nothing was stopped\. Kai on Website Redesign is waiting on an answer on screen/],
    ['Luna', undefined, /^Nothing was stopped\. Luna on droid-office isn’t working \(turn ended\)/],
    ['zsh', undefined, /^Nothing was stopped\. zsh is a shell/],
    ['Cloudy', undefined, /^Nothing was stopped\. Cloudy on Website Redesign is a cloud worker/],
    ['Nobody', undefined, /^Nothing was stopped\. No worker named Nobody/],
    ['Kai', 'floor 9', /^Nothing was stopped\. No open floor matches floor 9/],
  ];
  for (const [name, floor, why] of refusals) assert.match((stopVoiceWork(r, name, floor) as { error: string }).error, why, `${name} ${floor}`);
  assert.equal(r.cancels.length, 2, 'no refusal cancels anything');
  assert.match((stopVoiceWork(rig({ cancel: false }), 'Nyxie') as { error: string }).error, /couldn’t be cancelled right now/);
});
