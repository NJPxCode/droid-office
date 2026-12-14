import type { AgentChoice, AgentEffort, WorkerInfo, WorkerStatus } from './protocol.js';
export const ORCHESTRATOR_ID = 'orchestrator';
export const ORCHESTRATOR_NAME = 'Orchestrator';
export const ORCHESTRATOR_COLOR = '#ee6018';
export type OrchestratorSettings = { on: boolean; model?: string; effort?: AgentEffort };
export const DEFAULT_ORCHESTRATOR_SETTINGS: OrchestratorSettings = { on: true };
export type MissionTeamMember = { id: string; name: string; floor: string; floorName: string; status: WorkerStatus; title?: string; activity?: string };
export type MissionAgent = { worker: WorkerInfo; team: MissionTeamMember[]; lastUsedAt?: number; grokBot?: boolean };
export type OrchestratorState = { settings: OrchestratorSettings; agent?: MissionAgent; team: MissionTeamMember[]; choice: AgentChoice; blocked?: string; blockedPane?: OrchestratorFixPane };
export type OrchestratorFixPane = 'connections' | 'subagents';
export type OrchestratorBlock = { why: string; pane?: OrchestratorFixPane };
export type MissionControlState = { orchestrator: OrchestratorState; bots: MissionAgent[] };
export function missionAgentNeedsOwner(agent: MissionAgent | undefined): boolean {
  const w = agent?.worker;
  return !!w && !w.remote && (w.status === 'needs_input' || (w.status === 'done' && !w.acked));
}
export const orchestratorNeedsOwner = (state: MissionControlState | undefined): boolean => !!state?.orchestrator.settings.on && missionAgentNeedsOwner(state.orchestrator.agent);
export const missionAgent = (state: MissionControlState | undefined, id: string): MissionAgent | undefined =>
  !state ? undefined : id === ORCHESTRATOR_ID ? (state.orchestrator.settings.on ? state.orchestrator.agent : undefined) : state.bots.find((b) => b.worker.id === id);
