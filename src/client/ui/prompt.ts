import { DESK_BY_ID } from '../../shared/layout';
import { PROMPT_MAX } from '../../shared/prompts';
import type { AgentEffort, FloorInfo, LostBranch, ServerMsg, WorktreeCleanup, WorktreeState } from '../../shared/protocol';
import { slashRefusal } from '../../shared/slash-commands';
import { store, words } from '../state';
import { attachComposerAssist, type ComposerAssist } from './composer-assist';
import { claimEscape, h, openModal, type Child } from './dom';
import { promptImages, type PromptImages } from './images';
import { choices as optionCards, groupRow, toggle, windowHeader } from './kit';
import { agentPicker, type AgentFields } from './models';
import { promptExtras } from './prompt-box';
import type { CloudChoice, RunsOn } from './factory-cloud';
import { hireHistory, sessionLibrary, type LibraryOptions } from './hire-history';
import { hireRepos, workbench } from './hire-workbench';
import { icon } from './svg/dom';
export type PromptOptions = {
  title: string;
  icon?: Child;
  subtitle?: string;
  warning?: string;
  placeholder?: string;
  initial?: string;
  reviewInitial?: boolean;
  submitLabel?: string;
  allowEmpty?: boolean;
  worktreeOption?: boolean;
  worktreeChecked?: boolean;
  modelOption?: boolean;
  imagesOption?: boolean;
  library?: LibraryOptions;
  workerId?: string;
  floor?: string;
  composer?: boolean;
  recall?: boolean;
  deskId?: string;
  hireFloor?: FloorInfo;
  savedSessions?: boolean;
  repoOptions?: { id: string; name: string }[];
  queueOption?: boolean;
  actions?: (HTMLElement | null)[];
  onDraft?(text: string): void;
  onSubmit(
    text: string,
    opts: { worktree: boolean; model?: string; effort?: AgentEffort; repos: string[]; images: string[]; queue?: boolean; resumeSessionId?: string; forkSessionId?: string },
  ): undefined | boolean | Promise<string | undefined>;
  runsOn?: RunsOn | null;
  onCloud?(text: string, opts: { model?: string; effort?: AgentEffort; images: string[]; cloud: CloudChoice }): Promise<string | undefined>;
};
const WT_KEY = 'droid-office.worktree';
export function worktreePref(): boolean {
  try {
    return localStorage.getItem(WT_KEY) === '1';
  } catch {
    return false;
  }
}
function setWorktreePref(worktree: boolean) {
  try {
    localStorage.setItem(WT_KEY, worktree ? '1' : '0');
  } catch {
    // storage blocked
  }
}
export function repoPicker(options: { id: string; name: string }[] | undefined, wtBox: HTMLInputElement): { element: HTMLElement | null; value(): string[] } {
  const picks = (options ?? []).map((r) => {
    const box = h('input', { type: 'checkbox', value: r.id, onchange: () => box.checked && (wtBox.checked = true) }) as HTMLInputElement;
    return { id: r.id, box, el: h('label.chip.repo-pick', { title: `A worktree of ${r.name} too, on the same branch, with a pull request of its own` }, box, h('span', {}, r.name)) };
  });
  if (!picks.length) return { element: null, value: () => [] };
  wtBox.addEventListener('change', () => {
    if (!wtBox.checked) for (const p of picks) p.box.checked = false;
  });
  const element = groupRow('Also work in', 'A worktree of each on the same branch, with a pull request of its own', h('div.chips', {}, ...picks.map((p) => p.el)));
  void (element.classList.add('repo-picks'), element.setAttribute('role', 'group'), element.setAttribute('aria-label', 'Other projects to work in'));
  return { element, value: () => picks.filter((p) => p.box.checked).map((p) => p.id) };
}
export function worktreeRow(id: string, checked: boolean): { row: HTMLElement; box: HTMLInputElement } {
  const sw = toggle({ label: 'Work in its own git worktree & branch', id, checked, bare: true });
  const row = groupRow('Own git worktree & branch', 'Its own branch, so parallel workers never collide', sw);
  return row.classList.add('wt-row'), (row.title = 'Isolate this worker on its own branch so parallel workers never collide'), { row, box: sw.input };
}
export const sendHint = (pictures: boolean): HTMLElement =>
  h('span.grow.send-hint', {}, h('span.key', {}, 'Enter'), 'send', h('span.key', {}, '⇧ Enter'), 'new line', pictures ? h('span.send-hint-more', {}, '· paste or drop pictures') : null);
