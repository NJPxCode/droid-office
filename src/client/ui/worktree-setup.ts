import { INCLUDE_FILE, SETUP_FILE, parsePatterns, setupProblem, type SetupChange, type WorktreeSetupState } from '../../shared/worktree-setup';
import type { Net } from '../net';
import { store, words } from '../state';
import { h, openModal } from './dom';
import { icon } from './icons';
import { btn, field, windowHeader } from './kit';

export function worktreeWarning(net: Net, hire: () => void, available: () => boolean) {
  const label = h('span');
  const button = h('button.worktree-warning', { type: 'button', hidden: true, 'aria-haspopup': 'dialog', 'data-tel': 'worktreeSetup.open' }, icon('alert', 14), label, icon('chevron', 12));
  const paint = () => {
    const floor = store.currentFloor();
    const warning = store.worktreeSetup?.warning;
    button.hidden = !floor || floor.home || floor.plain || !warning || !available();
    if (button.hidden) return;
    label.textContent = warning === 'missing' ? 'Set up worktrees' : warning === 'failed' ? 'Worktree setup failed' : 'Fix worktree setup';
    button.title = `${label.textContent} · ${floor?.name}`;
    button.setAttribute('aria-label', button.title);
  };
  store.on('worktreeSetup', paint);
  net.onStatus(paint);
  button.addEventListener('click', () => {
    if (!available() || !store.worktreeSetup?.warning) return;
    const panel = worktreePanel(net, () => void (modal.close(), hire()));
    const el = h('div.modal', { role: 'dialog', 'aria-label': 'Worktree setup' }, windowHeader('Worktree setup'), h('div.body', {}, panel.element));
    const modal = openModal(el, {
      onClose: () => {
        panel.dispose();
        if (!button.hidden) button.focus({ preventScroll: true });
      },
    });
    panel.element.focus({ preventScroll: true });
  });
  return { button, paint };
}

function details(state: WorktreeSetupState) {
  const { warning, override, repo, suggestion, resolved } = state;
  if (warning === 'invalid') return state.error ?? `${repo?.error}. New worktrees use the fallback below until it’s fixed.`;
  if (warning === 'failed') return 'The last setup failed. The worker still started, but dependencies or local files may be missing. Check its terminal, edit the plan or ask a worker to fix it.';
  if (warning === 'missing') {
    if (!suggestion) return 'New worktrees start without installed dependencies. No install command was detected. Ask a worker to check what this project needs.';
    return resolved.setup
      ? 'No setup saved. New worktrees already use this detected plan. Confirm it for this floor or ask a worker to test it.'
      : 'New worktrees start without installed dependencies. Review this suggestion to install them automatically, or ask a worker to test it.';
  }
  if (override?.automatic) return `Automatic setup confirmed for this floor. A committed ${SETUP_FILE} takes precedence.`;
  if (override) return 'This floor’s settings override the repository. Reset to follow the repository again.';
  return `From ${SETUP_FILE}${state.include ? ` and ${INCLUDE_FILE}` : ''} on the floor branch.`;
}

