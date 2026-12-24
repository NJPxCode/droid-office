import { capabilityOf } from '../../shared/factory';
import {
  CI_EVENTS,
  CI_KIND_LABEL,
  CI_REVIEW_PATH,
  type CiEditRequest,
  type CiEditResult,
  type CiEvent,
  type CiKind,
  type CiOutcome,
  type CiRepoGroup,
  type FactoryCiJob,
  type FactoryCiRun,
  type FactoryCiWorkflow,
  ciEditProblem,
  ciForFloor,
  ciOutcome,
  customWorkflowPath,
  groupCi,
  runTime,
  triggerLabel,
} from '../../shared/factory-ci';
import { factoryFetch, refreshFactory, watchFactory } from '../factory';
import { store } from '../state';
import { type Modal, h, openModal, timeAgo, toast } from './dom';
import { emptyState, field, toggle } from './kit';
import { modelLogo } from './model-logo';
import { type NoneOption, modelPicker, OPEN_SETTINGS_EVENT } from './model-picker';
import type { PickerModel } from './model-search';
import { droidCatalogue, factoryModels, pickerModel } from './models';
import { confirmDialog } from './prompt';
type Tab = 'workflows' | 'runs' | 'prs';
const OUTCOME_WORD: Record<CiOutcome, string> = { pass: 'passed', fail: 'failed', running: 'running', skipped: 'skipped', unknown: 'finished' };
const ALIAS_VENDOR: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', oss: 'Open source' };
const MODEL_ALIASES = ['anthropic', 'openai', 'oss'].flatMap((v) => ['premium', 'balanced', 'fast'].map((t) => `${v}-latest-${t}`));
const FACTORY_DEFAULT: NoneOption = { label: 'Factory’s default', detail: 'The model Factory’s workflow runs when none is named' };
const EFFORTS = ['', 'low', 'medium', 'high'];
const EVENT_OF_TRIGGER: Record<string, CiEvent> = { pull_request: 'pull-request', pull_request_target: 'pull-request', issue_comment: 'comment-added', push: 'push', check_run: 'checks-completed' };
const READING = 'Reading Factory…';
const github = (repo: string, rest = '') => `https://github.com/${repo}${rest}`;
const link = (href: string | undefined, text: string, cls = '') => (href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls || undefined }, text) : h('span', { class: cls || undefined }, text));
const fileOf = (path: string) => path.split('/').pop() ?? path;
const duration = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
const ciEditable = (w: Pick<FactoryCiWorkflow, 'path'>, kind: CiKind): 'code-review' | 'custom' | undefined =>
  w.path === CI_REVIEW_PATH && kind === 'review' ? 'code-review' : /^\.github\/workflows\/factory-[a-z0-9-]+\.ya?ml$/.test(w.path) ? 'custom' : undefined;
