import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isAgentEffort, type AgentChoice, type PromptsState } from '../shared/protocol.js';
import { PROMPTS, fillPrompt, isPromptId, type PromptId, type PromptVars } from '../shared/prompts.js';
import { validateWorkerEffort, validateWorkerModel } from './agents.js';
export type PromptSource = { text(id: PromptId): string; agent(): AgentChoice | undefined };
export const officePrompt = (source: PromptSource | undefined, id: PromptId, vars: PromptVars = {}): string => fillPrompt(source ? source.text(id) : PROMPTS[id].text, vars);
export const agentChoiceProblem = (c: AgentChoice): string | undefined => validateWorkerModel('agent', c.model) ?? validateWorkerEffort('agent', c.effort);
export class OfficePrompts implements PromptSource {
  private saved: PromptsState = { custom: {} };
  private path: string;
  constructor(
    dataDir: string,
    private onState: (state: PromptsState) => void,
  ) {
    void ((this.path = path.join(dataDir, 'prompts.json')), this.restore());
  }
  state(): PromptsState {
    return { custom: { ...this.saved.custom }, ...(this.saved.agent ? { agent: { ...this.saved.agent } } : {}) };
  }
  text(id: PromptId): string {
    return PROMPTS[id].text;
  }
  agent(): AgentChoice | undefined {
    const a = this.saved.agent;
    return a && { ...(a.model ? { model: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}) };
  }
  setPrompt(id: unknown, _text: string | null, _by: string): string | undefined {
    return !isPromptId(id) ? 'Unknown prompt' : 'Prompts are read-only';
  }
  setAgent(choice: AgentChoice | null, by: string): string | undefined {
    if (!choice) return delete this.saved.agent, this.changed(), undefined;
    const why = this.problem(choice);
    return why ? why : ((this.saved.agent = { ...(choice.model ? { model: choice.model } : {}), ...(choice.effort ? { effort: choice.effort } : {}), by, at: Date.now() }), this.changed(), undefined);
  }
  private problem(c: AgentChoice): string | undefined {
    return agentChoiceProblem(c);
  }
  private changed() {
    void (this.persist(), this.onState(this.state()));
  }
  private restore() {
    let raw: Partial<PromptsState>;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      return;
    }
    const a = raw?.agent as (Partial<AgentChoice> & { by?: unknown; at?: unknown }) | undefined;
    if (a) {
      const choice: AgentChoice = { model: typeof a.model === 'string' ? a.model : undefined, effort: isAgentEffort(a.effort) ? a.effort : undefined };
      if (!this.problem(choice)) this.saved.agent = { ...choice, by: typeof a.by === 'string' ? a.by : 'someone', at: typeof a.at === 'number' ? a.at : 0 };
    }
    if (Object.keys(raw?.custom ?? {}).length) this.persist();
  }
  private persist() {
    try {
      writeFileSync(this.path, JSON.stringify(this.saved, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
