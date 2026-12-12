import type { WorkerInfo } from '../../shared/protocol';
import { isAsleep, workerActivity } from '../../shared/status';
import { sshWhere } from '../../shared/factory-cloud';
import { missionAgent, ORCHESTRATOR_ID } from '../../shared/mission-control';
import { draftKey } from '../browser-session';
import { orchestratorBlockedFor } from '../dashboard-guest';
import { WHITEBOARD_PANE_ID, type PaneView } from '../dashboard-workspace';
import { botLine, ORCHESTRATOR_EXAMPLES, ORCHESTRATOR_PITCH, orchestratorBlocked, orchestratorMessage, orchestratorSettingsPane, orchestratorStarted } from '../mission';
import { orchestratorAwake } from '../mission-office';
import { store } from '../state';
import { h, STATUS_LABEL, timeAgo } from '../ui/dom';
import { grokBotLogo, icon, orchestratorIcon } from '../ui/icons';
import { colorDot } from '../ui/kit';
import { modelBadgeLabel, modelBadgeNode } from '../ui/models';
import { orchestratorHeroBus } from '../ui/svg/orchestrator-mark';
import type { InlineTerminalHandle } from '../ui/terminal';
import type { InlineWhiteboardHandle } from '../ui/whiteboard';
import { mountWorkerThread, type WorkerThread } from '../ui/worker-thread';
import { workerKind as kind } from '../worker-words';
import { lines, renderPreview } from './screen';
import { statusDot, workerDot } from './status';
import type { PaneHost, PaneMode, PaneState } from './types';

interface ContentOptions {
  host: PaneHost;
  works: boolean;
  owns: boolean;
  pinned: boolean;
  tty: boolean;
  slot(): number;
  workerId(): string;
  disposed(): boolean;
  question: HTMLElement;
  paintQuestion(): void;
  closeQuestion(): void;
  setFindOpen(open: boolean): void;
  head: HTMLElement;
  el: HTMLElement;
  body: HTMLElement;
  stage: HTMLElement;
}

