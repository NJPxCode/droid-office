import { clock, eventLabel, isLive, pipelineGroups, pipelinePolicy, runTime, stateWord, waitTime, type PipelineDetail, type PipelineJob, type PipelineRun, type PipelineWorkflow, type RunState } from '../../shared/pipelines';
import type { ServerMsg } from '../../shared/protocol';
import type { Net } from '../net';
import { store, words } from '../state';
import { h, openModal, timeAgo, toast } from './dom';
import { emptyState, field, toggle } from './kit';
import { icon } from './icons';
import { runIcon } from './svg/forge';
import { confirmDialog } from './prompt';
export type PipelinesOpen = { runId?: number; run?: boolean };
type Done = Extract<ServerMsg, { t: 'pipelines.done' }>;
type Detail = Extract<ServerMsg, { t: 'pipelines.detail' }>;
const doneWaiters = new Set<(msg: Done) => void>();
const detailWaiters = new Set<(msg: Detail) => void>();
export function routePipelinesMessage(msg: ServerMsg) {
  if (msg.t === 'pipelines.done') for (const w of doneWaiters) w(msg);
  if (msg.t === 'pipelines.detail') for (const w of detailWaiters) w(msg);
}
const mark = (state: RunState) => h('span', { role: 'img', 'aria-label': state }, runIcon(state));
const statePill = (run: Pick<PipelineRun, 'state' | 'status'>): HTMLElement => h('span.pill.pl-pill', { class: run.state }, stateWord(run));
const link = (href: string | undefined, text: string, cls?: string): HTMLElement => (href ? h('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer', title: text }, text) : h('span', { class: cls }, text));
function span(startedAt: string | undefined, completedAt: string | undefined, state: RunState, now: number): string {
  if (!startedAt) return '';
  const a = Date.parse(startedAt);
  const b = completedAt ? Date.parse(completedAt) : isLive(state) ? now : Number.NaN;
  return Number.isFinite(a) && Number.isFinite(b) ? clock(Math.max(0, b - a)) : '';
}
function timeEl(x: { startedAt?: string; completedAt?: string; state: RunState }, now: number): HTMLElement {
  const live = x.state === 'running' && x.startedAt && !x.completedAt;
  return h('span.pl-time', live ? { 'data-since': x.startedAt } : {}, span(x.startedAt, x.completedAt, x.state, now));
}
function runClock(r: PipelineRun, now: number): string {
  if (r.state === 'pending') return clock(waitTime(r, now));
  const t = runTime(r, now);
  return t ? clock(t) : '';
}
export function openPipelines(net: Net, opts: PipelinesOpen = {}) {
  const policy = () => pipelinePolicy(store.project?.forge);
  const title = () => policy().copy.windowTitle;
  const variables = () => policy().form === 'variables';
  let picked: number | null = opts.runId ?? null;
  let form = !!opts.run;
  const details = new Map<number, { detail?: PipelineDetail; error?: string; updatedAt: string; at: number }>();
  const asking = new Set<number>();
  const busy = new Map<number, string>();
  const opened = new Map<number, boolean>();
  const h2 = h('h2');
  const sub = h('p.sub.pl-sub');
  const refresh = h('button.btn.sm', { type: 'button', title: 'Look again now' }, 'Refresh') as HTMLButtonElement;
  const runBtn = h('button.btn.sm.primary', { type: 'button' }, '▶ Run workflow') as HTMLButtonElement;
  const side = h('nav.pl-side', { 'aria-label': 'Runs' });
  const pane = h('div.pl-pane');
  const foot = h('span.grow.pl-foot');
  const el = h(
    'div.modal.xl.pl-window',
    { role: 'dialog', 'aria-label': 'Pipelines' },
    h('header', {}, icon('bolt', 20), h('div.titles', {}, h2, sub), h('div.actions', {}, refresh, runBtn)),
    h('div.body.flush.split.pl-split', {}, side, pane),
    h('footer', {}, foot),
  );
  void (refresh.addEventListener('click', () => {
    net.send({ t: 'pipelines.refresh' });
    if (picked !== null) fetchDetail(picked, true);
  }),
  runBtn.addEventListener('click', () => void ((form = true), render())));
  const current = (): PipelineRun | undefined => store.pipelines.runs.find((r) => r.id === picked);
  function fetchDetail(id: number, force = false) {
    const run = store.pipelines.runs.find((r) => r.id === id);
    if (!run || asking.has(id)) return;
    const had = details.get(id);
    const stale = !had || had.updatedAt !== run.updatedAt || (isLive(run.state) && Date.now() - had.at > 5000);
    if (!force && !stale) return;
    void (asking.add(id), net.send({ t: 'pipelines.detail', id }));
  }
  const onDetail = (msg: Detail) => {
    asking.delete(msg.id);
    const run = store.pipelines.runs.find((r) => r.id === msg.id);
    details.set(msg.id, { detail: msg.detail, error: msg.error, updatedAt: run?.updatedAt ?? '', at: Date.now() });
    if (msg.id === picked) render();
  };
  const onDone = (msg: Done) => {
    if (msg.id !== undefined) busy.delete(msg.id);
    if (msg.action === 'run') {
      runPending = false;
      if (msg.error) runError = msg.error;
      else void ((form = false), (runError = ''), (pickNewest = Date.now()));
    } else if (msg.error) toast(`Couldn't ${msg.action === 'rerun' ? 're-run' : 'cancel'} it: ${msg.error}`, 'error');
    else if (msg.id !== undefined) void (details.delete(msg.id), net.send({ t: 'pipelines.refresh' }));
    render();
  };
  void (detailWaiters.add(onDetail), doneWaiters.add(onDone));
  let pickNewest = 0;
  let runPending = false;
  let runError = '';
  const runRow = (r: PipelineRun, now: number) => {
    const row = h(
      'button.list-row.pl-run',
      { type: 'button', class: [r.state, r.id === picked && !form ? 'on' : ''].filter(Boolean).join(' '), 'data-run': String(r.id), title: `${r.workflow} #${r.number}: ${r.title}` },
      h('span.list-icon', {}, mark(r.state)),
      h('span.list-main', {}, h('span.list-title.pl-run-title', {}, h('span.pl-wf', {}, r.workflow), h('span.pl-num', {}, `#${r.number}`)), h('span.list-meta.pl-run-meta', {}, r.title || r.branch)),
      h('span.list-end.pl-run-end', {}, h('span', { 'data-clock': String(r.id) }, runClock(r, now)), h('small', {}, r.state === 'pending' ? stateWord(r) : timeAgo(r.updatedAt))),
    );
    return row.addEventListener('click', () => void ((picked = r.id), (form = false), render())), row;
  };
  const paintSide = (now: number) => {
    const { running, pending, recent } = pipelineGroups(store.pipelines.runs);
    const group = (label: string, runs: PipelineRun[]) => (runs.length ? [h('div.eyebrow.pl-group', {}, label, h('span.count', {}, String(runs.length))), ...runs.map((r) => runRow(r, now))] : []);
    const scroll = side.scrollTop;
    void (side.replaceChildren(...group('Running', running), ...group('Waiting', pending), ...group('Recent', recent)), (side.scrollTop = scroll));
  };
  const jobBlock = (j: PipelineJob, now: number) => {
    const auto = j.state === 'failure' || j.state === 'running';
    const open = opened.get(j.id) ?? auto;
    const head = h(
      'button.pl-job-head',
      { type: 'button', 'aria-expanded': String(open), disabled: !j.steps.length },
      mark(j.state),
      h('span.pl-job-name', { title: j.name }, j.name),
      j.stage ? h('span.pl-stage', {}, j.stage) : null,
      j.allowFailure && j.state === 'failure' ? h('span.pl-stage', { title: 'A failure here does not fail the pipeline' }, 'allowed to fail') : null,
      h('span.pl-job-word', {}, j.state === 'pending' ? j.status.replace(/_/g, ' ') : stateWord(j)),
      j.state === 'skipped' ? h('span.pl-time') : timeEl(j, now),
      h('span.pl-caret', { 'aria-hidden': 'true' }, j.steps.length ? icon('chevron', 14) : null),
    );
    head.addEventListener('click', () => void (opened.set(j.id, !open), render()));
    const steps = open ? h('ol.pl-steps', {}, ...j.steps.map((s) => h('li.pl-step', { class: s.state }, mark(s.state), h('span.pl-step-no', {}, String(s.number)), h('span.pl-step-name', { title: s.name }, s.name), timeEl(s, now)))) : null;
    const logs = j.url ? h('a.pl-job-link', { href: j.url, target: '_blank', rel: 'noopener noreferrer', title: policy().copy.jobLog, 'aria-label': `Open logs for ${j.name}` }, icon('external', 14)) : null;
    return h('li.pl-job', { class: j.state }, h('div.pl-job-row', {}, head, logs), steps);
  };
  const paintRun = (r: PipelineRun, now: number) => {
    const d = details.get(r.id);
    const live = isLive(r.state);
    const wait = busy.get(r.id);
    const jobsOf = d?.detail?.jobs ?? [];
    const failedJobs = jobsOf.filter((j) => j.state === 'failure' && !j.allowFailure).length;
    const buttons: HTMLElement[] = [];
    if (live)
      buttons.push(
        h(
          'button.btn.sm.danger',
          {
            type: 'button',
            disabled: !!wait,
            onclick: () =>
              confirmDialog(`Cancel ${r.workflow} #${r.number}?`, `Its jobs stop where they are on ${words().site}.`, 'Cancel it', () => void (busy.set(r.id, 'Cancelling…'), net.send({ t: 'pipelines.cancel', id: r.id }), render())),
          },
          wait ?? 'Cancel run',
        ),
      );
    else {
      const rerun = (failed: boolean) => void (busy.set(r.id, 'Starting…'), net.send({ t: 'pipelines.rerun', id: r.id, failed }), render());
      if (r.state === 'failure' || r.state === 'cancelled') buttons.push(h('button.btn.sm', { type: 'button', disabled: !!wait, title: policy().copy.retryTitle, onclick: () => rerun(true) }, wait ?? policy().copy.retryLabel));
      buttons.push(h('button.btn.sm.primary', { type: 'button', disabled: !!wait, title: policy().copy.rerunTitle, onclick: () => rerun(false) }, wait && r.state !== 'failure' ? wait : policy().copy.rerunLabel));
    }
    const facts: [string, Node | string][] = [
      ['Branch', r.branch || '—'],
      ['Commit', r.sha ? r.sha.slice(0, 7) : '—'],
      ['Started by', `${eventLabel(r.event)}${r.actor ? ` · @${r.actor}` : ''}`],
      [r.state === 'pending' ? 'Waiting' : live ? 'Running for' : 'Took', h('span', { 'data-clock': String(r.id) }, runClock(r, now) || '—')],
      ['Created', timeAgo(r.createdAt)],
    ];
    if (r.attempt && r.attempt > 1) facts.push(['Attempt', String(r.attempt)]);
    if (r.path) facts.push(['File', r.path]);
    let jobs: HTMLElement;
    if (d?.error) jobs = h('p.note.bad', {}, `Couldn't read its jobs: ${d.error}`);
    else if (!d?.detail) jobs = h('div.stack.tight', {}, ...[0, 1, 2].map(() => h('div.skeleton.pl-skeleton')));
    else if (!jobsOf.length) jobs = h('p.pl-quiet', {}, r.state === 'pending' ? 'No jobs have started yet.' : 'No jobs.');
    else jobs = h('ul.pl-jobs', {}, ...jobsOf.map((j) => jobBlock(j, now)));
    const done = jobsOf.filter((j) => !isLive(j.state)).length;
    pane.replaceChildren(
      h(
        'div.pl-hero',
        {},
        h('div.row.pl-hero-top', {}, statePill(r), h('span.pl-hero-wf', {}, r.workflow), h('span.pl-num', {}, `#${r.number}`), h('span.grow'), link(r.url, `Open on ${words().site} ↗`, 'pl-open')),
        h('h3.pl-title', { title: r.title }, r.title || r.workflow),
        h('dl.pl-facts', {}, ...facts.map(([k, v]) => h('div.pl-fact', {}, h('dt', {}, k), h('dd', { title: typeof v === 'string' ? v : undefined }, v)))),
        h('div.row.wrap.pl-buttons', {}, ...buttons),
      ),
      h('section.section.pl-jobs-sec', {}, h('div.eyebrow', {}, 'Jobs', jobsOf.length ? h('span.count', {}, `${done}/${jobsOf.length}`) : null, failedJobs ? h('span.pl-failed', {}, `${failedJobs} failed`) : null), jobs),
    );
  };
  let formEl: HTMLElement | null = null;
  let formWorkflow = '';
  const paintForm = () => {
    const p = store.pipelines;
    const manual = p.workflows.filter((w) => w.manual && w.active);
    if (!manual.length) {
      formEl = null;
      pane.replaceChildren(
        emptyState(
          icon('play', 24),
          'Nothing here can be started by hand',
          p.workflows.length ? 'Add a workflow_dispatch trigger to a workflow in .github/workflows, and it shows up here with its inputs.' : 'No workflows found in .github/workflows yet.',
          h('button.btn', { type: 'button', onclick: () => ((form = false), render()) }, 'Back to the runs'),
        ),
      );
      return;
    }
    if (formEl && pane.contains(formEl)) {
      const err = formEl.querySelector('.pl-run-error');
      if (err) err.textContent = runError;
      const go = formEl.querySelector<HTMLButtonElement>('.pl-go');
      if (go) void ((go.disabled = runPending), (go.textContent = runPending ? 'Starting…' : '▶ Run workflow'));
      return;
    }
    if (!manual.some((w) => w.id === formWorkflow)) formWorkflow = manual[0].id;
    const branches = [...new Set([p.defaultBranch, ...p.runs.map((r) => r.branch)].filter((b): b is string => !!b))];
    const select = h('select.select', {}, ...manual.map((w) => h('option', { value: w.id, selected: w.id === formWorkflow }, variables() ? w.name : `${w.name} · ${w.id}`))) as HTMLSelectElement;
    const ref = h('input.input', { type: 'text', value: p.defaultBranch ?? '', placeholder: p.defaultBranch ?? 'main', list: 'pl-branches', spellcheck: false, autocomplete: 'off' }) as HTMLInputElement;
    const datalist = h('datalist', { id: 'pl-branches' }, ...branches.map((b) => h('option', { value: b })));
    const inputsBox = h('div.stack.pl-inputs');
    let read: () => Record<string, string> = () => ({});
    const paintInputs = () => {
      const wf = manual.find((w) => w.id === select.value) as PipelineWorkflow;
      formWorkflow = wf.id;
      if (variables()) {
        const vars = h('textarea.input.pl-vars', { rows: 4, placeholder: 'DEPLOY=staging\nDEBUG=1', spellcheck: false }) as HTMLTextAreaElement;
        inputsBox.replaceChildren(field('Variables', vars, 'One KEY=value a line, passed to the pipeline as CI/CD variables.'));
        read = () => Object.fromEntries(vars.value.split('\n').flatMap((l) => (l.includes('=') ? [[l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]] : [])));
        return;
      }
      if (!wf.inputs.length) {
        void (inputsBox.replaceChildren(h('p.pl-quiet', {}, `${wf.name} takes no inputs.`)), (read = () => ({})));
        return;
      }
      const getters: (() => [string, string])[] = [];
      inputsBox.replaceChildren(
        ...wf.inputs.map((input) => {
          const label = `${input.name}${input.required ? ' *' : ''}`;
          if (input.type === 'boolean') {
            const t = toggle({ label: input.name, description: input.description, checked: input.default === 'true' });
            return getters.push(() => [input.name, t.input.checked ? 'true' : 'false']), t;
          }
          if (input.type === 'choice' && input.options?.length) {
            const s = h('select.select', {}, ...input.options.map((o) => h('option', { value: o, selected: o === input.default }, o))) as HTMLSelectElement;
            return getters.push(() => [input.name, s.value]), field(label, s, input.description);
          }
          const i = h('input.input', { type: input.type === 'number' ? 'number' : 'text', value: input.default ?? '', required: input.required, spellcheck: false }) as HTMLInputElement;
          return getters.push(() => [input.name, i.value]), field(label, i, input.description);
        }),
      );
      read = () => Object.fromEntries(getters.map((g) => g()));
    };
    void (select.addEventListener('change', paintInputs), paintInputs());
    const go = h('button.btn.primary.pl-go', { type: 'submit' }, '▶ Run workflow') as HTMLButtonElement;
    const back = h('button.btn.ghost', { type: 'button', onclick: () => ((form = false), (runError = ''), render()) }, 'Back');
    const f = h(
      'form.stack.pl-form',
      {},
      h('div.pl-form-head', {}, h('h3', {}, policy().copy.runTitle), h('p', {}, policy().copy.runBlurb)),
      variables() ? null : field('Workflow', select),
      field('Branch or tag', ref, p.defaultBranch ? `Empty runs it on ${p.defaultBranch}.` : undefined),
      datalist,
      inputsBox,
      h('p.field-error.pl-run-error', { role: 'alert' }, runError),
      h('div.row.pl-form-foot', {}, h('span.grow'), back, go),
    ) as HTMLFormElement;
    f.noValidate = true;
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (runPending) return;
      void ((runPending = true), (runError = ''), net.send({ t: 'pipelines.run', workflow: select.value, ref: ref.value.trim(), inputs: read() }), render());
    });
    void ((formEl = f), pane.replaceChildren(f), setTimeout(() => (variables() ? ref : select).focus(), 30));
  };
  const render = () => {
    const p = store.pipelines;
    const now = Date.now();
    h2.textContent = title();
    const { running, pending } = pipelineGroups(p.runs);
    const repo = store.project?.remote?.replace(/^.*[:/]([^/]+\/[^/]+?)(\.git)?$/, '$1') ?? '';
    void ((sub.textContent = p.error ? p.error : [repo, running.length ? `${running.length} running` : '', pending.length ? `${pending.length} waiting` : ''].filter(Boolean).join(' · ')), (sub.title = sub.textContent));
    void (sub.classList.toggle('bad', !!p.error), (refresh.disabled = p.loading), (refresh.textContent = p.loading ? 'Reading…' : 'Refresh'), runBtn.classList.toggle('on', form), (runBtn.textContent = policy().copy.runButton));
    foot.textContent = p.fetchedAt ? `Read ${timeAgo(p.fetchedAt)} · every few seconds while something runs` : '';
    if (pickNewest && p.runs.length) {
      const newest = [...p.runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      if (Date.parse(newest.createdAt) > pickNewest - 60_000) void ((picked = newest.id), (pickNewest = 0));
    }
    if (picked === null || !current()) {
      const first = [...running, ...pending, ...pipelineGroups(p.runs).recent][0];
      picked = first?.id ?? null;
    }
    paintSide(now);
    if (form) return paintForm();
    formEl = null;
    const run = current();
    if (!run) {
      const loading = p.loading && !p.fetchedAt;
      pane.replaceChildren(loading ? h('div.stack.tight', {}, ...[0, 1, 2, 3].map(() => h('div.skeleton.pl-skeleton'))) : emptyState(icon('bolt', 24), p.error ? "Can't read the runs" : 'No runs yet', p.error ?? policy().copy.emptyWindow));
      return;
    }
    void (fetchDetail(run.id), paintRun(run, now));
  };
  const onKey = (e: KeyboardEvent) => {
    if (form || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select')) return;
    const { running, pending, recent } = pipelineGroups(store.pipelines.runs);
    const order = [...running, ...pending, ...recent];
    const i = order.findIndex((r) => r.id === picked);
    const next = order[Math.max(0, Math.min(order.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    void (e.preventDefault(), (picked = next.id), render(), side.querySelector(`[data-run="${next.id}"]`)?.scrollIntoView({ block: 'nearest' }));
  };
  el.addEventListener('keydown', onKey);
  const unsubs = [store.on('pipelines', render), store.on('project', render)];
  const tick = setInterval(() => {
    const now = Date.now();
    for (const c of el.querySelectorAll<HTMLElement>('[data-clock]')) {
      const run = store.pipelines.runs.find((r) => String(r.id) === c.dataset.clock);
      if (run && isLive(run.state)) c.textContent = runClock(run, now);
    }
    for (const c of el.querySelectorAll<HTMLElement>('[data-since]')) c.textContent = clock(Math.max(0, now - Date.parse(c.dataset.since ?? '')));
    const run = current();
    if (run && isLive(run.state) && !form) fetchDetail(run.id);
  }, 1000);
  openModal(el, { doing: 'at the pipelines board', onClose: () => void (unsubs.forEach((u) => u()), clearInterval(tick), detailWaiters.delete(onDetail), doneWaiters.delete(onDone)) });
  if (Date.now() - store.pipelines.fetchedAt > 10_000) net.send({ t: 'pipelines.refresh' });
  void (render(), (el.tabIndex = -1));
  if (!form) setTimeout(() => el.focus(), 30);
}
