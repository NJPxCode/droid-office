import type { WorkerInfo } from '../../../shared/protocol';
import type { Net } from '../../net';
import { store } from '../../state';
import { guestTokenOn } from '../../token';
import { h } from '../dom';
import { mountWorkerThread, type WorkerThread } from '../worker-thread';
import { openTeammate, THREAD_VIEW_KEY, threadDrafts } from './state';
export type DeskThreadController = {
  viewSwitch: HTMLElement | null;
  threadHost: HTMLElement | null;
  isThreadView(): boolean;
  showRawForFind(): void;
  mount(opts: { net: Net; workerId: string; info: WorkerInfo; host: HTMLElement; onEnterThread: () => void; onEnterRaw: (focus: boolean) => void; onAfterSwitch: () => void }): void;
  update(w: WorkerInfo, up: boolean): void;
  refreshQuestion(w: WorkerInfo): void;
  dispose(): void;
};
export function createDeskThreadController(canThread: boolean, openingFind: boolean): DeskThreadController {
  let thread: WorkerThread | undefined;
  let threadView: boolean | undefined;
  let switchFn = (_next: 'thread' | 'raw', _explicit = true) => {};
  const threadButton = canThread ? h('button.btn.sm', { type: 'button', 'data-tel': 'worker.thread', onclick: () => switchFn('thread') }, 'Thread') : null;
  const rawButton = canThread ? h('button.btn.sm', { type: 'button', 'data-tel': 'worker.terminal', onclick: () => switchFn('raw') }, 'Raw TTY') : null;
  const viewSwitch = canThread ? h('span.seg.term-view', { role: 'group', 'aria-label': 'Worker view' }, threadButton, rawButton) : null;
  const threadHost = canThread ? h('div.term-thread-host', { hidden: true }) : null;
  return {
    viewSwitch,
    threadHost,
    isThreadView: () => !!threadView,
    showRawForFind: () => switchFn('raw', false),
    mount({ net, workerId, info, host, onEnterThread, onEnterRaw, onAfterSwitch }) {
      if (!canThread || !threadHost) return;
      const question = h('section.dash-question', { 'aria-label': 'Question requiring input', hidden: true });
      thread = mountWorkerThread(net, {
        worker: info,
        question,
        queueKey: `droid-office.desk-queue:${workerId}`,
        draft: threadDrafts.get(workerId) ?? '',
        onDraft: (text) => (text ? threadDrafts.set(workerId, text) : threadDrafts.delete(workerId)),
        send: async (msg) => {
          const result = await net.request(msg);
          return result.ok ? undefined : (result.error ?? 'The office refused that.');
        },
        screen: () => {
          const s = store.screens.get(workerId);
          return s && Array.from({ length: s.rows }, (_, i) => (s.lines[i] ?? []).map((run) => run[0]).join(''));
        },
        raw: () => switchFn('raw'),
        openWorker: (id) => openTeammate(id),
        team: () => [...store.workers.values()],
        floor: store.floor ?? undefined,
      });
      void (threadHost.append(thread.element), thread.dropZone(threadHost));
      const fallback = guestTokenOn() ? 'thread' : 'raw';
      let saved = fallback;
      try {
        saved = localStorage.getItem(`${THREAD_VIEW_KEY}${workerId}`) ?? fallback;
      } catch {}
      switchFn = (next, explicit = true) => {
        if (!thread || !threadHost || threadView === (next === 'thread')) return;
        void ((threadView = next === 'thread'), (threadHost.hidden = !threadView), (host.hidden = threadView), threadButton?.classList.toggle('on', threadView), rawButton?.classList.toggle('on', !threadView));
        void (threadButton?.setAttribute('aria-pressed', String(threadView)), rawButton?.setAttribute('aria-pressed', String(!threadView)));
        if (explicit)
          try {
            localStorage.setItem(`${THREAD_VIEW_KEY}${workerId}`, next);
          } catch {}
        if (threadView) void (thread.activate(true), onEnterThread());
        else void (onEnterRaw(explicit), thread.activate(false));
        onAfterSwitch();
      };
      switchFn(openingFind ? 'raw' : saved === 'raw' || saved === 'thread' ? saved : fallback, false);
    },
    update(w, up) {
      thread?.update(w, up);
    },
    refreshQuestion(w) {
      if (!thread) return;
      const asking = w.status === 'needs_input';
      const question = thread.element.querySelector<HTMLElement>('.dash-question');
      if (!question) return;
      question.hidden = !asking;
      if (asking && !question.childElementCount)
        question.replaceChildren(
          h(
            'div.dash-question-card.quiet',
            { role: 'status' },
            h('span.dash-question-icon', {}, '●'),
            h('p', {}, `${w.name} is waiting for an answer. Answer its question in Raw TTY.`),
            h('button.btn.sm', { type: 'button', onclick: () => switchFn('raw') }, 'Open Raw TTY'),
          ),
        );
      else if (!asking) question.replaceChildren();
    },
    dispose() {
      thread?.dispose();
    },
  };
}
