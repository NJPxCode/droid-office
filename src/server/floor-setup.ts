import path from 'node:path';
import { forgeVars } from '../shared/prompts.js';
import type { ProjectInfo } from '../shared/protocol.js';
import { INCLUDE_FILE, SETUP_FILE, cleanPatterns, describeSetup, setupProblem, type SetupChange, type SetupInputs, type WorktreeSetupState } from '../shared/worktree-setup.js';
import { officePrompt, type PromptSource } from './prompts.js';
import { inspectCommit, planKey, setupState, writeOverride } from './worktree-setup.js';
import { MissingStartingCommit } from './worktrees/checkout.js';

export class FloorSetup {
  private cached?: { base: string; inputs: SetupInputs };
  private failedRevision?: string;
  private readonly dataDir: string;
  constructor(
    private id: string,
    private project: ProjectInfo,
    private prompts: PromptSource,
    private start: () => { base: string; from?: string },
  ) {
    this.dataDir = path.join(project.dir, '.droid-office');
  }
  read(recheck = false): WorktreeSetupState {
    return this.state(recheck);
  }
  private state(recheck: boolean, completed?: { failed: boolean; key: string }): WorktreeSetupState {
    const { dir, forge } = this.project;
    if (!this.project.branch) return setupState(this.id, dir, this.dataDir, false);
    let branch: string | undefined;
    let inputs: SetupInputs;
    try {
      const { base, from } = this.start();
      branch = from ?? base.slice(0, 8);
      if (this.cached?.base !== base || (recheck && this.cached.inputs.error)) this.cached = { base, inputs: inspectCommit(dir, base) };
      inputs = this.cached.inputs;
    } catch (err) {
      const error = err instanceof MissingStartingCommit ? `${err.message} Then select Recheck.` : 'Could not inspect the starting commit. Check the floor branch and try again.';
      // A custom setup can replace broken configuration, but it cannot supply a worktree base.
      return { ...setupState(this.id, dir, this.dataDir, true, { error }, branch), warning: 'invalid', error };
    }
    const state = setupState(this.id, dir, this.dataDir, true, inputs, branch);
    if (completed && planKey(state.resolved) === completed.key) this.failedRevision = completed.failed ? state.revision : undefined;
    if (this.failedRevision === state.revision && state.warning !== 'invalid') state.warning = 'failed';
    const now = describeSetup(state.resolved);
    state.task = officePrompt(this.prompts, 'worktree.setup', { file: SETUP_FILE, include: INCLUDE_FILE, now, ...forgeVars(forge) });
    return state;
  }
  save(change: SetupChange, by: string, revision: string): WorktreeSetupState {
    const state = this.read();
    if (!state.git) throw new Error('Only Git floors have worktrees.');
    if (revision !== state.revision) throw new Error('The setup changed. Review the updated plan before saving.');
    const stamp = { by, at: Date.now() };
    if (change === 'automatic') {
      if (state.warning !== 'missing') throw new Error('Review the current configuration before using automatic setup.');
      writeOverride(this.dataDir, { setup: state.suggestion?.setup ?? '', copy: state.resolved.copy, automatic: true, ...stamp });
    } else if (change !== null) {
      const problem = setupProblem(change);
      if (problem) throw new Error(problem);
      writeOverride(this.dataDir, { setup: change.setup.trim(), copy: cleanPatterns(change.copy), ...stamp });
    } else writeOverride(this.dataDir, null);
    this.failedRevision = undefined;
    return this.read();
  }
  completed(failed: boolean, key: string) {
    return this.state(false, { failed, key });
  }
}
