import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Client } from '../src/server/server-runtime/client.js';
import { Telemetry } from '../src/server/telemetry.js';
import { readTelemetry } from '../src/server/telemetry/store.js';

test('failed hires distinguish setup, resume and fork without copying setup or resume inputs', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'spawn-telemetry-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const tel = await Telemetry.start({ dataDir, version: 'test', clients: () => 0, workers: () => [], changed() {}, override: true });
  const client = { id: 'owner', floor: 'floor' } as Client;
  const setup = { setupRevision: 'private-revision' };
  const resume = { resumeSessionId: 'private-session' };
  const fork = { forkSessionId: 'source' };
  for (const extra of [setup, resume, fork, {}, { ...setup, ...resume }, { ...resume, ...fork }]) {
    const msg = { t: 'worker.spawn' as const, deskId: 'desk', prompt: 'private-prompt', worktree: true, ...extra };
    for (const error of ['refused', undefined]) tel.action(client, msg, (finish) => finish?.(error));
  }
  await tel.stop();
  const actions = [];
  for await (const row of readTelemetry(dataDir)) if (row.type === 'ws.action') actions.push(row.d);
  assert.equal(actions.length, 12);
  assert.doesNotMatch(JSON.stringify(actions), /private-/);
  assert.deepEqual(
    actions.filter((d) => !d.ok).map((d) => d.hireMode),
    ['setup', 'resume', 'fork', undefined, undefined, undefined],
  );
  assert.ok(actions.every((d) => !d.ok || !('hireMode' in d)));
  assert.equal(actions[4].forkSessionId, 'source');
});
