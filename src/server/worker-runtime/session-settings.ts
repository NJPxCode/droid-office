import { isAgentEffort, type AgentEffort, type WorkerInfo } from '../../shared/protocol.js';
import { driveDroidRewind, type RewindDriveResult, type RewindDriveTarget, type RewindRestore } from '../worker-rewind.js';
import { driveDroidSetting, type DroidSetting } from '../worker-settings.js';
import { readLiveScreen } from '../../shared/thread-live.js';
import { isAsleep } from '../../shared/status.js';
import { validateWorkerEffort, validateWorkerModel } from '../agents.js';
import { screenRows, type Worker } from './state.js';
type SessionSettingsDependencies = {
  readonly driveSetting: (id: string, want: DroidSetting) => Promise<string | undefined>;
  readonly choose: (id: string, model: string | undefined, effort: AgentEffort | undefined) => string | undefined;
  readonly emitUpdate: (w: Worker) => void;
  readonly modelGate: (model: string | undefined) => string | undefined;
  readonly persist: (onShutdown?: boolean) => void;
  readonly workers: Map<string, Worker>;
};
export function createSessionSettings(ctx: SessionSettingsDependencies) {
  const settingDrives = new Set<string>();
  function recordModel(w: Worker, modelId: string, effort: AgentEffort | undefined, preserveBase = false) {
    if (!preserveBase) void ((w.info.model = modelId), (w.info.effort = effort));
    void ((w.info.activeModel = modelId), (w.info.activeEffort = effort), ctx.emitUpdate(w), ctx.persist());
  }
  async function setting(id: string, want: DroidSetting, modelId?: string): Promise<string | undefined> {
    const w = ctx.workers.get(id);
    if (!w) return 'No such worker';
    if (w.info.kind !== 'agent' || w.info.cloud || w.info.remote) return `${w.info.name} has no local Droid session to change`;
    if (!w.pty || !w.term) return `${w.info.name} is not running`;
    if (w.rewind) return `${w.info.name} is rewinding its conversation`;
    if (w.info.status === 'starting') return `${w.info.name} is still starting up: try again in a few seconds`;
    if (w.info.status === 'needs_input') return `${w.info.name} is waiting on an answer in its terminal. Answer it first.`;
    if (w.inFlight.size > 0 || w.info.status === 'working') return `${w.info.name} is busy right now. Try again in a moment.`;
    if (settingDrives.has(id)) return `${w.info.name} is already changing a setting`;
    settingDrives.add(id);
    try {
      const error = await driveDroidSetting({ write: (data) => w.pty?.write(data), rows: () => (w.term ? screenRows(w.term) : undefined) }, want);
      if (!error && want.setting === 'model' && modelId) recordModel(w, modelId, isAgentEffort(want.effort) ? want.effort : undefined);
      return error;
    } finally {
      settingDrives.delete(id);
    }
  }
  async function switchModel(id: string, model: { id: string; name: string }, effort?: AgentEffort, preserveBase = false): Promise<{ applied: 'now' | 'next_launch' } | { error: string }> {
    const w = ctx.workers.get(id);
    if (!w) return { error: 'No such worker' };
    if (w.info.kind !== 'agent' || w.info.cloud || w.info.remote) return { error: `${w.info.name} has no local Droid session to change` };
    const invalid = validateWorkerModel('agent', model.id) ?? validateWorkerEffort('agent', effort) ?? ctx.modelGate(model.id);
    if (invalid) return { error: invalid };
    if (isAsleep(w.info.status) || !w.pty) {
      const error = ctx.choose(id, model.id, effort);
      return error ? { error } : { applied: 'next_launch' };
    }
    const error = await ctx.driveSetting(id, { setting: 'model', name: model.name, ...(effort ? { effort } : {}) });
    return error ? { error } : (recordModel(w, model.id, effort, preserveBase), { applied: 'now' });
  }
  function closeSideChat(id: string): string | undefined {
    const w = ctx.workers.get(id);
    if (!w?.pty || !w.term) return 'Worker is not running';
    return w.rewind || settingDrives.has(id) ? `${w.info.name} is busy in its terminal. Try again in a moment.` : !readLiveScreen(screenRows(w.term)).side ? undefined : (w.pty.write('\x1b'), undefined);
  }
  return { setting, switchModel, closeSideChat, changing: (id: string) => settingDrives.has(id) };
}
export async function rewindSession(w: Worker | undefined, entryId: string, sessionId: string, target: RewindDriveTarget, restore: RewindRestore, changing: () => boolean, update: (info: WorkerInfo) => void): Promise<RewindDriveResult> {
  if (!w) return { ok: false, error: 'No such worker' };
  if (w.info.kind !== 'agent' || w.info.cloud || w.info.remote) return { ok: false, error: `${w.info.name} has no local conversation to rewind` };
  if (w.rewind) return { ok: false, error: `${w.info.name} is already rewinding its conversation` };
  if (w.info.status === 'working' || w.info.status === 'starting' || w.info.status === 'needs_input') return { ok: false, error: `${w.info.name} is busy. Wait for its turn and any question to finish before rewinding.` };
  if (w.info.sessionId !== sessionId) return { ok: false, error: `${w.info.name}'s conversation changed. Read the Thread again before rewinding.` };
  if (!w.pty || !w.term) return { ok: false, error: `${w.info.name} is not running` };
  if (changing()) return { ok: false, error: `${w.info.name} is changing a setting. Try again in a moment.` };
  void ((w.rewind = { entryId, since: Date.now() }), (w.rewindFork = { from: sessionId, until: Date.now() + 30_000 }));
  let completed = false;
  try {
    update(w.info);
    const result = await driveDroidRewind({ write: (data) => w.pty?.write(data), rows: () => (w.term ? screenRows(w.term) : undefined) }, target, restore);
    return (completed = result.ok), result;
  } finally {
    if (!completed) w.rewindFork = undefined;
    else if (w.rewindFork) w.rewindFork.until = Date.now() + 30_000;
    void ((w.rewind = undefined), update(w.info));
  }
}
