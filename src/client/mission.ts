import { missionAgent, ORCHESTRATOR_COLOR, ORCHESTRATOR_ID, ORCHESTRATOR_NAME, orchestratorNeedsOwner, type MissionAgent, type MissionControlState } from '../shared/mission-control';
import type { ClientMsg, WorkerInfo } from '../shared/protocol';
import { SETTINGS_PANES, type SettingsPane } from '../shared/settings-nav';
import { isAsleep } from '../shared/status';
import { doingLine } from './worker-words';
export const ORCHESTRATOR_PITCH = 'The building’s own agent. It plans work, hires workers on any floor, answers their questions, checks diffs, and reports back. Code changes happen in its workers, never in its own hands.';
export const ORCHESTRATOR_MODEL_CHANGE = 'A change takes over when its current turn ends, in the same conversation.';
export const ORCHESTRATOR_EXAMPLES: readonly { readonly tag: string; readonly prompt: string }[] = [
  { tag: 'Merge train', prompt: 'Run a merge train and get all the open PRs merged across my floors, in order.' },
  { tag: 'Model fan-out', prompt: 'Fan out different models on multiple workers to search for creative new features or improvements to make to the codebase.' },
  { tag: 'Green build', prompt: 'Get CI green on every floor, find the flakes, and fix them so it stays green.' },
  { tag: 'Triage', prompt: 'Triage every open issue across my projects and put workers on the three that matter most.' },
];
export function orchestratorWorker(state: MissionControlState | undefined): WorkerInfo | undefined {
  const o = state?.orchestrator;
  if (!o?.settings.on) return undefined;
  if (o.agent) return o.agent.worker;
  return {
    id: ORCHESTRATOR_ID,
    kind: 'agent',
    name: ORCHESTRATOR_NAME,
    color: ORCHESTRATOR_COLOR,
    deskId: '',
    status: 'idle',
    acked: true,
    createdBy: '',
    createdAt: 0,
    cols: 0,
    rows: 0,
    open: false,
    ...(o.settings.model ? { model: o.settings.model } : {}),
    ...(o.settings.effort ? { effort: o.settings.effort } : {}),
  };
}
export const orchestratorStarted = (state: MissionControlState | undefined): boolean => !!state?.orchestrator.settings.on && !!state.orchestrator.agent;
export function buildingAgent(state: MissionControlState | undefined, id: string): MissionAgent | undefined {
  if (id !== ORCHESTRATOR_ID) return missionAgent(state, id);
  const worker = orchestratorWorker(state);
  return worker && (state?.orchestrator.agent ?? { worker, team: state?.orchestrator.team ?? [] });
}
export const missionWorker = (state: MissionControlState | undefined, id: string): WorkerInfo | undefined => buildingAgent(state, id)?.worker;
export const missionWaiting = (state: MissionControlState | undefined): number => (orchestratorNeedsOwner(state) ? 1 : 0);
export const missionLead = (state: MissionControlState | undefined, lead: string | undefined): MissionAgent | undefined => (lead ? buildingAgent(state, lead) : undefined);
export function orchestratorBlocked(state: MissionControlState | undefined): string | undefined {
  const o = state?.orchestrator;
  const w = o?.agent?.worker;
  return o?.settings.on && o.blocked && (!w || isAsleep(w.status)) ? o.blocked : undefined;
}
export function orchestratorSettingsPane(state: MissionControlState | undefined): SettingsPane {
  const pane = orchestratorBlocked(state) ? state?.orchestrator.blockedPane : undefined;
  return SETTINGS_PANES.find((p) => p.id === pane)?.id ?? 'orchestrator';
}
export function orchestratorLine(state: MissionControlState | undefined): string {
  const o = state?.orchestrator;
  if (!o?.settings.on) return 'Off. Turn it on in Settings → Orchestrator.';
  const blocked = orchestratorBlocked(state);
  if (blocked) return blocked;
  const w = o.agent?.worker;
  return !w || (w.status === 'idle' && !w.task && !w.title && !w.activity) ? 'Ready for a task anywhere in the building' : doingLine(w);
}
export function orchestratorMessage(msg: ClientMsg): ClientMsg {
  if (msg.t === 'worker.prompt') return { t: 'orchestrator.prompt', prompt: msg.prompt, ...(msg.images?.length ? { images: msg.images } : {}), ...(msg.queue ? { queue: true } : {}) };
  return msg.t === 'worker.interrupt' ? { t: 'orchestrator.interrupt' } : msg;
}
export function botLine(bot: MissionAgent): string {
  const w = bot.worker;
  return w.status === 'offline' ? 'Hasn’t reported since the office started' : (w.activity ?? w.title ?? doingLine(w));
}
