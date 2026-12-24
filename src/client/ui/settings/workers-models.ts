import { DEFAULT_LIMIT_AUTO_CONTINUE, type DroidCoreFallbackPolicy, type LimitAutoContinueSettings, type LimitResumeTier } from '../../../shared/limit-auto-continue';
import { DEFAULT_ORCHESTRATOR_SETTINGS, type OrchestratorSettings } from '../../../shared/mission-control';
import { SUBAGENT_MAX_PER_LEAD, type AgentChoice, type SubagentSettings } from '../../../shared/protocol';
import { ORCHESTRATOR_MODEL_CHANGE, orchestratorStarted } from '../../mission';
import type { Net } from '../../net';
import { loadSettings, rememberDeskModels, saveSettings, SETTINGS_KEY, store } from '../../state';
import type { SettingsCardTitle } from '../../../shared/settings-nav';
import { icon } from '../icons';
import { h } from '../dom';
import { preferenceInput, type Save } from './autosave';
import { enabledModelSettings } from '../enabled-models';
import { disclosure, toggle as kitToggle } from '../kit';
import { modelPicker } from '../model-picker';
import { agentFields, droidCatalogue, modelBadge, officeChoice, pickerModel } from '../models';
import { restartOrchestrator } from '../orchestrator';
import { openPromptEditor } from '../prompts';
import { subagentModelPicker } from '../subagent-models';
import { workerLabelSettings } from '../worker-labels';
import { card, choiceLabel, desc, group, nest, radios, subagentSettings, toggle } from './helpers';
export function workersRows(net: Net, save: Save) {
  const freshNote = desc();
  const fresh = radios(
    'Where fresh workers start',
    [
      [true, 'Latest floor branch'],
      [false, 'Checkout’s branch'],
    ] as const,
    () => store.freshMain.on,
    (on) => save(() => ({ t: 'freshMain.set', on }), paintFresh),
  );
  const paintFresh = () => {
    fresh.paint();
    freshNote.textContent = store.freshMain.on ? 'Use the repository default unless this floor specifies another branch.' : 'Use your current branch unless this floor specifies another branch.';
  };
  paintFresh();
  const limitInput = h('input.input.setting-number', { type: 'text', inputmode: 'numeric', 'aria-label': 'Most workers at once', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const limitClear = h('button.btn.sm.ghost', { type: 'button' });
  const limitRow = h('div.row', {}, limitInput, limitClear);
  const limitNote = desc();
  const limit = preferenceInput(
    limitInput,
    () => String(store.machine.limit ?? ''),
    (value) => save(() => ({ t: 'machine.limit', limit: Number(value) }), paintLimit),
    (value) => {
      const max = store.machine.ceiling ?? 500;
      return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max ? '' : `Enter a whole number from 1 to ${max}.`;
    },
  );
  function paintLimit() {
    const m = store.machine;
    limit.sync();
    limitInput.placeholder = 'No limit';
    limitClear.textContent = m.ceiling ? `Reset to ${m.ceiling}` : 'No limit';
    limitClear.classList.toggle('hidden', !m.set);
    limitNote.textContent = `${m.workers} working now. Includes shells on all floors.`;
  }
  paintLimit();
  limitClear.addEventListener('click', () => {
    limit.reset();
    void save(() => ({ t: 'machine.limit', limit: null }), paintLimit);
  });
  const leaveNote = desc();
  const leave = radios(
    'Workers whose pull request merged',
    [
      [true, 'Go home'],
      [false, 'Stay'],
    ] as const,
    () => store.leaveOnMerge.on,
    (on) => save(() => ({ t: 'leaveOnMerge.set', on }), paintLeave),
  );
  const paintLeave = () => {
    leave.paint();
    leaveNote.textContent = store.leaveOnMerge.on ? 'Remove idle workers and their worktrees and branches when the terminal closes. Keep uncommitted or unpushed work.' : 'Keep the worker at its desk until you send it home.';
  };
  paintLeave();
  const promptsOpen = h('button.btn.sm', { type: 'button', onclick: () => openPromptEditor(net) }, 'View prompts…');
  const promptsNote = desc();
  const paintPrompts = () => void (promptsNote.textContent = 'Read instructions for handoffs, reviews, subagents, visits and worker labels.');
  paintPrompts();
  const bundledSkillsOn = toggle(
    'Bundled skills',
    () => store.bundledSkills.on,
    (on) => save(() => ({ t: 'bundledSkills.set', on }), paintBundledSkills),
  );
  const bundledSkillsNote = desc();
  const bundledSkillsList = h('div.list.boxed', { 'aria-label': 'Bundled skills' });
  const bundledSkillsDisclosure = disclosure('Choose skills', bundledSkillsList);
  const autoReview = { label: 'Automatic', note: 'Latest GPT Sol', detail: 'Prefer DroidProxy when available, then Factory.' };
  const reviewModel = modelPicker({ label: 'Review model', models: [], none: autoReview, onChange: (id) => save(() => ({ t: 'bundledSkills.set', reviewModel: id || null }), paintReview) });
  const reviewNote = desc();
  const reviewRow = nest(card('Review model', { desc: reviewNote, below: [reviewModel.element] }));
  const paintReview = () => {
    const { skills, reviewModel: id } = store.bundledSkills;
    const active = skills.some((sk) => sk.name === 'review-loop' && sk.status === 'installed');
    void (reviewRow.classList.toggle('hidden', !active), reviewModel.setDisabled(!active), reviewModel.set(id ?? ''));
    const allowed = store.subagents.models;
    reviewNote.textContent =
      id && allowed?.length && !allowed.some((m) => m.id === id)
        ? 'To use this reviewer in the office, add it under Subagents & visits → Models leads can pick.'
        : 'Reviewer for /review-loop, /full-send and /full-stop. Automatic prefers DroidProxy when available.';
  };
  void droidCatalogue().then(
    ({ models }) => reviewModel.setModels(models.map(pickerModel), autoReview),
    () => void (reviewNote.textContent = 'Could not load Droid models. Reopen Settings to try again.'),
  );
  const paintBundledSkills = () => {
    const s = store.bundledSkills;
    void (paintReview(), bundledSkillsOn.paint());
    const total = s.skills.length;
    const installed = s.skills.filter((sk) => sk.status === 'installed').length;
    const overridden = s.skills.filter((sk) => sk.status === 'overridden').length;
    const errors = s.skills.filter((sk) => sk.status === 'error').length;
    bundledSkillsDisclosure.classList.toggle('hidden', total === 0);
    if (!total) void ((bundledSkillsNote.textContent = 'No bundled skills found in this installation.'), (bundledSkillsDisclosure.meta.textContent = ''));
    else if (!s.on) {
      bundledSkillsNote.textContent = overridden ? `Off. Your own copies stay untouched (${overridden} overridden).` : 'Off. Droid Office removes only the skills it manages and leaves your own skills alone.';
      bundledSkillsDisclosure.meta.textContent = `Off · ${total} available`;
    } else {
      const parts = [`${installed} of ${total} active`];
      if (overridden) parts.push(`${overridden} overridden by your copy`);
      if (errors) parts.push(`${errors} error${errors === 1 ? '' : 's'}`);
      bundledSkillsNote.textContent = 'Shipping, review and PR workflows synced to ~/.factory/skills/ for every worker (and standalone Droid). Your own copies in ~/.agents/skills/ or ~/.factory/skills/ always win.';
      bundledSkillsDisclosure.meta.textContent = parts.join(' · ');
    }
    const disabledSet = new Set(s.disabled);
    bundledSkillsList.replaceChildren(
      ...s.skills.map((sk) => {
        const label = sk.userInvocable ? `/${sk.name}` : sk.name;
        const badge = sk.userInvocable ? null : h('span.pill', {}, 'Automatic');
        let statusText = sk.description;
        if (sk.status === 'overridden') statusText = `Your copy at ${sk.overriddenBy ?? 'personal skills'} takes precedence.`;
        else if (sk.status === 'error') statusText = sk.error ?? 'Could not sync this skill.';
        const sw = kitToggle({
          id: `bundled-skill-${sk.name}`,
          label: `Enable ${sk.name}`,
          bare: true,
          checked: s.on && !disabledSet.has(sk.name),
          disabled: !s.on || sk.status === 'overridden',
          onChange: (checked) => {
            void save(() => {
              const next = new Set(store.bundledSkills.disabled);
              if (checked) next.delete(sk.name);
              else next.add(sk.name);
              return { t: 'bundledSkills.set', disabled: [...next] };
            }, paintBundledSkills);
          },
        });
        return h('div.list-row', {}, h('div.list-main', {}, h('div.list-title.row', { title: label }, h('span', {}, label), badge), h('div.list-meta', { title: statusText }, statusText)), sw);
      }),
    );
  };
  paintBundledSkills();
  const workerLabels = workerLabelSettings(net, save);
  const labels = disclosure('Configure', workerLabels.element);
  const paintLabels = () => {
    const s = store.workerLabels.settings;
    const modelName = s.implementation === 'openai' ? (s.model.length > 28 ? `${s.model.slice(0, 27)}…` : s.model) : (modelBadge(s.model, undefined) ?? s.model);
    labels.meta.textContent = s.on ? `On · ${modelName} · every ${s.intervalSeconds} s` : 'Off';
  };
  paintLabels();
  const limitSettings = (): LimitAutoContinueSettings => ({
    on: store.limitAutoContinue?.on ?? DEFAULT_LIMIT_AUTO_CONTINUE.on,
    droidCoreFallback: store.limitAutoContinue?.droidCoreFallback ?? DEFAULT_LIMIT_AUTO_CONTINUE.droidCoreFallback,
    resumeOn: store.limitAutoContinue?.resumeOn ?? DEFAULT_LIMIT_AUTO_CONTINUE.resumeOn,
  });
  const sendLimitSettings = (patch: Partial<LimitAutoContinueSettings>) => save(() => ({ t: 'limitAutoContinue.set', settings: { ...limitSettings(), ...patch } }), paintLimits);
  const autoContinueNote = desc();
  const memoryChecks = radios<NonNullable<SubagentSettings['memoryChecks']>>(
    'Memory reminders',
    [
      ['off', 'Off'],
      ['messages', 'Messages'],
      ['thoughts', 'Messages + thoughts'],
    ] as const,
    () => store.subagents.memoryChecks ?? 'off',
    (mode) => save(() => ({ t: 'subagents.set', settings: { ...subagentSettings(), memoryChecks: mode } }), paintMemory),
  );
  const memoryNote = desc();
  const paintMemory = () => {
    memoryChecks.paint();
    const missing = !store.gemini.connected || store.gemini.rejected;
    memoryNote.textContent = `Gemini Decisions 2 checks when to remind local workers. Google receives full replies and any enabled thoughts without redaction.${missing ? ' Add a key in Connections → AI services.' : ''}`;
  };
  const autoContinueOn = toggle(
    'Auto-continue on usage limits',
    () => limitSettings().on,
    (on) => sendLimitSettings({ on }),
  );
  const coreFallbackNote = desc();
  const coreFallback = radios<DroidCoreFallbackPolicy>(
    'Droid Core fallback',
    [
      ['allow', 'Allow'],
      ['block', 'Block'],
    ] as const,
    () => limitSettings().droidCoreFallback,
    (droidCoreFallback) => sendLimitSettings({ droidCoreFallback }),
  );
  const resumeOnNote = desc();
  const resumeOn = radios<LimitResumeTier>(
    'Restart paused workers when',
    [
      ['either', 'Either resets'],
      ['standard', 'Standard resets'],
      ['core', 'Droid Core resets'],
    ] as const,
    () => limitSettings().resumeOn,
    (resumeOn) => sendLimitSettings({ resumeOn }),
  );
  const resumeOnRow = nest(card('Restart paused workers when', { desc: resumeOnNote, control: resumeOn.row }));
  const paintLimits = () => {
    const s = limitSettings();
    const factoryConnected = store.factory.connection.connected && !store.factory.connection.rejected;
    void (autoContinueOn.paint(), coreFallback.paint(), resumeOn.paint());
    autoContinueNote.textContent = s.on
      ? factoryConnected
        ? 'Resume paused Factory workers when quota resets or you add Extra Usage.'
        : 'Resume when Droid’s reset timer ends. Connect Factory for live quota tracking.'
      : 'Keep Factory workers paused until you reply.';
    coreFallbackNote.textContent = s.droidCoreFallback === 'block' ? 'Pause Standard workers until their quota resets if Droid switches to Core.' : 'Let workers switch to Core when Standard quota runs out.';
    const showResumeOn = s.on && s.droidCoreFallback === 'allow';
    resumeOnRow.classList.toggle('hidden', !showResumeOn);
    resumeOnNote.textContent =
      s.resumeOn === 'standard'
        ? 'Wait for Standard quota and restore the original Standard model.'
        : s.resumeOn === 'core'
          ? 'Resume Core workers when Core resets. Standard workers wait for Standard.'
          : 'Resume at the first reset. Restore the original model if Standard resets first.';
  };
  paintLimits();
  paintMemory();
  const offs = [
    store.on('leaveOnMerge', paintLeave),
    store.on('freshMain', paintFresh),
    store.on('machine', paintLimit),
    store.on('prompts', paintPrompts),
    store.on('bundledSkills', paintBundledSkills),
    store.on('subagents', paintReview),
    store.on('workerLabels', paintLabels),
    store.on('limitAutoContinue', paintLimits),
    store.on('subagents', paintMemory),
    store.on('gemini', paintMemory),
    store.on('factory', paintLimits),
  ];
  return {
    groups: [
      group(
        'Hiring',
        card('Where fresh workers start', { desc: freshNote, control: fresh.row }),
        card('Worker limit', { desc: h('span.stack.tight', {}, limitNote, limit.error), control: limitRow }),
        card('Workers whose pull request merged', { desc: leaveNote, control: leave.row }),
      ),
      group('Usage limits', card('Auto-continue on usage limits', { desc: autoContinueNote, control: autoContinueOn.el }), card('Droid Core fallback', { desc: coreFallbackNote, control: coreFallback.row }), resumeOnRow),
    ],
    guidance: [
      group(
        'Guidance',
        card('Memory reminders', {
          desc: memoryNote,
          control: memoryChecks.row,
        }),
        card('Prompts', { desc: promptsNote, control: promptsOpen }),
        card('Bundled skills', { desc: bundledSkillsNote, control: bundledSkillsOn.el, below: [bundledSkillsDisclosure] }),
        reviewRow,
        card('Worker labels', { control: workerLabels.control, desc: desc('Generate a subject and one-line summary for each local worker.'), below: [labels] }),
      ),
    ],
    dispose: () => {
      for (const off of offs) off();
      void (workerLabels.dispose(), reviewModel.close());
    },
  };
}
export function modelsRows(save: Save, open: (title: SettingsCardTitle) => void) {
  const agent = agentFields('office-agent', officeChoice());
  const agentBack = h('button.btn.sm.ghost', { type: 'button' }, 'Use launch default');
  const agentNote = desc();
  const paintAgent = () => {
    const picked = store.prompts.agent;
    agentBack.classList.toggle('hidden', !picked);
    agent.set(officeChoice());
    agentNote.textContent = 'Model and effort for new hires without a desk preference or explicit choice.';
  };
  paintAgent();
  const rememberDesks = toggle('Remember models at desks', rememberDeskModels, (on) => saveSettings(loadSettings(), on));
  const onStorage = (event: StorageEvent) => {
    if (event.key === SETTINGS_KEY || event.key === null) rememberDesks.paint();
  };
  window.addEventListener('storage', onStorage);
  rememberDesks.paint();
  agent.element.addEventListener('change', () => {
    const choice = agent.choice();
    void save(() => ({ t: 'prompts.agent', choice }), paintAgent);
  });
  agentBack.addEventListener('click', () => void save(() => ({ t: 'prompts.agent', choice: null }), paintAgent));
  const hideNative = toggle(
    'Hide native Factory models',
    () => store.hideNativeModels,
    (hidden) => save(() => ({ t: 'models.hideNative', hidden }), hideNative.paint),
  );
  hideNative.paint();
  const modelVisibility = enabledModelSettings(save);
  const related = h('div.list');
  const otherModels = group('Other model defaults', related);
  otherModels.classList.add('settings-related');
  const shortcut = (title: SettingsCardTitle, label: string, name: 'fork' | 'bolt' | 'pr' | 'tag') => {
    const value = h('span.list-meta');
    related.append(h('button.list-row', { type: 'button', onclick: () => open(title) }, icon(name), h('span.list-main', {}, h('span.list-title', {}, label), value), icon('chevron', 14)));
    return (text: string) => {
      value.textContent = value.title = text;
    };
  };
  const team = shortcut('Subagent worker', 'Subagents', 'fork');
  const mission = shortcut('Orchestrator model', 'Orchestrator', 'bolt');
  const review = shortcut('Review model', 'Code review', 'pr');
  const labels = shortcut('Worker labels', 'Worker labels', 'tag');
  function paintRelated() {
    const orchestrator = store.missionControl?.orchestrator.settings;
    const worker = store.workerLabels.settings;
    const reviewer = store.bundledSkills.reviewModel;
    team(!store.subagents.on ? 'Subagents off' : store.subagents.agent ? choiceLabel(store.subagents.agent) : 'Default worker');
    mission(!orchestrator?.on ? 'Orchestrator off' : (modelBadge(orchestrator.model, orchestrator.effort) ?? 'Default worker'));
    review(!store.bundledSkills.skills.some((skill) => skill.name === 'review-loop' && skill.status === 'installed') ? 'Review skill off' : reviewer ? (modelBadge(reviewer, undefined) ?? reviewer) : 'Automatic');
    labels(!worker.on ? 'Off' : worker.implementation === 'openai' ? worker.model : (modelBadge(worker.model, undefined) ?? worker.model));
  }
  paintRelated();
  const offs = [store.on('prompts', paintAgent), store.on('enabledModels', hideNative.paint), ...(['subagents', 'missionControl', 'bundledSkills', 'workerLabels'] as const).map((key) => store.on(key, paintRelated))];
  return {
    groups: [
      group(
        null,
        card('Default worker', { desc: agentNote, control: agentBack, below: [agent.element] }),
        card('Remember models at desks', { desc: desc('Reuse the last model and effort at each desk in this browser. Turning this off keeps your choices for later.'), control: rememberDesks.el }),
      ),
      otherModels,
    ],
    visibility: [
      group(
        null,
        card('Hide native Factory models', {
          desc: desc('Show only DroidProxy and other custom models, including when Factory adds new models.'),
          control: hideNative.el,
        }),
        card('Enabled models', {
          desc: desc('Choose what appears on desktop, web and Android. Select all includes future models. Running workers and saved defaults stay unchanged.'),
          below: [modelVisibility.element],
        }),
      ),
    ],
    dispose: () => {
      for (const off of offs) off();
      window.removeEventListener('storage', onStorage);
      modelVisibility.dispose();
    },
  };
}
export function subagentsRows(save: Save) {
  const subSet = (patch: Partial<SubagentSettings>) => save(() => ({ t: 'subagents.set', settings: { ...subagentSettings(), ...patch } }), paintSubagents);
  const subOn = toggle(
    'Subagents',
    () => store.subagents.on,
    (on) => subSet({ on }),
  );
  const subNote = desc();
  const subSize = radios(
    'Most subagents per lead',
    Array.from({ length: SUBAGENT_MAX_PER_LEAD }, (_, i) => [i + 1, String(i + 1)] as const),
    () => store.subagents.maxPerLead,
    (maxPerLead) => subSet({ maxPerLead }),
  );
  const subSizeNote = desc();
  const subTree = radios(
    'Where subagents work',
    [
      [true, 'Own worktree'],
      [false, 'Lead’s checkout'],
    ] as const,
    () => store.subagents.worktree,
    (worktree) => subSet({ worktree }),
  );
  const subWake = radios(
    'Waking the lead',
    [
      [true, 'Wake it'],
      [false, 'Let it check'],
    ] as const,
    () => store.subagents.wakeLead,
    (wakeLead) => subSet({ wakeLead }),
  );
  const subTask = radios(
    'Droid’s Task tool',
    [
      [true, 'Omit it'],
      [false, 'Allow it'],
    ] as const,
    () => store.subagents.denyTask ?? true,
    (denyTask) => subSet({ denyTask }),
  );
  const subFallback = () => store.subagents.agent ?? officeChoice();
  const subAgent = agentFields('subagent-agent', subFallback());
  const subAgentBack = h('button.btn.sm', { type: 'button' }, 'Use the default worker');
  const subAgentNote = desc();
  subAgent.element.addEventListener('change', () => void subSet({ agent: subAgent.choice() }));
  subAgentBack.addEventListener('click', () => void subSet({ agent: undefined }));
  const subModels = subagentModelPicker((models) => subSet({ models }));
  const subModelsNote = desc();
  const subModelsMore = disclosure('Choose models', subModels.element);
  const officeMcp = toggle(
    'Office MCP',
    () => store.subagents.officeMcp ?? true,
    (officeMcp) => subSet({ officeMcp }),
  );
  const appBuilds = toggle(
    'Build app cards automatically',
    () => store.subagents.appCardBuilds ?? true,
    (appCardBuilds) => subSet({ appCardBuilds }),
  );
  const presentCards = toggle(
    'Workers can open cards beside you',
    () => store.subagents.presentCards ?? true,
    (presentCards) => subSet({ presentCards }),
  );
  const visitsOn = toggle(
    'Visits between workers',
    () => store.subagents.visits ?? true,
    (visits) => subSet({ visits }),
  );
  const visitsNote = desc();
  const subOptions = nest(
    card('Team size', { desc: subSizeNote, control: subSize.row }),
    card('Where subagents work', { desc: desc('Own worktrees let subagents change files side by side, each on its own branch. A lead can still choose when hiring.'), control: subTree.row }),
    card('Waking the lead', { desc: desc('When a subagent reports back, a resting lead is nudged to read it. A busy lead hears it as its turn ends, and carries on with it.'), control: subWake.row }),
    card('Droid’s Task tool', {
      desc: desc('Omit Task to require team_hire, which gives each helper a desk and terminal. Applies when a local worker starts or resumes.'),
      control: subTask.row,
    }),
    card('Subagent worker', { desc: subAgentNote, control: subAgentBack, below: [subAgent.element] }),
    card('Models leads can pick', { desc: subModelsNote, below: [subModelsMore] }),
  );
  const paintSubagents = () => {
    const s = store.subagents;
    for (const r of [officeMcp, appBuilds, presentCards, subOn, subSize, subTree, subWake, subTask, visitsOn]) r.paint();
    subOptions.classList.toggle('hidden', !s.on);
    subNote.textContent = s.on ? 'Let workers hire helpers at nearby desks. Helpers report to their lead and cannot hire their own team.' : 'Hiring is refused. Subagents already working carry on and can still report back.';
    subSizeNote.textContent = `Up to ${s.maxPerLead} per lead at once; the worker limit still counts each one.`;
    subAgent.set(subFallback());
    subAgentBack.classList.toggle('hidden', !s.agent);
    subAgentNote.textContent = s.agent
      ? `Subagents start on ${choiceLabel(s.agent)} unless their lead chooses another model or effort.`
      : `Subagents start on the default worker (${choiceLabel(officeChoice())}, Models → Default worker) unless their lead chooses another model or effort.`;
    subModels.paint(s.models);
    const n = s.models?.length ?? 0;
    subModelsMore.meta.textContent = n ? `${n} picked` : 'Any model';
    subModelsNote.textContent = n
      ? `Leads choose from these ${n} by your notes and each model’s credit multiplier; hire refuses any other. The subagent worker is always allowed.`
      : 'Leads may give a subagent any model. Pick some to limit them, with a note on what each is for.';
    visitsNote.textContent = (s.visits ?? true) ? 'Let workers read each other’s screens, ask questions and hand off work. Urgent messages cancel the recipient’s turn.' : 'Visit tools are unavailable, and visits under way end.';
  };
  paintSubagents();
  const offs = [store.on('prompts', paintSubagents), store.on('subagents', paintSubagents)];
  return {
    groups: [
      group(
        null,
        card('Office MCP', { desc: desc('Local Droid workers get the office’s tools for subagents, the Whiteboard and visits. Off: workers get no office tools.'), control: officeMcp.el }),
        card('Build app cards automatically', {
          desc: desc(
            'Workers can start a small React app as a Whiteboard card. The office installs it with npm and runs its build after every save, with the same access as the worker’s own terminal. Off: new app cards are refused and existing ones keep their last build.',
          ),
          control: appBuilds.el,
        }),
        card('Workers can open cards beside you', { desc: desc('Workers can open a Whiteboard card in a pane beside you in the web companion without moving focus or replacing what you are looking at.'), control: presentCards.el }),
      ),
      group('Subagents', card('Subagents', { desc: subNote, control: subOn.el }), subOptions),
      group('Visits', card('Visits between workers', { desc: visitsNote, control: visitsOn.el })),
    ],
    dispose: () => {
      for (const off of offs) off();
      subModels.dispose();
    },
  };
}
export function orchestratorRows(net: Net, save: Save) {
  const orcSettings = (): OrchestratorSettings => store.missionControl?.orchestrator.settings ?? DEFAULT_ORCHESTRATOR_SETTINGS;
  const orcSet = (patch: Partial<OrchestratorSettings>) => save(() => ({ t: 'orchestrator.set', settings: { ...orcSettings(), ...patch } }), paintOrchestrator);
  const orcOn = toggle(
    'Orchestrator',
    () => orcSettings().on,
    (on) => orcSet({ on }),
  );
  const orcNote = desc();
  const orcBlocked = h('p.note.warn.hidden', { role: 'status' });
  const orcPicked = (): AgentChoice | undefined => {
    const { model, effort } = orcSettings();
    return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined;
  };
  const orcAgent = agentFields('orchestrator-agent', orcPicked() ?? officeChoice());
  const orcBack = h('button.btn.sm', { type: 'button' }, 'Use the default worker');
  const orcAgentNote = desc();
  orcAgent.element.addEventListener('change', () => {
    const { model, effort } = orcAgent.choice();
    void orcSet({ model, effort });
  });
  orcBack.addEventListener('click', () => void orcSet({ model: undefined, effort: undefined }));
  const orcReset = h('button.btn.sm', { type: 'button', onclick: () => restartOrchestrator(net) }, 'Restart…');
  const orcResetNote = desc();
  const orcBrief = h('button.btn.sm', { type: 'button', onclick: () => openPromptEditor(net, 'orchestrator.system') }, 'View brief…');
  const orcOptions = nest(
    card('Orchestrator model', { desc: orcAgentNote, control: orcBack, below: [orcAgent.element] }),
    card('Restart', { desc: orcResetNote, control: orcReset }),
    card('Orchestrator brief', { desc: desc('What the office tells the Orchestrator about its job and its tools.'), control: orcBrief }),
  );
  const paintOrchestrator = () => {
    const s = orcSettings();
    const blocked = store.missionControl?.orchestrator.blocked;
    const missing = !store.missionControl;
    void (orcOn.paint(), orcOn.el.classList.toggle('hidden', missing), orcOptions.classList.toggle('hidden', missing || !s.on));
    const note = () => {
      if (missing) return 'This office has no Orchestrator yet: restart it to get one.';
      if (s.on) return 'From Mission Control, delegate work across floors to one agent that hires workers, answers questions and reports back.';
      return 'Stops the session and hides it on all floors. Existing workers keep working independently.';
    };
    void ((orcNote.textContent = note()), (orcBlocked.textContent = s.on && blocked ? `It can’t start now: ${blocked}` : ''), orcBlocked.classList.toggle('hidden', !(s.on && blocked)));
    const picked = orcPicked();
    orcAgent.set(picked ?? officeChoice());
    orcBack.classList.toggle('hidden', !picked);
    orcAgentNote.textContent = `${picked ? `It runs on ${choiceLabel(picked)}.` : `It runs on the default worker (${choiceLabel(officeChoice())}, Models → Default worker).`} ${ORCHESTRATOR_MODEL_CHANGE}`;
    const started = orchestratorStarted(store.missionControl);
    orcReset.toggleAttribute('disabled', !started);
    orcResetNote.textContent = started ? 'Ends its session and starts a fresh one with an empty context. Workers it hired keep working and stay on its team.' : 'No session yet. Its first prompt starts one.';
  };
  paintOrchestrator();
  const offs = [store.on('missionControl', paintOrchestrator), store.on('prompts', paintOrchestrator)];
  return {
    groups: [orcBlocked, group(null, card('Orchestrator', { desc: orcNote, control: orcOn.el }), orcOptions)],
    dispose: () => {
      for (const off of offs) off();
    },
  };
}
