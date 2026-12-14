import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Answers } from '../src/server/answers.js';
import { webhookWorkerFromMember } from '../src/server/grok-webhook.js';
import { createOfficeMcp, OFFICE_MCP_PATH, OFFICE_MCP_WORKER_HEADER, type OfficeMcpFloor } from '../src/server/office-mcp/index.js';
import type { roster, OwnerOffice } from '../src/server/office-mcp/owner.js';
import { RemoteOffice } from '../src/server/remote-office.js';
import { RemoteWorkers } from '../src/server/remote-workers.js';
import { Team, type TeamOptions, type TeamWorkers } from '../src/server/team.js';
import { Visits } from '../src/server/visits.js';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { WorkerLabels } from '../src/server/worker-labels.js';
import {
  buildWorkerInspection,
  slimWorkerInspection,
  describeTaskLabel,
  formatForgeLines,
  formatProviderQuotas,
  formatTaskTag,
  formatWorkerInspection,
  inspectModelStatus,
  inspectTerminalRetry,
  inspectWorkerForge,
  modelPlanName,
  shortIso,
  summarizeProviderQuotas,
  type WorkerRuntimeSnapshot,
} from '../src/server/worker-status.js';
import { WorkerManager } from '../src/server/workers.js';
import { ORCHESTRATOR_ID } from '../src/shared/mission-control.js';
import type { PipelinesState } from '../src/shared/pipelines.js';
import { SUBAGENT_DEFAULTS, type GhPull, type SubagentSettings, type WorkerInfo } from '../src/shared/protocol.js';
import type { ModelAvailability, ModelUsage } from '../src/shared/subscriptions.js';
import { todoItems } from '../src/shared/todos.js';
const SOL = 'custom:droidproxy:gpt-6.1-sol';
const OPUS = 'custom:droidproxy:opus-5-5';
const GROK = 'custom:droidproxy:grok-4.7';
const NOW = Date.parse('2026-04-17T22:00:00.000Z');
const makeWorker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id,
  name: id,
  kind: 'agent',
  deskId: 'desk-1',
  color: '#ee6018',
  status: 'working',
  acked: false,
  createdBy: 'test',
  createdAt: NOW - 120_000,
  cols: 100,
  rows: 30,
  open: false,
  ...extra,
});
test('todoItems parses PreToolUse numbered lists and PostToolUse structured arrays cleanly', () => {
  const fromString = todoItems({ todos: ['1. [completed] Inspect subscriptions control API', '2. [in_progress] Wire worker-status into office_look and team_status', `3. [pending] ${'x'.repeat(250)}`].join('\n') });
  assert.deepEqual(fromString, [
    { status: 'completed', content: 'Inspect subscriptions control API' },
    { status: 'in_progress', content: 'Wire worker-status into office_look and team_status' },
    { status: 'pending', content: `${'x'.repeat(199)}…` },
  ]);
  const fromArray = todoItems({
    todos: [
      { status: 'completed', content: '  Done step  ' },
      { status: 'completed', content: '   ' },
      { status: 'in_progress', content: 'Running step' },
      { status: 'unknown', content: 'Defaults to pending' },
    ],
  });
  assert.deepEqual(fromArray, [
    { status: 'completed', content: 'Done step' },
    { status: 'in_progress', content: 'Running step' },
    { status: 'pending', content: 'Defaults to pending' },
  ]);
  assert.deepEqual(todoItems({}), []);
});
test('terminal retry and model cooldown helpers distinguish real 429 cooldowns from tool output and thinking', () => {
  const retry = inspectTerminalRetry(['Thinking...', 'Retrying the model request (attempt 3/5)...', '─────────────────'], 'working', false);
  assert.deepEqual(retry, { retrying: true, attempt: 3, maxAttempts: 5, detail: 'Retrying the model request (attempt 3/5)...' });
  assert.equal(inspectTerminalRetry(['Retrying the model request (attempt 2)...'], 'working', true), undefined);
  assert.equal(inspectTerminalRetry(['Retrying the model request (attempt 2)...'], 'done', false), undefined);
  const proxyCooldown = inspectTerminalRetry(['{"error":{"code":"model_cooldown","message":"All credentials for model gpt-6.1-sol are cooling down","reset_time":"57m26s"}}'], 'working', false);
  void (assert.equal(proxyCooldown?.retrying, false), assert.match(proxyCooldown!.detail, /cooling down/i));
  const terminalExhausted = inspectTerminalRetry(['Usage is exhausted for the model request.'], 'done', false);
  void (assert.equal(terminalExhausted?.retrying, false), assert.match(terminalExhausted!.detail, /Usage is exhausted for the model request/));
  const resetAt = NOW + 57 * 60_000;
  const exhaustedAvail: ModelAvailability = { state: 'exhausted', until: resetAt, window: '5-hour' };
  const usage: ModelUsage = {
    provider: 'codex',
    accounts: 1,
    windows: [
      { name: '5-hour', leftPercent: 0, resetsAt: resetAt },
      { name: 'Weekly', leftPercent: 64, resetsAt: NOW + 48 * 3_600_000 },
    ],
    updatedAt: NOW - 30_000,
    at: NOW,
  };
  const cooldown = inspectModelStatus(SOL, exhaustedAvail, usage, NOW, retry);
  void (assert.equal(cooldown?.state, 'cooldown'), assert.equal(cooldown?.provider, 'codex'), assert.equal(cooldown?.window, '5-hour'), assert.equal(cooldown?.resetsAt, new Date(resetAt).toISOString()));
  void (assert.equal(cooldown?.remainingMs, 57 * 60_000), assert.match(cooldown!.summary, /Out of quota on 5-hour/), assert.match(cooldown!.summary, /resets in 57 min/));
  const usageCooldown = inspectModelStatus(SOL, { state: 'ok' }, usage, NOW, retry);
  void (assert.equal(usageCooldown?.state, 'cooldown'), assert.equal(usageCooldown?.resetsAt, new Date(resetAt).toISOString()));
  const signedOut = inspectModelStatus(OPUS, { state: 'signed-out', provider: 'claude' }, undefined, NOW, undefined);
  assert.equal(signedOut?.state, 'signed-out');
  const healthyUsage: ModelUsage = { provider: 'codex', accounts: 2, windows: [{ name: '5-hour', leftPercent: 82, resetsAt: resetAt }], updatedAt: NOW - 10_000, at: NOW };
  const transientRetry = inspectModelStatus(SOL, { state: 'ok' }, healthyUsage, NOW, retry);
  void (assert.equal(transientRetry?.state, 'retrying'), assert.match(transientRetry!.summary, /Retrying the model request \(attempt 3\/5\)/), assert.match(transientRetry!.summary, /ChatGPT.*5-hour 82% left/));
});
test('inspectWorkerForge correlates cached PR checks, branch CI jobs, and post-merge Release runs without subprocess calls', () => {
  const mergeSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const w = makeWorker('sprocket', { worktree: { path: '.droid-office/worktrees/sprocket', branch: 'office/sprocket', base: '0000000' }, pr: { number: 426, url: 'https://github.com/nikships/droid-office/pull/426' } });
  const pulls: GhPull[] = [
    {
      number: 426,
      title: 'feat: structured worker status and model cooldowns',
      state: 'MERGED',
      isDraft: false,
      author: 'nik',
      labels: [],
      headRefName: 'office/sprocket',
      headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      baseRefName: 'main',
      createdAt: '2026-04-17T21:45:00.000Z',
      updatedAt: '2026-04-17T21:58:00.000Z',
      additions: 320,
      deletions: 18,
      reviewDecision: 'APPROVED',
      checks: 'pass',
      body: '',
      closes: [],
      url: 'https://github.com/nikships/droid-office/pull/426',
    },
  ];
  const pipelines: PipelinesState = {
    available: true,
    checkedAt: NOW,
    runs: [
      {
        id: 1001,
        number: 88,
        workflow: 'Release',
        title: 'PR check',
        state: 'success',
        status: 'completed',
        branch: 'office/sprocket',
        sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        event: 'pull_request',
        url: 'https://github.com/nikships/droid-office/actions/runs/1001',
        createdAt: '2026-04-17T21:50:00.000Z',
        updatedAt: '2026-04-17T21:55:00.000Z',
        jobs: { total: 4, done: 4, failed: 0 },
      },
      {
        id: 1002,
        number: 89,
        workflow: 'Release',
        title: 'feat: structured worker status (#426)',
        state: 'running',
        status: 'in_progress',
        branch: 'main',
        sha: mergeSha,
        event: 'push',
        url: 'https://github.com/nikships/droid-office/actions/runs/1002',
        createdAt: '2026-04-17T21:58:10.000Z',
        updatedAt: '2026-04-17T21:59:30.000Z',
        jobs: { total: 5, done: 2, failed: 0, current: 'Package Mac app' },
      },
    ],
    workflows: [],
  };
  const forge = inspectWorkerForge(w, pulls, pipelines, { mergeCommit: mergeSha });
  void (assert.equal(forge?.pr?.state, 'merged'), assert.equal(forge?.ci?.number, 88), assert.equal(forge?.releaseRun?.number, 89), assert.equal(forge?.releaseRun?.state, 'running'));
  const lines = formatForgeLines({ pr: forge?.pr, ci: forge?.ci, releaseRun: forge?.releaseRun });
  void (assert.match(lines.join('\n'), /PR #426 \(merged\)/), assert.match(lines.join('\n'), /CI: Release #88 success \(4\/4 jobs\) on office\/sprocket/));
  assert.match(lines.join('\n'), /Post-merge CI: Release #89 running \(2\/5 jobs\) on main/);
});
test('WorkerManager tracks TodoWrite steps and current/last tool spans and persists generated label updatedAt', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'worker-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, '.droid-office');
  mkdirSync(dataDir, { recursive: true });
  let generatedTask: WorkerInfo['task'];
  const labels = new WorkerLabels({
    settings: () => ({ on: true, implementation: 'droid', model: 'glm-5.3-flash', effort: 'low', intervalSec: 60, scriptCommand: '', scriptArgs: [] }),
    workers: () => [{ id: 'f:w1', sessionId: 's1', cwd: dir, epoch: 1, since: 1, status: 'done', task: generatedTask, apply: (next) => void (generatedTask = next) }],
    read: () => 'User: Ship structured worker status\nAssistant: Working on worker-status.ts',
    generate: async () => ({ name: 'Worker Status', summary: 'Shipping structured MCP telemetry' }),
    changed: () => {},
    now: () => NOW,
  });
  void (t.after(() => labels.stop()), await labels.tick());
  for (let i = 0; i < 40 && !generatedTask; i++) await new Promise((r) => setTimeout(r, 10));
  void (assert.equal(generatedTask?.generated, true), assert.equal(generatedTask?.updatedAt, NOW));
  writeFileSync(path.join(dataDir, 'workers.json'), JSON.stringify([{ id: 'w1', name: 'Sprocket', kind: 'agent', deskId: 'desk-1', color: '#ee6018', createdBy: 'nik', createdAt: NOW - 60_000, sessionId: 's1', task: generatedTask }]));
  const restored = new WorkerManager(dir, dataDir, process.execPath, ['-e', ''], { url: 'http://127.0.0.1:0', token: 'tok' }, { update: () => {}, remove: () => {}, termData: () => {}, toast: () => {} });
  t.after(() => restored.shutdown(false));
  const w = restored.get('w1')!;
  void (assert.equal(w.task?.generated, true), assert.equal(w.task?.updatedAt, NOW));
  const descOn = describeTaskLabel(w, true);
  void (assert.deepEqual(descOn, { source: 'generated', generated: true, updatedAt: new Date(NOW).toISOString() }), assert.equal(formatTaskTag(descOn), ` [generated label, updated ${new Date(NOW).toISOString()}]`));
  const descOff = describeTaskLabel(w, false);
  assert.deepEqual(descOff, { source: 'generated', generated: true, updatedAt: new Date(NOW).toISOString(), stale: true });
  assert.equal(formatTaskTag(descOff), ` [generated label, stale (worker labels off), updated ${new Date(NOW).toISOString()}]`);
});
test('MCP end-to-end: office_look, worker_log, team_status, office_roster, team_models, and webhook isolation', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'worker-status-mcp-'));
  const settings: SubagentSettings = { ...SUBAGENT_DEFAULTS, wakeLead: false };
  const resetAt = NOW + 42 * 60_000;
  let labelsOn = true;
  let recheckCalls = 0;
  let solExhausted = false;
  const lead = makeWorker('lead', { name: 'Nibble', status: 'idle', deskId: 'desk-1' });
  const sub = makeWorker('sub1', {
    name: 'Sprocket',
    lead: 'lead',
    deskId: 'desk-2',
    status: 'working',
    model: SOL,
    effort: 'high',
    activity: 'Model thinking…',
    todos: { done: 2, total: 4, current: 'Wire office_look structured header' },
    task: { name: 'Worker Status', summary: 'Surface cooldowns and plan steps', generated: true, updatedAt: NOW - 30_000 },
    worktree: { path: '.droid-office/worktrees/sub1', branch: 'office/sub1', base: 'abc1234', from: 'main' },
    pr: { number: 427, url: 'https://github.com/nikships/droid-office/pull/427' },
  });
  const assignedSub = makeWorker('sub2', {
    name: 'Widget',
    lead: 'lead',
    deskId: 'desk-3',
    status: 'working',
    model: 'claude-opus-5-5',
    effort: 'high',
    activity: 'Editing src/server/team.ts',
    task: { name: 'Fix MCP edges', summary: 'Clean up error codes' },
  });
  const standalone = makeWorker('solo', { name: 'Pixel', deskId: 'desk-4', status: 'idle', model: 'claude-opus-5-5', task: { name: 'Audit docs', summary: 'Check guide links' } });
  const people = new Map<string, WorkerInfo>([
    [lead.id, lead],
    [sub.id, sub],
    [assignedSub.id, assignedSub],
    [standalone.id, standalone],
  ]);
  const runtimes = new Map<string, WorkerRuntimeSnapshot>([
    [
      sub.id,
      {
        todoSteps: [
          { status: 'completed', content: 'Inspect DroidProxy control API' },
          { status: 'completed', content: 'Add todoItems helper' },
          { status: 'in_progress', content: 'Wire office_look structured header' },
          { status: 'pending', content: 'Run tests and ocr-review' },
        ],
        lastTool: { name: 'Execute', summary: 'Running command: npm test', at: NOW - 95_000 },
        lastHookAt: NOW - 95_000,
        lastOutputAt: NOW - 2_000,
        queuedMessages: ['Remember to keep webhook payloads untouched'],
        queuedNotices: 1,
        screenRows: ['● Thinking through edge cases in office_look...', 'Retrying the model request (attempt 4)...', '──────────────────────────────────────────'],
      },
    ],
    [assignedSub.id, { currentTool: { name: 'Edit', summary: 'Editing team.ts', at: NOW - 8_000 }, lastHookAt: NOW - 8_000 }],
  ]);
  const pulls: GhPull[] = [
    {
      number: 427,
      title: 'feat: structured worker status',
      state: 'OPEN',
      isDraft: false,
      author: 'nik',
      labels: [],
      headRefName: 'office/sub1',
      baseRefName: 'main',
      createdAt: '2026-04-17T21:55:00.000Z',
      updatedAt: '2026-04-17T21:59:00.000Z',
      additions: 240,
      deletions: 12,
      reviewDecision: '',
      checks: 'pass',
      body: '',
      closes: [],
      url: 'https://github.com/nikships/droid-office/pull/427',
    },
  ];
  const pipelines: PipelinesState = {
    available: true,
    checkedAt: NOW,
    runs: [
      {
        id: 501,
        number: 12,
        workflow: 'Release',
        title: 'feat: structured worker status',
        state: 'running',
        status: 'in_progress',
        branch: 'office/sub1',
        sha: 'abc1234',
        event: 'pull_request',
        url: 'https://github.com/nikships/droid-office/actions/runs/501',
        createdAt: '2026-04-17T21:58:00.000Z',
        updatedAt: '2026-04-17T21:59:30.000Z',
        jobs: { total: 3, done: 1, failed: 0, current: 'Checks' },
      },
    ],
    workflows: [],
  };
  const availability = (model: string): ModelAvailability | undefined => {
    if (model === SOL) return solExhausted ? { state: 'exhausted', until: resetAt, window: '5-hour' } : { state: 'ok' };
    return model === OPUS ? { state: 'ok' } : model === GROK ? { state: 'exhausted', until: NOW + 7_200_000, window: 'Weekly' } : undefined;
  };
  const usage = (model: string): ModelUsage | undefined => {
    if (model === SOL)
      return {
        provider: 'codex',
        accounts: 2,
        windows: [
          { name: '5-hour', leftPercent: solExhausted ? 0 : 18, resetsAt: resetAt },
          { name: 'Weekly', leftPercent: 62, resetsAt: NOW + 48 * 3_600_000 },
        ],
        updatedAt: NOW - 20_000,
        at: NOW,
      };
    if (model === OPUS) return { provider: 'claude', accounts: 1, windows: [{ name: '5-hour', leftPercent: 74, resetsAt: NOW + 120 * 60_000 }], updatedAt: NOW - 20_000, at: NOW };
    return model === GROK ? { provider: 'grok', accounts: 1, windows: [{ name: 'Weekly', leftPercent: 0, resetsAt: NOW + 7_200_000 }], updatedAt: NOW - 20_000, at: NOW } : undefined;
  };
  const workers: TeamWorkers & OfficeMcpFloor['workers'] = {
    list: () => [...people.values()],
    get: (id) => people.get(id),
    authenticate: (id, token) => (token === `token-${id}` ? people.get(id) : undefined),
    officeDefault: { model: 'claude-opus-5-5', effort: 'high' },
    deskOccupied: (desk) => [...people.values()].some((w) => w.deskId === desk),
    hire: () => 'unused',
    prompt: () => undefined,
    resume: () => undefined,
    kill: async () => ({}),
    tail: (id, lines) => `raw thinking noise (${lines} lines of ${id})\nRetrying the model request (attempt 4)...`,
    runtime: (id) => runtimes.get(id),
    setTask: (id, task) => {
      const w = people.get(id);
      if (w) w.task = task;
    },
  };
  const teamOpts: TeamOptions = {
    dataDir: dir,
    dir,
    git: true,
    pullItems: () => pulls,
    pipelineState: () => pipelines,
    labelsOn: () => labelsOn,
    settings: () => settings,
    availability,
    usage,
    recheckModels: async () => void (recheckCalls++, (solExhausted = true)),
    models: async () => ({
      defaultModel: 'claude-opus-5-5',
      models: [
        { id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol', custom: true },
        { id: OPUS, displayName: 'DroidProxy: Claude Opus 5.5', custom: true },
        { id: GROK, displayName: 'DroidProxy: Grok 4.7', custom: true },
        { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', provider: 'anthropic', tokenMultiplier: 1.6 },
      ],
    }),
    toast: () => {},
    now: () => NOW,
  };
  const team = new Team(workers, teamOpts);
  const visits = new Visits(workers, { settings: () => settings, toast: () => {}, emit: () => {} });
  const whiteboard = new WhiteboardStore(dir);
  const floorObj: OfficeMcpFloor = { id: 'f-main', name: 'main', dir, workers, team, visits, whiteboard };
  const orchWorker = makeWorker(ORCHESTRATOR_ID, { name: 'Orchestrator', deskId: '', status: 'idle', task: { name: 'Coordinate', summary: 'Oversee release', generated: true, updatedAt: NOW - 10_000 } });
  const remoteStore = new RemoteWorkers(dir);
  const remoteOffice = new RemoteOffice(
    remoteStore,
    () => [{ id: 'f-main', dir, def: { name: 'main' }, workers: { ...workers, remoteSeat: () => 'desk-8', attachRemote() {}, detachRemote() {}, releaseRemoteLead() {}, remoteStatus() {} }, team, visits, whiteboard }] as never,
  );
  const createdBot = remoteOffice.add('GrokLead');
  const grokWorker = createdBot.worker;
  const owner: OwnerOffice = {
    floors: () => [{ id: 'f-main', name: 'main', workers: [...people.values()] }],
    mission: () => [
      { worker: orchWorker, team: [] },
      { worker: grokWorker, team: [] },
    ],
    tail: (id, lines) => (id === ORCHESTRATOR_ID ? 'orchestrator tty' : workers.tail(id, lines)),
    labelsOn: () => labelsOn,
    inspect: async (id) => {
      if (id === ORCHESTRATOR_ID) return buildWorkerInspection({ worker: orchWorker, labelsOn, now: NOW });
      const w = people.get(id);
      return !w ? undefined : (await team.recheckIfRetrying([w]), team.inspectWorker(w));
    },
    act: async () => ({ notes: [] }),
  };
  const mcp = createOfficeMcp({
    hookUrl: 'http://127.0.0.1:0',
    answers: new Answers(),
    settings: () => settings,
    floor: () => floorObj,
    remote: remoteOffice,
    owner,
    orchestrator: { authenticate: (id, token) => (id === ORCHESTRATOR_ID && token === 'token-orch' ? orchWorker : undefined), cwd: dir },
  });
  const httpServer = createServer((req, res) => {
    if (!(req.url ?? '/').startsWith(OFFICE_MCP_PATH)) {
      res.writeHead(404).end();
      return;
    }
    void mcp.handle(req, res);
  });
  void (httpServer.listen(0, '127.0.0.1'), await once(httpServer, 'listening'));
  const url = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}${OFFICE_MCP_PATH}`);
  const connect = async (headers: Record<string, string>) => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers } });
    return await client.connect(transport), { client, transport };
  };
  const leadConn = await connect({ authorization: 'Bearer token-lead', [OFFICE_MCP_WORKER_HEADER]: 'lead' });
  const botConn = await connect({ authorization: 'Bearer token-orch', [OFFICE_MCP_WORKER_HEADER]: ORCHESTRATOR_ID });
  t.after(async () => {
    void (await leadConn.client.close(), await botConn.client.close(), httpServer.closeAllConnections(), await new Promise<void>((resolve) => httpServer.close(() => resolve())), team.stop(), visits.stop());
    void (whiteboard.stop(), remoteOffice.stop(), rmSync(dir, { recursive: true, force: true }));
  });
  assert.equal(solExhausted, false);
  const logZero = await leadConn.client.callTool({ name: 'worker_log', arguments: { worker: 'Sprocket' } });
  const logZeroText = (logZero.content as { text: string }[]).map((c) => c.text).join('\n');
  const logZeroStruct = logZero.structuredContent as Record<string, unknown>;
  void (assert.equal(recheckCalls, 1, 'retrying subscription worker triggered throttled model recheck'), assert.equal(solExhausted, true), assert.equal(logZeroStruct.tail, 0));
  void (assert.equal('terminal' in logZeroStruct, false, 'default tail: 0 omits terminal field'), assert.equal('activity' in logZeroStruct, false, 'redundant top-level activity omitted'));
  void (assert.equal('action' in logZeroStruct, false, 'redundant top-level action omitted'), assert.equal('deepLink' in logZeroStruct, false, 'deepLink gated behind include: ["links"] / detail: "full"'));
  const logZeroInsp = logZeroStruct.inspection as Record<string, unknown>;
  void (assert.equal('status' in logZeroInsp, false, 'status redundant with state'), assert.equal('taskLabel' in logZeroInsp, false, 'taskLabel omitted in compact mode'));
  void (assert.equal('lastActivityAt' in logZeroInsp, false, 'lastActivityAt omitted in compact mode'), assert.equal('lastOutputAt' in logZeroInsp, false, 'lastOutputAt omitted in compact mode'));
  assert.equal('retryingModel' in logZeroInsp, false, 'retryingModel omitted when modelStatus present');
  assert.equal('windows' in (logZeroInsp.modelStatus as Record<string, unknown>), false, 'modelStatus.windows omitted in compact mode');
  assert.equal(Array.isArray((logZeroInsp.plan as { steps?: unknown[] }).steps), true, 'plan.steps included when tail === 0');
  assert.doesNotMatch(logZeroText, /raw thinking noise/, 'default tail: 0 omits raw terminal output');
  void (assert.match(logZeroText, /Model cooldown: Out of quota on 5-hour, resets in 42 min \(2026-04-17T22:42:00\.000Z\)/), assert.match(logZeroText, /Plan: 2\/4 · Wire office_look structured header/));
  void (assert.match(logZeroText, /\[>\] Wire office_look structured header/), assert.match(logZeroText, /Queued: 1 terminal queued \("Remember to keep webhook payloads untouched"\), 1 next-step notice/));
  void (assert.match(logZeroText, /PR #427 \(open, checks pass\)/), assert.match(logZeroText, /CI: Release #12 running \(1\/3 jobs · Checks\) on office\/sub1/));
  const logWithTail = await leadConn.client.callTool({ name: 'worker_log', arguments: { worker: 'Sprocket', tail: 10 } });
  const logWithTailText = (logWithTail.content as { text: string }[]).map((c) => c.text).join('\n');
  const logWithTailStruct = logWithTail.structuredContent as Record<string, unknown>;
  void (assert.match(logWithTailText, /Terminal:\nraw thinking noise \(10 lines of sub1\)/), assert.equal('terminal' in logWithTailStruct, false, 'terminal text not duplicated in structuredContent'));
  void (assert.equal(logWithTailStruct.tail, 10), assert.equal(logWithTailStruct.truncated, false), assert.ok(typeof logWithTailStruct.terminalBytes === 'number' && (logWithTailStruct.terminalBytes as number) > 0));
  assert.equal('steps' in ((logWithTailStruct.inspection as { plan?: Record<string, unknown> }).plan ?? {}), false, 'plan.steps omitted when scanning terminal scrollback');
  const logFull = await leadConn.client.callTool({ name: 'worker_log', arguments: { worker: 'Sprocket', detail: 'full' } });
  const logFullStruct = logFull.structuredContent as Record<string, unknown>;
  assert.ok(typeof logFullStruct.deepLink === 'string', 'detail: full includes deepLink');
  assert.ok(Array.isArray((logFullStruct.inspection as { modelStatus?: { windows?: unknown[] } }).modelStatus?.windows), 'detail: full includes modelStatus.windows');
  const lookZero = await botConn.client.callTool({ name: 'office_look', arguments: { name: 'Sprocket' } });
  const lookZeroText = (lookZero.content as { text: string }[]).map((c) => c.text).join('\n');
  const lookZeroStruct = lookZero.structuredContent as Record<string, unknown>;
  void (assert.equal(lookZeroStruct.lines, 0), assert.equal('deepLink' in lookZeroStruct, false), assert.doesNotMatch(lookZeroText, /raw thinking noise/), assert.match(lookZeroText, /Sprocket on floor 1 \(main\):/));
  void (assert.match(lookZeroText, /Model cooldown: Out of quota on 5-hour/), assert.match(lookZeroText, /\[x\] Inspect DroidProxy control API/));
  const lookWithTerm = await botConn.client.callTool({ name: 'office_look', arguments: { name: 'Sprocket', lines: 5 } });
  const lookTermText = (lookWithTerm.content as { text: string }[]).map((c) => c.text).join('\n');
  const lookTermStruct = lookWithTerm.structuredContent as Record<string, unknown>;
  assert.match(lookTermText, /Model cooldown: Out of quota on 5-hour[\s\S]*Terminal:\nraw thinking noise/);
  void (assert.equal('text' in lookTermStruct, false, 'terminal text not duplicated in office_look structuredContent'), assert.equal(lookTermStruct.tail, 5), assert.equal(lookTermStruct.truncated, false));
  assert.ok(typeof lookTermStruct.terminalBytes === 'number' && (lookTermStruct.terminalBytes as number) > 0);
  assert.equal('steps' in ((lookTermStruct.state as { plan?: Record<string, unknown> }).plan ?? {}), false);
  const lookOrchZero = await botConn.client.callTool({ name: 'office_look', arguments: { name: ORCHESTRATOR_ID } });
  void (assert.equal(lookOrchZero.isError, undefined), assert.match((lookOrchZero.content as { text: string }[])[0].text, /Orchestrator in Mission Control:\n\nState: idle/));
  const rosterOn = await botConn.client.callTool({ name: 'office_roster', arguments: {} });
  const rosterOnText = (rosterOn.content as { text: string }[]).map((c) => c.text).join('\n');
  const updatedIso = new Date(NOW - 30_000).toISOString();
  assert.doesNotMatch(rosterOnText, /\[generated label/, 'compact office_roster omits generated label provenance');
  void (assert.match(rosterOnText, /Sprocket[\s\S]*Task: Worker Status: Surface cooldowns and plan steps\n/), assert.match(rosterOnText, /Widget[\s\S]*Task: Fix MCP edges: Clean up error codes/));
  void (assert.match(rosterOnText, /Pixel[\s\S]*Task: Audit docs: Check guide links/), assert.doesNotMatch(rosterOnText, /stale/), (labelsOn = false));
  const rosterOffCompact = await botConn.client.callTool({ name: 'office_roster', arguments: {} });
  const rosterOffCompactText = (rosterOffCompact.content as { text: string }[]).map((c) => c.text).join('\n');
  assert.match(rosterOffCompactText, /Task: Worker Status: Surface cooldowns and plan steps \[stale label\]/);
  const compactWorkers = (rosterOffCompact.structuredContent as { workers: Array<{ id: string; taskLabelStale?: true; taskLabel?: unknown }> }).workers;
  void (assert.equal(compactWorkers.find((w) => w.id === 'sub1')!.taskLabelStale, true), assert.equal('taskLabel' in compactWorkers.find((w) => w.id === 'sub1')!, false));
  const rosterOff = await botConn.client.callTool({ name: 'office_roster', arguments: { detail: 'full' } });
  const rosterOffText = (rosterOff.content as { text: string }[]).map((c) => c.text).join('\n');
  assert.match(rosterOffText, new RegExp(`Task: Worker Status: Surface cooldowns and plan steps \\[generated label, stale \\(worker labels off\\), updated ${updatedIso}\\]`));
  const rosterWorkers = (rosterOff.structuredContent as { workers: ReturnType<typeof roster> }).workers;
  const sprocketRoster = rosterWorkers.find((w) => w.id === 'sub1')!;
  assert.deepEqual(sprocketRoster.taskLabel, { source: 'generated', generated: true, updatedAt: updatedIso, stale: true });
  assert.deepEqual(rosterWorkers.find((w) => w.id === 'sub2')!.taskLabel, { source: 'lead', generated: false });
  assert.deepEqual(rosterWorkers.find((w) => w.id === 'solo')!.taskLabel, { source: 'prompt', generated: false });
  const statusVerbose = await leadConn.client.callTool({ name: 'team_status', arguments: { detail: 'full' } });
  const statusVerboseText = (statusVerbose.content as { text: string }[]).map((c) => c.text).join('\n');
  void (assert.match(statusVerboseText, /Task: Worker Status \[generated label, stale \(worker labels off\), updated /), assert.match(statusVerboseText, /Task: Fix MCP edges\n/));
  void (assert.match(statusVerboseText, /Model cooldown: Out of quota on 5-hour/), assert.match(statusVerboseText, /Current tool: Editing team\.ts \(running 8s\)/));
  const statusCompact = await leadConn.client.callTool({ name: 'team_status', arguments: { verbose: false } });
  const statusCompactText = (statusCompact.content as { text: string }[]).map((c) => c.text).join('\n');
  void (assert.match(statusCompactText, /Sprocket \(sub1\) working \| \[2\/4\] \| Worker Status \[stale label\]/), assert.match(statusCompactText, /Model cooldown: Out of quota on 5-hour/));
  const teamMembers = team.roster('lead');
  const webhookWorker = webhookWorkerFromMember(
    teamMembers.find((m) => m?.id === 'sub1'),
    sub,
  );
  void (assert.ok(webhookWorker), assert.equal('taskLabel' in webhookWorker, false));
  assert.deepEqual(Object.keys(webhookWorker).sort(), ['branch', 'desk', 'id', 'name', 'prUrl', 'settled', 'status', 'task', 'worktree']);
  const prevRechecks = recheckCalls;
  const quotasOnly = await leadConn.client.callTool({ name: 'team_models', arguments: { only: 'quotas' } });
  assert.equal(recheckCalls, prevRechecks + 1, 'team_models triggers throttled recheckModels');
  const quotasText = (quotasOnly.content as { text: string }[]).map((c) => c.text).join('\n');
  assert.match(quotasText, /Subscription quotas:/);
  assert.match(quotasText, /ChatGPT \(COOLDOWN, best of 2 accounts, 0\/1 runnable\): out of quota on 5-hour, resets in 42 min \(2026-04-17T22:42:00Z\) · 5-hour 0% left.*Weekly 62% left/);
  void (assert.match(quotasText, /Claude \(1\/1 runnable\): 5-hour 74% left/), assert.match(quotasText, /Grok \(COOLDOWN, 0\/1 runnable\): out of quota on Weekly.*Weekly 0% left/));
  assert.doesNotMatch(quotasText, /Claude Opus 5\.5\nanthropic, x1\.6 credits/, 'only: quotas omits per-model catalogue blocks');
  const subsOnly = await leadConn.client.callTool({ name: 'team_models', arguments: { only: 'subscriptions' } });
  const subsModels = (subsOnly.structuredContent as { models: { id: string }[] }).models.map((m) => m.id);
  assert.deepEqual(subsModels, [SOL, OPUS, GROK]);
  const availOnly = await leadConn.client.callTool({ name: 'team_models', arguments: { only: 'available' } });
  const availModels = (availOnly.structuredContent as { models: { id: string }[] }).models.map((m) => m.id);
  assert.deepEqual(availModels, [OPUS, 'claude-opus-5-5']);
  const summary = summarizeProviderQuotas((subsOnly.structuredContent as { models: never[] }).models, NOW);
  void (assert.equal(summary.length, 3), assert.ok(formatProviderQuotas(summary).startsWith('Subscription quotas:\n')));
  assert.ok(formatWorkerInspection(team.inspectWorker(sub), { includeSteps: true }).includes('1. [x] Inspect DroidProxy control API'));
});
test('slimWorkerInspection projects compact fields, omits redundant metadata, and preserves full mode', () => {
  const w = makeWorker('w1', {
    name: 'Sprocket',
    status: 'working',
    model: SOL,
    effort: 'high',
    activity: 'Running tests',
    todos: { done: 1, total: 3, current: 'Verify slimming' },
    task: { name: 'Slim', summary: 'Trim payloads', generated: true, updatedAt: NOW - 15_000 },
    worktree: { path: '.droid-office/worktrees/w1', branch: 'feat/slim', base: 'abc1234' },
    pr: { number: 593, url: 'https://github.com/nikships/droid-office/pull/593' },
  });
  const resetAt = NOW + 30 * 60_000;
  const full = buildWorkerInspection({
    worker: w,
    labelsOn: false,
    runtime: {
      todoSteps: [
        { status: 'completed', content: 'Audit fields' },
        { status: 'in_progress', content: 'Verify slimming' },
        { status: 'pending', content: 'Open PR' },
      ],
      currentTool: { name: 'Execute', summary: 'npm test', at: NOW - 12_000 },
      lastHookAt: NOW - 12_000,
      lastOutputAt: NOW - 1_000,
      queuedMessages: ['Check edge cases'],
      queuedNotices: 1,
    },
    availability: { state: 'exhausted', until: resetAt, window: '5-hour' },
    usage: { provider: 'codex', accounts: 1, windows: [{ name: '5-hour', leftPercent: 0, resetsAt: resetAt }], updatedAt: NOW - 5_000, at: NOW },
    pulls: [
      {
        number: 593,
        title: 'feat: slim worker_log',
        state: 'OPEN',
        isDraft: false,
        author: 'nik',
        labels: [],
        headRefName: 'feat/slim',
        headRefOid: 'deadbeef1234567890',
        baseRefName: 'main',
        createdAt: '2026-04-17T21:50:00.000Z',
        updatedAt: '2026-04-17T21:59:00.000Z',
        additions: 50,
        deletions: 10,
        reviewDecision: '',
        checks: 'pass',
        body: '',
        closes: [],
        url: 'https://github.com/nikships/droid-office/pull/593',
      },
    ],
    pipelines: {
      available: true,
      checkedAt: NOW,
      runs: [
        {
          id: 900,
          number: 42,
          workflow: 'CI',
          title: 'PR check',
          state: 'running',
          status: 'in_progress',
          branch: 'feat/slim',
          sha: 'deadbeef1234567890',
          event: 'pull_request',
          url: 'https://github.com/nikships/droid-office/actions/runs/900',
          createdAt: '2026-04-17T21:55:00.000Z',
          updatedAt: '2026-04-17T21:59:00.000Z',
          jobs: { total: 3, done: 1, failed: 0, current: 'lint' },
        },
      ],
      workflows: [],
    },
    now: NOW,
  });
  const compact = slimWorkerInspection(full, { detail: 'compact', includeSteps: false, omitQueued: true });
  void (assert.equal('status' in compact, false), assert.equal('taskLabel' in compact, false), assert.equal((compact as { taskLabelStale?: true }).taskLabelStale, true), assert.equal('lastActivityAt' in compact, false));
  void (assert.equal('lastOutputAt' in compact, false), assert.equal('queued' in compact, false), assert.equal('queuedMessages' in compact, false));
  void (assert.equal('startedAt' in (compact.currentTool as Record<string, unknown>), false), assert.equal(compact.currentTool?.runningForMs, 12_000));
  void (assert.equal('windows' in (compact.modelStatus as Record<string, unknown>), false), assert.equal('steps' in (compact.plan as Record<string, unknown>), false));
  assert.deepEqual(compact.pr, { number: 593, url: 'https://github.com/nikships/droid-office/pull/593', state: 'open', checks: 'pass' });
  assert.deepEqual(compact.ci, { number: 42, workflow: 'CI', state: 'running', branch: 'feat/slim', url: 'https://github.com/nikships/droid-office/actions/runs/900', jobs: { total: 3, done: 1, failed: 0, current: 'lint' } });
  const compactWithSteps = slimWorkerInspection(full, { detail: 'compact', includeSteps: true, omitQueued: false });
  void (assert.equal(compactWithSteps.plan?.steps?.length, 3), assert.equal((compactWithSteps as { queuedMessages?: { terminal: number } }).queuedMessages?.terminal, 1));
  const fullProj = slimWorkerInspection(full, { detail: 'full', includeSteps: true, omitQueued: false });
  void (assert.equal((fullProj as { status?: string }).status, 'working'), assert.equal((fullProj as { taskLabel?: { stale?: true } }).taskLabel?.stale, true), assert.equal(fullProj.modelStatus?.windows?.length, 1));
  assert.equal((fullProj.pr as { headSha?: string }).headSha, 'deadbeef1234567890');
});
test("a model names the quota row it draws on, by that row's name", () => {
  const windows = [{ name: '5-hour', leftPercent: 96, resetsAt: '2026-11-16T20:42:56.039Z', resetsIn: '3 h 46 min' }];
  const factoryUsage = { tier: 'standard' as const, windows, overagePreference: 'droid-core' as const, extraUsageBalanceCents: 0, extraUsageAllowed: false, overageHint: 'Droid Core fallback is active; Extra Usage balance $0.00.' };
  assert.equal(modelPlanName({ id: 'claude-opus-5-5', name: 'Opus 5.5', factoryUsage }), 'Factory Standard');
  assert.equal(modelPlanName({ id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', factoryUsage: { ...factoryUsage, tier: 'core' } }), 'Factory Droid Core');
  assert.equal(modelPlanName({ id: 'custom:droidproxy:gpt-6.1-sol', name: 'DroidProxy: GPT 6.1 Sol', custom: true }), 'ChatGPT');
  assert.equal(modelPlanName({ id: 'custom:droidproxy:gemini-3.8-flash-high', name: 'DroidProxy: Antigravity: Gemini 3.8 Flash (High)', subscriptionProvider: 'antigravity' }), 'Antigravity');
  assert.equal(modelPlanName({ id: 'custom:mine', name: 'Mine', custom: true }), undefined);
  const quotas = summarizeProviderQuotas([{ id: 'custom:droidproxy:gpt-6.1-sol', name: 'DroidProxy: GPT 6.1 Sol', custom: true }]);
  void (assert.equal(quotas[0].name, modelPlanName({ id: 'custom:droidproxy:gpt-6.1-sol', name: 'DroidProxy: GPT 6.1 Sol' })), assert.equal(shortIso('2026-11-16T19:55:10.000Z'), '2026-11-16T19:55:10Z'));
  assert.equal(shortIso('2026-11-16T19:55:10Z'), '2026-11-16T19:55:10Z');
});
