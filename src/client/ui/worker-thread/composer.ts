import { PROMPT_MAX } from '../../../shared/prompts';
import { canQueueSlash, nativeCopy, nativeLimits, slashOf, slashRefusal } from '../../../shared/slash-commands';
import { isAsleep, isBusy } from '../../../shared/status';
import { threadPrompts } from '../../../shared/thread-turns';
import type { Net } from '../../net';
import { recallPrompt } from '../../prompt-recall';
import { store } from '../../state';
import { attachComposerAssist } from '../composer-assist';
import { h } from '../dom';
import { icon } from '../icons';
import { promptImages } from '../images';
import { insertQuote } from '../thread-compose';
import { attachQuoteReply } from '../thread-markdown';
import { mountThreadSettings } from '../thread-settings';
import { mountQueuePanel } from './queue-panel';
import type { ThreadContext } from './types';
export type ComposerDeps = {
  net: Net;
  ctx: ThreadContext;
  sidePanel: HTMLElement;
  isSideOpen: () => boolean;
  closeSide: () => Promise<void>;
  openLimits: () => void;
  openCopy: () => void;
  onSubmitted: () => void;
  updateControls: () => void;
};
export type ComposerController = {
  form: HTMLFormElement;
  input: HTMLTextAreaElement;
  paintQueue: () => void;
  paintSettings: () => void;
  paintSlash: () => void;
  syncScope: () => void;
  loadSlash: () => void;
  setDraft: (text: string, focus?: boolean) => void;
  updateControls: () => void;
  dropZone: (zone: HTMLElement, mark?: HTMLElement) => void;
  attachQuote: (root: HTMLElement) => void;
  dispose: () => void;
};
const shortcut = (key: string, label: string) => h('span.wt-shortcut', {}, h('span.key', {}, key), label);
export function mountThreadComposer(deps: ComposerDeps): ComposerController {
  const { net, ctx } = deps;
  const screen = ctx.cloud ? undefined : ctx.opts.screen;
  let sending = false;
  let stopping = false;
  const typeKeys = (data: string) => net.send({ t: 'term.input', workerId: ctx.worker().id, data });
  const input = h('textarea.wt-input', { 'data-tel': 'worker.prompt', rows: 1, maxlength: 20000, placeholder: `Reply to ${ctx.worker().name}…`, 'aria-label': `Message to ${ctx.worker().name}` });
  input.value = ctx.opts.draft;
  let recallAt = -1;
  let recallDraft = '';
  const draftChanged = (draft: string) => {
    recallAt = -1;
    ctx.opts.onDraft(draft);
    if (ctx.told()) void (ctx.setTold(''), deps.updateControls());
    else updateDraft();
  };
  const assist = attachComposerAssist({
    input,
    scope: () => {
      const worker = ctx.worker();
      return { floor: ctx.opts.floor, workerId: worker.id, slash: !ctx.cloud && worker.kind === 'agent', mentions: !ctx.cloud && worker.kind === 'agent' && !worker.lost };
    },
    factoryConnected: () => store.factory.connection.connected && !store.factory.connection.rejected,
    onChange: draftChanged,
  });
  const { mentionMenu, slashMenu, pasteChips } = assist;
  const draftText = () => assist.expand();
  const edited = () => void (assist.onInput(), draftChanged(draftText()));
  input.addEventListener('input', edited);
  const recall = (event: KeyboardEvent): boolean => {
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
    if (input.selectionStart !== input.selectionEnd) return false;
    const caret = input.selectionStart ?? input.value.length;
    const browsing = recallAt >= 0 && caret === input.value.length;
    if (!browsing) {
      if (event.key === 'ArrowUp' && input.value.slice(0, caret).includes('\n')) return false;
      if (event.key === 'ArrowDown' && (recallAt < 0 || input.value.slice(caret).includes('\n'))) return false;
    }
    const prompts = threadPrompts(ctx.history.entries);
    if (!prompts.length) return false;
    if (recallAt < 0) recallDraft = input.value;
    const next = recallPrompt(prompts, recallAt, event.key === 'ArrowUp' ? 'up' : 'down', recallDraft);
    return (input.value = next.text), edited(), (recallAt = next.index), input.setSelectionRange(next.text.length, next.text.length), true;
  };
  const queuePanel = mountQueuePanel({ ctx, screen, onEditMessage: (text) => void ((input.value = text), edited(), input.focus()), updateControls: deps.updateControls });
  const images = promptImages(input, ctx.worker().id);
  const file = h('input.hidden', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', multiple: true, 'aria-label': 'Choose pictures' });
  file.addEventListener('change', () => void (images.add([...(file.files ?? [])]), (file.value = '')));
  const attach = h('button.btn.icon.sm.ghost.wt-attach', { type: 'button', 'data-tel': 'worker.attach', 'aria-label': 'Add files and images', title: 'Add files and images', onclick: () => file.click() }, icon('plus', 15));
  const settingsUi = mountThreadSettings();
  const paintSettings = () => {
    const worker = ctx.worker();
    const agent = worker.kind === 'agent';
    settingsUi.paint(ctx.liveView()?.settings, agent ? (worker.activeModel ?? worker.model) : undefined, agent ? (worker.activeEffort ?? worker.effort) : undefined);
  };
  const queue = h('button.btn.sm.wt-queue', { type: 'button', 'data-tel': 'worker.queue', title: 'Send once this turn is over', onclick: () => void submit(true) }, 'Queue');
  const sendLabel = h('span', {}, 'Send');
  const send = h('button.btn.sm.accent.wt-send', { type: 'submit', 'data-tel': 'worker.send' }, sendLabel, icon('arrowUp', 15));
  const stop = h(
    'button.btn.sm.wt-stop',
    { type: 'button', 'data-tel': 'worker.stop', 'aria-label': 'Stop turn', title: 'Cancel  Esc', onclick: () => stopTurn() },
    h('span.wt-stop-symbol', { 'aria-hidden': true }),
    h('span.wt-stop-label', {}, 'Stop'),
  );
  const hint = h('span.wt-send-hint');
  const box = h('div.wt-compose-box', {}, images.element, pasteChips, input, h('div.wt-compose-bar', {}, attach, ...settingsUi.chips, hint, h('div.wt-send-buttons', {}, stop, queue, send)));
  box.addEventListener('click', (event) => {
    if (!input.disabled && event.target instanceof Element && !event.target.closest('button, .pimgs, textarea')) input.focus();
  });
  const shell = h('div.wt-compose-shell', {}, box);
  const form = h('form.wt-composer', { 'data-lumen-state': 'idle', 'data-has-draft': 'false' }, mentionMenu, slashMenu, deps.sidePanel, file, queuePanel.element, shell);
  if (!ctx.readOnly) images.dropZone(form);
  const clearDraft = () => void ((input.value = ''), (recallAt = -1), ctx.opts.onDraft(''), ctx.setTold(''), assist.reset());
  const submit = async (queueSend = false) => {
    if ((queueSend ? queue.disabled || queue.hidden : send.disabled) || sending) return;
    const worker = ctx.worker();
    const text = draftText().trim();
    const live = ctx.active() && !ctx.disposed() && !queueSend;
    if (live && nativeLimits(text, store.factory.connection.connected && !store.factory.connection.rejected)) {
      void (deps.openLimits(), clearDraft(), deps.updateControls());
      return;
    }
    if (live && !ctx.cloud && nativeCopy(text)) {
      void (deps.openCopy(), clearDraft(), deps.updateControls());
      return;
    }
    const dialog = !ctx.cloud && ctx.opts.noTerminal && !queueSend ? slashOf(text)?.command : undefined;
    const refused = ctx.cloud
      ? undefined
      : dialog?.kind === 'tty'
        ? `/${dialog.name} opens one of Droid’s dialogs, which only its terminal shows. The owner can run it.`
        : slashRefusal(text, worker.name, isBusy(worker.status), assist.slashList(), queueSend);
    if (refused) {
      void (ctx.setTold(refused), deps.updateControls());
      return;
    }
    if (!text && !images.ids().length && !images.busy()) return input.focus();
    if (text.length > PROMPT_MAX) {
      void (ctx.setTold(`This message is ${text.length.toLocaleString('en-US')} characters, over the ${PROMPT_MAX.toLocaleString('en-US')}-character limit. Remove some pasted text.`), deps.updateControls());
      return;
    }
    const active = document.activeElement;
    const keepFocus = active === input || (active instanceof Node && form.contains(active));
    const restoreFocus = () => {
      if (keepFocus && !input.disabled && !form.hidden && input.isConnected && (!document.activeElement || document.activeElement === document.body || form.contains(document.activeElement))) input.focus({ preventScroll: true });
    };
    void ((sending = true), deps.updateControls(), await images.settled());
    const current = ctx.worker();
    if (ctx.disposed() || !ctx.active() || !ctx.connected() || current.status === 'needs_input' || ctx.opts.blocked?.()) {
      void ((sending = false), deps.updateControls(), restoreFocus());
      return;
    }
    const pendingGroup = isBusy(current.status) ? (queueSend || ctx.cloud ? 'queued' : 'steering') : undefined;
    const after = ctx.received() || !screen ? queuePanel.sequence() : Number.MAX_SAFE_INTEGER;
    const hasImage = images.ids().length > 0;
    const result = await ctx.opts.send({ t: 'worker.prompt', workerId: current.id, prompt: text, images: images.ids(), queue: queueSend });
    sending = false;
    if (!result) {
      if (pendingGroup) queuePanel.recordSent(text, hasImage, after, pendingGroup);
      void (images.take(), clearDraft());
      if (ctx.history.historical) ctx.history.clear(ctx.worker().sessionId);
      deps.onSubmitted();
    }
    void (ctx.setError(result ?? ''), deps.updateControls());
    if (!result && !ctx.cloud && !queueSend && slashOf(text)?.command?.kind === 'tty') ctx.opts.raw?.();
    else restoreFocus();
  };
  const stopTurn = () => {
    if (stop.disabled) return;
    if (ctx.cloud || ctx.opts.interrupt) {
      void ((stopping = true), deps.updateControls(), void ctx.opts.send({ t: 'worker.interrupt', workerId: ctx.worker().id }).then((why) => void ((stopping = false), ctx.setTold(why ?? ''), deps.updateControls())));
      return;
    }
    void (ctx.setTold(typeKeys('\u001b') ? '' : 'Disconnected. Nothing was sent.'), deps.updateControls());
  };
  form.addEventListener('submit', (event) => void (event.preventDefault(), void submit()));
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (sending) {
      if (event.key === 'Enter' && !event.shiftKey) event.preventDefault();
      return;
    }
    if (assist.handleKeydown(event)) return;
    if (recall(event)) {
      event.preventDefault();
      return;
    }
    const worker = ctx.worker();
    if (event.key === 'Escape' && !event.shiftKey && (deps.isSideOpen() || isBusy(worker.status))) {
      void (event.preventDefault(), event.stopPropagation());
      if (deps.isSideOpen()) void deps.closeSide();
      else stopTurn();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) void (event.preventDefault(), void submit(!ctx.cloud && (event.ctrlKey || event.metaKey) && isBusy(worker.status)));
  });
  let wasThinking = false;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  const updateDraft = () => {
    const status = ctx.worker().status;
    const busy = isBusy(status);
    const hasDraft = Boolean(input.value.trim() || images.ids().length);
    form.dataset.hasDraft = String(hasDraft);
    send.hidden = (busy || status === 'needs_input') && !hasDraft;
    queue.hidden = !busy || ctx.cloud || !hasDraft;
    queue.disabled = input.disabled || sending || !canQueueSlash(draftText()) || queuePanel.busy();
  };
  const updateControls = () => {
    const worker = ctx.worker();
    const broken = worker.cloud?.error;
    const blocked = ctx.opts.blocked?.();
    const allowed = !ctx.readOnly && ctx.active() && ctx.connected() && !ctx.disposed() && (ctx.opts.promptWakes || !isAsleep(worker.status)) && !worker.lost && !broken && !blocked;
    const waiting = worker.status === 'needs_input';
    void ((form.hidden = ctx.readOnly || waiting || !!blocked), (input.disabled = !allowed || waiting), (input.readOnly = sending));
    if (input.disabled || sending) void (assist.paintSlash(), assist.closeMention());
    attach.disabled = input.disabled || sending;
    const busy = isBusy(worker.status);
    const thinking = busy || sending;
    updateDraft();
    if (thinking) {
      if (readyTimer) void (clearTimeout(readyTimer), (readyTimer = undefined));
      form.dataset.lumenState = 'thinking';
    } else if (wasThinking) {
      form.dataset.lumenState = 'ready';
      if (readyTimer) clearTimeout(readyTimer);
      readyTimer = setTimeout(() => {
        readyTimer = undefined;
        if (form.dataset.lumenState === 'ready') form.dataset.lumenState = 'idle';
      }, 320);
    } else if (!readyTimer) form.dataset.lumenState = 'idle';
    void ((wasThinking = thinking), (send.disabled = input.disabled || sending), (queue.title = 'Queue for after this turn  Ctrl+Enter'), (stop.hidden = !busy && !waiting));
    stop.disabled = !allowed || sending || stopping;
    const label = sending ? 'Sending…' : busy ? (ctx.cloud ? 'Queue' : 'Steer') : 'Send';
    void ((sendLabel.textContent = label), send.classList.toggle('icon', !sending && !busy), send.setAttribute('aria-label', busy || sending ? label : 'Send message'));
    send.title = busy ? (ctx.cloud ? `Sent to ${worker.name} once this turn is over` : `Steer ${worker.name} at its next step  ⏎`) : 'Send ⏎';
    const placeholder = () => {
      if (broken) return `${worker.name} can’t take messages`;
      if (waiting) return 'Respond to the questionnaire above...';
      if (!worker.sessionId && !ctx.opts.promptWakes) return 'Waiting for session...';
      return ctx.introNow() ? `Tell ${worker.name} what you want done…` : busy ? 'Enter to steer  ·  Ctrl+Enter to queue' : 'Type your message...';
    };
    input.placeholder = placeholder();
    if (ctx.cloud || busy) hint.replaceChildren();
    else if (worker.kind === 'agent') hint.replaceChildren(shortcut('@', 'files'), shortcut('/', 'commands'));
    else hint.replaceChildren(shortcut('/', 'commands'));
  };
  let detachQuote: (() => void) | undefined;
  return {
    form,
    input,
    paintQueue: queuePanel.paint,
    paintSettings,
    paintSlash: () => assist.paintSlash(),
    syncScope: () => assist.syncScope(),
    loadSlash: () => assist.loadSlash(),
    setDraft: (text, focus = false) => {
      void ((input.value = text), edited());
      if (focus) input.focus();
    },
    updateControls,
    dropZone: (zone, mark) => {
      if (!ctx.readOnly) images.dropZone(zone, mark);
    },
    attachQuote: (root) => {
      detachQuote = attachQuoteReply(
        root,
        (_quote, text) => {
          const next = insertQuote(input.value, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, text);
          if (!next) return;
          void ((input.value = next.value), input.focus(), input.setSelectionRange(next.cursor, next.cursor), edited());
        },
        () => ctx.active() && !input.disabled && form.checkVisibility(),
      );
    },
    dispose: () => {
      if (readyTimer) clearTimeout(readyTimer);
      void (assist.dispose(), detachQuote?.(), images.discard());
    },
  };
}
