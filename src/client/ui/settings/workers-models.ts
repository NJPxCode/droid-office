import { DEFAULT_LIMIT_AUTO_CONTINUE, type DroidCoreFallbackPolicy, type LimitAutoContinueSettings, type LimitResumeTier } from '../../../shared/limit-auto-continue';
import { DEFAULT_ORCHESTRATOR_SETTINGS, type OrchestratorSettings } from '../../../shared/mission-control';
import { SUBAGENT_MAX_PER_LEAD, type AgentChoice, type SubagentSettings } from '../../../shared/protocol';
import { ORCHESTRATOR_MODEL_CHANGE, orchestratorStarted } from '../../mission';
import type { Net } from '../../net';
import { loadSettings, rememberDeskModels, saveSettings, SETTINGS_KEY, store } from '../../state';
import { h } from '../dom';
import { hiddenModelSettings } from '../hidden-models';
import { disclosure, toggle as kitToggle } from '../kit';
import { modelPicker } from '../model-picker';
import { agentFields, droidCatalogue, modelBadge, officeChoice, pickerModel } from '../models';
import { restartOrchestrator } from '../orchestrator';
import { openPromptEditor } from '../prompts';
import { subagentModelPicker } from '../subagent-models';
import { workerLabelSettings } from '../worker-labels';
import { card, choiceLabel, desc, group, nest, radios, subagentSettings, toggle } from './helpers';
export function workersRows(net: Net) {
  const freshNote = desc();
  const fresh = radios(
    'Where fresh workers start',
    [
      [true, 'Latest floor branch'],
      [false, 'Checkout’s branch'],
    ] as const,
    () => store.freshMain.on,
    (on) => net.send({ t: 'freshMain.set', on }),
  );
  const paintFresh = () => {
    fresh.paint();
    freshNote.textContent = store.freshMain.on
      ? 'From the latest floor branch: the repository default, unless the floor menu picks another. Subagents start where their lead says.'
      : 'From the branch the checkout is on, unless the floor menu picks one. Subagents start where their lead says.';
  };
  paintFresh();
  const limitInput = h('input.input.setting-number', { type: 'text', inputmode: 'numeric', 'aria-label': 'Most workers at once', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const limitSave = h('button.btn', { type: 'button' }, 'Set');
  const limitClear = h('button.btn.ghost', { type: 'button' });
  const limitRow = h('div.row', {}, h('div.input-group', {}, limitInput, limitSave), limitClear);
  const limitNote = desc();
  const paintLimit = () => {
    const m = store.machine;
    void ((limitInput.placeholder = m.limit !== undefined ? String(m.limit) : m.ceiling ? `1 to ${m.ceiling}` : 'e.g. 6'), (limitClear.textContent = m.ceiling ? `Back to ${m.ceiling}` : 'No limit'));
    limitClear.classList.toggle('hidden', !m.set);
    limitNote.textContent =
      m.limit === undefined ? `No limit: a worker for every free seat. ${m.workers} working now, across every floor.` : `At most ${m.limit} at once across every floor, shells included (${m.workers} now). Hiring past it is refused.`;
  };
  paintLimit();
  const saveLimit = () => {
    const n = Number(limitInput.value.trim());
    if (!limitInput.value.trim() || !Number.isInteger(n) || n < 1) return limitInput.focus();
    void (net.send({ t: 'machine.limit', limit: n }), (limitInput.value = ''));
  };
  void (limitSave.addEventListener('click', saveLimit),
  limitInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveLimit();
  }));
  limitClear.addEventListener('click', () => net.send({ t: 'machine.limit', limit: null }));
  const leaveNote = desc();
  const leave = radios(
    'Workers whose pull request merged',
    [
      [true, 'Go home'],
      [false, 'Stay'],
    ] as const,
    () => store.leaveOnMerge.on,
    (on) => net.send({ t: 'leaveOnMerge.set', on }),
  );
  const paintLeave = () => {
    leave.paint();
    leaveNote.textContent = store.leaveOnMerge.on
      ? 'Once idle with its terminal closed, a merged worker goes home and its worktree and branch are deleted. Uncommitted or unpushed work is kept.'
      : 'A merged worker stays at its desk, outlined in purple, until you send it home.';
  };
  paintLeave();
  const promptsOpen = h('button.btn.sm', { type: 'button', onclick: () => openPromptEditor(net) }, 'View prompts…');
  const promptsNote = desc();
  const paintPrompts = () => void (promptsNote.textContent = 'What the office tells workers for you: handoffs, reviews, subagent briefs, visits and the sign writer.');
  paintPrompts();
  const bundledSkillsOn = toggle(
    'Bundled skills',
    () => store.bundledSkills.on,
    (on) => net.send({ t: 'bundledSkills.set', on }),
  );
  const bundledSkillsNote = desc();
  const bundledSkillsList = h('div.list.boxed', { 'aria-label': 'Bundled skills' });
  const bundledSkillsDisclosure = disclosure('Choose skills', bundledSkillsList);
  const autoReview = { label: 'Automatic', note: 'Latest GPT Sol', detail: 'Prefer DroidProxy when available, then Factory.' };
  const reviewModel = modelPicker({ label: 'Review model', models: [], none: autoReview, onChange: (id) => net.send({ t: 'bundledSkills.set', reviewModel: id || null }) });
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
            const next = new Set(store.bundledSkills.disabled);
            if (checked) next.delete(sk.name);
            else next.add(sk.name);
            net.send({ t: 'bundledSkills.set', disabled: [...next] });
          },
        });
        return h('div.list-row', {}, h('div.list-main', {}, h('div.list-title.row', { title: label }, h('span', {}, label), badge), h('div.list-meta', { title: statusText }, statusText)), sw);
      }),
    );
  };
  paintBundledSkills();
  const workerLabels = workerLabelSettings(net);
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
  const sendLimitSettings = (patch: Partial<LimitAutoContinueSettings>) => net.send({ t: 'limitAutoContinue.set', settings: { ...limitSettings(), ...patch } });
  const autoContinueNote = desc();
  const memoryChecks = radios<NonNullable<SubagentSettings['memoryChecks']>>(
    'Memory reminders',
    [
      ['off', 'Off'],
      ['messages', 'Messages'],
      ['thoughts', 'Messages + thoughts'],
    ] as const,
    () => store.subagents.memoryChecks ?? 'messages',
    (mode) => net.send({ t: 'subagents.set', settings: { ...subagentSettings(), memoryChecks: mode } }),
  );
  const memoryProvider = radios<NonNullable<SubagentSettings['memoryProvider']>>(
    'Memory provider',
    [
      ['laya', 'Laya (local)'],
      ['gemini', 'Gemini Decisions 2'],
    ] as const,
    () => store.subagents.memoryProvider ?? 'laya',
    (provider) => net.send({ t: 'subagents.set', settings: { ...subagentSettings(), memoryProvider: provider } }),
  );
  const providerNote = desc();
  const paintMemory = () => {
    void (memoryChecks.paint(), memoryProvider.paint());
    const missing = !store.gemini.connected || store.gemini.rejected;
    providerNote.textContent = `Laya requires ~/.factory/memcheck. Gemini sends full replies and any enabled visible thoughts to Google without redaction.${missing ? ' Connect a valid Gemini key in Connections to use it.' : ''}`;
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
        ? 'On. When a native Factory worker hits a usage limit, the office watches Factory billing limits and sends “continue” once quota resets or Extra Usage is added.'
        : 'On (timer fallback). Connect a Factory API key in Connections for live limit tracking; otherwise the office waits for Droid’s reported reset countdown.'
      : 'Off. When a native Factory worker hits a usage limit, it stays paused until you reply.';
    coreFallbackNote.textContent =
      s.droidCoreFallback === 'block'
        ? 'Block. If Standard quota runs out and Droid drops a Standard worker down to Droid Core mid-run, the office interrupts it and holds it on its Standard model until Standard resets.'
        : 'Allow. If Standard quota runs out mid-run, Droid can drop down to a Droid Core model and keep working.';
    const showResumeOn = s.on && s.droidCoreFallback === 'allow';
    resumeOnRow.classList.toggle('hidden', !showResumeOn);
    resumeOnNote.textContent =
      s.resumeOn === 'standard'
        ? 'For Standard workers (even if they dropped down to Droid Core), wait until Standard resets, switch back to their Standard model, and send “continue”.'
        : s.resumeOn === 'core'
          ? 'For workers that dropped down to Droid Core (or started on it), send “continue” as soon as Droid Core resets. Workers still on Standard wait for Standard.'
          : 'Send “continue” as soon as either Standard or Droid Core resets. If Standard resets first for a worker that dropped down, it switches back to its Standard model first.';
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
        card('Worker limit', { desc: limitNote, control: limitRow }),
        card('Workers whose pull request merged', { desc: leaveNote, control: leave.row }),
      ),
      group('Usage limits', card('Auto-continue on usage limits', { desc: autoContinueNote, control: autoContinueOn.el }), card('Droid Core fallback', { desc: coreFallbackNote, control: coreFallback.row }), resumeOnRow),
      group(
        'Guidance',
        card('Memory reminders', {
          desc: desc('Remind local workers to check memory based on their replies and optionally visible thoughts. Off stops checks and releases the local model.'),
          control: memoryChecks.row,
        }),
        card('Memory provider', { desc: providerNote, control: memoryProvider.row }),
        card('Prompts', { desc: promptsNote, control: promptsOpen }),
        card('Bundled skills', { desc: bundledSkillsNote, control: bundledSkillsOn.el, below: [bundledSkillsDisclosure] }),
        reviewRow,
        card('Worker labels', { desc: desc('A task subject and a one-line summary over each local worker, written by a small model as it works.'), below: [labels] }),
      ),
    ],
    dispose: () => {
      for (const off of offs) off();
      void (workerLabels.dispose(), reviewModel.close());
    },
  };
}
export function modelsRows(net: Net) {
  const agent = agentFields('office-agent', officeChoice());
  let agentTouched = false;
  void (agent.element.addEventListener('change', () => (agentTouched = true)), agent.element.addEventListener('input', () => (agentTouched = true)));
  const agentSave = h('button.btn.sm.primary', { type: 'button' }, 'Save');
  const agentBack = h('button.btn.sm', { type: 'button' });
  const agentActions = h('div.row', {}, agentSave, agentBack);
  const agentNote = desc();
  const paintAgent = () => {
    const picked = store.prompts.agent;
    void (agentBack.classList.toggle('hidden', !picked), (agentBack.textContent = `Back to ${store.project?.agentCmd.split(' ')[0].split(/[\\/]/).pop() ?? 'the --agent'}`));
    if (!agentTouched) agent.set(officeChoice());
    agentNote.textContent = `What a new worker runs when nobody picks a model.${picked ? '' : ' Now it’s the agent the office started with, on its own default model.'}`;
  };
  paintAgent();
  const rememberDesks = toggle('Remember models at desks', rememberDeskModels, (on) => saveSettings(loadSettings(), on));
  const onStorage = (event: StorageEvent) => {
    if (event.key === SETTINGS_KEY || event.key === null) rememberDesks.paint();
  };
  window.addEventListener('storage', onStorage);
  void (rememberDesks.paint(), agentSave.addEventListener('click', () => void ((agentTouched = false), net.send({ t: 'prompts.agent', choice: agent.choice() }))));
  agentBack.addEventListener('click', () => void ((agentTouched = false), net.send({ t: 'prompts.agent', choice: null })));
  const hideNativeError = h('p.field-error', { hidden: true });
  const hideNative = toggle(
    'Hide native Factory models',
    () => store.hideNativeModels,
    (hidden) => {
      void net
        .request({ t: 'models.hideNative', hidden })
        .then((result) => {
          void ((hideNativeError.hidden = result.ok), (hideNativeError.textContent = result.ok ? '' : (result.error ?? 'Could not save model visibility.')));
          if (!result.ok) hideNative.paint();
        })
        .catch((err) => void ((hideNativeError.hidden = false), (hideNativeError.textContent = (err instanceof Error ? err.message : String(err)) || 'Could not save model visibility.'), hideNative.paint()));
    },
  );
  hideNative.paint();
  let pickerMeta: HTMLElement | undefined;
  let pickerHiddenCount: number | undefined;
  const paintPickerModels = (n: number | undefined) => {
    pickerHiddenCount = n;
    if (pickerMeta) pickerMeta.textContent = n === undefined ? '' : n ? `${n} hidden` : 'All shown';
  };
  const modelVisibility = hiddenModelSettings(net, paintPickerModels);
  const pickerModels = disclosure('Choose models', modelVisibility.element);
  void ((pickerMeta = pickerModels.meta), paintPickerModels(pickerHiddenCount));
  const offs = [store.on('prompts', paintAgent), store.on('hiddenModels', () => hideNative.paint())];
  return {
    groups: [
      group(
        null,
        card('Default worker', { desc: agentNote, below: [agent.element, agentActions] }),
        card('Remember models at desks', { desc: desc('Remember each desk’s model and effort in this browser. When off, new hires use the default worker. Saved choices return if you turn it back on.'), control: rememberDesks.el }),
        card('Hide native Factory models', {
          desc: h('span.stack.tight', {}, desc('Automatically hide Factory’s built-in models so menus and pickers only show DroidProxy and your other custom models. Running workers and saved defaults stay as they are.'), hideNativeError),
          control: hideNative.el,
        }),
        card('Models shown in pickers', { desc: desc('Hide the models you never use from every picker on desktop, web and Android. Running workers and saved defaults stay as they are.'), below: [pickerModels] }),
      ),
    ],
    dispose: () => {
      for (const off of offs) off();
      window.removeEventListener('storage', onStorage);
      modelVisibility.dispose();
    },
  };
}
export function subagentsRows(net: Net) {
  const subSet = (patch: Partial<SubagentSettings>) => net.send({ t: 'subagents.set', settings: { ...subagentSettings(), ...patch } });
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
  let subAgentTouched = false;
  void (subAgent.element.addEventListener('change', () => (subAgentTouched = true)), subAgent.element.addEventListener('input', () => (subAgentTouched = true)));
  const subAgentSave = h('button.btn.sm.primary', { type: 'button' }, 'Save');
  const subAgentBack = h('button.btn.sm', { type: 'button' }, 'Use the default worker');
  const subAgentNote = desc();
  subAgentSave.addEventListener('click', () => void ((subAgentTouched = false), subSet({ agent: subAgent.choice() })));
  subAgentBack.addEventListener('click', () => void ((subAgentTouched = false), subSet({ agent: undefined })));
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
      desc: desc(
        'Omitted, Droid’s built-in Task tool is left out of new local sessions and refused if a worker still calls it (after /clear, say), so workers delegate with team_hire instead, giving every helper a desk and a terminal you can watch. Applies when a worker next starts or resumes.',
      ),
      control: subTask.row,
    }),
    card('Subagent worker', { desc: subAgentNote, below: [subAgent.element, h('div.row', {}, subAgentSave, subAgentBack)] }),
    card('Models leads can pick', { desc: subModelsNote, below: [subModelsMore] }),
  );
  const paintSubagents = () => {
    const s = store.subagents;
    for (const r of [officeMcp, appBuilds, presentCards, subOn, subSize, subTree, subWake, subTask, visitsOn]) r.paint();
    subOptions.classList.toggle('hidden', !s.on);
    subNote.textContent = s.on
      ? 'Any ordinary worker can hire with team_hire. Its subagents sit at nearby desks and report back, but cannot hire subagents of their own.'
      : 'Hiring is refused. Subagents already working carry on and can still report back.';
    subSizeNote.textContent = `Up to ${s.maxPerLead} per lead at once; the worker limit still counts each one.`;
    if (!subAgentTouched) subAgent.set(subFallback());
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
    visitsNote.textContent =
      (s.visits ?? true)
        ? 'Workers you hired find each other with visit_roster, walk over, read each other’s screens, and tell, ask or hand off work. An urgent message cancels the other worker’s turn.'
        : 'Visit tools are unavailable, and visits under way end.';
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
export function orchestratorRows(net: Net) {
  const orcSettings = (): OrchestratorSettings => store.missionControl?.orchestrator.settings ?? DEFAULT_ORCHESTRATOR_SETTINGS;
  const orcSet = (settings: OrchestratorSettings) => net.send({ t: 'orchestrator.set', settings });
  const orcOn = toggle(
    'Orchestrator',
    () => orcSettings().on,
    (on) => orcSet({ ...orcSettings(), on }),
  );
  const orcNote = desc();
  const orcBlocked = h('p.note.warn.hidden', { role: 'status' });
  const orcPicked = (): AgentChoice | undefined => {
    const { model, effort } = orcSettings();
    return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined;
  };
  const orcAgent = agentFields('orchestrator-agent', orcPicked() ?? officeChoice());
  let orcTouched = false;
  void (orcAgent.element.addEventListener('change', () => (orcTouched = true)), orcAgent.element.addEventListener('input', () => (orcTouched = true)));
  const orcSave = h('button.btn.sm.primary', { type: 'button' }, 'Save');
  const orcBack = h('button.btn.sm', { type: 'button' }, 'Use the default worker');
  const orcAgentNote = desc();
  orcSave.addEventListener('click', () => {
    orcTouched = false;
    const { model, effort } = orcAgent.choice();
    orcSet({ on: orcSettings().on, ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
  });
  orcBack.addEventListener('click', () => void ((orcTouched = false), orcSet({ on: orcSettings().on })));
  const orcReset = h('button.btn.sm', { type: 'button', onclick: () => restartOrchestrator(net) }, 'Restart…');
  const orcResetNote = desc();
  const orcBrief = h('button.btn.sm', { type: 'button', onclick: () => openPromptEditor(net, 'orchestrator.system') }, 'View brief…');
  const orcOptions = nest(
    card('Orchestrator model', { desc: orcAgentNote, below: [orcAgent.element, h('div.row', {}, orcSave, orcBack)] }),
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
      if (s.on) return 'One agent for the whole building, at the top of Mission Control on every floor. Tell it what you want done; it hires workers on any floor, answers their questions and reports back.';
      return 'Off: it’s hidden on every floor and its session stops. Workers it hired keep working and report to nobody.';
    };
    void ((orcNote.textContent = note()), (orcBlocked.textContent = s.on && blocked ? `It can’t start now: ${blocked}` : ''), orcBlocked.classList.toggle('hidden', !(s.on && blocked)));
    const picked = orcPicked();
    if (!orcTouched) orcAgent.set(picked ?? officeChoice());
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
