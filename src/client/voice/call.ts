import { ORCHESTRATOR_ID, type MissionControlState } from '../../shared/mission-control';
import type { ClientMsg, ServerMsg } from '../../shared/protocol';
import { activityWords, declaredVoiceTools, VoiceRelay, type VoiceRelayEvent } from '../../shared/voice-relay';
import { formatCost, LiveUsageMeter, voiceCostAt, type LiveModelPrices, type LiveUsageMetadata, type VoiceTokens } from '../../shared/voice-cost';
import { stillWorkingLabel } from '../../shared/voice-wire';
import type { ThreadEntry } from '../../shared/worker-thread';
import type { Net } from '../net';
import { h, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { read, remember } from '../dashboard/storage';
import { level, Mic, Speaker, type MicError } from './audio';
import { LiveCall, LiveCallError } from './live';
const DOCK_KEY = 'droid-office:voice-dock';
/** A team worker's id on the Orchestrator's team, by name (case-insensitive); undefined when no such worker is on her team. */
export function teamWorkerId(state: MissionControlState | undefined, name: string): string | undefined {
  const wanted = name.trim().toLowerCase();
  return state?.orchestrator.team.find((m) => m.name.trim().toLowerCase() === wanted)?.id;
}
type TeamRequest = (msg: ClientMsg) => Promise<{ ok: boolean; error?: string }>;
/** The worker a voice call acts on: the relay's resolved id, checked against her team, or the name resolved here. */
function voiceWorkerId(state: MissionControlState | undefined, name: string, id?: string): string | undefined {
  if (id && state?.orchestrator.team.some((m) => m.id === id)) return id;
  return teamWorkerId(state, name);
}
/** Messages a team worker through the guarded voice protocol; an honest refusal when the name is off her team. */
export async function promptTeamWorker(request: TeamRequest, state: MissionControlState | undefined, name: string, text: string, id?: string): Promise<string | undefined> {
  const workerId = voiceWorkerId(state, name, id);
  if (!workerId) return `No worker named ${name.trim() || 'that'} is on my team.`;
  const r = await request({ t: 'voice.prompt', workerId, prompt: text.slice(0, 20000) });
  return r.ok ? undefined : (r.error ?? 'The office refused it.');
}
/** Stops a team worker's turn through the guarded voice protocol; an honest refusal when the name is off her team. */
export async function stopTeamWorker(request: TeamRequest, state: MissionControlState | undefined, name: string, id?: string): Promise<string | undefined> {
  const workerId = voiceWorkerId(state, name, id);
  if (!workerId) return `No worker named ${name.trim() || 'that'} is on my team.`;
  const r = await request({ t: 'voice.stop', workerId });
  return r.ok ? undefined : (r.error ?? 'The office refused it.');
}
/** One page of a worker's Thread over the companion protocol; the office's refusal is the rejection. */
export function fetchWorkerThreadPage(net: Pick<Net, 'onMessage' | 'send'>, workerId: string, before?: number): Promise<Extract<ServerMsg, { t: 'thread.snapshot' }>> {
  const request = `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => void (off(), reject(new Error('The office didn’t send the thread.'))), 10_000);
    const off = net.onMessage((m: ServerMsg) => {
      if (m.t !== 'thread.snapshot' || m.workerId !== workerId || m.request !== request) return;
      void (clearTimeout(timer), off());
      if (m.error) reject(new Error(m.error));
      else resolve(m);
    });
    if (!net.send({ t: 'thread.read', workerId, request, ...(before !== undefined ? { before } : {}) })) void (clearTimeout(timer), off(), reject(new Error('Disconnected from the office.')));
  });
}
export type CallHost = {
  net: Net;
  mission(): MissionControlState | undefined;
  live(): boolean;
  openOrchestrator(): void;
  /** Opens the Orchestrator's pane at its answer sheet. */
  answerOrchestrator(): void;
  /** Opens Settings at the card that fixes a missing Gemini key. */
  geminiSettings(): void;
  /** In Quick Send the dock is the entire window. Its host owns resizing and dismissal. */
  panel?: { fold(expanded: boolean): void; ended(duration: string, error?: string, cost?: string): void };
};
type Phase = 'connecting' | 'listening' | 'hearing' | 'speaking' | 'working' | 'waiting' | 'reconnecting';
type Who = 'you' | 'gemini' | 'note' | 'reply';
type Line = { who: Who; text: string; el: HTMLElement };
const MIC_WORDS: Record<MicError, string> = {
  denied: 'Microphone access is blocked. Allow it for this site in the browser’s address bar, then call again.',
  missing: 'No microphone found. Plug one in, then call again.',
  insecure: 'Calls need a secure page (HTTPS or localhost) for the microphone.',
  failed: 'The microphone couldn’t start.',
};
const PHASE_WORDS: Record<Phase, string> = {
  connecting: 'Connecting…',
  listening: 'Listening',
  hearing: 'Hearing you',
  speaking: 'Gemini is speaking',
  working: 'Orchestrator is working',
  waiting: 'Waiting on you',
  reconnecting: 'Reconnecting…',
};
/** A phase shows at least this long, so the header doesn't flicker between turns. */
const PHASE_HOLD_MS = 800;
/** Mic level that counts as the owner talking, how long it must last, and how long hearing lingers after. */
const VOICE_LEVEL = 0.04;
const VOICE_ONSET_MS = 150;
const VOICE_TAIL_MS = 500;
/** Final reports kept for an unreachable office. */
const MAX_UNSENT = 20;
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** Elapsed work in coarse words, so the dock has one ticking clock. */
const lasted = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m`);
const phone = () => window.matchMedia('(max-width: 560px)').matches;
/** Replies are written for the Thread: the card shows them without markdown punctuation. */
const plain = (md: string) =>
  md
    .replace(/```[\w-]*\n?/g, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/:\n\n(?=\s*(?:\d+\.|[-*•]) )/g, ':\n')
    .replace(/\n\n(?=\s*(?:\d+\.|[-*•]) )/g, '\n')
    .trim();
/** Calls in other tabs of this browser: starting one ends the rest, so only one speaks the Orchestrator's replies. */
let tabs: BroadcastChannel | null | undefined;
function tabChannel(): BroadcastChannel | null {
  if (tabs !== undefined) return tabs;
  try {
    tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('droid-office:voice-call');
  } catch {
    tabs = null;
  }
  return tabs;
}
const tabId = Math.random().toString(36).slice(2);
/** The voice call with the Orchestrator: Gemini Live hears the owner and relays to it. One per companion. */
export function createVoiceCall(host: CallHost) {
  let call: LiveCall | undefined;
  let mic: Mic | undefined;
  let speaker: Speaker | undefined;
  let relay: VoiceRelay | undefined;
  let phase: Phase = 'connecting';
  let shown: { phase: Phase; at: number } = { phase: 'connecting', at: 0 };
  let startedAt = 0;
  let callId = '';
  let meter = new LiveUsageMeter();
  /** The model and rates of the session the call started on: the dock prices by them and reports name the model. */
  let minted: { model: string; prices?: LiveModelPrices } | undefined;
  let workingSince = 0;
  let micLevel = 0;
  let loudFrom = 0;
  let voiceAt = 0;
  let heardAt = 0;
  let ownerAt = 0;
  let noMic = false;
  /** Gemini is reading out a reply or question the dock already shows: its words don't repeat it in the transcript. */
  let relaying: 'reply' | 'question' | undefined;
  /** A reply or question is on its way to Gemini (since when): its reading starts once the transport hands it over. */
  let relayDue: { what: 'reply' | 'question'; at: number } | undefined;
  /** The transcript follows new lines unless the owner scrolled up to read. */
  let pinned = true;
  let raf = 0;
  let tick: ReturnType<typeof setInterval> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let lines: Line[] = [];
  /** The transcript line of the reply the card shows, hidden until a newer reply takes the card. */
  let current: HTMLElement | undefined;
  /** The streaming line of each speaker until their turn ends. */
  const open: Partial<Record<'you' | 'gemini', Line>> = {};
  let expanded = true;
  let returnFocus: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const orbIcon = h('span.voice-orb-core', {}, icon('phone', 14));
  const orb = h('span.voice-orb', { 'aria-hidden': 'true' }, h('span.voice-orb-ring'), orbIcon);
  const phaseEl = h('span.voice-phase');
  const timeEl = h('span.voice-time', host.panel ? {} : { 'aria-hidden': 'true' });
  const costEl = h('span.voice-cost', { title: 'Estimated Gemini Live cost at paid-tier rates', 'aria-label': 'Estimated call cost' });
  const say = h('div.wt-sr-only', { role: 'status', 'aria-live': 'polite' });
  const announce = (text: string) => void ((say.textContent = ''), requestAnimationFrame(() => (say.textContent = text)));
  const roundBtn = (cls: string, run: () => void) => h(`button.btn.icon.voice-round.${cls}`, { type: 'button', onclick: run }) as HTMLButtonElement;
  const muteBtn = roundBtn('voice-mute', () => setMuted(!mic?.muted));
  const endBtn = h('button.btn.icon.voice-round.voice-end', { type: 'button', title: 'End call', 'aria-label': 'End call', onclick: () => end() }, icon('phoneOff', 18));
  const miniMute = roundBtn('sm.voice-mini-mute', () => setMuted(!mic?.muted));
  const miniEnd = h('button.btn.icon.voice-round.sm.voice-mini-end', { type: 'button', title: 'End call', 'aria-label': 'End call', onclick: () => end() }, icon('phoneOff', 14));
  const foldBtn = h('button.btn.icon.sm.ghost.voice-fold', { type: 'button', onclick: () => fold(!expanded) }) as HTMLButtonElement;
  /** Moves the dock aside so the Orchestrator's pane is in view. */
  const toPane = () => void (fold(false), host.openOrchestrator());
  // The latest reply sits just above the type box; the transcript scrolls above it.
  const heroLabel = h('span.voice-hero-label');
  const heroText = h('div.voice-hero-text');
  const moreBtn = h('button.btn.ghost.sm.voice-more', { type: 'button', hidden: true, onclick: () => showMore(hero.getAttribute('data-open') !== 'true') }) as HTMLButtonElement;
  const threadBtn = h('button.btn.ghost.sm.voice-thread', { type: 'button', title: 'Open the Orchestrator’s Thread', onclick: toPane }, 'Open Thread');
  const hero = h('div.voice-hero', { hidden: true }, h('div.voice-hero-head', {}, heroLabel, threadBtn), heroText, moreBtn);
  // A narrower dock clips more of the reply: offer Show more again.
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => void (hero.hidden || hero.getAttribute('data-open') === 'true' || showMore(false))).observe(heroText);
  const hint = h('p.voice-empty', {}, 'Say what you want done. Gemini passes it to the Orchestrator and reads you the reply.');
  // What the Orchestrator and its team are doing right now.
  const workLabel = h('span.voice-work-label');
  const workTime = h('span.voice-work-time');
  const teamList = h('ul.voice-team', { 'aria-label': 'Team at work' });
  const work = h('div.voice-work', { hidden: true }, h('div.voice-work-head', {}, h('span.voice-spinner', { 'aria-hidden': 'true' }), workLabel, workTime), teamList);
  // What the Orchestrator asks: the loudest thing in the dock, answered in its pane.
  const needsQuestion = h('p.voice-needs-question');
  const needsOptions = h('p.voice-needs-options');
  const needs = h(
    'div.voice-needs',
    { hidden: true, role: 'group', 'aria-label': 'The Orchestrator needs your answer' },
    h('span.voice-needs-eyebrow', {}, 'Needs your answer'),
    needsQuestion,
    needsOptions,
    h('button.btn.sm.accent.voice-needs-open', { type: 'button', onclick: () => void (fold(false), host.answerOrchestrator()) }, 'Answer it'),
  );
  // The log is read on demand: replies and notes are announced once, through the status region.
  const transcript = h('div.voice-transcript', { role: 'log', 'aria-live': 'off', 'aria-label': 'Call transcript' });
  transcript.addEventListener('scroll', () => void (pinned = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 24), { passive: true });
  const input = h('input.input.voice-input', { type: 'text', placeholder: 'Type to the Orchestrator…', 'aria-label': 'Type a message to the Orchestrator', maxlength: '4000', enterkeyhint: 'send' }) as HTMLInputElement;
  const typeForm = h(
    'form.voice-type',
    {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text || !relay) return;
        // The Orchestrator takes nothing else until its question is answered: keep the text and point at the question.
        if (waitingOnOwner()) {
          if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
            needs.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' }], { duration: 240 });
          return announce('Answer the question above first.');
        }
        // The owner's words show at once, sent or not; Gemini's sentence in progress carries on.
        void ((ownerAt = Date.now()), (input.value = ''), delete open.you, (pinned = true));
        addLine('you', text, 'You · typed').el.dataset.tone = 'sent';
        void relay.typed(text);
      },
    },
    input,
    h('button.btn.icon.sm.ghost.voice-send', { type: 'submit', 'aria-label': 'Send to the Orchestrator', title: 'Send to the Orchestrator (Enter)' }, icon('send', 14)),
  );
  const dock = h(
    'section.voice-dock',
    { hidden: true, tabindex: '-1', 'aria-label': 'Call with the Orchestrator' },
    h('span.voice-grabber', { 'aria-hidden': 'true' }),
    h(
      'header.voice-head',
      {},
      orb,
      h('div.voice-titles', {}, h('b', {}, 'Orchestrator'), h('div.voice-sub', {}, phaseEl, h('span.voice-dot', { 'aria-hidden': 'true' }, '·'), timeEl, h('span.voice-dot.voice-cost-dot', { 'aria-hidden': 'true' }, '·'), costEl)),
      h('div.voice-mini', {}, miniMute, miniEnd),
      foldBtn,
    ),
    h('div.voice-body', {}, needs, work, hint, transcript, hero, typeForm),
    h('footer.voice-controls', {}, muteBtn, endBtn),
    say,
  );
  document.body.append(dock);
  // The dock moves by its header and keeps its place for the next call. Phones get a bottom sheet instead.
  const head = dock.querySelector<HTMLElement>('.voice-head')!;
  if (host.panel)
    head.addEventListener('click', (e) => {
      if (!expanded && !(e.target as HTMLElement).closest('button')) fold(true);
    });
  const place = (x: number, y: number) => {
    const r = dock.getBoundingClientRect();
    const left = Math.min(Math.max(8, x), window.innerWidth - r.width - 8);
    const top = Math.min(Math.max(8, y), window.innerHeight - r.height - 8);
    void (dock.style.setProperty('left', `${left}px`), dock.style.setProperty('top', `${top}px`), dock.classList.add('placed'));
  };
  const unplace = () => void (dock.classList.remove('placed'), ['left', 'top', 'bottom'].forEach((k) => dock.style.removeProperty(k)));
  const restorePlace = () => {
    const saved = read(DOCK_KEY).split(',').map(Number);
    if (!phone() && saved.length === 2 && saved.every(Number.isFinite)) place(saved[0], saved[1]);
    else unplace();
  };
  /** Keeps a placed dock inside the window after it changes size. */
  const clamp = () => {
    if (host.panel || phone()) return unplace();
    if (dock.classList.contains('placed')) place(dock.getBoundingClientRect().left, dock.getBoundingClientRect().top);
  };
  head.addEventListener('pointerdown', (e) => {
    if (host.panel || e.button !== 0 || phone() || (e.target as HTMLElement).closest('button')) return;
    const r = dock.getBoundingClientRect();
    const [dx, dy] = [e.clientX - r.left, e.clientY - r.top];
    head.setPointerCapture(e.pointerId);
    dock.classList.add('dragging');
    const move = (m: PointerEvent) => place(m.clientX - dx, m.clientY - dy);
    const up = () => {
      void (head.removeEventListener('pointermove', move), head.removeEventListener('pointerup', up), head.removeEventListener('pointercancel', up), dock.classList.remove('dragging'));
      const r2 = dock.getBoundingClientRect();
      if (dock.classList.contains('placed')) remember(DOCK_KEY, `${Math.round(r2.left)},${Math.round(r2.top)}`);
    };
    void (head.addEventListener('pointermove', move), head.addEventListener('pointerup', up), head.addEventListener('pointercancel', up));
  });
  // Phones: swipe the sheet down by its grabber or header to fold it.
  dock.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (host.panel || !phone() || !expanded || !t.closest('.voice-head, .voice-grabber') || t.closest('button')) return;
    const y = e.clientY;
    t.setPointerCapture(e.pointerId);
    t.addEventListener('pointerup', (u) => void (u.clientY - y > 48 && fold(false)), { once: true });
  });
  head.addEventListener('dblclick', (e) => {
    if (host.panel || (e.target as HTMLElement).closest('button')) return;
    void (remember(DOCK_KEY, ''), unplace());
  });
  window.addEventListener('resize', () => void (dock.hidden || clamp()));
  dock.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (expanded) void (e.preventDefault(), e.stopPropagation(), fold(false));
  });
  function fold(show: boolean) {
    void ((expanded = show), paint(), clamp());
    (expanded ? dock : foldBtn).focus({ preventScroll: true });
    host.panel?.fold(show);
  }
  const follow = () => void (pinned && (transcript.scrollTop = transcript.scrollHeight));
  // A card appearing below shrinks the transcript: keep its newest line in view.
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(follow).observe(transcript);
  function addLine(who: Who, text: string, label?: string) {
    const labels: Record<Who, string> = { you: 'You', gemini: 'Gemini', note: 'Call', reply: 'Orchestrator' };
    const el = h(`div.voice-line.${who}`, {}, h('span.voice-who', {}, label ?? labels[who]), h('span.voice-text', {}, text));
    const line: Line = { who, text, el };
    lines.push(line);
    if (lines.length > 80) lines.shift()?.el.remove();
    void (transcript.append(el), follow(), paintEmpty());
    return line;
  }
  /** Streams transcription into that speaker's open line, even when a note landed after it. */
  function stream(who: 'you' | 'gemini', chunk: string) {
    const line = open[who];
    if (line?.el.isConnected) {
      line.text += chunk;
      line.el.querySelector('.voice-text')!.textContent = line.text.trim();
      return void follow();
    }
    if (chunk.trim()) open[who] = addLine(who, chunk.trimStart());
  }
  const closeTurn = () => void (delete open.you, delete open.gemini);
  let replyCount = 0;
  function setHero(text: string, update: boolean) {
    const label = update ? 'Update' : 'Reply';
    // The reply takes its place in the transcript now, hidden while the card shows it.
    current?.classList.remove('current');
    const el = addLine('reply', plain(text), `Orchestrator · ${label}`).el;
    const id = `voice-reply-${++replyCount}`;
    el.querySelector('.voice-text')!.id = id;
    void (el.classList.add('folded', 'current'), el.setAttribute('role', 'button'), el.setAttribute('tabindex', '0'), el.setAttribute('aria-expanded', 'false'));
    void (el.setAttribute('aria-label', `Earlier ${label.toLowerCase()} from the Orchestrator`), el.setAttribute('aria-describedby', id));
    const toggle = () => el.setAttribute('aria-expanded', String(!el.classList.toggle('folded')));
    void (el.addEventListener('click', toggle), el.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle())));
    current = el;
    void ((heroLabel.textContent = label), (heroText.textContent = plain(text)), (hero.hidden = false), showMore(false));
    announce(`${update ? 'Update' : 'Reply'} from the Orchestrator: ${plain(text).slice(0, 280)}`);
    paintEmpty();
  }
  function showMore(on: boolean) {
    hero.setAttribute('data-open', String(on));
    requestAnimationFrame(() => {
      const clipped = heroText.scrollHeight > heroText.clientHeight + 1;
      void ((moreBtn.hidden = !on && !clipped), (moreBtn.textContent = on ? 'Show less' : 'Show more'), moreBtn.setAttribute('aria-expanded', String(on)));
    });
  }
  const paintEmpty = () => void (hint.hidden = lines.length > 0 || !hero.hidden);
  function note(text: string, tone: 'sent' | 'warn' | 'info' = 'info') {
    const line = addLine('note', text, tone === 'sent' ? 'Sent' : 'Call');
    line.el.dataset.tone = tone;
    if (tone === 'warn') announce(text);
  }
  /**
   * Gemini's next words are its reading of what the dock shows only when it answers at once. Thinking in the
   * background, it may speak a filler or an earlier answer first, and those words belong in the transcript.
   */
  const readingDue = (what: 'reply' | 'question') => (call?.delivery === 'scheduled' ? { what, at: Date.now() } : undefined);
  function relayEvent(e: VoiceRelayEvent) {
    if (e.kind === 'sent') {
      if (!e.typed) note(e.text, 'sent');
    } else if (e.kind === 'refused') note(e.text, 'warn');
    else if (e.kind === 'replied') void (setHero(e.text, e.update), closeTurn(), (relayDue = readingDue('reply')));
    else if (e.kind === 'asking') relayDue = readingDue('question');
    else if (e.kind === 'stopped') note('Stopped the Orchestrator’s turn.', 'warn');
    else if (e.kind === 'working') workingSince = Date.now();
    paint();
  }
  function readPage(before?: number): Promise<Extract<ServerMsg, { t: 'thread.snapshot' }>> {
    const request = `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => void (off(), reject(new Error('The office didn’t send the thread.'))), 10_000);
      const off = host.net.onMessage((m: ServerMsg) => {
        if (m.t !== 'thread.snapshot' || m.workerId !== ORCHESTRATOR_ID || m.request !== request) return;
        void (clearTimeout(timer), off());
        if (m.error) reject(new Error(m.error));
        else resolve(m);
      });
      if (!host.net.send({ t: 'thread.read', workerId: ORCHESTRATOR_ID, request, before })) void (clearTimeout(timer), off(), reject(new Error('Disconnected from the office.')));
    });
  }
  async function readThread(after?: number): Promise<readonly ThreadEntry[]> {
    const live = call;
    let page = await readPage();
    if (after === undefined) return page.entries;
    const pages = [page.entries];
    const session = page.sessionId;
    while (live === call && page.hasMore && page.entries.length && page.entries[0].seq > after + 1) {
      const before = page.entries[0].seq;
      page = await readPage(before);
      if (page.sessionId !== session || (page.entries.at(-1)?.seq ?? Infinity) >= before) throw new Error('The Orchestrator’s conversation changed.');
      pages.push(page.entries);
    }
    return pages.reverse().flat();
  }
  const action = async (msg: ClientMsg) => {
    const r = await host.net.request(msg);
    return r.ok ? undefined : (r.error ?? 'The office refused it.');
  };
  /** While a call is live, the office marks replies read and the Orchestrator asks questions in its replies. */
  const tellOffice = (on: boolean) => host.net.send({ t: 'orchestrator.voice', on });
  const estimatedCost = () => formatCost(voiceCostAt(minted?.prices, meter.tokens));
  type Usage = { call: string; model?: string; startedAt: number; endedAt?: number; turns: number; tokens: VoiceTokens };
  /** Hung-up calls whose final report couldn't reach the office: sent once it is back. */
  let unsent: Usage[] = [];
  // Lengths, not clock times, so the office places the call on its own clock.
  const usageMsg = (u: Usage): ClientMsg => ({
    t: 'voice.usage',
    call: u.call,
    elapsed: Date.now() - u.startedAt,
    turns: u.turns,
    tokens: u.tokens,
    ...(u.endedAt === undefined ? {} : { duration: u.endedAt - u.startedAt }),
    ...(u.model ? { model: u.model } : {}),
  });
  const usageNow = (): Usage => ({ call: callId, ...(minted ? { model: minted.model } : {}), startedAt, turns: meter.turns, tokens: { ...meter.tokens } });
  /** Reports totals, not deltas: a report lost with the office connection is made up by the next one. */
  const reportUsage = () => void (callId && startedAt && host.net.send(usageMsg(usageNow())));
  const reportFinal = () => {
    const u = { ...usageNow(), endedAt: Date.now() };
    if (!host.net.send(usageMsg(u))) unsent = [...unsent, u].slice(-MAX_UNSENT);
  };
  host.net.onStatus((up) => {
    if (!up) return;
    if (startedAt) void (tellOffice(true), reportUsage());
    unsent = unsent.filter((u) => !host.net.send(usageMsg(u)));
  });
  const waitingOnOwner = () => host.mission()?.orchestrator.agent?.worker?.status === 'needs_input';
  function livePhase(): Phase {
    if (phase === 'connecting' || phase === 'reconnecting') return phase;
    if (speaker?.speaking) return 'speaking';
    const now = Date.now();
    if (!mic?.muted && (now - voiceAt < VOICE_TAIL_MS || now - heardAt < VOICE_TAIL_MS)) return 'hearing';
    if (waitingOnOwner()) return 'waiting';
    if (relay?.working || (relay?.waiting ?? 0) > 0) return 'working';
    return 'listening';
  }
  /** The phase the header shows: it holds each one a moment so short gaps between turns don't flash. */
  function computePhase(): Phase {
    const next = livePhase();
    const now = Date.now();
    const urgent = next === 'connecting' || next === 'reconnecting' || shown.phase === 'connecting' || shown.phase === 'reconnecting';
    if (next !== shown.phase && (urgent || now - shown.at >= PHASE_HOLD_MS)) shown = { phase: next, at: now };
    return shown.phase;
  }
  function frame() {
    raf = requestAnimationFrame(frame);
    const p = computePhase();
    const lvl = p === 'speaking' ? (speaker?.level() ?? 0) : mic?.muted ? 0 : micLevel;
    dock.style.setProperty('--voice-level', lvl.toFixed(3));
    if (dock.dataset.phase !== p) paint();
  }
  function paintNeeds() {
    const ask = host.mission()?.orchestrator.agent?.worker;
    const asks = ask?.status === 'needs_input' ? ask.ask : undefined;
    needs.hidden = !asks;
    if (!asks) return;
    if (asks.kind === 'permission') void ((needsQuestion.textContent = `It wants permission to use ${asks.tool}${asks.command ? `: ${asks.command}` : ''}`), (needsOptions.textContent = ''));
    else {
      const [first, ...more] = asks.questions;
      needsQuestion.textContent = `${first?.question ?? 'It has a question for you.'}${more.length ? ` (+${more.length} more)` : ''}`;
      needsOptions.textContent = first?.options.length ? first.options.join(' · ') : '';
    }
    needsOptions.hidden = !needsOptions.textContent;
  }
  function paintWork() {
    const o = host.mission()?.orchestrator;
    paintNeeds();
    const team = (o?.team ?? []).filter((m) => m.status === 'working' || m.status === 'starting');
    const limit = host.panel ? 2 : 4;
    const asked = (relay?.waiting ?? 0) > 0;
    const busy = !!relay?.working || asked;
    work.hidden = !busy && !team.length;
    if (work.hidden) return;
    const paused = waitingOnOwner();
    work.classList.toggle('paused', paused);
    workLabel.textContent = paused ? 'Paused until you answer' : busy ? (asked ? 'Working on your request' : 'Working on an update') : stillWorkingLabel(team.map((m) => m.name));
    workTime.textContent = busy && workingSince ? lasted(Date.now() - workingSince) : '';
    const key = team.map((m) => `${m.id}${m.activity}${m.title}`).join('|');
    if (teamList.dataset.key === key) return;
    teamList.dataset.key = key;
    teamList.replaceChildren(
      ...team.slice(0, limit).map((m) => {
        const doing = activityWords(m.activity) ?? (m.status === 'starting' ? 'Starting' : undefined);
        return h('li', {}, h('b', {}, m.name), h('span.voice-team-floor', {}, ` · ${m.floorName}`), doing ? h('span.voice-team-doing', {}, ` — ${doing}`) : null);
      }),
      ...(team.length > limit ? [h('li.voice-team-more', {}, `and ${team.length - limit} more`)] : []),
    );
  }
  function paint() {
    const p = computePhase();
    dock.dataset.phase = p;
    dock.classList.toggle('folded', !expanded);
    const muted = !!mic?.muted;
    const reading = p === 'speaking' ? relaying : undefined;
    void (dock.classList.toggle('muted', muted), dock.classList.toggle('no-mic', noMic), dock.classList.toggle('relaying', !!reading));
    const quiet = p === 'listening' || p === 'hearing';
    phaseEl.textContent = noMic && quiet ? 'Mic off · type to talk' : muted && quiet ? 'Muted' : reading ? `Reading the ${reading}` : PHASE_WORDS[p];
    const ask = waitingOnOwner();
    input.placeholder = ask ? 'Answer the question above first' : 'Type to the Orchestrator…';
    dock.classList.toggle('asking', ask);
    timeEl.textContent = startedAt ? clock(Date.now() - startedAt) : '';
    costEl.textContent = startedAt ? estimatedCost() : '';
    costEl.hidden = !startedAt;
    if (host.panel && !expanded) {
      if (quiet && noMic) phaseEl.textContent = 'Mic off';
      else if (p === 'working') phaseEl.textContent = 'Working';
      else if (p === 'speaking') phaseEl.textContent = reading ? 'Reading' : 'Speaking';
    }
    // Muted shows on the mute button; the orb says mic-off only when there is no mic at all.
    const orbGlyph = noMic && quiet ? 'micOff' : 'phone';
    if (orbIcon.dataset.glyph !== orbGlyph) void (orbIcon.replaceChildren(icon(orbGlyph, 14)), (orbIcon.dataset.glyph = orbGlyph));
    for (const b of [muteBtn, miniMute]) {
      void (b.replaceChildren(icon(muted ? 'micOff' : 'mic', b === muteBtn ? 18 : 14)), b.setAttribute('aria-pressed', String(muted)), b.setAttribute('aria-label', muted ? 'Unmute' : 'Mute'), (b.title = muted ? 'Unmute (M)' : 'Mute (M)'));
    }
    void (foldBtn.replaceChildren(icon('chevron', 13)),
    foldBtn.setAttribute('aria-expanded', String(expanded)),
    foldBtn.setAttribute('aria-label', expanded ? 'Minimize the call' : 'Expand the call'),
    (foldBtn.title = `${foldBtn.getAttribute('aria-label')} (Esc)`));
    paintWork();
  }
  function setMuted(on: boolean) {
    if (!mic) return;
    void ((mic.muted = on), announce(on ? 'Muted' : 'Unmuted'), paint());
  }
  async function start() {
    if (call) return void (fold(true), dock.focus({ preventScroll: true }));
    const refuse = (text: string) => (host.panel ? host.panel.ended('0:00', text) : toast(text, 'warn'));
    if (!host.live()) return void refuse('Connect to the office first.');
    const mission = host.mission()?.orchestrator;
    if (mission && !mission.settings.on) return void refuse('The Orchestrator is off. Turn it on in Settings → Orchestrator to call it.');
    tabChannel()?.postMessage({ t: 'call', from: tabId });
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void ((lines = []), (current = undefined), closeTurn(), transcript.replaceChildren(), (hero.hidden = true), (heroText.textContent = ''), (phase = 'connecting'), (shown = { phase: 'connecting', at: 0 }));
    startedAt = 0;
    callId = `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    meter = new LiveUsageMeter();
    minted = undefined;
    workingSince = 0;
    ownerAt = 0;
    voiceAt = 0;
    noMic = false;
    relaying = relayDue = undefined;
    pinned = true;
    expanded = true;
    void ((dock.hidden = false), restorePlace(), paintEmpty(), paint(), dock.focus({ preventScroll: true }));
    raf = requestAnimationFrame(frame);
    tick = setInterval(paint, 1000);
    // Both audio contexts need the click, but the microphone permission prompt waits for a connected call.
    speaker = new Speaker();
    const capture = (mic = new Mic());
    const live = new LiveCall({
      ready: (resumed) => {
        void ((phase = 'listening'), relay?.reconnected(), paint());
        if (resumed) return void note('Reconnected. The conversation carries on.');
        void ((minted = live.session && { model: live.session.model, prices: live.session.prices }),
        (startedAt = Date.now()),
        tellOffice(true),
        speaker?.chime(),
        announce('Call connected. Say what you want done.'),
        relay?.started(),
        listeners.forEach((fn) => fn()));
      },
      audio: (pcm) => speaker?.play(pcm),
      heard: (text) => void ((heardAt = ownerAt = Date.now()), (pinned = true), stream('you', text)),
      // While Gemini reads out a reply or question the dock shows, its words would only repeat it: the whole turn
      // that starts once the transport hands it over.
      said: (text) => {
        if (relayDue && live.handedAt >= relayDue.at) void ((relaying = relayDue.what), (relayDue = undefined), paint());
        if (!relaying) stream('gemini', text);
      },
      turnEnded: () => void (meter.turnEnded(), reportUsage(), closeTurn(), relaying && ((relaying = undefined), paint())),
      interrupted: () => {
        speaker?.interrupt();
        // A barge-in before Gemini read a word sends the reply again: only that re-send is its reading.
        if (relayDue && !relaying) relayDue.at = Date.now() + 1;
      },
      toolCall: (calls) => relay?.toolCall(calls),
      // The mic's own voice detection: Gemini's transcript of the owner arrives only once they finish.
      talking: () => !mic?.muted && Date.now() - voiceAt < 1_200,
      toolCancelled: (ids) => relay?.cancelled(ids),
      usage: (usage: LiveUsageMetadata) => void (meter.usage(usage), paint()),
      reconnecting: () => void ((phase = 'reconnecting'), announce('Reconnecting the call…'), paint()),
      ended: (error) => stop(error ?? 'The call ended.', true),
    });
    call = live;
    relay = new VoiceRelay({
      // Typed text is the owner's exact words: only speech carries the hint about transcription slips.
      prompt: (text, typed) => action({ t: 'orchestrator.prompt', prompt: text, voice: true, ...(typed ? { typed } : {}) }),
      interrupt: () => action({ t: 'orchestrator.interrupt' }),
      readThread,
      readWorkerThread: async (name, id) => {
        const workerId = voiceWorkerId(host.mission(), name, id);
        if (!workerId) return `No worker named ${name} is on my team.`;
        try {
          return (await fetchWorkerThreadPage(host.net, workerId)).entries;
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      },
      messageWorker: (name, text, id) => promptTeamWorker((m) => host.net.request(m), host.mission(), name, text, id),
      stopWorker: (name, id) => stopTeamWorker((m) => host.net.request(m), host.mission(), name, id),
      mission: host.mission,
      respond: (responses) => live.respond(responses),
      update: (text) => live.sendText(text),
      tools: () => live.session?.tools ?? declaredVoiceTools(live.session?.setup),
      ownerInputAt: () => ownerAt,
      handedAt: () => live.untrustedAt,
      event: relayEvent,
    });
    try {
      await live.start();
    } catch (err) {
      if (call !== live) return;
      const noKey = err instanceof LiveCallError && err.noKey;
      if (noKey) host.geminiSettings();
      stop(noKey ? 'Calls need a Gemini API key. Add one under Settings → Voice calls.' : err instanceof Error ? err.message : 'The call couldn’t start.', true);
      return;
    }
    if (call !== live) return;
    const error = await capture.open((pcm) => {
      if (call !== live) return;
      const lvl = level(pcm);
      micLevel = micLevel * 0.6 + lvl * 0.4;
      const now = Date.now();
      if (lvl > VOICE_LEVEL) {
        loudFrom ||= now;
        if (now - loudFrom >= VOICE_ONSET_MS) voiceAt = now;
      } else loudFrom = 0;
      live.sendAudio(pcm);
    });
    if (call !== live) return capture.close();
    if (error) {
      // Listen and type instead. Gemini closes a call that hears nothing for a while, so keep it alive.
      void (capture.close(), (mic = undefined));
      const reason = host.panel && error === 'denied' ? 'Allow Droid Quick Send in System Settings → Privacy & Security → Microphone, then call again.' : MIC_WORDS[error];
      note(`${reason} You can still listen and type below.`, 'warn');
      keepAlive = setInterval(() => call?.sendAudio(new Int16Array(1600)), 30_000);
      noMic = true;
    }
    paint();
  }
  function stop(why?: string, failed = false) {
    if (!call) return;
    const wasLive = !!startedAt;
    const duration = clock(wasLive ? Date.now() - startedAt : 0);
    if (wasLive) {
      // The latest report also stands for a turn cut short by hanging up.
      meter.turnEnded();
      reportFinal();
      tellOffice(false);
    }
    const usd = wasLive ? voiceCostAt(minted?.prices, meter.tokens) : undefined;
    const cost = usd === undefined ? undefined : formatCost(usd);
    const told = wasLive ? ` · ${duration}${cost ? ` · ${cost}` : ''}` : '';
    void (relay?.close(), call?.close(), mic?.close(), speaker?.close(), cancelAnimationFrame(raf), clearInterval(tick), clearInterval(keepAlive));
    void ((call = undefined), (mic = undefined), (speaker = undefined), (relay = undefined), (startedAt = 0), (noMic = false), (dock.hidden = true), listeners.forEach((fn) => fn()));
    if (dock.contains(document.activeElement) || document.activeElement === document.body) returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
    if (host.panel) host.panel.ended(duration, why, cost);
    else if (why) toast(`${why}${told}`, failed ? 'warn' : 'info');
    else if (wasLive) toast(`Call ended${told}. The Orchestrator keeps working on anything you asked.`, 'info');
  }
  function end() {
    stop();
  }
  tabChannel()?.addEventListener('message', (e: MessageEvent<{ t?: string; from?: string }>) => {
    if (call && e.data?.t === 'call' && e.data.from !== tabId) stop('This call ended: you started one in another tab.');
  });
  window.addEventListener('keydown', (e) => {
    if (!call || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === 'm' || e.key === 'M') void (e.preventDefault(), setMuted(!mic?.muted));
  });
  window.addEventListener('pagehide', () => stop());
  return {
    start,
    end,
    fold,
    toggle: () => (call ? end() : void start()),
    get active() {
      return !!call;
    },
    /** Feed every Mission Control change. */
    missionChanged() {
      relay?.missionChanged();
      if (call) paint();
    },
    onChange(fn: () => void) {
      return listeners.add(fn), () => listeners.delete(fn);
    },
  };
}
export type VoiceCall = ReturnType<typeof createVoiceCall>;