export const pictureHint = (): HTMLElement => h('p.field-hint', {}, 'Paste or drop pictures to attach them.');
export function openSetupPrompt(
  options: Pick<PromptOptions, 'title' | 'warning' | 'deskId'>,
  submit: (floor: string, text: string, choices: { model?: string; effort?: AgentEffort; images: string[]; setupRevision: string }) => Promise<string | undefined>,
) {
  const state = store.worktreeSetup;
  if (!state?.task || !state.git || state.floor !== store.floor) return;
  const floor = state.floor;
  openPrompt({
    ...options,
    subtitle: `Own worktree · ${store.project?.remote ? `Opens a ${words().pull}` : 'Local change'} · ${store.project?.name}`,
    initial: state.task,
    reviewInitial: true,
    submitLabel: 'Hire & start',
    modelOption: true,
    imagesOption: true,
    floor,
    onSubmit: async (text, { model, effort, images }) => {
      if (store.floor !== floor || store.worktreeSetup?.revision !== state.revision) return 'The floor or setup changed. Reopen worktree setup to review the current plan.';
      return submit(floor, text, { model, effort, images, setupRevision: state.revision });
    },
  });
}
export function openPrompt(opts: PromptOptions) {
  const ta = h('textarea.input', {
    'data-tel': opts.library ? 'worker.resume.prompt' : opts.modelOption ? 'worker.hire.prompt' : 'worker.prompt',
    rows: opts.modelOption ? 5 : 4,
    placeholder: opts.placeholder ?? 'What should the worker work on?',
    'aria-label': 'Prompt',
  }) as HTMLTextAreaElement;
  ta.value = opts.initial ?? '';
  const failed = h('p.note.bad.hidden', { role: 'alert' });
  let isCloud = Boolean(opts.runsOn?.choice());
  const useComposer = opts.composer ?? Boolean(opts.modelOption || opts.imagesOption);
  const assist: ComposerAssist | null = useComposer
    ? attachComposerAssist({
        input: ta,
        scope: () => ({ floor: opts.floor, workerId: opts.workerId, slash: !isCloud, mentions: !isCloud && Boolean(opts.workerId || opts.floor), pastes: true }),
        factoryConnected: () => store.factory.connection.connected && !store.factory.connection.rejected,
        preloadSlash: true,
        onChange: (draft) => void (failed.classList.add('hidden'), opts.onDraft?.(draft)),
      })
    : null;
  if (assist) ta.addEventListener('keydown', (e) => void assist.handleKeydown(e));
  const images: PromptImages | null = opts.imagesOption ? promptImages(ta, opts.workerId) : null;
  const syncInput = () => void (failed.classList.add('hidden'), assist?.onInput(), opts.onDraft?.(assist ? assist.expand() : ta.value));
  ta.addEventListener('input', syncInput);
  const file = images ? h('input.hidden', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', multiple: true, 'aria-label': 'Choose pictures' }) : null;
  file?.addEventListener('change', () => void (images?.add([...(file.files ?? [])]), (file.value = '')));
  const add = images ? h('button.btn.sm', { type: 'button', 'data-tel': 'worker.attach', onclick: () => file?.click() }, 'Attach pictures') : null;
  if (opts.hireFloor) add?.prepend(icon('paperclip', 14));
  if (opts.library && add) {
    add.replaceChildren(icon('paperclip', 15));
    add.classList.add('ghost', 'icon');
    add.setAttribute('aria-label', 'Attach pictures');
    add.title = 'Attach pictures';
  }
  const attachRow = images ? h('div.prompt-attach', {}, opts.hireFloor ? h('span.field-hint', {}, 'or paste or drop') : pictureHint(), add) : null;
  const queue = opts.queueOption ? h('button.btn', { type: 'button', 'data-tel': 'worker.queue', title: 'Send once the current turn is over', onclick: () => send(true) }, 'Queue') : null;
  const extras = opts.recall === false ? null : promptExtras(ta, { onRecall: syncInput });
  const wt = worktreeRow(opts.library ? 'resume-worktree' : 'wt-toggle', opts.worktreeChecked ?? worktreePref());
  const wtBox = wt.box;
  const wtRow = opts.worktreeOption ? wt.row : null;
  const project = opts.hireFloor ?? opts.library?.floor;
  const repos = project ? hireRepos(project, opts.worktreeOption ? opts.repoOptions : undefined, wtBox) : repoPicker(opts.worktreeOption ? opts.repoOptions : undefined, wtBox);
  const models: AgentFields | null = opts.modelOption ? agentPicker('hire-models', opts.deskId ? `desk:${opts.deskId}` : 'hire') : null;
  const submit = h(
    opts.modelOption || opts.library ? 'button.btn.accent' : 'button.btn.primary',
    { type: 'submit', 'data-tel': opts.library ? 'worker.resume' : opts.modelOption ? 'worker.hire' : 'worker.send' },
    opts.submitLabel ?? 'Send',
  );
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const floor = opts.hireFloor;
  const history =
    floor && opts.savedSessions !== false
      ? hireHistory(floor, (initial) => {
          if (waiting) return;
          modal.backdrop.classList.add('hidden', 'hire-switch');
          openPrompt({
            title: DESK_BY_ID.has(opts.deskId ?? '') ? `✨ Hire at ${DESK_BY_ID.get(opts.deskId ?? '')?.label}` : opts.title,
            floor: floor.id,
            allowEmpty: true,
            imagesOption: true,
            worktreeOption: opts.worktreeOption,
            worktreeChecked: wtBox.checked,
            repoOptions: opts.repoOptions,
            library: {
              floor,
              initial,
              back() {
                modal.backdrop.classList.remove('hidden');
                ta.focus();
              },
            },
            onSubmit: async (text, choices) => {
              const result = await opts.onSubmit(text, choices);
              if (result === false) return 'Disconnected. Nothing was sent.';
              if (typeof result === 'string') return result;
              modal.close();
            },
          });
        })
      : null;
  opts.runsOn?.onChange((cloud, ssh) => {
    isCloud = cloud;
    const noPictures = cloud && ssh;
    void (wtRow?.classList.toggle('hidden', cloud), repos.element?.classList.toggle('hidden', cloud), attachRow?.classList.toggle('hidden', noPictures), images?.element.classList.toggle('hidden', noPictures));
    images?.setEnabled(!noPictures);
    if (noPictures && images && (images.ids().length || images.busy())) images.discard();
    assist?.syncScope();
  });
  const workspace = floor ? [repos.element, wtRow] : [wtRow, repos.element];
  const rows = [models ? h('div.group-row.block', {}, models.element) : null, ...(opts.runsOn?.rows ?? []), ...workspace].filter((r): r is HTMLElement => !!r);
  const promptInput = h('div.prompt-input', {}, assist?.pasteChips ?? null, extras?.element ?? ta, attachRow, file, images?.element ?? null);
  const composer = assist ? h('div.prompt-composer', {}, promptInput, assist.mentionMenu, assist.slashMenu) : promptInput;
  const warning = opts.warning ? h('p.note.bad', { role: 'alert' }, opts.warning) : null;
  const options = rows.length ? h('div.group.prompt-opts', { role: 'group', 'aria-label': 'Options' }, ...rows) : null;
  const bench = floor && workbench(opts, history, composer, options, warning, failed);
  const library =
    opts.library &&
    sessionLibrary(opts.library, {
      composer,
      ta,
      submit,
      cancel,
      failed,
      workspace: wtRow ? options : null,
      fork: () => send(false, true),
    });
  const form = h(
    bench ? 'form.modal.prompt-box.hire-workbench' : library ? 'form.modal.prompt-box.hire-library' : 'form.modal.prompt-box',
    { role: 'dialog', 'data-tel': library ? 'resume' : opts.modelOption ? 'hire' : 'prompt', 'aria-label': library ? 'Resume a worker' : opts.title },
    bench?.header ?? windowHeader(opts.icon ? h('span.modal-title-icon', {}, opts.icon, opts.title) : opts.title, library ? 'Browse every conversation, read where it stopped, then continue it.' : opts.subtitle, ...(opts.actions ?? [])),
    library?.body ?? bench?.body ?? h('div.body.stack', {}, warning, composer, options, failed),
    library?.footer ?? h('footer', {}, sendHint(false), cancel, queue, submit),
  ) as HTMLFormElement;
  form.noValidate = true;
  let waiting = false;
  let submitted = false;
  const failedText = (error: unknown) => (error instanceof Error ? error.message : 'Failed. Nothing was sent.');
  const releaseEsc = assist ? claimEscape(form, () => assist.dismissMenu()) : undefined;
  const offFactory = assist ? store.on('factory', () => assist.paintSlash()) : undefined;
  const modal = openModal(form, {
    size: library ? 'full' : bench ? 'xl' : undefined,
    onClose: () => {
      history?.dispose();
      library?.dispose();
      if (submitted) images?.take();
      else images?.discard();
      void (releaseEsc?.(), offFactory?.(), assist?.dispose(), extras?.dispose());
    },
  });
  if (library) modal.backdrop.classList.add('hire-switch');
  void (images?.dropZone(modal.backdrop, modal.el), cancel.addEventListener('click', () => modal.close()));
  const send = (queueSend = false, fork = false) => {
    if (waiting || !form.isConnected) return;
    const saved = library?.selected();
    if (library && !saved) return;
    const text = (assist ? assist.expand() : ta.value).trim();
    if (!text && !images?.ids().length && !images?.busy() && !opts.allowEmpty) {
      ta.focus();
      return;
    }
    if (assist && text.length > PROMPT_MAX) {
      failed.textContent = `This message is ${text.length.toLocaleString('en-US')} characters, over the ${PROMPT_MAX.toLocaleString('en-US')}-character limit. Remove some pasted text.`;
      failed.classList.remove('hidden');
      return;
    }
    if (assist && !isCloud) {
      const slashError = slashRefusal(text, opts.workerId ? 'this worker' : 'the new worker', false, assist.slashList());
      if (slashError) {
        void ((failed.textContent = slashError), failed.classList.remove('hidden'));
        return;
      }
    }
    if (images?.busy()) {
      waiting = true;
      void images.settled().then(() => {
        waiting = false;
        if (saved === library?.selected()) send(queueSend, fork);
      });
      return;
    }
    const cloud = opts.onCloud && opts.runsOn?.choice();
    if (cloud && opts.onCloud) {
      if (cloud.mode === 'ssh' && images?.ids().length) {
        void ((failed.textContent = 'Pictures are not available to SSH workers yet. Remove them or choose Factory session.'), failed.classList.remove('hidden'));
        return;
      }
      void ((waiting = true), (submitted = true));
      const label = submit.textContent;
      void (submit.toggleAttribute('disabled', true), (submit.textContent = cloud.environmentId ? `☁ Starting a computer from ${cloud.computerName}…` : `☁ Starting on ${cloud.computerName}…`), failed.classList.add('hidden'));
      let cloudResult: ReturnType<NonNullable<typeof opts.onCloud>>;
      try {
        cloudResult = opts.onCloud(text, { model: models?.model(), effort: models?.effort(), images: images?.ids() ?? [], cloud });
      } catch (error) {
        void ((submitted = false), (waiting = false), submit.toggleAttribute('disabled', false), (submit.textContent = label), (failed.textContent = failedText(error)), failed.classList.remove('hidden'));
        return;
      }
      void Promise.resolve(cloudResult).then(
        (why) => {
          void ((waiting = false), submit.toggleAttribute('disabled', false), (submit.textContent = label));
          if (why) {
            void ((failed.textContent = `☁ ${why}`), failed.classList.remove('hidden'));
            return;
          }
          if (text) extras?.sent(text);
          void (images?.take(), modal.close());
        },
        (error: unknown) => void ((waiting = false), submit.toggleAttribute('disabled', false), (submit.textContent = label), (failed.textContent = failedText(error)), failed.classList.remove('hidden')),
      );
      return;
    }
    const refused = models?.cannotRun();
    if (refused) {
      void ((failed.textContent = `${refused}. Pick another model.`), failed.classList.remove('hidden'));
      return;
    }
    if (opts.worktreeOption) setWorktreePref(wtBox.checked);
    const worktree = !!opts.worktreeOption && wtBox.checked;
    void ((waiting = true), (submitted = true), (submit.disabled = true), failed.classList.add('hidden'));
    if (library) form.inert = true;
    const refusedSubmit = (reason: string) => {
      submitted = false;
      waiting = false;
      submit.disabled = false;
      form.inert = false;
      failed.textContent = reason;
      failed.classList.remove('hidden');
      if (library && form.isConnected) {
        // A refused hire releases staged files on the server.
        images?.restage();
        failed.scrollIntoView({ block: 'nearest' });
        library.search.focus({ preventScroll: true });
      }
    };
    let result: ReturnType<typeof opts.onSubmit>;
    try {
      result = opts.onSubmit(text, { worktree, ...(saved ? (fork ? { forkSessionId: saved.id } : { resumeSessionId: saved.id }) : models?.choice()), repos: worktree ? repos.value() : [], images: images?.ids() ?? [], queue: queueSend });
    } catch (error) {
      refusedSubmit(failedText(error));
      return;
    }
    void Promise.resolve(result).then(
      (error) => {
        if (typeof error === 'string' || error === false) {
          refusedSubmit(error === false ? 'Disconnected. Nothing was sent.' : error);
          return;
        }
        images?.take();
        if (text) extras?.sent(text);
        modal.close();
      },
      (error: unknown) => refusedSubmit(failedText(error)),
    );
  };
  form.addEventListener('submit', (e) => void (e.preventDefault(), send()));
  ta.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) void (e.preventDefault(), send());
  });
  if (library) library.search.focus();
  else
    setTimeout(() => {
      const caret = opts.reviewInitial ? 0 : ta.value.length;
      ta.setSelectionRange(caret, caret);
      ta.focus();
      if (opts.reviewInitial) ta.scrollTop = 0;
    }, 30);
}
export function confirmDialog(title: string, body: string, confirmLabel: string, onConfirm: () => void, focus: 'confirm' | 'cancel' = 'confirm') {
  const yes = h('button.btn.danger', { type: 'button' }, confirmLabel);
  const no = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const el = h('div.modal.sm.confirm', { role: 'alertdialog', 'aria-label': title }, h('header', {}, h('h2', {}, title)), h('div.body', {}, h('p.confirm-text', {}, body)), h('footer', {}, no, yes));
  const modal = openModal(el);
  void (no.addEventListener('click', () => modal.close()), yes.addEventListener('click', () => void (modal.close(), onConfirm())), setTimeout(() => (focus === 'cancel' ? no : yes).focus(), 30));
}
export type SendHomeOptions = { workerId: string; name: string; where: string; worktree: { path: string; branch: string }; repos?: string[]; ask(inspectionId: string): void; onConfirm(cleanup: WorktreeCleanup): void };
const worktreeChecks = new Map<string, (state: WorktreeState) => void>();
let nextInspection = 0;
export function routeWorktreeMessage(msg: ServerMsg) {
  if (msg.t !== 'worker.worktree' || !msg.inspectionId) return;
  const key = `${msg.workerId}:${msg.inspectionId}`;
  void (worktreeChecks.get(key)?.(msg.state), worktreeChecks.delete(key));
}
const inspectWorktree = (workerId: string, ask: SendHomeOptions['ask']): Promise<WorktreeState> =>
  new Promise((resolve) => {
    const inspectionId = String(++nextInspection);
    const key = `${workerId}:${inspectionId}`;
    void (worktreeChecks.set(key, resolve), ask(inspectionId));
    setTimeout(() => {
      if (worktreeChecks.delete(key)) resolve({ exists: true, dirty: 0, ahead: 0, unpushed: 0, error: 'the office did not answer' });
    }, 8000);
  });
