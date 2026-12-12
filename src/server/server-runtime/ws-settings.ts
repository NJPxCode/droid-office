import { MAX_WORKER_LIMIT, parseWorkerLimit } from '../machine.js';
import { PROMPTS, PROMPT_MAX, isPromptId } from '../../shared/prompts.js';
import { officePrompt } from '../prompts.js';
import { LabelModelError, openAiLabel } from '../worker-label-model.js';
import { sameEndpointOrigin } from '../../shared/worker-labels.js';
import { str } from './validation.js';
import type { WsDomain } from './ws-types.js';
import { MODEL_MAX, SETUP_MAX } from './ws-validation.js';

import type { Floor } from '../floor.js';
import type { ClientTransport, ToastAll, ToastFloor } from './runtime-types.js';
import type { DroidCatalogue } from '../droid-models.js';
import type { HiddenModels } from '../hidden-models.js';
import type { Machine } from '../machine.js';
import type { createOfficePreferences } from './office-preferences.js';
import type { createWorkerLabels } from './worker-labels.js';

interface SettingsDependencies {
  transport: Pick<ClientTransport, 'broadcast' | 'sendTo' | 'toFloor'>;
  preferences: Pick<ReturnType<typeof createOfficePreferences>, 'leaveOnMerge' | 'freshMain' | 'shellIntegration' | 'bundledSkills' | 'prompts' | 'subagents'>;
  labels: Pick<ReturnType<typeof createWorkerLabels>, 'labelPreferences' | 'workerLabels'>;
  toastAll: ToastAll;
  floors: Map<string, Floor>;
  hiddenModels: HiddenModels;
  droidModels: DroidCatalogue;
  toastFloor: ToastFloor;
  machine: Machine;
}

