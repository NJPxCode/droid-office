import type { MissionControlState } from '../../shared/mission-control';
import { VOICE_CALL_PATH, type VoiceCallWork, type VoiceClientMessage, type VoiceHistoryMessage, type VoiceServerMessage } from '../../shared/voice-wire';
import { read, remember } from '../dashboard/storage';
import { ownerSocketUrl } from '../token';
import { h, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { Speaker } from './audio';

const DOCK_KEY = 'droid-office:voice-dock';
const CLOCK = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const PHASE = { connecting: 'Connecting…', idle: 'Ready', speaking: 'Speaking', working: 'Working', waiting: 'Waiting on you' };
const phone = () => window.matchMedia('(max-width: 560px)').matches;

export type CallHost = {
  mission(): MissionControlState | undefined;
  live(): boolean;
  openOrchestrator(): void;
  answerOrchestrator(): void;
  panel?: { layout(height: number): void; ready(): void; ended(duration: string, error?: string): void };
};

export function createVoiceCall(host: CallHost) {
  let socket: WebSocket | undefined;
  let speaker: Speaker | undefined;
  let generationId: string | undefined;
  let turnId: string | undefined;
  let phase: Exclude<keyof typeof PHASE, 'speaking'> = 'connecting';
  let work: VoiceCallWork | undefined;
  let startedAt: number | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let returnFocus: HTMLElement | null = null;
  let restoreComposerFocus = false;
  const listeners = new Set<() => void>();
  const cachedHistory = new Map<string, VoiceHistoryMessage>();

  const button = (classes: string, label: string, run: () => void) => h(`button.btn.sm.${classes}`, { type: 'button', onclick: run }, label) as HTMLButtonElement;
  const phaseEl = h('span.voice-phase', { role: 'status' });
  const timeEl = h('span.voice-time', { 'aria-label': 'Call duration' });
  const workLabel = h('span.voice-work-label');
  const teamList = h('ul.voice-team', { 'aria-label': 'Team at work' });
  const workStrip = h('div.voice-work', {}, workLabel, teamList);
  const caption = h('p.voice-caption', { hidden: true, 'aria-label': 'Live caption' });
  const error = h('p.voice-error', { hidden: true, role: 'status' });
  const history = h('ul.voice-history-list', { 'aria-label': 'Narration history' });
  const historyPanel = h('div.voice-history-panel', { hidden: true });
  const historyEmpty = h('p.voice-history-empty', {}, 'No messages narrated yet.');
  const historyButton = button('ghost.voice-history-button', 'History', () => expandHistory(historyPanel.hasAttribute('hidden')));
  const stopButton = button('ghost.voice-stop', 'Stop speaking', () => cut(false));
  const replayButton = button('ghost.voice-replay', 'Replay last', () => {
    send({ t: 'replay' });
  });
  const interruptButton = button('accent.voice-interrupt', 'Interrupt', () => cut(true));
  const endButton = h('button.btn.sm.icon.voice-end', { type: 'button', title: 'Hang up', 'aria-label': 'Hang up', onclick: () => end() }, icon('phoneOff', 15));
  const answerButton = button('accent.voice-answer', 'Answer in Thread', () => host.answerOrchestrator());
  const input = h('input.input.voice-input', { type: 'text', placeholder: 'Type to the Orchestrator…', 'aria-label': 'Type a message to the Orchestrator', maxlength: '4000', enterkeyhint: 'send' }) as HTMLInputElement;
  const sendButton = h('button.btn.icon.sm.ghost.voice-send', { type: 'submit', 'aria-label': 'Send to the Orchestrator', title: 'Send (Enter)' }, icon('send', 15)) as HTMLButtonElement;
  const composer = h(
    'form.voice-type',
    {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const text = input.value.trim();
        if (text && !speaker?.speaking && startedAt !== undefined && send({ t: 'type', text })) input.value = '';
      },
    },
    input,
    sendButton,
  );
  const head = h('header.voice-head', {}, h('div.voice-titles', {}, h('span.voice-orb', { 'aria-hidden': 'true' }, icon('phone', 14)), h('b', {}, 'Orchestrator'), phaseEl, timeEl), endButton);
  historyPanel.append(
    historyEmpty,
    history,
    button('ghost.voice-thread', 'Open Thread', () => host.openOrchestrator()),
  );
  const body = h('div.voice-body', {}, h('div.voice-entry', {}, composer, interruptButton), h('div.voice-actions', {}, stopButton, replayButton, historyButton, answerButton), workStrip, caption, error, historyPanel);
  const dock = h('section.voice-dock', { hidden: true, tabindex: '-1', 'aria-label': 'Call with the Orchestrator' }, head, h('div.voice-content', {}, body));
  document.body.append(dock);
  const panel = host.panel;
  if (panel)
    new ResizeObserver(() => {
      if (!dock.hidden) panel.layout(head.getBoundingClientRect().height + body.getBoundingClientRect().height);
    }).observe(body);

  function notify(text: string) {
    error.textContent = text;
    error.hidden = !text;
  }

  function send(frame: VoiceClientMessage) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(frame));
    return true;
  }

  function cut(interrupt: boolean) {
    if (!generationId || !speaker?.speaking) return;
    const progress = speaker.progress();
    if (!interrupt && progress) send({ t: 'playback-progress', ...progress });
    const sent = interrupt ? send({ t: 'interrupt', generationId, ...(turnId ? { turnId } : {}), ...(progress ? { progress } : {}) }) : send({ t: 'stop-speaking', generationId });
    if (!sent) return;
    speaker.cut();
    input.focus({ preventScroll: true });
  }

  function expandHistory(open: boolean) {
    historyPanel.hidden = !open;
    historyButton.setAttribute('aria-expanded', String(open));
    if (open) send({ t: 'history' });
    clamp();
  }

  function showHistory(messages: VoiceHistoryMessage[], append = false) {
    if (!append) cachedHistory.clear();
    messages.forEach((message) => cachedHistory.set(message.messageId, message));
    historyEmpty.hidden = !!cachedHistory.size;
    replayButton.disabled = !cachedHistory.size;
    if (historyPanel.hidden) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.message : undefined;
    history.replaceChildren(
      ...Array.from(cachedHistory.values(), ({ messageId, sentences }, i) => {
        const label = sentences.map(({ text }) => text).join(' ');
        const replay = button('ghost.voice-history-replay', `Replay ${i + 1}`, () => {
          send({ t: 'replay', messageId });
        });
        replay.dataset.message = messageId;
        if (label) void (replay.setAttribute('aria-description', label), (replay.title = label));
        return h('li', {}, replay, h('span', {}, label));
      }),
    );
    if (focused)
      Array.from(history.querySelectorAll('button'))
        .find((btn) => btn.dataset.message === focused)
        ?.focus({ preventScroll: true });
  }

  function paintWork() {
    const limit = host.panel ? 2 : 4;
    workStrip.hidden = !work;
    workLabel.textContent = work?.label ?? '';
    workStrip.classList.toggle('paused', !!work?.paused);
    const team = work?.team ?? [];
    const more = Math.max(0, team.length - limit) + (work?.more ?? 0);
    const key = JSON.stringify([team, more]);
    if (teamList.dataset.key === key) return;
    teamList.dataset.key = key;
    teamList.hidden = !team.length && !more;
    teamList.replaceChildren(
      ...team.slice(0, limit).map(({ name, floor, doing }) => {
        const detail = [name, floor, doing].filter(Boolean).join(' · ');
        return h('li', { title: detail }, h('b', {}, name), floor ? h('span', {}, ` · ${floor}`) : null, doing ? h('span', {}, ` · ${doing}`) : null);
      }),
      ...(more ? [h('li', {}, `+${more} more`)] : []),
    );
  }

  function paint() {
    const audible = speaker?.speaking ?? false;
    const next = audible ? 'speaking' : phase;
    if (dock.dataset.phase !== next) {
      dock.dataset.phase = next;
      phaseEl.textContent = PHASE[next];
    }
    if (audible && !composer.hidden && composer.contains(document.activeElement)) restoreComposerFocus = true;
    composer.hidden = audible;
    interruptButton.hidden = !audible;
    stopButton.hidden = !audible;
    const ready = startedAt !== undefined;
    input.disabled = sendButton.disabled = historyButton.disabled = !ready;
    answerButton.hidden = !ready || (phase !== 'waiting' && host.mission()?.orchestrator.agent?.worker?.status !== 'needs_input');
    if (audible && restoreComposerFocus && document.activeElement === document.body) interruptButton.focus({ preventScroll: true });
    if (!audible && restoreComposerFocus) {
      if (document.activeElement === document.body || document.activeElement === interruptButton) input.focus({ preventScroll: true });
      restoreComposerFocus = false;
    }
  }

  function receive(frame: VoiceServerMessage) {
    switch (frame.t) {
      case 'started':
        startedAt = frame.startedAt;
        generationId = frame.generationId;
        speaker?.reset(generationId);
        phase = 'idle';
        clearTimeout(timeout);
        paintClock();
        paint();
        host.panel?.ready();
        if (host.panel || document.activeElement === dock) input.focus({ preventScroll: true });
        return;
      case 'state':
        phase = frame.phase;
        turnId = frame.turnId;
        work = frame.work;
        paintWork();
        paint();
        return;
      case 'playback-reset':
        generationId = frame.generationId;
        speaker?.reset(generationId);
        return;
      case 'sentence':
        speaker?.sentence(frame);
        return;
      case 'audio':
        void speaker?.audio(frame);
        return;
      case 'history':
        showHistory(frame.messages, frame.append);
        return;
      case 'error':
        notify(frame.text);
        return;
      case 'ended':
        end(frame.text, frame.failed);
        return;
      case 'message':
        return;
    }
  }

  const paintClock = () => {
    timeEl.textContent = startedAt === undefined ? '0:00' : CLOCK(Date.now() - startedAt);
  };

  function start() {
    if (socket) return input.focus({ preventScroll: true });
    const refuse = (message: string) => (host.panel ? host.panel.ended('0:00', message) : toast(message, 'warn'));
    if (!host.live()) return refuse('Connect to the office first.');
    const mission = host.mission()?.orchestrator;
    if (mission && !mission.settings.on) return refuse('Turn on the Orchestrator in Settings to start a call.');
    try {
      speaker = new Speaker({
        caption: (text) => {
          caption.hidden = !text;
          caption.textContent = text;
          paint();
          clamp();
        },
        progress: (progress) => {
          send({ t: 'playback-progress', ...progress });
        },
        error: notify,
      });
      socket = new WebSocket(ownerSocketUrl(VOICE_CALL_PATH, host.panel ? 'quick-call' : 'dashboard'));
    } catch {
      speaker?.close();
      speaker = undefined;
      return refuse('Couldn’t open the call.');
    }
    const current = socket;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    phase = 'connecting';
    work = undefined;
    input.value = '';
    historyPanel.hidden = true;
    historyButton.setAttribute('aria-expanded', 'false');
    showHistory([]);
    notify('');
    dock.hidden = false;
    paintClock();
    paintWork();
    paint();
    restorePlace();
    if (!host.panel) dock.focus({ preventScroll: true });
    clock = setInterval(paintClock, 1000);
    timeout = setTimeout(() => end('The office didn’t open the call. Try again.', true), 15_000);
    current.onopen = () => {
      if (socket === current) send({ t: 'start' });
    };
    current.onmessage = ({ data }) => {
      if (socket !== current || typeof data !== 'string') return;
      let frame: VoiceServerMessage;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (frame && typeof frame.t === 'string') receive(frame);
    };
    current.onclose = () => {
      if (socket === current) end('The call disconnected.', true);
    };
    listeners.forEach((fn) => fn());
  }

  function end(text?: string, failed = false) {
    if (!socket) return;
    const duration = startedAt === undefined ? '0:00' : CLOCK(Date.now() - startedAt);
    send({ t: 'end' });
    const closing = socket;
    socket = undefined;
    closing.close();
    speaker?.close();
    speaker = undefined;
    startedAt = generationId = turnId = undefined;
    clearInterval(clock);
    clearTimeout(timeout);
    const active = document.activeElement;
    dock.hidden = true;
    if (dock.contains(active) || active === document.body) returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
    restoreComposerFocus = false;
    listeners.forEach((fn) => fn());
    if (host.panel) host.panel.ended(duration, failed ? text : undefined);
    else toast(text || `Call ended · ${duration}`, failed ? 'warn' : 'info');
  }

  function place(x: number, y: number) {
    const r = dock.getBoundingClientRect();
    dock.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
    dock.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
    dock.classList.add('placed');
  }

  function unplace() {
    dock.classList.remove('placed');
    dock.style.removeProperty('left');
    dock.style.removeProperty('top');
  }

  function restorePlace() {
    if (host.panel || phone()) return unplace();
    const saved = read(DOCK_KEY).split(',').map(Number);
    if (saved.length === 2 && saved.every(Number.isFinite)) place(saved[0], saved[1]);
  }

  function clamp() {
    if (phone()) return unplace();
    if (dock.classList.contains('placed')) place(dock.getBoundingClientRect().left, dock.getBoundingClientRect().top);
  }

  head.addEventListener('pointerdown', (e) => {
    if (host.panel || phone() || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const { left, top } = dock.getBoundingClientRect();
    head.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => place(left + m.clientX - e.clientX, top + m.clientY - e.clientY);
    const done = () => {
      head.removeEventListener('pointermove', move);
      if (dock.classList.contains('placed')) remember(DOCK_KEY, `${dock.offsetLeft},${dock.offsetTop}`);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('lostpointercapture', done, { once: true });
  });
  window.addEventListener('resize', () => socket && clamp());
  window.addEventListener('pagehide', () => end());
  for (const event of ['pointerdown', 'keydown']) dock.addEventListener(event, () => speaker?.resume());
  dock.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || historyPanel.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    expandHistory(false);
    historyButton.focus({ preventScroll: true });
  });

  return {
    start,
    fold() {
      if (historyPanel.hidden) return;
      expandHistory(false);
      historyButton.focus({ preventScroll: true });
    },
    toggle: () => (socket ? end() : start()),
    get active() {
      return !!socket;
    },
    missionChanged() {
      if (socket) paint();
    },
    onChange(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
