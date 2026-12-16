import { PROMPT_MAX } from '../../shared/prompts';
import { repoChoices } from '../../shared/floors';
import { DESK_BY_ID } from '../../shared/layout';
import { isAsleep } from '../../shared/status';
import type { AgentEffort, WorkerStatus } from '../../shared/protocol';
import { slashRefusal } from '../../shared/slash-commands';
import { store } from '../state';
import { attachComposerAssist } from './composer-assist';
import { claimEscape, h, openModal, STATUS_LABEL, toast } from './dom';
import { promptImages } from './images';
import { colorDot } from './kit';
import { agentPicker, type AgentFields } from './models';
import { pictureHint, repoPicker, sendHint, worktreeRow } from './prompt';
import { promptExtras } from './prompt-box';
export type AskWorker = { id: string; name: string; color: string; status: WorkerStatus; cloud?: boolean; ssh?: boolean };
export type AskOptions = {
  title: string;
  context?: string;
  initial?: string;
  placeholder?: string;
  newDesk?: string;
  workers: AskWorker[];
  worktreeOption: boolean;
  modelOption?: boolean;
  repoOptions?: { id: string; name: string }[];
  floor?: string;
  onSubmit(prompt: string, to: string | null, worktree: boolean, model?: string, effort?: AgentEffort, repos?: string[], images?: string[]): void;
};
const WT_KEY = 'droid-office.worktree';
export function askFromBoard(title: string, text: Pick<AskOptions, 'initial' | 'context'>, desk: string | null, onSubmit: AskOptions['onSubmit']) {
  const awake = [...store.workers.values()].filter((w) => (w.kind === 'agent' || (w.kind === 'cloud' && !w.cloud?.error)) && !isAsleep(w.status));
  if (!desk && !awake.length) {
    toast('Every desk and bean bag is taken — send a worker home first', 'warn');
    return;
  }
  openAsk({
    title,
    ...text,
    newDesk: desk ? DESK_BY_ID.get(desk)!.label : undefined,
    workers: awake.map((w) => ({ id: w.id, name: w.name, color: w.color, status: w.status, cloud: !!w.cloud, ssh: !!w.ssh })),
    worktreeOption: !store.currentFloor()?.home && !!store.project?.branch,
    modelOption: true,
    repoOptions: repoChoices(store.floors, store.floor),
    floor: store.floor ?? undefined,
    onSubmit,
  });
}
export function openAsk(opts: AskOptions) {
  let to: string | null = opts.newDesk ? null : (opts.workers[0]?.id ?? null);
  const ta = h('textarea.input', { id: 'ask-prompt', 'data-tel': 'worker.prompt', rows: opts.initial ? 9 : 5, placeholder: opts.placeholder ?? 'What should the worker do?', 'aria-label': 'Prompt' }) as HTMLTextAreaElement;
  ta.value = opts.initial ?? '';
  const refusedNote = h('p.note.bad.hidden', { role: 'alert' });
  const targetWorker = () => (to ? opts.workers.find((w) => w.id === to) : undefined);
  const targetIsRemote = () => {
    const target = targetWorker();
    return Boolean(target?.cloud || target?.ssh);
  };
  const assist = attachComposerAssist({
    input: ta,
    scope: () => {
      const remote = targetIsRemote();
      return { floor: opts.floor, workerId: to ?? undefined, slash: !remote, inlineOnly: Boolean(opts.context?.trim()), mentions: !remote && Boolean(to || opts.floor), pastes: true };
    },
    factoryConnected: () => store.factory.connection.connected && !store.factory.connection.rejected,
    preloadSlash: true,
    onChange: () => refusedNote.classList.add('hidden'),
  });
  ta.addEventListener('keydown', (e) => void assist.handleKeydown(e));
  const syncInput = () => void (refusedNote.classList.add('hidden'), assist.onInput());
  ta.addEventListener('input', syncInput);
  const images = promptImages(ta);
  const picHint = pictureHint();
  const extras = promptExtras(ta, { onRecall: syncInput });
  let remembered = false;
  try {
    remembered = localStorage.getItem(WT_KEY) === '1';
  } catch {
    // storage blocked
  }
  const { row: wtRow, box: wtBox } = worktreeRow('ask-wt', remembered);
  const repos = repoPicker(opts.worktreeOption ? opts.repoOptions : undefined, wtBox);
  const models: AgentFields | null = opts.modelOption ? agentPicker('ask-models') : null;
  const modelRow = models ? h('div.group-row.block', {}, models.element) : null;
  const newOpts = h('div.group.prompt-opts', { role: 'group', 'aria-label': 'New worker options' }, modelRow, wtRow, repos.element);
  const submit = h('button.btn.primary', { type: 'submit' });
  const choices = h('div.seg.ask-to', { role: 'group', 'aria-label': 'Send to' });
  const pick = (id: string | null) => {
    to = id;
    for (const b of choices.children) b.classList.toggle('on', (b as HTMLElement).dataset.to === (id ?? ''));
    void (wtRow.classList.toggle('hidden', !!id || !opts.worktreeOption), repos.element?.classList.toggle('hidden', !!id), modelRow?.classList.toggle('hidden', !!id));
    newOpts.classList.toggle('hidden', !!id || (!models && !opts.worktreeOption));
    const ssh = Boolean(targetWorker()?.ssh);
    void (picHint.classList.toggle('hidden', ssh), images.element.classList.toggle('hidden', ssh), images.setEnabled(!ssh));
    if (ssh && (images.ids().length || images.busy())) images.discard();
    submit.dataset.tel = id ? 'worker.send' : 'worker.hire';
    void ((submit.textContent = id ? 'Send' : 'Hire & start'), submit.classList.toggle('accent', !id), submit.classList.toggle('primary', !!id), refusedNote.classList.add('hidden'), assist.syncScope());
  };
  if (opts.newDesk) choices.append(h('button.btn', { type: 'button', 'data-to': '', onclick: () => pick(null) }, `New worker · ${opts.newDesk}`));
  for (const w of opts.workers) {
    const dot = colorDot(w.color);
    choices.append(h('button.btn', { type: 'button', 'data-to': w.id, title: `Type it into ${w.name}'s prompt`, onclick: () => pick(w.id) }, dot, w.name, h('small', {}, STATUS_LABEL[w.status] ?? w.status)));
  }
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const form = h(
    'form.modal.ask',
    { role: 'dialog', 'aria-label': opts.title },
    h('header', {}, h('h2', {}, opts.title)),
    h(
      'div.body.stack',
      {},
      h('div.field', {}, h('label', {}, 'Send to'), choices),
      opts.context ? h('details.ask-context', {}, h('summary', {}, 'The worker is told first…'), h('pre', {}, opts.context)) : null,
      h('div.field', {}, h('label', { for: 'ask-prompt' }, 'Prompt'), h('div.prompt-composer', {}, h('div.prompt-input', {}, assist.pasteChips, extras.element, picHint, images.element), assist.mentionMenu, assist.slashMenu)),
      newOpts,
      refusedNote,
    ),
    h('footer', {}, sendHint(false), cancel, submit),
  ) as HTMLFormElement;
  void ((form.noValidate = true), pick(to));
  const releaseEsc = claimEscape(form, () => assist.dismissMenu());
  const offFactory = store.on('factory', () => assist.paintSlash());
  const modal = openModal(form, { onClose: () => void (images.discard(), releaseEsc(), offFactory(), assist.dispose(), extras.dispose()) });
  void (images.dropZone(modal.backdrop, modal.el), cancel.addEventListener('click', () => modal.close()));
  let waiting = false;
  const send = () => {
    if (waiting) return;
    const text = assist.expand().trim();
    if (!text && !images.ids().length && !images.busy()) {
      ta.focus();
      return;
    }
    if (text.length > PROMPT_MAX) {
      refusedNote.textContent = `This message is ${text.length.toLocaleString('en-US')} characters, over the ${PROMPT_MAX.toLocaleString('en-US')}-character limit. Remove some pasted text.`;
      refusedNote.classList.remove('hidden');
      return;
    }
    const target = targetWorker();
    const fullPrompt = opts.context ? `${opts.context}\n\n${text}` : text;
    if (!target?.cloud && !target?.ssh) {
      const slashError = slashRefusal(fullPrompt, target?.name ?? (to ? 'this worker' : 'the new worker'), false, assist.slashList());
      if (slashError) {
        void ((refusedNote.textContent = slashError), refusedNote.classList.remove('hidden'));
        return;
      }
    }
    if (images.busy()) {
      void ((waiting = true), void images.settled().then(() => void ((waiting = false), send())));
      return;
    }
    const refused = !to && models?.cannotRun();
    if (refused) {
      void ((refusedNote.textContent = `${refused}. Pick another model.`), refusedNote.classList.remove('hidden'));
      return;
    }
    const picked = target?.ssh ? [] : images.take();
    if (text) extras.sent(text);
    modal.close();
    if (!to && opts.worktreeOption) {
      try {
        localStorage.setItem(WT_KEY, wtBox.checked ? '1' : '0');
      } catch {
        // storage blocked
      }
    }
    opts.onSubmit(fullPrompt, to, !to && opts.worktreeOption && wtBox.checked, !to ? models?.model() : undefined, !to ? models?.effort() : undefined, !to && opts.worktreeOption && wtBox.checked ? repos.value() : undefined, picked);
  };
  form.addEventListener('submit', (e) => void (e.preventDefault(), send()));
  ta.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) void (e.preventDefault(), send());
  });
  setTimeout(() => void (ta.focus(), ta.setSelectionRange(ta.value.length, ta.value.length)), 30);
}
