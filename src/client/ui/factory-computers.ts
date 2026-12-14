import { factoryCan } from '../../shared/factory';
import * as fc from '../../shared/factory-computers';
import * as fe from '../../shared/factory-environments';
import { factoryFetch, refreshFactory, watchFactory } from '../factory';
import { store } from '../state';
import { PHASE_WORD } from '../world/factory-computers';
import { fmtGb, loadColor } from '../world/machine';
import { h, openModal, timeAgo, toast } from './dom';
import { choices, emptyState, errMsg, field, toggle } from './kit';
import { computerLoadBarSvg, computerTelemetryChartSvg } from './svg/dom';
export type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'new'; environmentId?: string } | { kind: 'envs' } | { kind: 'env'; id: string } | { kind: 'env-new' } | { kind: 'env-edit'; id: string };
type Tab = 'computers' | 'environments';
type Section = { nodes: Node[]; render(): void; dispose?(): void; footer?: Node[] };
type Go = (v: View) => void;
const tabOf = (v: View): Tab => (v.kind.startsWith('env') ? 'environments' : 'computers');
const RANGES: [number, string][] = [
  [6, '6 hours'],
  [24, '24 hours'],
  [96, '4 days'],
];
const LOAD_TONE: Record<string, string> = { '#ef4444': 'bad', '#f2b84b': 'warn', '#3ccf91': 'ok' };
const TRIGGER_WORD: Record<string, string> = { create: 'First build', edit: 'Rebuilt after an edit', manual: 'Rebuilt by hand', scheduled: 'Scheduled rebuild', 'base-update': 'Rebuilt for a new base image' };
const pill = (phase: fc.ComputerPhase) => h('span.pill.cmp-phase', { class: phase }, PHASE_WORD[phase]);
const envPill = (p: fe.EnvironmentPhase) => h('span.pill.env-phase', { class: p }, fe.ENV_PHASE_WORD[p]);
const providerTag = (c: fc.FactoryComputer) => h('span.cmp-tag', { class: c.managed ? 'managed' : 'byom', title: c.managed ? 'Factory runs it' : 'Your own machine, connected to Factory' }, c.managed ? c.providerType || 'managed' : 'BYOM');
const shortRepo = (url: string) => url.replace(/^https:\/\/github\.com\//, '');
const shortTime = (at: number, hours: number) => (hours > 24 ? new Date(at).toLocaleDateString(undefined, { weekday: 'short', hour: 'numeric' }) : new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const sourceName = (src?: { name: string; providerName?: string }) => {
  if (!src) return '';
  const by = src.providerName?.split(' ')[0];
  return by && !src.name.startsWith(by) ? `${src.name} (${src.providerName})` : src.name;
};
const floorRepo = () => {
  const f = store.floors.find((x) => x.id === store.floor);
  return f?.repo && store.project?.forge !== 'gitlab' && /^[\w.-]+\/[\w.-]+$/.test(f.repo) ? f.repo : undefined;
};
const floorSlug = () =>
  (store.floors.find((f) => f.id === store.floor)?.name ?? 'office')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'office';
const fact = (k: string, v: string | Node, cls = '') => h('div.cmp-fact', { class: cls }, h('dt', {}, k), h('dd', {}, v));
const mutedLi = (text: string, cls = '') => h('li.list-row.cmp-muted', { class: cls }, h('span.list-main', {}, h('span.list-meta', {}, text)));
const stepLi = (state: string, title: string, why: string | undefined, took: string) =>
  h(
    'li.list-row.cmp-step',
    { class: state },
    h('span.list-icon.mark', {}, state === 'ok' ? '✓' : state === 'bad' ? '✗' : state === 'run' ? '…' : '○'),
    h('span.list-main', {}, h('span.list-title', {}, title), why ? h('span.list-meta.why', {}, why) : null),
    h('span.list-end.took', {}, took),
  );
const onPick = (row: HTMLElement, pick: () => void) =>
  void (row.addEventListener('click', pick),
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') void (e.preventDefault(), pick());
  }));