export function createSettingsHandler({
  transport: { broadcast, sendTo, toFloor },
  preferences: { leaveOnMerge, freshMain, shellIntegration, bundledSkills, prompts, subagents },
  labels: { labelPreferences, workerLabels },
  toastAll,
  floors,
  hiddenModels,
  droidModels,
  toastFloor,
  machine,
}: SettingsDependencies) {
  let labelSettingsRevision = 0;

  const handleSettings: WsDomain = (action, msg) => {
    const { c, who, here, done, stop, defer } = action;
    switch (msg.t) {
      case 'leaveOnMerge.set': {
        const on = msg.on === true;
        if (on === leaveOnMerge.on) break;
        leaveOnMerge.set(on, who);
        toastAll(on ? `🏠 ${who} set workers to go home by themselves once their pull request merges` : `🪑 ${who} set workers whose pull request merged to stay until they're sent home`);
        // The ones already merged go now.
        if (on) for (const f of floors.values()) f.sendLandedHome();
        break;
      }
      case 'freshMain.set': {
        const on = msg.on === true;
        if (on === freshMain.on) break;
        freshMain.set(on, who);
        toastAll(on ? `🌿 ${who} set fresh workers to start from the latest main` : `🌿 ${who} set fresh workers to start from the branch the checkout is on`);
        break;
      }
      case 'shellIntegration.set': {
        if (typeof msg.on !== 'boolean') return stop('Shell prompt integration must be on or off.');
        if (msg.on !== shellIntegration.on) shellIntegration.set(msg.on, who);
        done();
        break;
      }
      case 'bundledSkills.set': {
        const wasOn = bundledSkills.on;
        const problems = bundledSkills.set(msg, who);
        for (const problem of problems) console.warn(problem);
        if (problems.length) return stop(problems[0]);
        if (typeof msg.on === 'boolean' && msg.on !== wasOn) {
          toastAll(msg.on ? `🧩 ${who} turned bundled skills on` : `🧩 ${who} turned bundled skills off`);
        }
        break;
      }
      case 'models.hide':
      case 'models.hideNative': {
        const error = msg.t === 'models.hide' ? hiddenModels.set(msg.id, msg.hidden) : hiddenModels.setHideNative(msg.hidden);
        if (error) return stop(error);
        broadcast({ t: 'models.hidden', ids: hiddenModels.state(), hideNative: hiddenModels.hideNative() });
        done();
        break;
      }
      case 'workerLabels.set': {
        const resolved = labelPreferences.resolve(msg.settings);
        if ('error' in resolved) return stop(resolved.error);
        const next = resolved.settings;
        const revision = ++labelSettingsRevision;
        const save = () => {
          if (revision !== labelSettingsRevision) return stop('Worker label settings changed while verifying this selection. Try again.');
          const error = labelPreferences.set(msg.settings);
          if (error) return stop(error);
          workerLabels.settingsChanged();
          done();
        };
        if (!next.on || next.implementation === 'openai') {
          save();
          break;
        }
        defer();
        void droidModels.get().then(
          (catalogue) => {
            const model = catalogue.models.find((m) => m.id === next.model);
            const efforts: readonly string[] = model?.labelReasoningEfforts ?? model?.supportedReasoningEfforts ?? [];
            if (!model || !efforts.includes(next.effort)) return stop('Choose an available label model and one of its supported reasoning efforts.');
            save();
          },
          () => stop('Could not verify the selected label model. Settings are unchanged.'),
        );
        break;
      }
      case 'workerLabels.test': {
        const resolved = labelPreferences.resolve(msg.settings);
        if ('error' in resolved) return stop(resolved.error);
        if (resolved.settings.implementation !== 'openai') return stop('Choose OpenAI-compatible endpoint to test an endpoint.');
        // Guard against racing settings updates: reuse the saved key only if it still matches this origin.
        const keyToSend = msg.settings?.apiKey !== undefined ? resolved.apiKey : sameEndpointOrigin(labelPreferences.get().baseUrl, resolved.settings.baseUrl) ? labelPreferences.apiKey() : undefined;
        defer();
        const startedAt = Date.now();
        void openAiLabel(
          {
            text: 'user: Fix the expired-session redirect loop on /dashboard\n\nassistant: Tracing the auth middleware check that sends expired cookies back to /dashboard instead of /login',
          },
          resolved.settings,
          keyToSend,
          officePrompt(prompts, 'office.namer'),
          AbortSignal.timeout(15_000),
          15_000,
        ).then(
          (task) => done(undefined, undefined, `Connected (${Date.now() - startedAt} ms) · sample label: “${task.name}” — ${task.summary}`),
          (err) => stop(err instanceof LabelModelError ? err.message : 'Endpoint test failed.'),
        );
        break;
      }
      case 'subagents.set': {
        const before = subagents.settings;
        const err = subagents.set(msg.settings, who);
        if (err) return stop(err);
        const after = subagents.settings;
        if (before.on !== after.on) toastAll(after.on ? `🧭 ${who} let workers hire subagents` : `🧭 ${who} turned subagents off: nobody hires new ones`);
        else toastAll(`🧭 ${who} changed the Subagents settings`);
        break;
      }
      case 'prompts.set': {
        if (!isPromptId(msg.id) || (msg.text !== null && typeof msg.text !== 'string')) return;
        const was = !!prompts.state().custom[msg.id];
        const err = prompts.setPrompt(msg.id, msg.text === null ? null : str(msg.text, PROMPT_MAX + 1), who);
        if (err) return stop(err);
        if (msg.id === 'office.namer') workerLabels.settingsChanged();
        const now = !!prompts.state().custom[msg.id];
        const { label } = PROMPTS[msg.id];
        if (now) toastAll(`📝 ${who} rewrote the “${label}” prompt`);
        else if (was) toastAll(`📝 ${who} put the default “${label}” prompt back`);
        break;
      }
      case 'prompts.agent': {
        const ch = msg.choice;
        if (ch !== null && (!ch || typeof ch !== 'object')) return;
        const choice = ch && {
          model: ch.model === undefined || ch.model === '' ? undefined : str(ch.model, MODEL_MAX + 1),
          effort: ch.effort === undefined ? undefined : ch.effort,
        };
        const err = prompts.setAgent(choice, who);
        if (err) return stop(err);
        toastAll(choice ? `🤖 ${who} set the office’s default worker` : `🤖 ${who} put the office’s default worker back to Droid’s own default`);
        break;
      }
      case 'worktreeSetup.get': {
        const floor = here();
        if (floor) sendTo(c, { t: 'worktreeSetup', state: floor.worktreeSetup() });
        break;
      }
      case 'worktreeSetup.set': {
        const floor = here();
        if (!floor) break;
        if (!floor.project.branch) return stop("This floor's project isn't a git checkout, so its workers have no worktrees to set up");
        const s = msg.setup;
        if (s !== null && (!s || typeof s !== 'object' || typeof s.setup !== 'string' || !Array.isArray(s.copy))) return;
        const setup = s && {
          setup: str(s.setup, SETUP_MAX).trim(),
          copy: s.copy
            .slice(0, 50)
            .map((p) => str(p, 300).trim())
            .filter(Boolean),
        };
        try {
          toFloor(floor, { t: 'worktreeSetup', state: floor.setWorktreeSetup(setup, who) });
        } catch (err) {
          return stop(`Could not save the worktree setup: ${(err as Error).message}`);
        }
        toastFloor(floor, setup ? `🌿 ${who} set how this floor's new worktrees are set up` : `🌿 ${who} put this floor's worktree setup back to the repository's`);
        break;
      }
      case 'machine.limit': {
        const limit = msg.limit === null ? undefined : parseWorkerLimit(msg.limit);
        if (msg.limit !== null && limit === undefined) return stop(`The worker limit is a whole number from 1 to ${MAX_WORKER_LIMIT}`);
        const err = machine.setLimit(limit, who);
        if (err) return stop(err);
        const now = machine.limit;
        toastAll(limit !== undefined ? `⚙️ ${who} set the worker limit to ${now}` : now === undefined ? `⚙️ ${who} took the worker limit off` : `⚙️ ${who} put the worker limit back to ${now} (--max-workers)`);
        break;
      }
    }
    action.unanswered();
  };
  return handleSettings;
}
