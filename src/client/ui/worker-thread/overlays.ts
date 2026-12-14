import type { ClientMsg } from '../../../shared/protocol';
import { isAsleep, isBusy, needsOwnerInput } from '../../../shared/status';
import { rewindFilesSince } from '../../../shared/thread-rewind';
import { store } from '../../state';
import { h } from '../dom';
import { openFactoryLimits } from '../factory-limits';
import { icon } from '../icons';
import { openThreadCopy } from '../thread-copy';
import { openThreadRewind, type ThreadRewindRestore } from '../thread-rewind';
import type { ThreadContext } from './types';
export type OverlaysDeps = { ctx: ThreadContext; onRetry: () => void; updateControls: () => void };
export type OverlaysController = {
  sidePanel: HTMLElement;
  feedbackBar: HTMLElement;
  limitsBar: HTMLElement;
  blockedNote: HTMLElement;
  noticeText: () => string;
  isSideOpen: () => boolean;
  paintSide: () => void;
  closeSide: () => Promise<void>;
  rewindConversation: (entryId: string) => void;
  openLimits: () => void;
  openCopy: () => void;
  updateControls: () => void;
  dispose: () => void;
};
export function mountThreadOverlays(deps: OverlaysDeps): OverlaysController {
  const { ctx } = deps;
  let resuming = false;
  let waitingShown = false;
  const sideText = h('div.wt-side-text');
  const sideClose = h('button.btn.icon.sm.ghost', { type: 'button', 'aria-label': 'Close side chat', title: 'Close side chat  Esc', onclick: () => void closeSide() }, icon('x', 14));
  const sidePanel = h(
    'section.wt-side',
    { 'aria-label': 'Side chat', hidden: true },
    h('header.wt-side-head', {}, h('b', {}, 'Side chat'), h('span.wt-side-hint', {}, 'Ask a follow-up with /btw. It stays out of the conversation.'), sideClose),
    sideText,
  );
  const paintSide = () => {
    const side = ctx.liveView()?.side;
    sidePanel.hidden = !side;
    if (side && sideText.textContent !== side.text) sideText.textContent = side.text || 'Thinking…';
  };
  const closeSide = async () => {
    const why = await ctx.opts.send({ t: 'worker.side', workerId: ctx.worker().id, close: true });
    if (why) void (ctx.setTold(why), deps.updateControls());
  };
  const notice = h('p.wt-notice', { role: 'status' });
  const limitsBar = h('div.wt-limits.row', { hidden: true }, h('button.btn.sm.ghost', { type: 'button', onclick: () => openFactoryLimits() }, 'Factory limits'));
  const retry = h('button.btn.sm.hidden', { type: 'button', onclick: () => void (ctx.setError(''), deps.onRetry()) }, 'Retry');
  const raw = ctx.opts.raw && !ctx.cloud ? h('button.btn.sm', { type: 'button', onclick: ctx.opts.raw }, 'Open Raw TTY') : null;
  const resume = h(
    'button.btn.wt-resume',
    {
      type: 'button',
      onclick: async () => {
        if (resume.disabled) return;
        void ((resuming = true), deps.updateControls(), ctx.setError((await ctx.opts.send({ t: 'worker.resume', workerId: ctx.worker().id })) ?? ''), (resuming = false), deps.updateControls());
      },
    },
    'Resume',
  );
  const feedbackBar = h('div.wt-feedback', {}, notice, retry, raw, resume);
  const blockedText = h('p.wt-blocked-text');
  const blockedNote = h('div.wt-blocked.note.warn', { role: 'status', hidden: true }, icon('lock', 15), blockedText, ctx.opts.blockedAction ?? null);
  let questionContent = '';
  const questionChanges = new MutationObserver(() => {
    const content = ctx.opts.question.textContent ?? '';
    if (content === questionContent) return;
    questionContent = content;
    if (ctx.active() && needsOwnerInput(ctx.worker()) && !ctx.opts.question.hidden) requestAnimationFrame(() => ctx.opts.question.scrollIntoView({ block: 'nearest' }));
  });
  questionChanges.observe(ctx.opts.question, { childList: true, subtree: true });
  const rewindConversation = (entryId: string) => {
    const worker = ctx.worker();
    openThreadRewind({
      busy: isBusy(worker.status),
      text: ctx.history.entries.find((entry) => entry.id === entryId)?.text,
      files: rewindFilesSince(ctx.history.entries, entryId),
      send: async (restore: ThreadRewindRestore, files?: string[]) => {
        const msg: ClientMsg = { t: 'worker.rewind', workerId: worker.id, entryId, restore, ...(files ? { files } : {}) };
        return (await ctx.opts.send(msg)) || undefined;
      },
    });
  };
  const updateControls = () => {
    const worker = ctx.worker();
    const active = ctx.active();
    const connected = ctx.connected();
    const disposed = ctx.disposed();
    const broken = worker.cloud?.error;
    const blocked = ctx.opts.blocked?.();
    const waiting = worker.status === 'needs_input';
    const factoryOnline = store.factory.connection.connected && !store.factory.connection.rejected;
    void ((limitsBar.hidden = ctx.readOnly || !waiting || !active || disposed || !connected || !!worker.lost || !!broken || !!blocked || !factoryOnline), (blockedNote.hidden = !blocked));
    blockedText.textContent = blocked ?? '';
    if (needsOwnerInput(worker) && !waitingShown) requestAnimationFrame(() => ctx.opts.question.scrollIntoView({ block: 'nearest' }));
    waitingShown = waiting;
    const error = ctx.error();
    const pending = ctx.pending();
    void (retry.classList.toggle('hidden', !error), (retry.disabled = !connected || !!pending));
    notice.textContent = connected
      ? error || ctx.told() || (broken && !ctx.opts.cloudErrorShown ? `${worker.name} can’t work: ${broken}` : '') || (isAsleep(worker.status) && !ctx.opts.promptWakes && !ctx.readOnly ? 'Resume this worker to send another message.' : '')
      : '';
    void (raw?.classList.toggle('hidden', !connected || !error), (resume.hidden = ctx.readOnly || ((!isAsleep(worker.status) || !!ctx.opts.promptWakes) && !broken)));
    void ((resume.disabled = !active || !connected || !!worker.lost || resuming), (resume.textContent = broken ? (resuming ? 'Checking…' : 'Check again') : resuming ? 'Resuming…' : 'Resume'));
  };
  return {
    sidePanel,
    feedbackBar,
    limitsBar,
    blockedNote,
    noticeText: () => notice.textContent ?? '',
    isSideOpen: () => !sidePanel.hidden,
    paintSide,
    closeSide,
    rewindConversation,
    openLimits: () => openFactoryLimits(),
    openCopy: () => openThreadCopy({ entries: ctx.history.entries, sessionId: ctx.worker().sessionId }),
    updateControls,
    dispose: () => void questionChanges.disconnect(),
  };
}