export function createPaneContent({ host, works, owns, pinned, tty, slot, workerId, disposed, question, paintQuestion, closeQuestion, setFindOpen, head, el, body, stage }: ContentOptions) {
  let mode: PaneMode | '' = '';
  let pendingFind = false;
  let term: InlineTerminalHandle | undefined;
  let opening = false;
  let wb: InlineWhiteboardHandle | undefined;
  let wbOpening = false;
  let pendingPresent: { card: string; ready: (open?: () => boolean) => void } | undefined;
  let thread: WorkerThread | undefined;
  let emptyKey = '';
  let info: { name: HTMLElement; meta: HTMLElement; activity: HTMLElement; who: HTMLElement; preview?: HTMLElement; team?: HTMLElement; key?: string } | undefined;
  /** What the Orchestrator's empty conversation shows, made once per pane. */
  let intro: HTMLElement | undefined;
  /** The Orchestrator session this pane's thread shows: a new conversation starts a new thread. */
  let orchestratorSession = '';
  const wbBackBtn = h(
    'button.dash-wb-btn.dash-wb-back',
    {
      type: 'button',
      'aria-label': 'Back to grid',
      title: 'Back to grid (Esc)',
      hidden: true,
      onclick: () => {
        wb?.showGrid();
        wb?.focus();
      },
    },
    icon('back', 14),
  );
  const wbOpenBtn = h(
    'button.dash-wb-btn.dash-wb-open',
    {
      type: 'button',
      'aria-label': 'Open in Whiteboard',
      title: 'Open in Whiteboard',
      onclick: () => host.openWhiteboardWindow?.(wb?.cardId() ?? undefined),
    },
    icon('external', 14),
    h('span', {}, 'Open', h('span', {}, ' in Whiteboard')),
  );
  const wbCloseBtn = h('button.dash-wb-btn.dash-wb-close', { type: 'button', 'aria-label': 'Close pane', title: 'Close pane', hidden: pinned, onclick: () => host.close(slot()) }, icon('x', 14));
  const wbControls = h('div.dash-wb-controls', { role: 'group', 'aria-label': 'Board pane' }, wbBackBtn, wbOpenBtn, wbCloseBtn);
  function teardown(keepThread = false) {
    closeQuestion();
    if (keepThread) thread?.activate(false);
    else {
      thread?.dispose();
      thread = undefined;
    }
    term?.close();
    term = undefined;
    wb?.close();
    wb = undefined;
    wbOpening = false;
    pendingPresent?.ready();
    pendingPresent = undefined;
    wbBackBtn.hidden = true;
    pendingFind = false;
    setFindOpen(false);
    opening = false;
    info = undefined;
    emptyKey = '';
  }

  function modeFor(w: WorkerInfo | undefined, view: PaneView): PaneMode {
    if (!w) return 'empty';
    // An external bot runs elsewhere: its pane says what it is and who's on its team.
    if (w.remote) return 'info';
    // Before its first prompt, or asleep, the Orchestrator has no terminal: its Thread is where a prompt starts it.
    if (w.id === ORCHESTRATOR_ID) return tty && view === 'terminal' && orchestratorAwake(host.mission()) ? 'terminal' : 'thread';
    // A cloud worker has no terminal here. An SSH worker has a PTY but no local transcript.
    if (w.cloud) return 'thread';
    if (w.ssh) return tty && !isAsleep(w.status) ? 'terminal' : 'info';
    if (w.kind === 'agent' && (view === 'thread' || !tty)) return 'thread';
    return tty && !isAsleep(w.status) ? 'terminal' : 'info';
  }

  function build(w: WorkerInfo | undefined, next: PaneMode) {
    teardown(!!w && next !== 'empty');
    mode = next;
    el.dataset.mode = next;
    // Keep the card edge to edge behind compact pane controls.
    if (next === 'whiteboard') {
      head.remove();
      wbBackBtn.hidden = true;
      body.append(wbControls);
      stage.replaceChildren(h('div.dash-stage-wait', {}, h('div.spinner'), h('span', {}, 'Opening the Whiteboard…')));
      return;
    }
    wbControls.remove();
    if (!head.isConnected) el.prepend(head);
    if (next === 'empty' || !w) {
      stage.replaceChildren();
      return;
    }
    if (next === 'info') {
      info = { name: h('h2'), activity: h('p.dash-info-activity'), meta: h('dl.dash-meta'), who: h('div.dash-info-who') };
      if (w.remote) {
        info.team = h('div.dash-bot-team');
        stage.replaceChildren(
          h(
            'div.dash-info.dash-bot',
            {},
            info.who,
            info.activity,
            h(
              'p.note.info.dash-bot-note',
              {},
              icon('globe', 15),
              h('span', {}, 'This bot runs externally and reaches the office over Tailscale MCP. It has no terminal or conversation here: it reads messages and its team’s reports from its MCP inbox.'),
            ),
            info.meta,
            info.team,
          ),
        );
        return;
      }
      const s = store.screens.get(w.id);
      info.preview = s ? h('pre.dash-preview.big', { 'aria-label': `${w.name}’s screen` }) : undefined;
      stage.replaceChildren(h('div.dash-info', {}, info.who, info.activity, info.preview ?? null, info.meta));
    } else if (next === 'thread') {
      const intended = host.floor();
      const orchestrator = w.id === ORCHESTRATOR_ID;
      // The Orchestrator's conversation is the same on every floor, and so is its draft.
      const key = draftKey(orchestrator ? 'mission' : intended, w.id);
      thread ??= mountWorkerThread(host.net, {
        worker: w,
        question,
        queueKey: `${key}:queue-receipts`,
        draft: host.read(key),
        onDraft: (text) => host.remember(key, text),
        onEntries: () => paintQuestion(),
        send: (msg) => host.action(orchestrator ? orchestratorMessage(msg) : msg, w.id, intended),
        screen: w.cloud ? undefined : () => lines(w.id),
        team: () => (host.floor() === intended ? [...store.workers.values()] : []),
        openWorker: (mate) => {
          if (!host.usable(mate, intended)) return;
          host.setView(mate, 'thread');
          host.openBeside(mate);
        },
        raw:
          w.cloud || !tty
            ? undefined
            : () => {
                if (!orchestrator || orchestratorAwake(host.mission())) host.setView(w.id, 'terminal');
              },
        ...(tty ? {} : { noTerminal: true }),
        sharedView: !owns,
        floor: intended,
        ...(works ? {} : { readOnly: true }),
        ...(works && host.toWhiteboard && !w.cloud ? { sendToWhiteboard: (id: string, path: string) => host.toWhiteboard?.(id, path, intended) } : {}),
        ...(orchestrator
          ? {
              intro: () => (orchestratorStarted(host.mission()) ? undefined : (intro ??= orchestratorIntro())),
              blocked: () => orchestratorBlockedFor(orchestratorBlocked(host.mission()), owns),
              ...(owns ? { blockedAction: h('button.btn.sm', { type: 'button', onclick: () => host.settings(orchestratorSettingsPane(host.mission())) }, icon('settings', 13), 'Settings') } : {}),
              interrupt: true,
              promptWakes: true,
            }
          : {}),
      });
      thread.element.querySelector('.wt-scroll')?.append(question);
      stage.replaceChildren(thread.element);
      thread.activate(true);
    } else stage.replaceChildren(h('div.dash-stage-wait', {}, h('div.spinner'), h('span', {}, 'Opening the terminal…')));
  }

  async function openTerm(wid: string, takeFocus: boolean) {
    if (term || opening) return;
    opening = true;
    const intended = host.floor();
    const terminal = await host.terminal();
    opening = false;
    if (disposed() || mode !== 'terminal' || workerId() !== wid || term || !stage.isConnected || !host.usable(wid, intended)) return;
    term = terminal.openTerminal(host.net, wid, undefined, undefined, {
      mount: stage,
      focus: takeFocus,
      hideTeam: true,
      readOnly: !works,
      externalFind: true,
      onFindChange: setFindOpen,
    });
    if (pendingFind) {
      pendingFind = false;
      term?.toggleFind();
    }
  }

  async function openWb(takeFocus: boolean) {
    if (wb || wbOpening || !host.whiteboard) return;
    wbOpening = true;
    const intended = host.floor();
    const ui = await host.whiteboard();
    wbOpening = false;
    if (disposed() || mode !== 'whiteboard' || workerId() !== WHITEBOARD_PANE_ID || wb || !stage.isConnected || host.floor() !== intended) return;
    const hasPending = !!pendingPresent;
    wb = ui.openWhiteboard(host.net, {
      mount: stage,
      floor: intended,
      queueOffline: false,
      readOnly: !works,
      focus: takeFocus && !hasPending,
      onCardChange: (cardId: string | null) => {
        wbBackBtn.hidden = !cardId;
      },
      onLeavePresented: (cardId: string) => {
        host.onBoardLeavePresented?.(cardId);
      },
    });
    if (pendingPresent) {
      const { card, ready } = pendingPresent;
      pendingPresent = undefined;
      ready(() => wb?.present(card) ?? false);
    }
  }

  /** The Orchestrator's empty conversation: what it's for, and (for a page that can prompt it) prompts that fill the composer. */
  function orchestratorIntro() {
    const fill = (text: string) => {
      const input = thread?.element.querySelector<HTMLTextAreaElement>('textarea.wt-input');
      if (!input || input.disabled) return;
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.setSelectionRange(text.length, text.length);
    };
    const heroBus = orchestratorHeroBus();
    return h(
      'div.orc-intro',
      {},
      h(
        'div.orc-hero',
        {},
        h('div.orc-hero-head', {}, h('span.eyebrow', {}, h('span.no', {}, '01'), 'Mission Control'), h('span.orc-hero-status', {}, h('span.orc-hero-dot', { 'aria-hidden': 'true' }), 'Building-wide agent')),
        h('div.orc-hero-stage', { 'aria-hidden': 'true' }, h('div.orc-hero-emblem', {}, orchestratorIcon(28)), h('span.orc-hero-trunk'), heroBus),
      ),
      h('h3', {}, works ? 'Point it at the building.' : 'Nothing dispatched yet.'),
      h('p.orc-intro-copy', {}, ORCHESTRATOR_PITCH),
      // Watch-only: the suggestions fill a composer this page doesn't have.
      ...(works
        ? [
            h('span.eyebrow.orc-examples-eyebrow', {}, h('span.no', {}, '02'), 'Suggested dispatches'),
            h(
              'div.orc-examples',
              { role: 'group', 'aria-label': 'Example prompts' },
              ...ORCHESTRATOR_EXAMPLES.map(({ tag, prompt }, i) =>
                h(
                  'button.orc-example',
                  { type: 'button', title: 'Put this in the message box', 'aria-label': `Use this prompt: ${prompt}`, onclick: () => fill(prompt) },
                  h('span.orc-example-head', {}, h('span.orc-example-tag', {}, h('span.no', {}, `0${i + 1}`), tag), icon('arrow', 13)),
                  h('span.orc-example-text', {}, prompt),
                ),
              ),
            ),
          ]
        : []),
      h('p.orc-intro-foot', {}, works ? 'Wakes only on your prompt or when its own crew reports back.' : 'It starts when the owner gives it a prompt. This view shows its work as it happens.'),
    );
  }
  // --- An empty pane ----------------------------------------------------------------------------
  function paintEmpty(s: PaneState) {
    const key = JSON.stringify([s.candidates.map((w) => [w.id, w.name, w.color]), s.anyone, host.live()]);
    if (key === emptyKey) return;
    emptyKey = key;
    const chips = s.candidates.map((w) => {
      const chip = h('button.dash-pick', { type: 'button', disabled: !host.live(), onclick: () => host.assign(slot(), w.id) }, colorDot(w.color), h('span', {}, w.name));
      return chip;
    });
    stage.replaceChildren(
      h(
        'div.dash-empty',
        {
          'data-live': String(host.live()),
          onclick: (e) => {
            if (works && host.live() && e.target instanceof Element && !e.target.closest('button')) host.hire(slot());
          },
        },
        h('div.dash-empty-icon', {}, icon('panes', 18)),
        h('h3', {}, s.anyone ? 'Open a worker here' : 'Nobody on this floor yet'),
        h(
          'p',
          {},
          s.anyone
            ? chips.length
              ? 'Pick someone from the floor, or drag them in from the list.'
              : 'Everyone on the floor is open in another pane.'
            : works
              ? 'Hire a Droid and its terminal opens here.'
              : 'Workers appear here when the owner hires them.',
        ),
        chips.length ? h('div.dash-picks', {}, ...chips) : null,
        // The floor's one orange call to action when nobody works here yet; beside other panes the sidebar's Hire is.
        works ? h(s.anyone ? 'button.btn' : 'button.btn.accent', { type: 'button', disabled: !host.live(), onclick: () => host.hire(slot()) }, icon('plus', 14), 'Hire Droid here') : null,
      ),
    );
  }

  // --- No local terminal: what the office knows -------------------------------------------------
  /** An external bot: what it last reported, when it last signed in, and its subagents across floors. */
  function paintBot(w: WorkerInfo) {
    if (!info?.team) return;
    const bot = missionAgent(host.mission(), w.id);
    const team = bot?.team ?? [];
    const here = host.floor();
    const lastUsed = bot?.lastUsedAt ? timeAgo(bot.lastUsedAt) : 'Not since it was added';
    const key = JSON.stringify([w.name, w.color, w.status, w.activity, w.title, lastUsed, bot?.grokBot, here, host.live(), team, team.map((m) => store.workers.get(m.id)?.color)]);
    if (key === info.key) return;
    info.key = key;
    info.who.replaceChildren(
      bot?.grokBot ? h('span.dash-mission-mark.lg', { 'data-status': w.status, 'aria-hidden': 'true' }, grokBotLogo(34), workerDot(w)) : workerDot(w),
      h('div', {}, h('div.dash-info-name', {}, info.name), h('div.dash-info-kind', {}, bot?.grokBot ? 'Grok Bot' : kind(w))),
    );
    info.name.textContent = w.name;
    info.activity.textContent = bot ? botLine(bot) : (w.activity ?? 'Hasn’t reported yet');
    // Offline, that line is what the Status row already says.
    info.activity.hidden = w.status === 'offline';
    const rows: [string, string | undefined][] = [
      ['Status', w.status === 'offline' ? 'Hasn’t reported since the office started' : (STATUS_LABEL[w.status] ?? w.status)],
      ['Doing', w.title],
      ['Delivery', bot?.grokBot ? 'Webhook push + inbox' : 'Polls its inbox'],
      ['Last used', lastUsed],
      ['Keys', 'Settings → Tailscale MCP'],
    ];
    info.meta.replaceChildren(...rows.filter(([, v]) => !!v).flatMap(([label, value]) => [h('dt', {}, label), h('dd', { title: value }, value)]));
    info.team.replaceChildren(
      h('span.eyebrow', {}, team.length ? `Team · ${team.length}` : 'Team'),
      team.length
        ? h(
            'div.list.boxed',
            {},
            ...team.map((m) => {
              const status = STATUS_LABEL[m.status] ?? m.status;
              return h(
                'button.list-row.dash-bot-member',
                { type: 'button', disabled: !host.live(), 'data-member': m.id, title: `${m.name} · ${m.floorName} · ${status}`, onclick: () => host.openAcross(m.id, m.floor) },
                h('span.list-icon', {}, statusDot(m.status, store.workers.get(m.id)?.color ?? w.color)),
                h('span.list-main', {}, h('span.list-title', {}, m.name), h('span.list-meta', {}, m.activity ?? m.title ?? status)),
                h('span.list-end', {}, h('span.dash-row-floor', {}, m.floor === here ? 'This floor' : m.floorName)),
              );
            }),
          )
        : h('p.dash-bot-empty', {}, 'No subagents. Workers it hires on any floor show here.'),
    );
  }

  function paintInfo(w: WorkerInfo) {
    if (!info) return;
    if (w.remote) return paintBot(w);
    info.who.replaceChildren(workerDot(w), h('div', {}, h('div.dash-info-name', {}, info.name), h('div.dash-info-kind', {}, kind(w))));
    info.name.textContent = w.name;
    info.activity.textContent = workerActivity(w) ?? w.prompt ?? 'Waiting for a task.';
    info.activity.hidden = false;
    const lead = w.lead && store.workers.get(w.lead);
    const team = store.teamOf(w.id);
    const rows: [string, string | undefined][] = [
      ['Model', w.kind === 'agent' ? modelBadgeLabel(w.activeModel ?? w.model, w.activeEffort ?? w.effort) : undefined],
      ['Task', w.task?.name ?? w.title],
      ['Branch', w.worktree?.branch ?? store.currentFloor()?.branch],
      ['Worktree', w.worktree?.path],
      [
        'Where',
        w.lost
          ? 'Its worktree is missing, so it can’t resume or take prompts.'
          : w.cloud
            ? `On Factory · ${w.cloud.computerName}. No local terminal.`
            : w.ssh
              ? `On ${sshWhere(w.ssh)} over SSH. Resume it for Raw TTY.`
              : isAsleep(w.status)
                ? 'Asleep. Resume it to see its terminal and prompt it.'
                : 'A local terminal',
      ],
      ['Lead', lead ? lead.name : w.lead ? 'No longer on this floor' : undefined],
      ['Subagents', team.length ? team.map((m) => m.name).join(', ') : undefined],
      ['Other projects', w.repos?.map((r) => `${r.name} · ${r.branch}`).join(', ')],
    ];
    info.meta.replaceChildren(
      ...rows.filter(([, v]) => !!v).flatMap(([label, value]) => [h('dt', {}, label), h('dd', { title: value }, label === 'Model' ? modelBadgeNode(w.activeModel ?? w.model, w.activeEffort ?? w.effort, { words: true }) : value)]),
    );
    if (info.preview) renderPreview(info.preview, w.id, 40);
  }
  return {
    mode: () => mode,
    thread: () => thread,
    teardown,
    reset() {
      teardown();
      mode = '';
    },
    boardFloor: () => wb?.floor,
    invalidatePosition: () => {
      emptyKey = '';
    },
    update(s: PaneState) {
      const w = s.worker;
      const next = s.whiteboard ? 'whiteboard' : modeFor(w, s.view);
      if (w?.id === ORCHESTRATOR_ID) {
        // Its first session grows out of the empty thread; any later change of session is a new conversation.
        const session = w.sessionId ?? '';
        const ended = !!orchestratorSession && session !== orchestratorSession;
        orchestratorSession = session;
        if (ended && mode === 'thread') {
          thread?.dispose();
          thread = undefined;
          mode = '';
        }
      } else orchestratorSession = '';
      if (next !== mode) build(w, next);
    },
    paint(s: PaneState) {
      const w = s.worker;
      if (mode === 'whiteboard') return void openWb(s.takeFocus);
      if (!w) return paintEmpty(s);
      if (mode === 'terminal') void openTerm(w.id, s.takeFocus);
      else if (mode === 'thread') {
        thread?.update(w, host.live());
        // An example can only fill a composer that's there to take it.
        const blocked = !!orchestratorBlocked(host.mission());
        const open = host.live() && !blocked;
        intro?.classList.toggle('blocked', blocked);
        for (const b of intro?.querySelectorAll<HTMLButtonElement>('.orc-example') ?? []) b.disabled = !open;
      } else paintInfo(w);
      paintQuestion();
    },
    paintPreview() {
      const id = workerId();
      const w = id ? host.worker(id) : undefined;
      if (w && mode === 'info' && info?.preview) renderPreview(info.preview, w.id, 40);
    },
    toggleFind() {
      if (term) term.toggleFind();
      else if (mode === 'terminal') pendingFind = !pendingFind;
    },
    reattach() {
      term?.attach();
    },
    focusContent() {
      if (wb) wb.focus();
      else if (term) term.focus();
      else
        (mode === 'thread' ? (thread?.element.querySelector<HTMLElement>('textarea:not(:disabled)') ?? thread?.element.querySelector<HTMLElement>('.wt-scroll')) : stage.querySelector<HTMLElement>('button, [tabindex]'))?.focus({
          preventScroll: true,
        });
    },
    showBoardGrid() {
      return !disposed() && !!wb?.showGrid();
    },
    boardCard: (includePending = true) => (disposed() ? null : (wb?.cardId() ?? (includePending ? pendingPresent?.card : null) ?? null)),
    boardPresented: () => !disposed() && (wb?.isPresented() ?? !!pendingPresent),
    presentBoardCard(card: string, ready: (open?: () => boolean) => void) {
      if (disposed()) return ready();
      if (wb && wb.floor === host.floor()) return ready(() => wb?.present(card) ?? false);
      pendingPresent?.ready();
      pendingPresent = { card, ready };
    },
    restoreBoardCard(cardId: string | null) {
      if (disposed()) return;
      pendingPresent?.ready();
      pendingPresent = undefined;
      wb?.showCard(cardId);
    },
  };
}