const computersFrom = (envId: string) => [...store.factory.computers.items, ...store.factory.computers.instances].filter((c) => c.environmentId === envId);
const workerOn = (computerId: string) => [...store.workers.values()].find((w) => w.cloud?.computerId === computerId);
function actionButton(label: string, title: string, run: () => Promise<string | undefined>, out: HTMLElement, cls = ''): HTMLButtonElement {
  const btn = h('button.btn', { type: 'button', title, class: cls }, label) as HTMLButtonElement;
  btn.addEventListener('click', async () => {
    void ((btn.disabled = true), (btn.textContent = `${label}…`), (out.className = 'cmp-out'), (out.textContent = ''));
    try {
      const said = await run();
      if (said) Object.assign(out, { className: 'cmp-out note good', textContent: said });
    } catch (err) {
      void ((out.className = 'cmp-out note bad'), (out.textContent = errMsg(err)));
    } finally {
      void ((btn.disabled = false), (btn.textContent = label));
    }
  });
  return btn;
}
function repoPicker(picked: Set<string>, onChange: () => void = () => {}) {
  const here = floorRepo();
  let repos: fc.FactoryRepoChoice[] | null = null;
  let reposError = '';
  const filter = h('input.input', { type: 'search', placeholder: 'Find a repository…', 'aria-label': 'Find a repository', spellcheck: 'false' }) as HTMLInputElement;
  const listEl = h('ul.list.boxed.cmp-repos');
  const paint = () => {
    if (reposError) return listEl.replaceChildren(mutedLi(reposError, 'bad'));
    if (!repos) return listEl.replaceChildren(...[0, 1, 2].map(() => h('li.skeleton.cmp-skeleton', { 'aria-label': 'Reading the repositories Factory sees…' })));
    const q = filter.value.trim().toLowerCase();
    const all = [...repos];
    for (const u of picked) if (!all.some((r) => r.url === u)) all.unshift({ fullName: shortRepo(u), url: u });
    const shown = all.filter((r) => !q || r.fullName.toLowerCase().includes(q)).sort((a, b) => Number(picked.has(b.url)) - Number(picked.has(a.url)));
    listEl.replaceChildren(
      ...shown.slice(0, 60).map((r) => {
        const box = h('input', { type: 'checkbox', checked: picked.has(r.url), onchange: () => (box.checked ? picked.add(r.url) : picked.delete(r.url), paint(), onChange()) }) as HTMLInputElement;
        return h(
          'li',
          {},
          h(
            'label.list-row.cmp-repo',
            {},
            h('span.list-icon', {}, box),
            h('span.list-main', {}, h('span.list-title', { title: r.fullName }, r.fullName)),
            h('span.list-end', {}, r.isPrivate ? h('span.cmp-tag', {}, 'private') : '', here && r.url === `https://github.com/${here}` ? h('span.cmp-tag.here', {}, 'this floor') : ''),
          ),
        );
      }),
      ...(shown.length > 60 ? [mutedLi(`${shown.length - 60} more: type to find one.`)] : []),
      ...(!shown.length ? [mutedLi('None match.')] : []),
    );
  };
  filter.addEventListener('input', paint);
  void factoryFetch<{ repositories: fc.FactoryRepoChoice[] }>('computers', '/repositories').then(
    (r) => ((repos = r.repositories), paint()),
    (err: Error) => ((reposError = `Couldn’t list repositories: ${err.message}`), paint()),
  );
  return paint(), { nodes: [filter, listEl], paint };
}
function deleteBox(ariaLabel: string, title: string, getName: () => string | undefined, onDelete: (name: string) => Promise<void>) {
  const confirmIn = h('input.input', { type: 'text', 'aria-label': ariaLabel, spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const delOut = h('p.cmp-out');
  const del = actionButton('Delete', title, async () => (await onDelete(confirmIn.value.trim()), undefined), delOut, 'danger');
  const note = h('p.cmp-lede');
  confirmIn.addEventListener('input', () => (del.disabled = confirmIn.value.trim() !== getName()));
  return {
    node: h('section.section.cmp-danger', {}, h('div.eyebrow', {}, 'Delete'), note, h('div.cmp-inline-form.two', {}, confirmIn, del), delOut),
    sync: (name: string, text: string) => void ((note.textContent = text), (confirmIn.placeholder = name), (del.disabled = confirmIn.value.trim() !== name)),
  };
}
export function openComputers(opts: { settings: () => void; id?: string; tab?: Tab; envId?: string }) {
  let view: View = opts.envId ? { kind: 'env', id: opts.envId } : opts.tab === 'environments' ? { kind: 'envs' } : opts.id ? { kind: 'detail', id: opts.id } : { kind: 'list' };
  const [sub, tabs, rows, pane, body, foot, footActions] = [
    h('p.sub'),
    h('div.seg.cmp-tabs', { role: 'tablist', 'aria-label': 'Computers or Environments' }),
    h('ul.list.cmp-list', { role: 'listbox' }),
    h('section.cmp-pane'),
    h('div.body.flush.cmp-body'),
    h('span.grow'),
    h('div.row.cmp-foot-actions'),
  ];
  const add = h('button.btn.primary.sm', { type: 'button', onclick: () => go(tabOf(view) === 'environments' ? { kind: 'env-new' } : { kind: 'new' }) });
  const close = h('button.btn.close', { type: 'button', 'aria-label': 'Close', title: 'Close (Esc)' }, '✕');
  const split = h('div.split.cmp-split', {}, h('aside.cmp-side', {}, rows), pane);
  const el = h(
    'div.modal.xl.computers',
    { role: 'dialog', 'aria-label': 'Droid Computers' },
    h('header', {}, h('div.titles', {}, h('h2', {}, 'Droid Computers'), sub), h('div.actions', {}, tabs, add), close),
    body,
    h('footer', {}, foot, footActions),
  );
  let section: Section | undefined;
  const go: Go = (next) => ((view = next), section?.dispose?.(), (section = undefined), paint());
  const paintTabs = () => {
    const tab = tabOf(view);
    const s = store.factory;
    const tabBtn = (t: Tab, label: string, count: number) =>
      h(
        'button.btn.sm',
        { type: 'button', role: 'tab', class: tab === t ? 'on' : '', 'aria-selected': String(tab === t), onclick: () => tab !== t && go(t === 'environments' ? { kind: 'envs' } : { kind: 'list' }) },
        label,
        h('span.cmp-tab-count', {}, String(count)),
      );
    tabs.replaceChildren(tabBtn('computers', 'Computers', s.computers.items.length), tabBtn('environments', 'Environments', s.environments.items.length));
    sub.textContent = tab === 'environments' ? 'What Factory builds computers from: an image, your repositories and their setup' : 'Factory’s cloud computers and the machines you connected yourself';
    void ((add.textContent = tab === 'environments' ? '+ New Environment' : '+ New computer'), (add.title = tab === 'environments' ? 'Make a new Factory Environment' : 'Make a new Droid Computer'));
    rows.setAttribute('aria-label', tab === 'environments' ? 'Environments' : 'Computers');
  };
  const paintRows = () => {
    if (tabOf(view) === 'environments') return rows.replaceChildren(...envRows(view, go));
    const s = store.factory.computers;
    const envs = store.factory.environments.items;
    const now = Date.now();
    const overviewRow = h(
      'li.list-row.cmp-secrets-row',
      { role: 'option', tabindex: 0, 'aria-selected': String(view.kind === 'list'), class: view.kind === 'list' ? 'on' : '', title: 'Every computer at a glance, and the organization’s computer secrets' },
      h('span.list-icon', {}, '▦'),
      h(
        'span.list-main',
        {},
        h('span.list-title', {}, 'Overview'),
        h('span.list-meta', {}, s.secretsError ? 'secrets unavailable' : `${s.items.length} computer${s.items.length === 1 ? '' : 's'} · ${s.secrets.length} secret${s.secrets.length === 1 ? '' : 's'}`),
      ),
    );
    onPick(overviewRow, () => go({ kind: 'list' }));
    const items =
      !s.fetchedAt && !s.items.length
        ? s.error
          ? [h('li.note.bad', {}, s.error)]
          : [0, 1, 2].map(() => h('li.skeleton.cmp-skeleton', { 'aria-hidden': 'true' }))
        : !s.items.length
          ? [h('li.empty-state.cmp-side-empty', {}, h('b', {}, 'No Droid Computers yet'), h('p', {}, 'Make one with + New computer.'))]
          : s.items.map((c) => {
              const phase = fc.computerPhase(c, s, now);
              const m = s.metrics[c.id]?.latest;
              const step = phase === 'provisioning' || phase === 'error' ? fc.currentStep(c) : undefined;
              const env = c.environmentId ? envs.find((e) => e.id === c.environmentId) : undefined;
              const meta = [
                c.managed ? c.providerType || 'managed' : 'BYOM',
                env ? `from ${env.name}` : '',
                step ? `${step.name}${step.error ? `: ${step.error}` : ''}` : '',
                phase === 'asleep' && m ? `last seen ${timeAgo(m.at)}` : '',
                c.managed && m && phase === 'active' ? `CPU ${Math.round(m.cpuPct)}% · MEM ${fc.memPct(m)}%` : '',
                !m && !step && c.createdAt ? `made ${timeAgo(c.createdAt)}` : '',
              ]
                .filter(Boolean)
                .join(' · ');
              const on = view.kind === 'detail' && view.id === c.id;
              const li = h(
                'li.list-row',
                { role: 'option', tabindex: 0, 'aria-selected': String(on), class: on ? 'on' : '', title: `Open ${c.name}` },
                h('span.list-icon', { title: c.managed ? 'Factory runs it' : 'Your own machine, connected to Factory' }, c.managed ? '☁️' : '💻'),
                h(
                  'span.list-main',
                  {},
                  h('span.list-title', { title: c.name }, c.name),
                  h('span.list-meta', { title: meta }, s.here === c.id ? h('span.cmp-here', { title: 'This is the machine the office runs on' }, 'This machine · ') : null, meta),
                ),
                h('span.list-end', {}, pill(phase)),
              );
              return onPick(li, () => go({ kind: 'detail', id: c.id })), li;
            });
    rows.replaceChildren(overviewRow, h('li.cmp-list-label', { role: 'presentation' }, 'Computers'), ...items);
  };
  const make = (v: View): Section =>
    v.kind === 'detail'
      ? detail(v.id, go)
      : v.kind === 'new'
        ? newForm(go, v.environmentId)
        : v.kind === 'envs'
          ? envOverview(go)
          : v.kind === 'env'
            ? envDetail(v.id, go)
            : v.kind === 'env-new'
              ? envForm(go)
              : v.kind === 'env-edit'
                ? envForm(go, v.id)
                : list(go);
  const paint = () => {
    const conn = store.factory.connection;
    const tab = tabOf(view);
    const s = tab === 'environments' ? store.factory.environments : store.factory.computers;
    const can = factoryCan(conn, tab);
    void (add.classList.toggle('hidden', !can), paintTabs());
    foot.textContent = s.fetchedAt ? `Updated ${timeAgo(s.fetchedAt)}${s.error ? ` · ⚠️ ${s.error}` : ''}${conn.rejected ? ' · ⚠️ Factory rejected the office’s key' : ''}` : '';
    if (!conn.connected || (!can && !conn.rejected)) {
      void (section?.dispose?.(), (section = undefined), footActions.replaceChildren());
      const what = tab === 'environments' ? 'Environments' : 'Droid Computers';
      const why = !conn.connected ? 'Connect the office to Factory to see your Droid Computers and Environments here, make new ones and run workers on them.' : `This Factory key can’t reach ${what}.`;
      return body.replaceChildren(emptyState('🖥️', !conn.connected ? 'Not connected to Factory' : `No access to ${what}`, why, h('button.btn.primary', { type: 'button', onclick: () => opts.settings() }, 'Settings → Connections')));
    }
    if (body.firstElementChild !== split) body.replaceChildren(split);
    paintRows();
    if (!section) void ((section = make(view)), pane.replaceChildren(...section.nodes), (pane.scrollTop = 0), footActions.replaceChildren(...(section.footer ?? [])));
    section.render();
  };
  const [stopWatching, stopWatchingEnvs, off, tick] = [watchFactory('computers'), watchFactory('environments'), store.on('factory', paint), setInterval(paint, 30_000)];
  const modal = openModal(el, { doing: '🖥️ at the compute wall', onClose: () => void (off(), clearInterval(tick), stopWatching(), stopWatchingEnvs(), section?.dispose?.()) });
  void (close.addEventListener('click', () => modal.close()), refreshFactory('computers'), refreshFactory('environments'), paint());
}
function list(go: Go): Section {
  const [stats, fleet] = [h('div.cmp-stats', { role: 'list', 'aria-label': 'Computers by status' }), h('div.cmp-fleet')];
  const secrets = secretsCard();
  const stat = (label: string, value: number | string, tone = '', title = '') => h('div.cmp-stat', { role: 'listitem', class: tone, title }, h('span.cmp-stat-value', {}, String(value)), h('span.cmp-stat-label', {}, label));
  const bar = (name: string, pct: number) => {
    const v = Math.max(0, Math.min(100, Math.round(pct)));
    return h('div.cmp-bar', { class: LOAD_TONE[loadColor(v)] ?? 'ok' }, h('span.cmp-bar-name', {}, name), computerLoadBarSvg(v) as unknown as HTMLElement, h('span.cmp-bar-pct', {}, `${v}%`));
  };
  const render = () => {
    const s = store.factory.computers;
    const envs = store.factory.environments.items;
    const phases = s.items.map((c) => fc.computerPhase(c, s, Date.now()));
    const n = (p: fc.ComputerPhase) => phases.filter((x) => x === p).length;
    stats.replaceChildren(
      stat('Computers', s.items.length),
      stat('Active', n('active'), n('active') ? 'ok' : ''),
      stat('Asleep', n('asleep'), '', 'Factory pauses an idle managed computer; it wakes when it’s used'),
      stat('Starting', n('provisioning') + n('waking'), n('provisioning') + n('waking') ? 'run' : ''),
      stat('Instances', s.instances.length, s.instances.length ? 'run' : '', 'Unlisted computers started from an Environment for a session or a cloud worker (Environments tab)'),
      ...(n('error') ? [stat('Errors', n('error'), 'bad')] : []),
    );
    fleet.replaceChildren(
      ...(!s.items.length
        ? [h('p.cmp-muted', {}, s.fetchedAt ? 'No Droid Computers yet. Make one with + New computer, or start one from an Environment.' : 'Reading your computers…')]
        : s.items.map((c, i) => {
            const phase = phases[i];
            const m = s.metrics[c.id]?.latest;
            const env = c.environmentId ? envs.find((e) => e.id === c.environmentId) : undefined;
            const step = phase === 'provisioning' || phase === 'error' ? fc.currentStep(c) : undefined;
            const load =
              c.managed && m && phase === 'active'
                ? h('div.cmp-bars', {}, bar('CPU', m.cpuPct), bar('MEM', fc.memPct(m)), bar('DISK', fc.diskPct(m)))
                : h(
                    'p.cmp-card-note',
                    {},
                    step
                      ? `${step.name}${step.error ? `: ${step.error}` : '…'}`
                      : phase === 'asleep'
                        ? `Asleep${m ? ` · last seen ${timeAgo(m.at)}` : ''}. It wakes when a session starts on it.`
                        : phase === 'waking'
                          ? 'Waking up…'
                          : !c.managed
                            ? `Your own machine${c.remoteUser ? `, as ${c.remoteUser}` : ''}. No metrics for BYOM.`
                            : 'Reading its load…',
                  );
            return h(
              'button.cmp-card',
              { type: 'button', class: phase, title: `Open ${c.name}`, onclick: () => go({ kind: 'detail', id: c.id }) },
              h('span.cmp-card-head', {}, h('span.cmp-card-icon', { 'aria-hidden': 'true' }, c.managed ? '☁️' : '💻'), h('span.cmp-card-name', { title: c.name }, c.name), pill(phase)),
              h('span.cmp-card-tags', {}, providerTag(c), env ? h('span.cmp-tag.env', { title: `Started from the Environment ${env.name}` }, `⧉ ${env.name}`) : '', s.here === c.id ? h('span.cmp-tag.here', {}, 'This machine') : ''),
              load,
            );
          })),
    );
    secrets.render();
  };
  const intro = h('div.section', {}, h('div.eyebrow', {}, 'Fleet'), h('p.cmp-lede', {}, 'Factory’s cloud computers (managed) and the machines you connected yourself (BYOM). Pick one for its metrics, provisioning and actions.'));
  return { nodes: [h('div.stack.loose.cmp-pane-inner', {}, h('div.stack', {}, intro, stats, fleet), secrets.node)], render };
}
function secretsCard() {
  const [names, out] = [h('ul.list.boxed.cmp-secrets'), h('p.cmp-out')];
  const key = h('input.input', { type: 'text', placeholder: 'NAME', 'aria-label': 'Secret name', spellcheck: 'false', autocomplete: 'off', maxlength: 128 }) as HTMLInputElement;
  const value = h('input.input', { type: 'password', placeholder: 'Value', 'aria-label': 'Secret value', autocomplete: 'new-password', maxlength: 10000 }) as HTMLInputElement;
  const save = actionButton(
    'Set',
    'Set this secret on every computer of the organization',
    async () => {
      const k = key.value.trim().toUpperCase();
      if (!fc.SECRET_NAME.test(k)) throw new Error('A secret’s name is capital letters, digits and _, not starting with a digit');
      if (!value.value) throw new Error('Give it a value');
      void (await factoryFetch('computers', '/secrets', { method: 'PATCH', body: { upsert: [{ key: k, value: value.value }], delete: [] } }), (key.value = value.value = ''));
      return `${k} is set. Computers get it when they’re refreshed or made.`;
    },
    out,
  );
  key.addEventListener('input', () => {
    const at = key.selectionStart;
    void ((key.value = key.value.toUpperCase()), key.setSelectionRange(at, at));
  });
  const node = h(
    'section.section',
    {},
    h('div.eyebrow', {}, 'Computer secrets'),
    h('p.cmp-lede', {}, 'Environment variables every computer in the organization gets. Values are write-only: Factory never shows them again, and neither does the office.'),
    names,
    h('div.cmp-inline-form', {}, key, value, save),
    out,
  );
  const render = () => {
    const s = store.factory.computers;
    if (s.secretsError) return names.replaceChildren(mutedLi(s.secretsError));
    if (!s.secrets.length) return names.replaceChildren(mutedLi('No secrets yet.'));
    names.replaceChildren(
      ...s.secrets.map((name) =>
        h(
          'li.list-row',
          {},
          h('span.list-icon', {}, '🔑'),
          h('span.list-main', {}, h('code.list-title.cmp-secret-name', { title: name }, name)),
          h(
            'span.list-end',
            {},
            h('span.cmp-secret-val', { 'aria-hidden': 'true' }, '••••••••'),
            actionButton(
              'Remove',
              `Remove ${name} from the organization`,
              async () => {
                if (!confirm(`Remove the computer secret ${name}? Computers keep it until they’re refreshed.`)) return undefined;
                return await factoryFetch('computers', '/secrets', { method: 'PATCH', body: { upsert: [], delete: [name] } }), `${name} removed.`;
              },
              out,
              'danger sm',
            ),
          ),
        ),
      ),
    );
  };
  return { node, render };
}
function detail(id: string, go: Go): Section {
  const [titleEl, badges, idEl, facts, out] = [h('h3.cmp-title'), h('div.row.cmp-badges'), h('span.cmp-id', { title: 'Its id in Factory' }), h('dl.cmp-facts'), h('p.cmp-out', { role: 'status' })];
  const call = (path: string, init: Parameters<typeof factoryFetch>[2] = { method: 'POST' }) => factoryFetch('computers', `/${encodeURIComponent(id)}${path}`, init);
  const nameOf = () => store.factory.computers.items.find((c) => c.id === id)?.name ?? id;
  const wake = actionButton(
    'Wake',
    'Resume it if it’s asleep (it does nothing to one that’s running)',
    async () => (((await call('/restart', { method: 'POST', body: { mode: 'resume' } })) as { wasRestarted?: boolean }).wasRestarted ? 'Waking it up. It shows as active once it sends its first sample.' : 'It was already running.'),
    out,
    'sm',
  );
  const reboot = actionButton(
    'Reboot',
    'Restart it from scratch',
    async () => (!confirm(`Reboot ${nameOf()}? Anything running on it stops.`) ? undefined : (await call('/restart', { method: 'POST', body: { mode: 'reboot' } }), 'Rebooting.')),
    out,
    'sm',
  );
  const keepAwake = actionButton(
    'Keep awake',
    'Count this as use, so Factory doesn’t put it to sleep for a while',
    async () => {
      const r = (await call('/activity')) as { lastActiveAt?: number };
      return `Marked as in use ${r.lastActiveAt ? timeAgo(r.lastActiveAt) : 'just now'}.`;
    },
    out,
    'sm',
  );
  const refresh = actionButton(
    'Refresh credentials',
    'Set up its git credentials and the organization’s computer secrets again',
    async () => {
      const r = (await call('/refresh')) as { configured?: number; secretsConfigured?: number };
      return `Refreshed: ${r.configured ?? 0} credential${r.configured === 1 ? '' : 's'} and ${r.secretsConfigured ?? 0} secret${r.secretsConfigured === 1 ? '' : 's'} configured.`;
    },
    out,
    'sm',
  );
  const deps = actionButton('Retry install deps', 'Run the install-dependencies step again', async () => (await call('/install-deps'), 'Installing dependencies again. Its steps below show how it goes.'), out, 'sm');
  const actions = h('div.row.wrap.cmp-actions', {}, wake, reboot, keepAwake, refresh, deps);
  const head = h('div.cmp-head', {}, h('div.row.between.cmp-head-row', {}, h('div.cmp-head-title', {}, titleEl, badges), idEl), actions);
  const nameIn = h('input.input', { type: 'text', 'aria-label': 'Name', maxlength: fc.NAME_MAX, spellcheck: 'false' }) as HTMLInputElement;
  const userIn = h('input.input', { type: 'text', 'aria-label': 'Remote user', maxlength: fc.NAME_MAX, spellcheck: 'false', placeholder: 'Remote user' }) as HTMLInputElement;
  const editOut = h('p.cmp-out');
  const saveEdit = actionButton(
    'Save',
    'Rename it, or change the user sessions run as',
    async () => {
      const c = store.factory.computers.items.find((x) => x.id === id);
      const body: Record<string, string> = {};
      if (nameIn.value.trim() && nameIn.value.trim() !== c?.name) body.name = nameIn.value.trim();
      if (userIn.value.trim() && userIn.value.trim() !== c?.remoteUser) body.remoteUser = userIn.value.trim();
      return !Object.keys(body).length ? 'Nothing changed.' : (await call('', { method: 'PATCH', body }), 'Saved.');
    },
    editOut,
  );
  const edit = h('section.section', {}, h('div.eyebrow', {}, 'Name and remote user'), h('div.cmp-fields.cmp-edit', {}, field('Name', nameIn), field('Remote user', userIn), saveEdit), editOut);
  let editSeeded = '';
  const danger = deleteBox(
    'Type the computer’s name to delete it',
    'Delete this computer for good',
    nameOf,
    async (name) => void (await call('', { method: 'DELETE', body: { confirm: name } }), toast(`Deleted ${name}`), go({ kind: 'list' })),
  );
  const steps = h('ol.list.boxed.cmp-steps');
  const stepsCard = h('section.section', {}, h('div.eyebrow', {}, 'Provisioning'), steps);
  let [hours, samplesError, loadedFor] = [24, '', ''];
  let samples: fc.FactoryMetricSample[] | null = null;
  const [rangeTabs, charts] = [h('div.seg', { role: 'group', 'aria-label': 'Range' }), h('div.cmp-charts')];
  const metricsCard = h('section.section', {}, h('div.row.between.cmp-section-head', {}, h('div.eyebrow', {}, 'Metrics'), rangeTabs), charts);
  const loadMetrics = async () => {
    const key = `${hours}`;
    void ((loadedFor = key), (samples = null), (samplesError = ''), paintCharts());
    try {
      const r = await factoryFetch<{ samples: fc.FactoryMetricSample[] }>('computers', `/${encodeURIComponent(id)}/metrics`, { query: { hours } });
      if (loadedFor === key) samples = r.samples;
    } catch (err) {
      if (loadedFor === key) void ((samplesError = errMsg(err)), (samples = []));
    }
    if (loadedFor === key) paintCharts();
  };
  const chart = (name: string, ss: fc.FactoryMetricSample[], value: (s: fc.FactoryMetricSample) => number, now: string) => {
    const end = Date.now();
    const start = end - hours * 3600_000;
    const peak = Math.round(Math.max(...ss.map(value)));
    const last = Math.round(value(ss[ss.length - 1]));
    return h(
      'div.cmp-chart',
      {},
      h('div.cmp-chart-head', {}, h('span.cmp-chart-name', {}, name), h('span.cmp-chart-now', { class: LOAD_TONE[loadColor(last)] ?? 'ok' }, now), h('span.cmp-chart-peak', {}, `peak ${peak}%`)),
      computerTelemetryChartSvg(name, ss, value, hours, start, end) as unknown as HTMLElement,
      h('div.cmp-chart-axis', {}, h('span', {}, shortTime(start, hours)), h('span', {}, 'now')),
    );
  };
  const paintCharts = () => {
    rangeTabs.replaceChildren(...RANGES.map(([n, label]) => h('button.btn.sm', { type: 'button', class: n === hours ? 'on' : '', 'aria-pressed': String(n === hours), onclick: () => ((hours = n), void loadMetrics()) }, label)));
    if (samplesError) return charts.replaceChildren(h('p.note.bad', {}, samplesError));
    if (!samples) return charts.replaceChildren(...[0, 1, 2].map(() => h('div.skeleton.cmp-chart-skeleton', { 'aria-label': 'Reading its samples…' })));
    if (!samples.length) return charts.replaceChildren(h('p.cmp-muted', {}, `No samples in the last ${RANGES.find(([n]) => n === hours)?.[1] ?? `${hours} hours`}: it was asleep the whole time.`));
    const last = samples[samples.length - 1];
    charts.replaceChildren(
      chart('CPU', samples, (s) => s.cpuPct, `${Math.round(last.cpuPct)}% of ${last.cpuCount} CPU`),
      chart('Memory', samples, fc.memPct, `${fmtGb(last.memUsed)} of ${fmtGb(last.memTotal)}`),
      chart('Disk', samples, fc.diskPct, `${fmtGb(last.diskUsed)} of ${fmtGb(last.diskTotal)}`),
    );
  };
  let fetched = false;
  const render = () => {
    const s = store.factory.computers;
    const c = s.items.find((x) => x.id === id);
    const bodyEls = [facts, actions, edit, danger.node, stepsCard, metricsCard];
    if (!c) {
      void ((titleEl.textContent = s.fetchedAt ? 'That computer isn’t there any more.' : 'Reading it…'), badges.replaceChildren(), (idEl.textContent = ''), bodyEls.forEach((n) => n.classList.add('hidden')));
      return;
    }
    bodyEls.forEach((n) => n.classList.remove('hidden'));
    const phase = fc.computerPhase(c, s, Date.now());
    const latest = s.metrics[c.id]?.latest;
    const env = c.environmentId ? store.factory.environments.items.find((e) => e.id === c.environmentId) : undefined;
    titleEl.textContent = titleEl.title = c.name;
    void (badges.replaceChildren(pill(phase), providerTag(c), env ? h('span.cmp-tag.env', {}, `⧉ ${env.name}`) : '', s.here === c.id ? h('span.cmp-tag.here', {}, 'This machine') : ''), (idEl.textContent = c.id));
    facts.replaceChildren(
      fact('Status', phase === 'asleep' ? `Asleep${latest ? ` · last seen ${timeAgo(latest.at)}` : ''}` : phase === 'waking' ? 'Waking up' : String(c.status)),
      fact('Provider', c.managed ? `${c.providerType} (managed by Factory)` : 'BYOM (your own machine)'),
      fact('Created', c.createdAt ? `${new Date(c.createdAt).toLocaleString()} (${timeAgo(c.createdAt)})` : '—'),
      fact('Remote user', c.remoteUser ?? '—'),
      ...(c.environmentId
        ? [
            fact(
              'Environment',
              env ? h('button.cmp-link', { type: 'button', title: `Open ${env.name}`, onclick: () => go({ kind: 'env', id: env.id }) }, `⧉ ${env.name}`) : store.factory.environments.fetchedAt ? 'One that was deleted' : 'Reading it…',
            ),
          ]
        : []),
      fact('Repositories', c.repos?.length ? h('span.cmp-codes', {}, ...c.repos.map((r) => h('code', { title: r }, r))) : '—', 'wide'),
      ...(latest ? [fact('Size', `${latest.cpuCount} CPU · ${fmtGb(latest.memTotal)} memory · ${fmtGb(latest.diskTotal)} disk`)] : []),
    );
    for (const b of [wake, reboot, keepAwake]) b.classList.toggle('hidden', !c.managed);
    deps.classList.toggle('hidden', !c.provisioningSteps?.some((st) => /dep/i.test(st.id) || /dep/i.test(st.name)) && phase !== 'error');
    const seed = `${c.name}|${c.remoteUser ?? ''}`;
    if (seed !== editSeeded && document.activeElement !== nameIn && document.activeElement !== userIn) void ((editSeeded = seed), (nameIn.value = c.name), (userIn.value = c.remoteUser ?? ''));
    danger.sync(c.name, `Deleting ${c.name} ends whatever runs on it and can’t be undone. Type its name to delete it.`);
    const stList = c.provisioningSteps ?? [];
    steps.replaceChildren(
      ...(stList.length
        ? stList.map((st) =>
            stepLi(
              st.error || st.status === 'failed' || st.status === 'error' ? 'bad' : st.status === 'completed' ? 'ok' : st.startedAt ? 'run' : 'wait',
              st.name,
              st.error,
              st.startedAt ? duration((st.completedAt ?? Date.now()) - st.startedAt) : '',
            ),
          )
        : [mutedLi(c.managed ? 'Factory hasn’t listed its steps.' : 'A BYOM computer is set up on your own machine.')]),
    );
    metricsCard.classList.toggle('hidden', !c.managed);
    if (c.managed && c.status !== 'active')
      void ((loadedFor = ''), rangeTabs.replaceChildren(), charts.replaceChildren(h('p.cmp-muted', {}, c.status === 'error' ? 'No metrics: it didn’t finish provisioning.' : 'Its metrics start once it’s provisioned.')));
    else if (c.managed && !loadedFor) void loadMetrics();
    if (!fetched) void ((fetched = true), void factoryFetch('computers', `/${encodeURIComponent(id)}`).catch(() => undefined));
  };
  return { nodes: [h('div.stack.loose.cmp-pane-inner', {}, h('div.stack.tight', {}, head, out), facts, stepsCard, metricsCard, edit, danger.node)], render };
}
function newForm(go: Go, environmentId?: string): Section {
  let bulk = false;
  const [one, several] = [h('button.btn', { type: 'button', onclick: () => setMode(false) }, 'One'), h('button.btn', { type: 'button', onclick: () => setMode(true) }, 'Several')];
  const floorName = floorSlug();
  const nameIn = h('input.input', { type: 'text', 'aria-label': 'Name', maxlength: fc.NAME_MAX, spellcheck: 'false', value: `${floorName}-computer`.slice(0, fc.NAME_MAX) }) as HTMLInputElement;
  const prefixIn = h('input.input', { type: 'text', 'aria-label': 'Name prefix', maxlength: 58, spellcheck: 'false', value: floorName.replace(/^[^a-z]+/, '') || 'droid' }) as HTMLInputElement;
  const qtyIn = h('input.input', { type: 'number', 'aria-label': 'How many', min: 1, max: fc.BULK_MAX, value: 2 }) as HTMLInputElement;
  const userIn = h('input.input', { type: 'text', 'aria-label': 'Remote user', maxlength: fc.NAME_MAX, spellcheck: 'false', placeholder: fc.DEFAULT_REMOTE_USER }) as HTMLInputElement;
  const provider = h('select.select', { 'aria-label': 'Provider' }) as HTMLSelectElement;
  const autoDepsToggle = toggle({ label: 'Install dependencies when it’s made', description: 'Factory runs each repository’s install step after cloning it.', checked: true });
  const from = h('select.select', { 'aria-label': 'Start from' }) as HTMLSelectElement;
  const fromHint = h('p.field-hint');
  const single = h('div.cmp-fields', {}, field('Name', nameIn), h('div.cmp-plain-only', {}, field('Remote user', userIn)));
  const multi = h(
    'div.cmp-fields',
    {},
    field('How many', qtyIn),
    field('Name prefix', prefixIn),
    h('p.field-hint.cmp-span', {}, `Up to ${fc.BULK_MAX} at once. Factory names them after the prefix. It’s lower-case letters, digits and hyphens, starting with a letter.`),
  );
  const picked = new Set<string>(floorRepo() ? [`https://github.com/${floorRepo()}`] : []);
  const chosen = h('p.field-hint');
  const paintChosen = () => (chosen.textContent = picked.size ? `Clones ${[...picked].map(shortRepo).join(', ')}` : 'No repositories: it starts empty.');
  const picker = repoPicker(picked, paintChosen);
  paintChosen();
  const modeField = field('Computers', h('div.seg', { role: 'group', 'aria-label': 'One computer or several' }, one, several));
  const plain = h('div.stack', {}, h('div.cmp-fields', {}, field('Provider', provider)), autoDepsToggle, h('div.field', {}, h('label', {}, 'Repositories'), ...picker.nodes, chosen));
  const env = () => store.factory.environments.items.find((e) => e.id === from.value);
  const out = h('p.cmp-out', { role: 'status' });
  const create = actionButton(
    'Create',
    'Make it in Factory',
    async () => {
      const e = env();
      if (e) {
        const name = nameIn.value.trim();
        if (!name) throw new Error('Give it a name');
        const r = await factoryFetch<{ computer: fc.FactoryComputer | null }>('computers', '', { method: 'POST', body: { name, environmentId: e.id } });
        return void go(r.computer ? { kind: 'detail', id: r.computer.id } : { kind: 'list' });
      }
      const common = { provider: provider.value || undefined, repos: [...picked], autoInstallDeps: autoDepsToggle.input.checked };
      if (bulk) {
        const [quantity, namePrefix] = [Number(qtyIn.value), prefixIn.value.trim()];
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > fc.BULK_MAX) throw new Error(`Make 1 to ${fc.BULK_MAX} at a time`);
        if (!fc.NAME_PREFIX.test(namePrefix)) throw new Error('The prefix is lower-case letters, digits and hyphens, starting with a letter');
        const r = await factoryFetch<{ computers: fc.FactoryComputer[]; error?: string }>('computers', '/bulk', { method: 'POST', body: { ...common, quantity, namePrefix } });
        if (r.error && !r.computers.length) throw new Error(r.error);
        return toast(`Making ${r.computers.length} Droid Computer${r.computers.length === 1 ? '' : 's'}${r.error ? ` (${r.error})` : ''}`, r.error ? 'warn' : 'info'), void go({ kind: 'list' });
      }
      const name = nameIn.value.trim();
      if (!name) throw new Error('Give it a name');
      const r = await factoryFetch<{ computer: fc.FactoryComputer | null }>('computers', '', { method: 'POST', body: { ...common, name, remoteUser: userIn.value.trim() || undefined } });
      return void go(r.computer ? { kind: 'detail', id: r.computer.id } : { kind: 'list' });
    },
    out,
    'primary',
  );
  const setMode = (b: boolean) => {
    void ((bulk = b), one.classList.toggle('on', !b), several.classList.toggle('on', b), one.setAttribute('aria-pressed', String(!b)), several.setAttribute('aria-pressed', String(b)), single.classList.toggle('hidden', b));
    multi.classList.toggle('hidden', !b);
  };
  const paintFrom = () => {
    const e = env();
    void (plain.classList.toggle('hidden', !!e), modeField.classList.toggle('hidden', !!e), single.querySelector('.cmp-plain-only')?.classList.toggle('hidden', !!e));
    if (e) setMode(false);
    fromHint.textContent = e
      ? `Ready in seconds: ${e.name}’s build already has ${e.repositories.length ? e.repositories.map((r) => shortRepo(r.url)).join(', ') : 'no repositories'} installed and its setup script run.`
      : 'Factory’s default image. It clones the repositories you pick and installs their dependencies while it’s made.';
  };
  void (from.addEventListener('change', paintFrom), setMode(false));
  let fromKey: string | null = null;
  const render = () => {
    const providers = store.factory.computers.providers.length ? store.factory.computers.providers : ['e2b'];
    if (provider.options.length !== providers.length) provider.replaceChildren(...providers.map((p) => h('option', { value: p }, p)));
    const envs = store.factory.environments.items.filter(fe.canStartFrom);
    const key = envs.map((e) => e.id).join(',');
    if (key !== fromKey) {
      const was = fromKey === null ? (environmentId ?? '') : from.value;
      void ((fromKey = key), from.replaceChildren(h('option', { value: '' }, 'Factory default image'), ...envs.map((e) => h('option', { value: e.id }, `⧉ ${e.name}${e.isDefault ? ' (default)' : ''}`))));
      void ((from.value = envs.some((e) => e.id === was) ? was : ''), paintFrom());
    }
  };
  const cancel = h('button.btn.ghost', { type: 'button', onclick: () => go(environmentId ? { kind: 'env', id: environmentId } : { kind: 'list' }) }, 'Cancel');
  return {
    nodes: [
      h(
        'div.stack.loose.cmp-pane-inner',
        {},
        h('div.section', {}, h('div.eyebrow', {}, 'New Droid Computer'), h('p.cmp-lede', {}, 'A managed Droid Computer: Factory runs it in the cloud. It sleeps when idle and wakes when it’s used.')),
        h('div.stack', {}, h('div.field', {}, h('label', {}, 'Start from'), from, fromHint), modeField, single, multi, plain),
        out,
      ),
    ],
    footer: [cancel, create],
    render,
  };
}
const envCall = (id: string, path: string, init: Parameters<typeof factoryFetch>[2] = { method: 'POST' }) => factoryFetch('environments', `/${encodeURIComponent(id)}${path}`, init);
function buildLine(e: fe.FactoryEnvironment): string {
  const [b, p] = [e.latestBuild, fe.environmentPhase(e)];
  if (b && fe.buildRunning(b)) return `${b.status === 'queued' ? 'queued' : b.status === 'validating' ? 'validating' : 'building'} for ${duration(Date.now() - (b.startedAt ?? b.createdAt))}`;
  return p === 'failed' || p === 'update-failed' ? `build failed ${b?.finishedAt ? timeAgo(b.finishedAt) : ''}`.trim() : e.lastSuccessfulBuildAt ? `built ${timeAgo(e.lastSuccessfulBuildAt)}` : 'not built yet';
}
function envRows(view: View, go: Go): HTMLElement[] {
  const s = store.factory.environments;
  const instances = store.factory.computers.instances;
  const overview = h(
    'li.list-row',
    { role: 'option', tabindex: 0, 'aria-selected': String(view.kind === 'envs'), class: view.kind === 'envs' ? 'on' : '', title: 'What Environments are, and the computers started from them' },
    h('span.list-icon', {}, '▦'),
    h('span.list-main', {}, h('span.list-title', {}, 'Overview'), h('span.list-meta', {}, `${instances.length} instance${instances.length === 1 ? '' : 's'} running`)),
  );
  onPick(overview, () => go({ kind: 'envs' }));
  const items =
    !s.fetchedAt && !s.items.length
      ? s.error
        ? [h('li.note.bad', {}, s.error)]
        : [0, 1].map(() => h('li.skeleton.cmp-skeleton', { 'aria-hidden': 'true' }))
      : !s.items.length
        ? [h('li.empty-state.cmp-side-empty', {}, h('b', {}, 'No Environments yet'), h('p', {}, 'Make one with + New Environment.'))]
        : [...s.items]
            .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
            .map((e) => {
              const on = (view.kind === 'env' || view.kind === 'env-edit') && view.id === e.id;
              const n = computersFrom(e.id).length;
              const meta = [e.scope === 'organization' ? 'organization' : 'just you', `${e.repositories.length} repo${e.repositories.length === 1 ? '' : 's'}`, buildLine(e), n ? `${n} computer${n === 1 ? '' : 's'}` : '']
                .filter(Boolean)
                .join(' · ');
              const li = h(
                'li.list-row',
                { role: 'option', tabindex: 0, 'aria-selected': String(on), class: on ? 'on' : '', title: `Open ${e.name}` },
                h('span.list-icon', { 'aria-hidden': 'true' }, '⧉'),
                h('span.list-main', {}, h('span.list-title', { title: e.name }, e.name, e.isDefault ? h('span.env-default', { title: 'The organization’s default Environment' }, ' ★') : ''), h('span.list-meta', { title: meta }, meta)),
                h('span.list-end', {}, envPill(fe.environmentPhase(e))),
              );
              return onPick(li, () => go({ kind: 'env', id: e.id })), li;
            });
  return [overview, h('li.cmp-list-label', { role: 'presentation' }, 'Environments'), ...items];
}
function instanceRow(c: fc.FactoryComputer, out: HTMLElement, go: Go): HTMLElement {
  const w = workerOn(c.id);
  const meta = [c.unlisted ? 'unlisted' : 'listed', c.status, c.createdAt ? `made ${timeAgo(c.createdAt)}` : '', w ? `${w.name} works on it` : ''].filter(Boolean).join(' · ');
  const del = actionButton(
    'Delete',
    `Delete ${c.name}`,
    async () => {
      const why = w ? `${w.name} works on it: deleting it ends ${w.name}’s session. ` : '';
      if (!confirm(`Delete ${c.name}? ${why}Its sessions are archived. This can’t be undone.`)) return undefined;
      return await factoryFetch('computers', `/${encodeURIComponent(c.id)}`, { method: 'DELETE', body: { confirm: c.name } }), `Deleted ${c.name}.`;
    },
    out,
    'danger sm',
  );
  const openBtn = !c.unlisted ? h('button.btn.ghost.sm', { type: 'button', title: `Open ${c.name} in the Computers tab`, onclick: () => go({ kind: 'detail', id: c.id }) }, 'Open') : null;
  return h(
    'li.list-row.env-instance',
    {},
    h('span.list-icon', { 'aria-hidden': 'true' }, '☁'),
    h('span.list-main', {}, h('span.list-title', { title: c.name }, c.name), h('span.list-meta', { title: meta }, meta)),
    h('span.list-end', {}, openBtn, del),
  );
}
function envOverview(go: Go): Section {
  const [out, groups] = [h('p.cmp-out', { role: 'status' }), h('div.stack')];
  const compare = h(
    'div.env-compare',
    {},
    h(
      'div.env-compare-col',
      {},
      h('div.eyebrow', {}, '⧉ An Environment'),
      h('p.cmp-lede', {}, 'A recipe Factory builds and checks once: a base image, your repositories with their install scripts, and a machine setup script. It runs nothing itself.'),
    ),
    h(
      'div.env-compare-col',
      {},
      h('div.eyebrow', {}, '☁ A Droid Computer'),
      h('p.cmp-lede', {}, 'A machine that runs sessions. Started from an Environment, it’s ready in seconds with everything installed, where a plain one clones and installs as it’s made.'),
    ),
  );
  const how = h(
    'p.cmp-muted',
    {},
    'Hire a cloud worker on an Environment (Runs on in the hire dialog) and it gets a fresh unlisted computer of its own, which is deleted when it goes home. Factory’s web app starts its sessions on one the same way.',
  );
  const render = () => {
    const envs = store.factory.environments;
    const inst = [...store.factory.computers.items, ...store.factory.computers.instances].filter((c) => c.environmentId);
    const known = new Set(envs.items.map((e) => e.id));
    const byEnv = new Map<string, fc.FactoryComputer[]>();
    for (const c of inst) byEnv.set(c.environmentId!, [...(byEnv.get(c.environmentId!) ?? []), c]);
    const blocks: HTMLElement[] = [];
    for (const e of envs.items) {
      const list = byEnv.get(e.id);
      if (list?.length)
        blocks.push(
          h(
            'section.section',
            {},
            h('div.row.between.cmp-section-head', {}, h('div.eyebrow', {}, `From ${e.name}`), h('button.btn.ghost.sm', { type: 'button', title: `Open ${e.name}`, onclick: () => go({ kind: 'env', id: e.id }) }, 'View Environment')),
            h('ul.list.boxed', {}, ...list.map((c) => instanceRow(c, out, go))),
          ),
        );
    }
    const orphans = inst.filter((c) => !known.has(c.environmentId!));
    if (orphans.length && envs.fetchedAt)
      blocks.push(
        h(
          'section.section',
          {},
          h('div.eyebrow.warn', {}, 'From an Environment that was deleted'),
          h('p.note.warn', {}, `${orphans.length === 1 ? 'This computer was' : 'These computers were'} started from an Environment that’s gone. ${orphans.length === 1 ? 'It keeps' : 'They keep'} running until deleted.`),
          h('ul.list.boxed', {}, ...orphans.map((c) => instanceRow(c, out, go))),
        ),
      );
    if (!blocks.length) blocks.push(h('p.cmp-muted', {}, envs.fetchedAt ? 'No computers started from an Environment right now.' : 'Reading your Environments…'));
    groups.replaceChildren(...blocks);
  };
  return {
    nodes: [h('div.stack.loose.cmp-pane-inner', {}, h('div.section', {}, h('div.eyebrow', {}, 'Environments and computers'), compare, how), h('div.section', {}, h('div.eyebrow', {}, 'Computers started from an Environment'), groups, out))],
    render,
  };
}
function buildSteps(b?: fe.FactoryEnvBuild): HTMLElement[] {
  if (!b) return [mutedLi('No build yet.')];
  const at = b.status === 'failed' || b.status === 'superseded' ? -1 : ['queued', 'building', 'validating', 'succeeded'].indexOf(b.status);
  const failedAt = b.status === 'failed' ? (b.failureCategory === 'validation' ? 2 : b.startedAt ? 1 : 0) : -1;
  const stage = (i: number, name: string, took: string) => {
    const state = failedAt === i ? 'bad' : b.status === 'superseded' ? 'wait' : at > i || (at === i && i === 3) ? 'ok' : at === i ? 'run' : failedAt > i ? 'ok' : 'wait';
    return stepLi(state, name, state === 'bad' ? b.failureReason : undefined, took);
  };
  return [
    stage(0, 'Queued', b.startedAt ? duration(b.startedAt - b.createdAt) : ''),
    stage(1, 'Building the image', b.startedAt ? duration((b.finishedAt ?? Date.now()) - b.startedAt) : ''),
    stage(2, 'Validating: Droid, repositories, git and gh', ''),
    stage(3, b.status === 'superseded' ? 'Superseded by a newer build' : 'Live: new computers start from it', b.promotedAt ? timeAgo(b.promotedAt) : ''),
  ];
}
function envDetail(id: string, go: Go): Section {
  const [titleEl, badges, idEl, facts, out, failure, pending] = [
    h('h3.cmp-title'),
    h('div.row.cmp-badges'),
    h('span.cmp-id', { title: 'Its id in Factory' }),
    h('dl.cmp-facts'),
    h('p.cmp-out', { role: 'status' }),
    h('p.note.bad.hidden', { role: 'alert' }),
    h('p.note.info.hidden'),
  ];
  const env = () => store.factory.environments.items.find((e) => e.id === id);
  const startOne = h('button.btn.primary.sm', { type: 'button', title: 'Make a listed Droid Computer from this Environment', onclick: () => go({ kind: 'new', environmentId: id }) }, '+ Computer from it');
  const rebuild = actionButton(
    'Rebuild',
    'Build it again: the repositories at their newest commits, and its scripts',
    async () => (await envCall(id, '/rebuild'), 'Building. New computers keep starting from the last good build until this one passes.'),
    out,
    'sm',
  );
  const cancel = actionButton('Stop build', 'Stop the build that’s running', async () => (!confirm(`Stop ${env()?.name ?? 'its'} build?`) ? undefined : (await envCall(id, '/cancel'), 'Stopping the build.')), out, 'sm');
  const makeDefault = actionButton(
    'Make default',
    'Make this the organization’s default Environment',
    async () => (await factoryFetch('environments', '/default', { method: 'PUT', body: { environmentId: id } }), `${env()?.name ?? 'It'} is the default now.`),
    out,
    'sm',
  );
  const edit = h('button.btn.sm', { type: 'button', title: 'Change its repositories, scripts or name', onclick: () => go({ kind: 'env-edit', id }) }, 'Edit');
  const actions = h('div.row.wrap.cmp-actions', {}, startOne, rebuild, cancel, makeDefault, edit);
  const head = h('div.cmp-head', {}, h('div.row.between.cmp-head-row', {}, h('div.cmp-head-title', {}, titleEl, badges), idEl), actions);
  const steps = h('ol.list.boxed.cmp-steps');
  const stepsCard = h('section.section', {}, h('div.eyebrow', {}, 'Latest build'), steps);
  const [log, logNote] = [h('pre.env-log', { tabindex: 0, 'aria-label': 'Build log' }), h('p.field-hint')];
  let logTimer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  const readLog = async () => {
    clearTimeout(logTimer);
    try {
      const l = (await factoryFetch<{ log: fe.FactoryEnvLog | null }>('environments', `/${encodeURIComponent(id)}/log`)).log;
      if (gone) return;
      if (!l) log.replaceChildren(h('span.env-log-line', {}, 'No log yet.'));
      else if (l.withheld) log.replaceChildren(h('span.env-log-line', {}, 'Factory held this build’s log back.'));
      else {
        const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
        log.replaceChildren(
          ...(l.excerpt.trimEnd() || '(empty)')
            .split('\n')
            .map((line) => h('span.env-log-line', { class: /\b(failed|error|EACCES|denied)\b/i.test(line) ? 'bad' : /\bpassed\b|Build finished|completed$/.test(line) ? 'ok' : /^\[validation\]/.test(line) ? 'val' : '' }, `${line}\n`)),
        );
        if (stick) log.scrollTop = log.scrollHeight;
      }
      logNote.textContent = `${l?.truncated ? 'The last few thousand characters of the log' : 'The whole log'}. Factory masks secrets in it.`;
    } catch (err) {
      if (!gone) log.replaceChildren(h('span.env-log-line.bad', {}, `Couldn’t read the log: ${errMsg(err)}`));
    }
    if (!gone && fe.buildRunning(env()?.latestBuild)) logTimer = setTimeout(() => void readLog(), 5000);
  };
  const logCard = h('section.section', {}, h('div.row.between.cmp-section-head', {}, h('div.eyebrow', {}, 'Build log'), h('button.btn.ghost.sm', { type: 'button', onclick: () => void readLog() }, 'Refresh')), log, logNote);
  const [instOut, instances, scripts] = [h('p.cmp-out', { role: 'status' }), h('ul.list.boxed'), h('div.stack.tight')];
  const instCard = h('section.section', {}, h('div.eyebrow', {}, 'Computers started from it'), instances, instOut);
  const scriptsCard = h('section.section', {}, h('div.row.between.cmp-section-head', {}, h('div.eyebrow', {}, 'Scripts'), h('button.btn.ghost.sm', { type: 'button', onclick: () => go({ kind: 'env-edit', id }) }, 'Edit')), scripts);
  const danger = deleteBox(
    'Type the Environment’s name to delete it',
    'Delete this Environment for good',
    () => env()?.name,
    async (name) => void (await envCall(id, '', { method: 'DELETE', body: { confirm: name } }), toast(`Deleted ${name}`), go({ kind: 'envs' })),
  );
  const body = [facts, actions, failure, pending, stepsCard, logCard, instCard, scriptsCard, danger.node];
  let [lastBuild, scriptsKey] = ['', ''];
  const render = () => {
    const s = store.factory.environments;
    const e = env();
    if (!e) {
      void ((titleEl.textContent = s.fetchedAt ? 'That Environment isn’t there any more.' : 'Reading it…'), badges.replaceChildren(), (idEl.textContent = ''), body.forEach((n) => n.classList.add('hidden')));
      return;
    }
    body.forEach((n) => n.classList.remove('hidden'));
    const [phase, b] = [fe.environmentPhase(e), e.latestBuild];
    titleEl.textContent = titleEl.title = e.name;
    badges.replaceChildren(
      envPill(phase),
      h('span.cmp-tag', {}, e.scope === 'organization' ? 'Organization' : 'Just you'),
      e.isDefault ? h('span.cmp-tag.here', { title: 'Factory starts sessions here unless told otherwise' }, '★ Default') : '',
    );
    idEl.textContent = e.id;
    const ran = b?.startedAt && b.finishedAt ? duration(b.finishedAt - b.startedAt) : '';
    facts.replaceChildren(
      fact('Status', `${fe.ENV_PHASE_WORD[phase]} · ${buildLine(e)}`),
      fact('Built on', sourceName(e.source) || '—'),
      fact('Last build', b ? [b.trigger ? (TRIGGER_WORD[b.trigger] ?? b.trigger) : 'Build', ran ? `took ${ran}` : '', b.createdAt ? timeAgo(b.createdAt) : ''].filter(Boolean).join(' · ') : '—'),
      fact('Created', e.createdAt ? `${new Date(e.createdAt).toLocaleDateString()} (${timeAgo(e.createdAt)})` : '—'),
      fact(
        'Repositories',
        e.repositories.length
          ? h(
              'span.cmp-codes',
              {},
              ...e.repositories.map((r) => {
                const at = b?.repos.find((x) => x.url === r.url);
                return h('code', { title: at ? `${r.url} at ${at.branch} ${at.commit}` : r.url }, `${shortRepo(r.url)}${at?.commit ? ` @ ${at.commit.slice(0, 7)}` : ''}`);
              }),
            )
          : 'None',
        'wide',
      ),
    );
    const failing = phase === 'failed' || phase === 'update-failed';
    failure.textContent = failing
      ? `${phase === 'update-failed' ? 'The latest build failed, so new computers still start from the last good one. ' : 'It has never built, so nothing can start from it yet. '}${b?.failureReason ?? e.failureReason ?? 'The log below says why.'}`
      : '';
    void (failure.classList.toggle('hidden', !failing), (pending.textContent = fe.unbuiltChanges(e) && !fe.buildRunning(b) ? 'Its saved repositories differ from what the live build has: Rebuild to use them.' : ''));
    void (pending.classList.toggle('hidden', !pending.textContent), startOne.toggleAttribute('disabled', !fe.canStartFrom(e)), rebuild.classList.toggle('hidden', fe.buildRunning(b)));
    void (cancel.classList.toggle('hidden', !fe.buildRunning(b)), makeDefault.classList.toggle('hidden', e.isDefault), steps.replaceChildren(...buildSteps(b)));
    const buildKey = `${b?.id}:${b?.status}`;
    if (buildKey !== lastBuild) void ((lastBuild = buildKey), void readLog());
    const from = computersFrom(e.id);
    instances.replaceChildren(...(from.length ? from.map((c) => instanceRow(c, instOut, go)) : [mutedLi('None right now.')]));
    const key = JSON.stringify([e.setupScript, e.repositories]);
    if (key !== scriptsKey) {
      scriptsKey = key;
      const block = (label: string, text: string) =>
        h('details.env-script', {}, h('summary', {}, label, h('span.env-script-size', {}, text.trim() ? `${text.split('\n').length} lines` : 'empty')), h('pre.env-code', {}, text.trim() || '(empty)'));
      scripts.replaceChildren(block('Machine setup script', e.setupScript), ...e.repositories.map((r) => block(`${shortRepo(r.url)} install script`, r.script)));
    }
    danger.sync(e.name, `Deleting ${e.name} can’t be undone. Computers already started from it keep running until you delete them. Type its name to delete it.`);
  };
  return { nodes: [h('div.stack.loose.cmp-pane-inner', {}, h('div.stack.tight', {}, head, out), ...body.filter((n) => n !== actions))], render, dispose: () => void ((gone = true), clearTimeout(logTimer)) };
}
function envForm(go: Go, id?: string): Section {
  const was = id ? store.factory.environments.items.find((e) => e.id === id) : undefined;
  const nameIn = h('input.input', {
    type: 'text',
    'aria-label': 'Name',
    maxlength: fe.ENV_NAME_MAX,
    spellcheck: 'false',
    value:
      was?.name ??
      `${floorSlug()
        .slice(0, fe.ENV_NAME_MAX - 4)
        .replace(/-+$/, '')}-env`,
  }) as HTMLInputElement;
  const scope = choices(
    'env-scope',
    [
      { value: 'organization', title: 'Organization', description: 'Everyone in it can start computers from it', icon: '🏢' },
      { value: 'user', title: 'Just you', description: 'Only your sessions see it', icon: '👤' },
    ],
    'organization',
  );
  let defaultSet = false;
  const defaultToggle = toggle({ label: 'Make it the organization’s default', description: 'Factory starts sessions on it unless told otherwise.', checked: !store.factory.environments.items.length, onChange: () => (defaultSet = true) });
  const setup = h('textarea.input.env-code-in', {
    rows: 10,
    spellcheck: 'false',
    'aria-label': 'Machine setup script',
    placeholder: 'sudo apt-get install -y jq\nnpm install -g agent-browser',
    maxlength: fe.ENV_SCRIPT_MAX,
  }) as HTMLTextAreaElement;
  setup.value = was?.setupScript ?? '';
  const setupCount = h('span.env-count');
  const counted = (ta: HTMLTextAreaElement, el: HTMLElement) => {
    const paint = () => void ((el.textContent = `${ta.value.length.toLocaleString()} / ${fe.ENV_SCRIPT_MAX.toLocaleString()}`), el.classList.toggle('bad', ta.value.length > fe.ENV_SCRIPT_MAX * 0.95));
    void (ta.addEventListener('input', paint), paint());
  };
  counted(setup, setupCount);
  const picked = new Set<string>((was?.repositories ?? []).map((r) => r.url));
  if (!was && floorRepo()) picked.add(`https://github.com/${floorRepo()}`);
  const scriptsByUrl = new Map<string, { ta: HTMLTextAreaElement; count: HTMLElement }>();
  const repoScripts = h('div.stack.tight');
  const scriptFor = (url: string) => {
    let sc = scriptsByUrl.get(url);
    if (!sc) {
      const ta = h('textarea.input.env-code-in', { rows: 4, spellcheck: 'false', 'aria-label': `Install script for ${shortRepo(url)}`, placeholder: 'npm ci', maxlength: fe.ENV_SCRIPT_MAX }) as HTMLTextAreaElement;
      void ((ta.value = was?.repositories.find((r) => r.url === url)?.script ?? ''), (sc = { ta, count: h('span.env-count') }), counted(ta, sc.count), scriptsByUrl.set(url, sc));
    }
    return sc;
  };
  const paintScripts = () =>
    repoScripts.replaceChildren(
      ...(picked.size
        ? [...picked].map((url) => {
            const { ta, count } = scriptFor(url);
            return h('div.field', {}, h('label.env-script-label', {}, h('span', {}, `${shortRepo(url)} · runs in its clone`), count), ta);
          })
        : [h('p.cmp-muted', {}, 'No repositories: computers from it start with none cloned.')]),
    );
  const picker = repoPicker(picked, paintScripts);
  paintScripts();
  const [out, source] = [h('p.cmp-out', { role: 'status' }), h('p.field-hint')];
  const repositories = (): fe.FactoryEnvRepo[] => [...picked].map((url) => ({ url, script: scriptFor(url).ta.value }));
  const save = actionButton(
    was ? 'Save' : 'Create',
    was ? 'Save it; a change to its repositories or scripts starts a build' : 'Make it in Factory and start its first build',
    async () => {
      const name = nameIn.value.trim();
      if (!fe.ENV_NAME.test(name)) throw new Error('The name is lower-case letters, digits and hyphens, starting with a letter and not ending with a hyphen');
      if (!was) {
        const r = await factoryFetch<{ id: string | null }>('environments', '', { method: 'POST', body: { name, scope: scope.value(), makeDefault: defaultToggle.input.checked, setupScript: setup.value, repositories: repositories() } });
        return void go(r.id ? { kind: 'env', id: r.id } : { kind: 'envs' });
      }
      const body: Record<string, unknown> = {};
      if (name !== was.name) body.name = name;
      const repos = repositories();
      const key = (rs: fe.FactoryEnvRepo[]) => JSON.stringify(rs.map((r) => [r.url, r.script]).sort());
      if (key(repos) !== key(was.repositories)) body.repositories = repos;
      if (setup.value !== was.setupScript) body.setupScript = setup.value;
      return !Object.keys(body).length ? 'Nothing changed.' : (await factoryFetch('environments', `/${encodeURIComponent(was.id)}`, { method: 'PATCH', body }), void go({ kind: 'env', id: was.id }));
    },
    out,
    'primary',
  );
  const cancel = h('button.btn.ghost', { type: 'button', onclick: () => go(was ? { kind: 'env', id: was.id } : { kind: 'envs' }) }, 'Cancel');
  const render = () => {
    if (!was && !defaultSet && store.factory.environments.fetchedAt) defaultToggle.input.checked = !store.factory.environments.items.length;
    const src = was?.source ?? store.factory.environments.sources[0];
    source.textContent = src ? `Built on ${sourceName(src)}: Ubuntu with Node, Python, git, gh and Droid, as factory-user with sudo.` : '';
  };
  const lede = was
    ? 'Saving a change to its repositories or scripts starts a new build. Computers keep starting from the last good build until the new one passes.'
    : 'Factory builds it once: the base image, then your setup script, then each repository cloned and its install script run in the clone. It checks the result works before any computer starts from it.';
  return {
    nodes: [
      h(
        'div.stack.loose.cmp-pane-inner',
        {},
        h('div.section', {}, h('div.eyebrow', {}, was ? `Edit ${was.name}` : 'New Environment'), h('p.cmp-lede', {}, lede), source),
        h('div.stack', {}, field('Name', nameIn, 'Lower-case letters, digits and hyphens.'), ...(was ? [] : [h('div.field', {}, h('label', {}, 'Who sees it'), scope), defaultToggle])),
        h('div.field', {}, h('label', {}, 'Repositories'), ...picker.nodes),
        h('div.section', {}, h('div.eyebrow', {}, 'Install scripts'), repoScripts),
        h('div.field', {}, h('label.env-script-label', {}, h('span', {}, 'Machine setup script · runs first, from the home folder, under bash -euo pipefail'), setupCount), setup),
        out,
      ),
    ],
    footer: [cancel, save],
    render,
  };
}
