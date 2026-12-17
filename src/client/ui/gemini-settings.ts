import { emptyWakeFilterTelemetry, GEMINI_AI_STUDIO_KEYS_URL, GEMINI_DECISIONS_MODEL } from '../../shared/gemini-decisions';
import { GEMINI_LIVE_MODEL } from '../../shared/voice-relay';
import { formatCost, tokenTotal, type VoiceCallsState, type VoiceSpend } from '../../shared/voice-cost';
import { withToken } from '../token';
import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo } from './dom';
import { toggle } from './kit';
export function geminiSettings(net: Net): { card: { desc: Node; below: Node[] }; dispose: () => void } {
  const keyInput = h('input.input', { type: 'password', placeholder: 'AIza…', 'aria-label': 'Gemini API key', spellcheck: 'false', autocomplete: 'new-password' }) as HTMLInputElement;
  const connect = h('button.btn.primary', { type: 'button' }, 'Connect') as HTMLButtonElement;
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const form = h('div.row.wrap', {}, h('div.input-group.grow', {}, keyInput, connect), cancel);
  const intro = h(
    'small.factory-intro',
    {},
    'Answers voice calls with the Orchestrator on ',
    h('code', {}, GEMINI_LIVE_MODEL),
    '. It also runs the inter-agent noise gate and matches unfamiliar model names to Artificial Analysis benchmarks with ',
    h('code', {}, GEMINI_DECISIONS_MODEL),
    ' (zero output tokens). Get a key at ',
    h('a', { href: GEMINI_AI_STUDIO_KEYS_URL, target: '_blank', rel: 'noopener noreferrer' }, 'aistudio.google.com/apikey'),
    '; it stays on this machine.',
  );
  const who = h('span.factory-who');
  const facts = h('span.setting-meta');
  const summary = h('small.stack.tight', {}, who, facts);
  const wakeToggle = toggle({
    label: 'Inter-agent noise gate & smart wakeup filter',
    description:
      'Holds clean completions until a batch of running teammates settles, records routine updates without waking the lead, and skips sibling notes that do not concern them. Questions, blockers, failures and new pull requests wake the lead at once, and every report stays readable in team status.',
    checked: true,
    onChange: (on) => void ((failure = ''), net.send({ t: 'gemini.wakeFilter', on })),
  });
  const wakeStats = h('p.setting-note.info');
  const rejected = h('p.note.bad');
  const error = h('p.note.bad', { role: 'alert' });
  const check = h('button.btn.sm', { type: 'button' }, 'Check again') as HTMLButtonElement;
  const replace = h('button.btn.sm', { type: 'button' }, 'Replace key');
  const remove = h('button.btn.sm.danger', { type: 'button' }, 'Disconnect');
  const actions = h('div.row.wrap', {}, check, replace, remove);
  const costs = h('div.stack.tight.gemini-voice-costs', { hidden: true });
  let voice: VoiceCallsState | undefined;
  let voiceError = '';
  let voiceReads = 0;
  let disposed = false;
  const money = (s: VoiceSpend) => `${formatCost(s.cost)}${s.unpriced ? ` + ${s.unpriced} unpriced` : ''}`;
  const duration = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const paintVoice = () => {
    const historyOpen = costs.querySelector<HTMLDetailsElement>('details.gemini-voice-history')?.open ?? false;
    costs.hidden = !voice && !voiceError;
    if (voiceError) return void costs.replaceChildren(h('p.setting-note.info', {}, `Voice call costs unavailable: ${voiceError}`));
    if (!voice) return;
    const totals = h(
      'div.stack.tight.gemini-voice-totals',
      {},
      h('b', {}, `Voice calls · ${GEMINI_LIVE_MODEL}`),
      h('small', {}, `Today ${money(voice.today)} · ${voice.today.calls} ${voice.today.calls === 1 ? 'call' : 'calls'}`),
      h('small', {}, `Last 7 days ${money(voice.week)} · ${voice.week.calls} ${voice.week.calls === 1 ? 'call' : 'calls'}`),
      h('small', {}, `This month ${money(voice.month)} · ${voice.month.calls} ${voice.month.calls === 1 ? 'call' : 'calls'}`),
      h('small.setting-meta', {}, 'Paid-tier estimate; free-tier calls are not charged. ', h('a', { href: voice.prices.source, target: '_blank', rel: 'noopener noreferrer' }, 'Gemini rates'), ` checked ${voice.prices.checked}.`),
    );
    const history = voice.calls.length
      ? h(
          'details.disclosure.gemini-voice-history',
          {},
          h('summary', {}, h('span.disclosure-label', {}, `Recent calls (${voice.calls.length})`)),
          h(
            'div.disclosure-body.stack.tight',
            {},
            ...voice.calls.map((c) => {
              const when = new Date(c.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
              const via = c.via === 'quick-send' ? 'Quick Send' : c.via === 'android' ? 'Android' : 'Web';
              return h(
                'div.stack.tight.gemini-voice-call',
                { 'data-call': c.id },
                h('small', {}, `${when} · ${via} · ${c.endedAt ? duration(c.endedAt - c.startedAt) : 'in progress'} · ${formatCost(c.cost)}`),
                h('small.setting-meta', {}, `${tokenTotal(c.tokens).toLocaleString()} tokens · ${c.turns} ${c.turns === 1 ? 'turn' : 'turns'}${c.cost === undefined ? ' · cost unknown' : ''}`),
              );
            }),
          ),
        )
      : h('small.setting-meta', {}, 'No voice calls recorded yet.');
    costs.replaceChildren(totals, history);
    const disclosure = costs.querySelector<HTMLDetailsElement>('details.gemini-voice-history');
    if (disclosure) disclosure.open = historyOpen;
  };
  const loadVoice = async () => {
    const read = ++voiceReads;
    try {
      const res = await fetch(withToken('/api/voice/calls'), { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error(`the office answered ${res.status}`);
      const next = (await res.json()) as VoiceCallsState;
      if (disposed || read !== voiceReads) return;
      void ((voice = next), (voiceError = ''), paintVoice());
    } catch (err) {
      if (disposed || read !== voiceReads) return;
      void ((voiceError = err instanceof Error ? err.message : 'couldn’t read them'), paintVoice());
    }
  };
  let busy = false;
  let replacing = false;
  let failure = '';
  const paint = () => {
    const g = store.gemini;
    const editing = !g.connected || replacing;
    for (const el of [summary, wakeToggle, wakeStats, rejected, actions]) el.classList.toggle('hidden', !g.connected || replacing);
    void (form.classList.toggle('hidden', !editing), intro.classList.toggle('hidden', !editing), cancel.classList.toggle('hidden', !g.connected), (connect.disabled = busy));
    if (busy) connect.textContent = 'Checking…';
    else if (g.connected) connect.textContent = 'Use this key';
    else connect.textContent = 'Connect';
    void ((keyInput.disabled = busy), error.classList.toggle('hidden', !failure), (error.textContent = failure));
    if (!g.connected) return;
    who.textContent = `Connected to ${GEMINI_DECISIONS_MODEL}`;
    facts.textContent = [g.fingerprint ? `Key ${g.fingerprint}` : '', g.at ? `connected ${timeAgo(g.at)}` : '', g.checking ? 'checking now…' : g.checkedAt ? `checked ${timeAgo(g.checkedAt)}` : ''].filter(Boolean).join(' · ');
    wakeToggle.input.checked = g.wakeFilterOn;
    const w = g.wakeFilter ?? emptyWakeFilterTelemetry();
    const routed = w.held + w.silent + w.blocked;
    const saved = w.evaluated ? Math.round((routed / w.evaluated) * 100) : 0;
    const gating = Boolean(g.wakeFilterOn && !g.rejected);
    void (wakeStats.classList.toggle('good', gating), wakeStats.classList.toggle('info', !gating));
    if (!g.wakeFilterOn) wakeStats.textContent = 'Noise gate off: every report, note and update wakes its lead at once, as before.';
    else if (w.evaluated > 0) {
      const failed = w.failedOpen ? ` · ${w.failedOpen} delivered as before after a failed call` : '';
      const latency = w.lastLatencyMs !== undefined ? ` · ${w.lastLatencyMs} ms` : '';
      wakeStats.textContent = `Noise gate routed ${w.evaluated.toLocaleString()} ${w.evaluated === 1 ? 'message' : 'messages'} · ${w.woken} woke · ${w.held} held for batch · ${w.silent} recorded silently · ${w.blocked} coached · ${w.siblingFiltered} sibling interrupts skipped · ${saved}% wakeups saved · ${(w.inputTokens ?? 0).toLocaleString()} input tokens, 0 output tokens${failed}${latency}`;
    } else wakeStats.textContent = 'Noise gate on: waiting for the first team report, note or update.';
    void (rejected.classList.toggle('hidden', !g.rejected), (rejected.textContent = g.rejected ? `Key rejected: Google AI Studio turned it down (${g.rejected}). Check again or replace the key.` : ''));
    const locked = busy || Boolean(g.checking);
    void ((check.disabled = locked), (replace.disabled = locked), (remove.disabled = locked), (check.textContent = g.checking ? 'Checking…' : 'Check again'));
  };
  const send = () => {
    const key = keyInput.value.trim();
    if (!key) return keyInput.focus();
    void ((busy = true), (failure = ''), net.send({ t: 'gemini.connect', key }), paint());
  };
  void (connect.addEventListener('click', send),
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') send();
  }));
  cancel.addEventListener('click', () => void ((replacing = false), (failure = ''), (keyInput.value = ''), paint()));
  void (replace.addEventListener('click', () => void ((replacing = true), (failure = ''), paint(), keyInput.focus())), check.addEventListener('click', () => void ((failure = ''), net.send({ t: 'gemini.check' }))));
  remove.addEventListener('click', () => {
    if (confirm('Disconnect Gemini Decisions? The office forgets the key and disables the smart wakeup filter and fallback benchmark matching.')) net.send({ t: 'gemini.disconnect' });
  });
  const offSetup = net.onMessage((msg) => {
    if (msg.t !== 'gemini.setup') return;
    void ((busy = false), (failure = msg.error ?? ''));
    if (msg.ok) void ((replacing = false), (keyInput.value = ''));
    paint();
  });
  const offGemini = store.on('gemini', paint);
  const timer = setInterval(() => void (paint(), loadVoice()), 30_000);
  void loadVoice();
  return paint(), { card: { desc: h('span.stack.tight', {}, intro, summary), below: [form, error, rejected, wakeToggle, wakeStats, actions, costs] }, dispose: () => void ((disposed = true), offSetup(), offGemini(), clearInterval(timer)) };
}