const CLEANUP_LABEL: Record<WorktreeCleanup, string> = { all: 'Send home & delete both', worktree: 'Send home & delete worktree', keep: 'Send home' };
export function sendHomeDialog(opts: SendHomeOptions) {
  const { branch, path } = opts.worktree;
  const across = opts.repos && opts.repos.length > 1 ? opts.repos : undefined;
  const options: { value: WorktreeCleanup; icon: string; title: string; description: string }[] = across
    ? [
        { value: 'all', icon: '🗑️', title: 'Delete the worktrees and their branch', description: `Removes its worktrees of ${across.join(', ')}, and ${branch} in each.` },
        { value: 'worktree', icon: '🌿', title: 'Delete the worktrees, keep the branch', description: `${branch} stays in each for a pull request or a later checkout.` },
        { value: 'keep', icon: '📦', title: 'Keep them all', description: 'Leaves everything as it is; droid-office prune in each project tidies up later.' },
      ]
    : [
        { value: 'all', icon: '🗑️', title: 'Delete the worktree and its branch', description: `Removes ${path} and ${branch}.` },
        { value: 'worktree', icon: '🌿', title: 'Delete the worktree, keep the branch', description: `${branch} stays for a pull request or a later checkout.` },
        { value: 'keep', icon: '📦', title: 'Keep both', description: 'Leaves everything as it is; droid-office prune tidies up later.' },
      ];
  let touched = false;
  let inspected = false;
  const yes = h('button.btn.danger', { type: 'submit' }, CLEANUP_LABEL.keep);
  const list = optionCards('cleanup', options, 'keep', (v) => void ((touched = true), (yes.textContent = CLEANUP_LABEL[v as WorktreeCleanup]), (yes.disabled = v !== 'keep' && !inspected)), { rows: true });
  const chosen = (): WorktreeCleanup => (list.value() as WorktreeCleanup) || 'keep';
  const pick = (c: WorktreeCleanup) => void (list.select(c), (yes.textContent = CLEANUP_LABEL[c]));
  const status = h('p.note.info', {}, `Checking what ${branch} holds…`);
  const no = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const form = h(
    'form.modal.send-home',
    { role: 'dialog', 'aria-label': `Send ${opts.name} home?` },
    h('header', {}, h('h2', {}, `Send ${opts.name} home?`)),
    h(
      'div.body.stack',
      {},
      h(
        'p.send-home-text',
        {},
        `This stops the session at ${opts.where} for everyone and frees the desk. ${opts.name} worked ${across ? `in worktrees of ${across.join(', ')}, each` : 'in its own worktree'} on `,
        h('code.wt-branch', { title: branch }, branch),
        across ? '. What becomes of them?' : '. What becomes of it?',
      ),
      list,
      status,
    ),
    h('footer', {}, no, yes),
  ) as HTMLFormElement;
  pick('keep');
  const modal = openModal(form);
  no.addEventListener('click', () => modal.close());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cleanup = chosen();
    if (cleanup !== 'keep' && !inspected) return;
    void (modal.close(), opts.onConfirm(cleanup));
  });
  void inspectWorktree(opts.workerId, opts.ask).then((s) => {
    if (!form.isConnected) return;
    void ((inspected = !s.error && !s.repos?.some((r) => r.state.error)), (yes.disabled = chosen() !== 'keep' && !inspected));
    const each = s.repos?.length ? s.repos.map((r) => describeState(r.state, branch, `${r.name}: `)) : [describeState(s, branch)];
    const lines = each.flatMap((d) => d.lines);
    const risky = each.some((d) => d.risky);
    if (s.repos?.length && s.error && !lines.length) lines.push(`Couldn't check the worktrees: ${s.error}.`);
    status.replaceChildren(...lines.flatMap((l, i) => (i ? [h('br'), l] : [l])));
    const warn = risky || (!!s.error && !s.repos?.length);
    void (status.classList.toggle('warn', warn), status.classList.toggle('good', !warn), status.classList.remove('info'));
    if (!touched) pick(risky ? 'keep' : 'all');
  });
  setTimeout(() => yes.focus(), 30);
}
export type LostWorktreeOptions = { name: string; worktree: { path: string; branch: string }; lost: { branch: LostBranch }; workspace?: string; others: string[]; openTerminal?: () => void; rebuild(all: boolean): void; sendHome(): void };
export function lostWorktreeDialog(opts: LostWorktreeOptions) {
  const { name, others } = opts;
  const { branch } = opts.worktree;
  const folder = opts.workspace ?? opts.worktree.path;
  const title = `🌿 ${name}'s worktree was deleted`;
  const what = {
    here: `Its branch ${branch} is still here. Rebuilding checks it out again in the same place, and ${name} carries on its conversation; only uncommitted changes went with the folder.`,
    origin: `Its branch ${branch} was deleted too, but it had been pushed: rebuilding checks origin's copy out again in the same place, and ${name} carries on its conversation.`,
    gone: `Its branch ${branch} was deleted too and was never pushed, so the work on it is gone. Rebuilding makes the branch again from where it started, and ${name} carries on its conversation.`,
  }[opts.lost.branch];
  const one = h('button.btn.primary', { type: 'button' }, 'Rebuild worktree');
  const all = others.length ? h('button.btn', { type: 'button' }, `Rebuild all ${others.length + 1}`) : null;
  const home = h('button.btn.danger', { type: 'button' }, 'Send home…');
  const look = opts.openTerminal ? h('button.btn', { type: 'button' }, 'Open terminal') : null;
  const el = h(
    'div.modal.lost-worktree',
    { role: 'alertdialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title)),
    h(
      'div.body.stack',
      {},
      h('p.lost-text', {}, h('code.wt-path', { title: folder }, folder), ` was deleted outside droid-office, so ${name} ${opts.openTerminal ? 'is running in a folder that no longer exists' : "can't start there"}.`),
      h(opts.lost.branch === 'gone' ? 'p.note.warn' : 'p.note.info', {}, what),
      others.length ? h('p.note.warn', {}, `${plural(others.length, 'other worker')} on this floor lost ${others.length === 1 ? 'its worktree' : 'their worktrees'} too: ${others.join(', ')}.`) : null,
    ),
    h('footer', {}, home, h('span.grow'), look, all, one),
  );
  const modal = openModal(el);
  const then = (fn: () => void) => () => void (modal.close(), fn());
  void (one.addEventListener(
    'click',
    then(() => opts.rebuild(false)),
  ),
  all?.addEventListener(
    'click',
    then(() => opts.rebuild(true)),
  ),
  home.addEventListener('click', then(opts.sendHome)));
  if (look) look.addEventListener('click', then(opts.openTerminal!));
  setTimeout(() => one.focus(), 30);
}
function describeState(s: WorktreeState, branch: string, prefix = ''): { lines: string[]; risky: boolean } {
  if (s.error) return { lines: [`${prefix}Couldn't check the worktree: ${s.error}.`], risky: true };
  const lines: string[] = [];
  let risky = false;
  if (!s.exists) lines.push(`${prefix}The worktree folder is already gone.`);
  if (s.dirty) void (lines.push(`⚠️ ${prefix}${plural(s.dirty, 'uncommitted change')} in the worktree — deleting it loses them.`), (risky = true));
  if (s.unpushed) void (lines.push(`⚠️ ${prefix}${plural(s.unpushed, 'commit')} on ${branch} that no remote has — deleting the branch loses them.`), (risky = true));
  else if (s.ahead) lines.push(`${prefix}${plural(s.ahead, 'commit')} on ${branch}, all pushed or merged.`);
  if (!lines.length) lines.push(`${prefix}Nothing on the branch yet and a clean worktree: safe to delete.`);
  return { lines, risky };
}
function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