function aliasModel(alias: string): PickerModel {
  const [vendor, , tier] = alias.split('-');
  const who = ALIAS_VENDOR[vendor] ?? vendor;
  return { id: alias, name: `${who}: Latest ${tier}`, unlisted: true, scope: 'Aliases', group: `${who} aliases`, provider: who, detail: `Factory’s alias for the newest ${tier} ${who} model` };
}
function blocked(): string | undefined {
  const { connection: c, ci } = store.factory;
  if (!c.connected) return 'Connect Factory to see the Droid workflows in your repositories.';
  if (c.rejected) return `Factory turned the key down (${c.rejected}). Check it again in ⚙️ Settings → Connections.`;
  const cap = capabilityOf(c, 'ci');
  if (cap?.status === 'denied') return `The key can’t read CI automations: ${cap.reason ?? 'no access'}.`;
  return !ci.fetchedAt ? READING : ci.github === false ? 'Factory’s GitHub integration isn’t connected. Connect it in Factory’s settings (app.factory.ai → Settings → Integrations), then Rescan.' : undefined;
}
let open: { modal: Modal; add: () => void } | undefined;
export function openCiWindow(opts: { floorRepo?: string; add?: boolean } = {}): Modal {
  if (open) {
    if (opts.add) open.add();
    return open.modal;
  }
  let tab: Tab = 'workflows';
  let form: HTMLElement | undefined;
  let formActions: HTMLElement[] = [];
  let done: CiEditResult | undefined;
  let rescanning = false;
  const status = h('p.sub.ci-status');
  const rescan = h('button.btn.sm', { type: 'button', title: 'Look through the repositories again now, past Factory’s 30-minute cache' }, 'Rescan') as HTMLButtonElement;
  const tabButtons: Record<Tab, HTMLButtonElement> = { workflows: h('button.tab', { type: 'button', role: 'tab' }), runs: h('button.tab', { type: 'button', role: 'tab' }), prs: h('button.tab', { type: 'button', role: 'tab' }) };
  const [notice, body, note, footActions] = [h('div.note.good.ci-notice', { role: 'status' }), h('div.body.ci-body'), h('span.grow'), h('div.row.ci-foot-actions')];
  const add = h('button.btn.primary', { type: 'button', onclick: () => startForm() }, '+ Add a workflow') as HTMLButtonElement;
  const tabs = h('nav.tabs.ci-tabs', { role: 'tablist' }, tabButtons.workflows, tabButtons.runs, tabButtons.prs);
  const footer = h('footer', {}, note, footActions);
  const el = h('div.modal.xl.ci-window', { role: 'dialog', 'aria-label': 'CI automations' }, h('header', {}, h('div.titles', {}, h('h2', {}, 'CI automations'), status), h('div.actions', {}, rescan)), tabs, notice, body, footer);
  const paintNotice = () => {
    void (notice.replaceChildren(), notice.classList.toggle('hidden', !done));
    if (!done) return;
    notice.append(
      done.prUrl
        ? h('span', {}, 'Factory opened ', link(done.prUrl, done.prUrl.replace(/^https:\/\/github\.com\//, '')), ` for ${fileOf(done.path)}. It takes effect once that pull request merges.`)
        : h('span', {}, `${done.message ?? 'Done'} (${fileOf(done.path)} in ${done.repo}).`),
      h('button.btn.icon.sm.ghost.ci-dismiss', { type: 'button', 'aria-label': 'Dismiss', onclick: () => ((done = undefined), paintNotice()) }, '✕'),
    );
  };
  const paint = () => {
    const ci = store.factory.ci;
    const mine = ciForFloor(ci, opts.floorRepo);
    const groups = groupCi(mine, opts.floorRepo);
    const runs = [...mine.runs].sort((a, b) => runTime(b) - runTime(a));
    void (tabButtons.workflows.replaceChildren('Workflows', h('span.n', {}, mine.workflows.length)), tabButtons.runs.replaceChildren('Runs', h('span.n', {}, runs.length)));
    tabButtons.prs.replaceChildren('Workflow PRs', h('span.n', {}, mine.jobs.length));
    for (const [t, b] of Object.entries(tabButtons)) void (b.classList.toggle('on', !form && t === tab), b.setAttribute('aria-selected', String(!form && t === tab)));
    const why = blocked();
    const { connected, rejected } = store.factory.connection;
    const setup = !form && (!connected || !!rejected);
    for (const control of [tabs, footer, rescan]) control.classList.toggle('hidden', setup);
    void ((status.textContent = status.title = ci.error ? ci.error : ci.scannedAt ? `Scanned ${timeAgo(ci.scannedAt)}` : 'Droid in GitHub Actions, from Factory'), status.classList.toggle('bad', !!ci.error));
    void ((rescan.disabled = rescanning || !!why), (rescan.textContent = rescanning ? 'Scanning…' : 'Rescan'), (add.disabled = !!why || ci.github === false || !opts.floorRepo));
    footActions.replaceChildren(...(form ? formActions : [add]));
    const owners = ci.owners.map((o) => o.login).join(', ');
    void ((note.textContent = form ? '' : ci.fetchedAt ? `Read ${timeAgo(ci.fetchedAt)}${owners ? ` · GitHub: ${owners}` : ''}` : ''), paintNotice());
    if (form) return;
    if (why === READING) return body.replaceChildren(...[0, 1, 2, 3].map(() => h('div.skeleton.ci-skeleton', { 'aria-label': READING })));
    if (setup) {
      const connect = h('button.btn', { type: 'button', onclick: () => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { pane: 'connections' } })) }, 'Open connections');
      return body.replaceChildren(emptyState('🏭', rejected ? 'Check your Factory key' : 'Connect Factory', why, connect));
    }
    if (why) return body.replaceChildren(emptyState('🏭', ci.github === false ? 'GitHub isn’t connected' : 'Nothing to show yet', why));
    const repo = opts.floorRepo;
    if (!repo) return body.replaceChildren(emptyState('⌂', 'No GitHub repository', 'This floor’s checkout has no GitHub origin. Other repositories are not listed here.'));
    if (tab === 'workflows') body.replaceChildren(...(groups.length ? groups.map(repoSection) : [emptyState('🤖', 'No Droid workflows yet', `Nothing in ${repo} yet. Add one, and Factory opens a pull request there.`)]));
    else if (tab === 'runs') body.replaceChildren(runs.length ? runsTable(runs) : emptyState('▶', 'No runs yet', `A run shows here once a Droid workflow runs in ${repo}.`));
    else body.replaceChildren(mine.jobs.length ? jobsList(mine.jobs) : emptyState('⇄', 'No workflow pull requests yet', `Adding, changing or removing a workflow in ${repo} opens one.`));
  };
  const repoSection = (g: CiRepoGroup) =>
    h(
      'section.section.ci-repo',
      { class: g.here ? 'here' : undefined },
      h(
        'div.row.between.ci-repo-head',
        {},
        h('h3.row', {}, link(github(g.repo), g.repo, 'ci-repo-name'), g.here ? h('span.ci-here', {}, 'this floor') : null),
        h('button.btn.sm', { type: 'button', onclick: () => startForm({ repo: g.repo }) }, '+ Add'),
      ),
      g.workflows.length ? h('ul.list.boxed.ci-workflows', {}, ...g.workflows.map((x) => workflowCard(x.workflow, x.kind, x.latest))) : h('p.ci-none', {}, 'No Droid workflows here yet.'),
    );
  const workflowCard = (w: FactoryCiWorkflow, kind: CiKind, latest?: FactoryCiRun) => {
    const editable = ciEditable(w, kind);
    const facts: [string, Node | string][] = [
      ['File', link(w.url, w.path)],
      ['Runs on', w.triggers.length ? w.triggers.map(triggerLabel).join(', ') : 'nothing listed'],
    ];
    if (w.cron) facts.push(['Schedule', `${w.cron} (UTC)`]);
    if (w.model) facts.push(['Model', h('span.model-badge', {}, modelLogo({ id: w.model }), h('span', {}, w.model))]);
    for (const [k, v] of Object.entries(w.inputs)) facts.push([k, String(v)]);
    if (w.templateId) facts.push(['Template', w.templateId]);
    if (w.author) facts.push(['Last change by', w.authorName ? `${w.authorName} (@${w.author})` : `@${w.author}`]);
    if (w.permission) facts.push(['Your access', w.permission]);
    if (w.sha) facts.push(['Blob', w.sha.slice(0, 7)]);
    const outcome = latest && ciOutcome(latest);
    const change = h(
      'button.btn.sm',
      { type: 'button', disabled: !editable, title: editable ? 'Change it with a pull request' : 'Factory changes only the files its templates write; change this one on GitHub', onclick: () => startForm({ workflow: w, kind }) },
      'Change',
    );
    const remove = h(
      'button.btn.sm.danger',
      {
        type: 'button',
        title: 'Remove it with a pull request that deletes the file',
        onclick: () =>
          confirmDialog('Remove this workflow?', `Factory opens a pull request in ${w.repo} that deletes ${w.path}. Droid stops running there once it merges.`, 'Open the pull request', () =>
            send({ action: 'delete', repo: w.repo, path: w.path }, remove),
          ),
      },
      'Remove',
    ) as HTMLButtonElement;
    return h(
      'li.list-row.ci-workflow',
      {},
      h(
        'div.list-main',
        {},
        h('div.list-title.ci-wf-title', {}, h('span.ci-kind', { class: kind }, CI_KIND_LABEL[kind]), h('span.ci-wf-name', { title: w.name }, w.name)),
        latest && outcome
          ? h('div.list-meta.ci-latest', {}, h('span.pill', { class: `ci-${outcome}` }, OUTCOME_WORD[outcome]), link(latest.url, latest.title ?? latest.workflow ?? `Run ${latest.id}`), h('span', {}, timeAgo(runTime(latest))))
          : h('div.list-meta.ci-latest', {}, 'No runs seen yet.'),
        h('dl.ci-facts', {}, ...facts.map(([k, v]) => h('div.ci-fact', { class: k === 'File' ? 'wide' : undefined }, h('dt', {}, k), h('dd', {}, v)))),
      ),
      h('div.list-end.ci-wf-actions', {}, change, remove),
    );
  };
  const runsTable = (runs: FactoryCiRun[]) =>
    h(
      'div.ci-table',
      {},
      h(
        'table.ci-runs',
        {},
        h('thead', {}, h('tr', {}, ...['Result', 'Workflow', 'Repository', 'Event', 'For', 'Started', 'Took'].map((c) => h('th', {}, c)))),
        h(
          'tbody',
          {},
          ...runs.map((r) => {
            const o = ciOutcome(r);
            const what = r.pr ? link(r.pr.url ?? (r.repo ? github(r.repo, `/pull/${r.pr.number}`) : undefined), `PR #${r.pr.number}`) : r.sha && r.repo ? link(github(r.repo, `/commit/${r.sha}`), r.sha.slice(0, 7)) : (r.branch ?? '');
            return h(
              'tr',
              {},
              h('td', {}, h('span.pill', { class: `ci-${o}` }, (r.conclusion ?? r.status ?? OUTCOME_WORD[o]).replace(/_/g, ' '))),
              h('td', {}, link(r.url, r.workflow ?? r.path ?? r.id), r.title ? h('div.ci-sub', {}, r.title) : null),
              h('td', {}, r.repo ?? ''),
              h('td', {}, r.event ? triggerLabel(r.event) : ''),
              h('td', {}, what, r.branch && r.pr ? h('div.ci-sub', {}, r.branch) : null),
              h('td', {}, runTime(r) ? timeAgo(runTime(r)) : ''),
              h('td', {}, r.durationMs !== undefined ? duration(r.durationMs) : o === 'running' ? '…' : ''),
            );
          }),
        ),
      ),
    );
  const jobsList = (jobs: FactoryCiJob[]) =>
    h(
      'ul.list.boxed.ci-jobs',
      {},
      ...jobs.map((j) =>
        h(
          'li.list-row',
          {},
          h(
            'span.list-main',
            {},
            h('span.list-title.ci-wf-title', {}, h('span.ci-kind', {}, j.action === 'create' ? 'Add' : j.action === 'delete' ? 'Remove' : 'Change'), h('span.ci-job-what', {}, `${fileOf(j.path)} in ${j.repo}`)),
            j.error ? h('span.list-meta.bad', {}, j.error) : j.status ? h('span.list-meta', {}, j.status) : null,
          ),
          h('span.list-end', {}, j.prUrl ? link(j.prUrl, `PR #${j.prUrl.split('/').pop()}`) : null, h('span.ci-sub', {}, timeAgo(j.updatedAt ?? j.createdAt ?? 0))),
        ),
      ),
    );
  async function send(req: CiEditRequest, button: HTMLButtonElement, after?: () => void) {
    const problem = ciEditProblem(req);
    if (problem) return toast(problem, 'warn');
    const was = button.textContent;
    void ((button.disabled = true), (button.textContent = 'Opening the PR…'));
    try {
      void ((done = await factoryFetch<CiEditResult>('ci', '/edit', { method: 'POST', body: req })), after?.(), (tab = 'workflows'), paint());
    } catch (err) {
      toast(`Factory couldn’t do it: ${(err as Error).message}`, 'error');
    } finally {
      void ((button.disabled = false), (button.textContent = was));
    }
  }
  function startForm(what: { repo?: string; workflow?: FactoryCiWorkflow; kind?: CiKind } = {}) {
    const w = what.workflow;
    if (!w && !(what.repo ?? opts.floorRepo)) return;
    let template: 'code-review' | 'custom' = (w ? ciEditable(w, what.kind ?? 'custom') : undefined) ?? 'code-review';
    const close = () => void ((form = undefined), paint());
    const repo = h('input.input', { type: 'text', readonly: true, 'aria-label': 'Repository', value: w?.repo ?? what.repo ?? opts.floorRepo ?? '' }) as HTMLInputElement;
    const kindRadio = (value: 'code-review' | 'custom', title: string, sub: string) =>
      h(
        'label.choice',
        {},
        h('input', { type: 'radio', name: 'ci-template', value, checked: template === value, disabled: !!w, onchange: () => void ((template = value), sync()) }),
        h('span.choice-body', {}, h('b', {}, title), h('small', {}, sub)),
      );
    const name = h('input.input', { type: 'text', 'aria-label': 'Name', placeholder: 'Droid Code Review', value: w?.name ?? '', maxlength: '80' }) as HTMLInputElement;
    const given = new Set<CiEvent>(w ? w.triggers.map((t) => EVENT_OF_TRIGGER[t]).filter((e): e is CiEvent => !!e) : ['pull-request']);
    const events = CI_EVENTS.map((e) => {
      const label = toggle({ label: e.label, description: e.on, checked: given.has(e.id) });
      return (label.input.value = e.id), { id: e.id, box: label.input, label };
    });
    const cron = h('input.input', { type: 'text', 'aria-label': 'Schedule', placeholder: 'none, or a cron like 0 9 * * 1', value: w?.cron ?? '' }) as HTMLInputElement;
    const depth = h('select.select', { 'aria-label': 'Review depth' }, h('option', { value: 'deep' }, 'Deep'), h('option', { value: 'shallow' }, 'Shallow')) as HTMLSelectElement;
    depth.value = w?.inputs.reviewDepth === 'shallow' ? 'shallow' : 'deep';
    const securityToggle = toggle({ label: 'Security review too', description: 'Factory’s security review runs alongside it', checked: w?.inputs.automaticSecurityReview === true });
    const aliases = MODEL_ALIASES.map(aliasModel);
    const modelChoices = (concrete: PickerModel[]): PickerModel[] => {
      const listed = [...aliases, ...concrete];
      return w?.model && !listed.some((m) => m.id === w.model) ? [{ id: w.model, name: w.model, scope: 'Not listed', group: 'Not listed', unavailable: true, unlisted: true }, ...listed] : listed;
    };
    const model = modelPicker({ label: 'Model', models: modelChoices([]), value: w?.model ?? '', none: FACTORY_DEFAULT, allowCustom: true });
    void droidCatalogue()
      .then(() => factoryModels())
      .then((ms) => model.setModels(modelChoices(ms.map(pickerModel)), FACTORY_DEFAULT))
      .catch(() => undefined);
    const effort = h('select.select', { 'aria-label': 'Reasoning effort' }, ...EFFORTS.map((e) => h('option', { value: e }, e || 'Default'))) as HTMLSelectElement;
    effort.value = typeof w?.inputs.reasoningEffort === 'string' && EFFORTS.includes(w.inputs.reasoningEffort) ? w.inputs.reasoningEffort : '';
    const prompt = h('textarea.input', { rows: '5', 'aria-label': 'What it does', placeholder: 'What Droid does each time it runs, like “Triage new issues: label them and ask for missing details.”' }) as HTMLTextAreaElement;
    const file = h('code.ci-file');
    const submit = h('button.btn.primary', { type: 'submit', form: 'ci-form' }, w ? 'Open a PR to change it' : 'Open a PR to add it') as HTMLButtonElement;
    const depthField = field('Review depth', depth);
    const customOnly = field('What it does each time', prompt);
    const sync = () => {
      for (const e of [depthField, securityToggle]) e.classList.toggle('hidden', template !== 'code-review');
      void (customOnly.classList.toggle('hidden', template !== 'custom'), (name.placeholder = template === 'code-review' ? 'Droid Code Review' : 'Issue triage'));
      file.textContent = w?.path ?? (template === 'code-review' ? CI_REVIEW_PATH : customWorkflowPath(name.value.trim() || 'Droid job'));
    };
    void (name.addEventListener('input', sync), sync());
    form = h(
      'form.ci-form.stack.loose',
      {
        id: 'ci-form',
        'aria-label': w ? `Change ${w.name}` : 'Add a Droid workflow',
        onsubmit: (e: Event) => {
          e.preventDefault();
          void send(
            {
              action: w ? 'edit' : 'create',
              repo: repo.value,
              ...(w ? { path: w.path } : {}),
              template,
              ...(name.value.trim() ? { name: name.value.trim() } : {}),
              events: events.filter((x) => x.box.checked).map((x) => x.id),
              cron: cron.value.trim(),
              ...(model.value() ? { model: model.value() } : {}),
              ...(effort.value ? { effort: effort.value } : {}),
              ...(template === 'code-review' ? { depth: depth.value as 'deep' | 'shallow', ...(securityToggle.input.checked ? { security: true } : {}) } : { prompt: prompt.value }),
            },
            submit,
            close,
          );
        },
      },
      h('h3.ci-form-title', {}, w ? `Change ${w.name}` : 'Add a Droid workflow'),
      field('Repository', repo, 'This floor’s repository. Other repositories are not shown.'),
      w
        ? null
        : h(
            'div.choices.ci-templates',
            {},
            kindRadio('code-review', 'Droid code review', 'Reviews every pull request and comments on it (Factory’s template)'),
            kindRadio('custom', 'A Droid job of your own', 'Runs Droid with your prompt on the events or schedule you pick'),
          ),
      field('Name', name),
      customOnly,
      h('div.field', {}, h('label', {}, 'Runs on'), h('div.ci-events', {}, ...events.map((e) => e.label))),
      h('div.ci-row', {}, field('Schedule (UTC)', cron), depthField),
      h('div.ci-row', {}, field('Model', model.element), field('Reasoning effort', effort)),
      securityToggle,
      h('p.note.info', {}, 'Factory writes ', file, ` in ${w?.repo ?? 'the repository'} and opens a pull request with it. Nothing runs until it merges. Manual runs (workflow_dispatch) are always on.`),
    );
    void ((formActions = [h('button.btn.ghost', { type: 'button', onclick: close }, 'Cancel'), submit]), body.replaceChildren(form), paint(), form.querySelector<HTMLElement>('select, input')?.focus());
  }
  for (const [t, b] of Object.entries(tabButtons) as [Tab, HTMLButtonElement][]) b.addEventListener('click', () => void ((tab = t), (form = undefined), paint()));
  rescan.addEventListener('click', async () => {
    void ((rescanning = true), paint());
    try {
      await factoryFetch('ci', '/rescan', { method: 'POST' });
    } catch (err) {
      toast(`Couldn’t rescan: ${(err as Error).message}`, 'error');
    } finally {
      void ((rescanning = false), refreshFactory('ci'), paint());
    }
  });
  const [offState, stopWatch, timer] = [store.on('factory', paint), watchFactory('ci'), setInterval(paint, 30_000)];
  paint();
  const modal = openModal(el, { doing: 'looking at the CI automations', escCloses: () => (!form ? true : ((form = undefined), paint(), false)), onClose: () => void (offState(), stopWatch(), clearInterval(timer), (open = undefined)) });
  open = { modal, add: () => startForm() };
  if (opts.add) startForm();
  return modal;
}