export function worktreePanel(net: Net, hire: () => void) {
  const context = h('span.wt-floor');
  const badge = h('span.pill');
  const heading = h('div.row.between', {}, context, badge);
  const note = h('p.wt-detail');
  const plan = h('div.wt-plan');
  const auto = btn('', () => void save('automatic'), 'sm');
  const worker = btn('Have a worker set it up…', hire, 'sm');
  const customize = btn('Customize', edit, 'sm');
  const reset = btn('Reset to defaults', () => void save(null), 'sm ghost');
  const refresh = btn('Recheck', check, 'sm ghost');
  const actions = h('div.row.wrap', {}, auto, worker, customize, reset, refresh);
  const workerHint = h('p.field-hint');
  const cmd = h('textarea.input', { rows: 2, placeholder: 'npm ci', spellcheck: 'false', autocomplete: 'off' });
  const copy = h('textarea.input', { rows: 3, placeholder: '/.env\n/.env.local', spellcheck: 'false' });
  const commit = btn('Save for this floor', () => void save({ setup: cmd.value.trim(), copy: parsePatterns(copy.value) }), 'sm primary');
  const cancel = btn(
    'Cancel',
    () => {
      draft = undefined;
      problem = '';
      paint();
      customize.focus();
    },
    'sm ghost',
  );
  const editor = h(
    'div.stack.tight',
    {},
    field('Setup command', cmd, 'Runs in each new worktree. Leave blank to skip installation.'),
    field('Files to copy', copy, 'Untracked files from the checkout. One gitignore pattern per line. Leave blank to copy nothing.'),
    h('div.row.wrap', {}, commit, cancel),
  );
  const error = h('p.note.bad', { role: 'alert' });
  const element = h('div.wt-panel.stack', { tabindex: -1 }, heading, note, plan, editor, actions, error, workerHint);
  let draft: { floor: string; revision: string } | undefined;
  editor.addEventListener('input', () => editor.setAttribute('data-draft', ''));
  let saving = false;
  let problem = '';
  function edit() {
    const state = store.worktreeSetup;
    if (!state?.git) return;
    draft = { floor: state.floor, revision: state.revision };
    cmd.value = state.resolved.setup ?? (state.warning === 'missing' ? state.suggestion?.setup : undefined) ?? '';
    copy.value = state.resolved.copy.join('\n');
    problem = '';
    paint();
    cmd.focus();
  }
  function check() {
    const floor = store.currentFloor();
    if (!floor?.branch || floor.home || floor.plain) return;
    problem = net.send({ t: 'worktreeSetup.get', requestFloor: floor.id }) ? '' : 'Disconnected. Reconnect to check this floor.';
    paint();
  }
  async function save(change: SetupChange) {
    const state = store.worktreeSetup;
    if (!state || state.floor !== store.floor || saving) return;
    const issue = change && change !== 'automatic' && setupProblem(change);
    if (issue) {
      problem = issue;
      return paint();
    }
    saving = true;
    problem = '';
    paint();
    const result = await net.request({ t: 'worktreeSetup.set', requestFloor: state.floor, setup: change, revision: draft?.revision ?? state.revision });
    saving = false;
    if (state.floor === store.floor) {
      if (result.ok) draft = undefined;
      else problem = result.error ?? 'Could not save worktree setup.';
    }
    paint();
    if (element.isConnected && result.ok) element.focus({ preventScroll: true });
  }
  function paint() {
    const floor = store.currentFloor();
    const state = store.worktreeSetup;
    const git = !!floor?.branch && !floor.home && !floor.plain;
    if (draft && draft.floor !== floor?.id) {
      draft = undefined;
      problem = '';
    }
    const stale = draft && state && draft.revision !== state.revision && !saving;
    error.textContent = stale ? 'This floor’s setup changed. Cancel to review the new plan before editing again.' : problem;
    error.hidden = !error.textContent;
    const ready = git && state?.git;
    heading.hidden = plan.hidden = workerHint.hidden = !ready;
    actions.hidden = !ready || !!draft;
    editor.hidden = !ready || !draft;
    if (editor.hidden) editor.removeAttribute('data-draft');
    if (!ready || !state) {
      note.textContent = !floor ? 'Choose a project floor to set up worktrees.' : !git ? 'This floor uses a shared folder. Worktrees are only available on Git floors.' : 'Checking the floor branch…';
      return;
    }
    const { warning, override, resolved, branch, suggestion } = state;
    const missing = warning === 'missing';
    const offered = missing ? suggestion : undefined;
    const source = override ? (override.automatic ? 'Automatic' : 'This floor') : 'Repository';
    context.textContent = context.title = [floor.name, branch].filter(Boolean).join(' / ');
    badge.textContent = missing ? 'Not set up' : warning === 'failed' ? 'Setup failed' : warning ? 'Needs attention' : source;
    badge.classList.toggle('blocked', !!warning);
    note.textContent = details(state);
    const from = offered?.from ?? resolved.detectedFrom ?? (override?.automatic ? suggestion?.from : undefined);
    const run = offered?.setup ?? resolved.setup;
    plan.replaceChildren(
      h('span', {}, 'Copy'),
      h('code', {}, resolved.copy.join('  ') || 'Nothing'),
      h('span', {}, offered && !resolved.setup ? 'Suggested' : 'Run'),
      h('code', {}, run || 'No command'),
      ...(from?.length ? [h('span', {}, 'Detected in'), h('code', {}, from.join(', '))] : []),
    );
    auto.hidden = !missing;
    auto.classList.toggle('primary', !!offered);
    auto.textContent = offered ? 'Use automatic setup' : resolved.copy.length ? 'Keep copy only' : 'No setup needed';
    worker.classList.toggle('primary', !!warning && !offered);
    const proposal = store.project?.remote ? `opens a ${words().pull}` : 'keeps the change local';
    workerHint.textContent = `A worker tests ${SETUP_FILE} in its own worktree and ${proposal}. ${override && !override.automatic ? 'Reset this floor to use the repository setup once it lands.' : 'Setup runs before each new worker starts.'}`;
    customize.textContent = override && !override.automatic ? 'Edit setup' : 'Customize';
    reset.hidden = !override && !state.error;
    for (const el of [auto, worker, customize, reset, refresh, cmd, copy, cancel, commit]) el.disabled = saving;
    commit.disabled = saving || !!stale;
    commit.textContent = saving ? 'Saving…' : 'Save for this floor';
    worker.disabled = saving || !state.task;
  }
  const off = store.on('worktreeSetup', paint);
  paint();
  check();
  return { element, dispose: off };
}
