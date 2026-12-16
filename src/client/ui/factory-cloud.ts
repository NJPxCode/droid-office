import { CLOUD_HIRE_CONFIRM_MS, type CloudComputer, canHost, cloudBadge, cloudHire, cloudSessionUrl, computerHome } from '../../shared/factory-cloud';
import { type FactoryEnvironment, canStartFrom, repoName } from '../../shared/factory-environments';
import { creditsNote } from '../../shared/factory-sessions';
import type { AgentEffort, ClientMsg, WorkerInfo } from '../../shared/protocol';
import { watchFactory } from '../factory';
import type { Net } from '../net';
import { store } from '../state';
import { type Modal, STATUS_LABEL, h, openModal } from './dom';
import { colorDot, groupRow, toggle } from './kit';
import { modelBadge } from './models';
import { mountWorkerThread } from './worker-thread';
export type CloudChoice = { computerId: string; computerName: string; environmentId?: string; cwd: string; mode: 'session' | 'ssh' };
export type RunsOn = { rows: HTMLElement[]; choice(): CloudChoice | undefined; localOnly(local: boolean): void; onChange(fn: (cloud: boolean, ssh: boolean) => void): void };
const CWD_KEY = 'droid-office.cloud-cwd';
function savedCwds(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(CWD_KEY) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function saveCwd(computerId: string, cwd: string) {
  try {
    localStorage.setItem(CWD_KEY, JSON.stringify({ ...savedCwds(), [computerId]: cwd }));
  } catch {}
}
export function runsOnPicker(): RunsOn | null {
  const f = store.factory;
  const ok = f.connection.connected && !f.connection.rejected;
  const computers: CloudComputer[] = ok ? f.computers.items.filter(canHost).map(({ id, name, providerType, status, remoteUser }) => ({ id, name, providerType, status, remoteUser })) : [];
  const envs: FactoryEnvironment[] = ok ? f.environments.items.filter(canStartFrom).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name)) : [];
  if (!computers.length && !envs.length) return null;
  const repo = store.floors
    .find((x) => x.id === store.floor)
    ?.repo?.split('/')
    .pop();
  const select = h(
    'select.select',
    { id: 'runs-on', 'aria-label': 'Runs on' },
    h('option', { value: '' }, 'This machine'),
    envs.length ? h('optgroup', { label: 'A fresh computer from an Environment' }, ...envs.map((e) => h('option', { value: `env:${e.id}` }, `⧉ ${e.name}${e.isDefault ? ' (default)' : ''}`))) : null,
    computers.length ? h('optgroup', { label: 'One of your computers' }, ...computers.map((c) => h('option', { value: c.id }, `${cloudBadge({ computerName: c.name })} · ${c.providerType}`))) : null,
  ) as HTMLSelectElement;
  const folder = h('input.input', { id: 'runs-on-cwd', type: 'text', spellcheck: false, autocomplete: 'off', 'aria-label': 'Folder on that computer' }) as HTMLInputElement;
  const note = h('small');
  const runsRow = groupRow('Runs on', 'This machine, a fresh computer from a Factory Environment, or one of your computers', select);
  runsRow.classList.add('runs-on-row');
  const cloudRow = groupRow('Folder', note, folder);
  cloudRow.classList.add('runs-on-folder', 'hidden');
  const mode = h(
    'select.select',
    { id: 'remote-interface', 'aria-label': 'Remote interface' },
    h('option', { value: 'ssh' }, 'Droid CLI over SSH · Raw TTY + Office tools'),
    h('option', { value: 'session' }, 'Factory session · Thread only'),
  ) as HTMLSelectElement;
  const modeRow = groupRow('Remote interface', 'How Droid runs on the selected computer', mode);
  modeRow.classList.add('hidden');
  const listeners: ((cloud: boolean, ssh: boolean) => void)[] = [];
  const pickedEnv = () => (select.value.startsWith('env:') ? envs.find((e) => `env:${e.id}` === select.value) : undefined);
  const picked = () => computers.find((c) => c.id === select.value);
  const paint = (restoreFolder = true) => {
    const [c, e] = [picked(), pickedEnv()];
    const isCloud = !!c || !!e;
    void (cloudRow.classList.toggle('hidden', !isCloud), modeRow.classList.toggle('hidden', !isCloud));
    const ssh = isCloud && mode.value === 'ssh';
    if (e) {
      const clone = e.repositories.find((r) => !!repo && repoName(r.url) === repoName(repo)) ?? (e.repositories.length === 1 ? e.repositories[0] : undefined);
      if (restoreFolder) folder.value = savedCwds()[`env:${e.id}`] ?? '';
      folder.placeholder = clone
        ? `Empty for its clone of ${clone.url
            .replace(/\.git$/, '')
            .split('/')
            .pop()}, or ~/…`
        : 'Empty for its home folder (/home/factory-user), or ~/…';
      note.textContent = ssh
        ? `A computer of its own starts from ${e.name}, and is deleted when it goes home. Droid CLI opens in Raw TTY with office hooks and MCP. Its folder is used as-is: no worktree, Thread or pictures.`
        : `A computer of its own starts from ${e.name} with everything installed (about 10 seconds), and is deleted when it goes home. Its Droid session runs in auto mode through Factory: no worktree or terminal here.`;
    } else if (c) {
      const home = computerHome(c);
      if (restoreFolder) folder.value = savedCwds()[c.id] ?? '';
      folder.placeholder = home ? `Empty for its home folder (${home}), or ~/repo` : `Empty for its home folder, or a full path on ${c.name}`;
      note.textContent = ssh
        ? `Droid CLI opens on ${c.name} in Raw TTY, with live office hooks and MCP over a private SSH reverse tunnel. Its folder is used as-is: no worktree, Thread or pictures.`
        : `Its Droid session runs on ${c.name}, in auto mode, through Factory: no worktree or terminal here. Clone the repository there first if it isn't.`;
    }
    for (const fn of listeners) fn(isCloud, ssh);
  };
  void (select.addEventListener('change', () => paint(true)), mode.addEventListener('change', () => paint(false)), paint(true));
  return {
    rows: [runsRow, modeRow, cloudRow],
    localOnly(local) {
      select.disabled = local;
      select.title = local ? 'Saved sessions resume on this machine' : '';
      if (local && select.value) {
        select.value = '';
        paint(false);
      }
    },
    choice: () => {
      const e = pickedEnv();
      const c = picked();
      const m = mode.value === 'ssh' ? 'ssh' : 'session';
      return e ? { computerId: '', computerName: e.name, environmentId: e.id, cwd: folder.value.trim(), mode: m } : c && { computerId: c.id, computerName: c.name, cwd: folder.value.trim(), mode: m };
    },
    onChange: (fn) => {
      listeners.push(fn);
      const isCloud = !!picked() || !!pickedEnv();
      fn(isCloud, isCloud && mode.value === 'ssh');
    },
  };
}
export function cloudSpawn(deskId: string, text: string, o: { model?: string; effort?: AgentEffort; images: string[]; cloud: CloudChoice }): Extract<ClientMsg, { t: 'worker.spawn' }> {
  saveCwd(o.cloud.environmentId ? `env:${o.cloud.environmentId}` : o.cloud.computerId, o.cloud.cwd);
  const remote = cloudHire(o.cloud);
  return o.cloud.mode === 'ssh'
    ? { t: 'worker.spawn', deskId, prompt: text || undefined, model: o.model, effort: o.effort, ssh: remote }
    : { t: 'worker.spawn', deskId, prompt: text || undefined, model: o.model, effort: o.effort, images: o.images.length ? o.images : undefined, cloud: remote };
}
export async function hireCloud(net: Net, deskId: string, text: string, o: { model?: string; effort?: AgentEffort; images: string[]; cloud: CloudChoice }): Promise<string | undefined> {
  const result = await net.request(cloudSpawn(deskId, text, o), CLOUD_HIRE_CONFIRM_MS);
  return result.ok ? undefined : (result.error ?? 'The office refused the hire.');
}
export const cloudLine = (w: WorkerInfo): string => (w.cloud ? [cloudBadge(w.cloud), modelBadge(w.activeModel ?? w.model, w.activeEffort ?? w.effort), w.cloud.cwd ?? '~'].filter(Boolean).join(' · ') : '');
export function sendCloudHome(net: Net, w: WorkerInfo) {
  const del = toggle({ label: 'Also delete its Factory session', description: 'Its transcript and settings go with it', id: 'cloud-delete' });
  const yes = h('button.btn.danger', { type: 'button' }, 'Send home');
  const no = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const where = w.cloud ? w.cloud.computerName : 'Factory';
  const busy = w.status === 'working' || w.status === 'starting';
  const msg = w.cloud?.instance
    ? `${w.name} leaves the desk, and the computer the office started for it from ${w.cloud.environmentName ?? 'its Environment'} (${where}) is deleted. Its session stays archived in Factory unless you delete it.`
    : `${w.name} leaves the desk${busy ? `, and its session on ${where} is stopped` : ''}. The session stays in Factory unless you delete it.`;
  const modal = openModal(
    h('div.modal.sm.confirm', { role: 'alertdialog', 'aria-label': `Send ${w.name} home?` }, h('header', {}, h('h2', {}, `Send ${w.name} home?`)), h('div.body.stack', {}, h('p.confirm-text', {}, msg), del), h('footer', {}, no, yes)),
  );
  void (no.addEventListener('click', () => modal.close()), yes.addEventListener('click', () => void (modal.close(), net.send({ t: 'worker.kill', workerId: w.id, deleteSession: del.input.checked || undefined }))));
  setTimeout(() => yes.focus(), 30);
}
let current: { workerId: string; modal: Modal } | null = null;
const drafts = new Map<string, string>();
export function openCloudWindow(net: Net, workerId: string) {
  if (current?.workerId === workerId) return;
  current?.modal.close();
  const info = store.workers.get(workerId);
  if (!info?.cloud) return;
  const [title, pill, meta, error] = [h('h2'), h('span.pill'), h('div.cloud-meta'), h('p.cloud-error.note.bad.hidden', { role: 'alert' })];
  const link = info.sessionId ? h('a.btn.sm', { href: cloudSessionUrl(info.sessionId), target: '_blank', rel: 'noopener noreferrer', title: 'Its session in the Factory web app' }, 'Open in Factory ↗') : null;
  const closeBtn = h('button.btn.close', { title: 'Close (Esc)', 'aria-label': 'Close' }, '✕');
  const thread = mountWorkerThread(net, {
    worker: info,
    question: h('div', { hidden: true }),
    queueKey: `droid-office.cloud-queue:${store.floor ?? ''}:${workerId}`,
    draft: drafts.get(workerId) ?? '',
    onDraft: (text) => (text ? drafts.set(workerId, text) : drafts.delete(workerId)),
    send: async (msg) => {
      const r = await net.request(msg);
      return r.ok ? undefined : (r.error ?? 'The office refused that.');
    },
    cloudErrorShown: true,
  });
  const el = h(
    'div.modal.term.cloud-win',
    { role: 'dialog', 'aria-label': `${info.name} on ${info.cloud.computerName}` },
    h('header', {}, colorDot(info.color), title, pill, link ? h('div.actions', {}, link) : null, closeBtn),
    meta,
    error,
    thread.element,
  );
  const refresh = () => {
    const w = store.workers.get(workerId);
    if (!w?.cloud) return modal.close();
    void ((title.textContent = title.title = [`☁ ${w.name}`, w.title].filter(Boolean).join(' · ')), (pill.className = `pill ${w.status}`), (pill.textContent = STATUS_LABEL[w.status] ?? w.status));
    meta.textContent = meta.title = [cloudLine(w), `autonomy ${w.cloud.autonomy}`, creditsNote(store.factory.sessions, w.sessionId)].filter(Boolean).join(' · ');
    void ((error.textContent = w.cloud.error ? `☁ ${w.name} can't work: ${w.cloud.error}. Check again, or send it home and hire another.` : ''), error.classList.toggle('hidden', !w.cloud.error), thread.update(w, net.up));
  };
  const [unsub, unsubCredits, unstatus, unwatch] = [store.on('workers', refresh), store.on('factory', refresh), net.onStatus(refresh), watchFactory('cloud')];
  const modal = openModal(el, {
    backdropCloses: true,
    doing: `☁ in ${info.name}'s window`,
    onClose: () => {
      void (unsub(), unsubCredits(), unstatus(), unwatch(), thread.dispose());
      if (current?.modal === modal) current = null;
    },
  });
  void (closeBtn.addEventListener('click', () => modal.close()), thread.dropZone(modal.backdrop, el), (current = { workerId, modal }), refresh(), thread.activate(true));
  setTimeout(() => thread.element.querySelector<HTMLTextAreaElement>('textarea:not(:disabled)')?.focus(), 30);
}
