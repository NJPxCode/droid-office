import { emptyWakeFilterTelemetry, GEMINI_AI_STUDIO_KEYS_URL, GEMINI_DECISIONS_MODEL } from '../../shared/gemini-decisions';
import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo } from './dom';
import { toggle } from './kit';
type Card = { card: { desc: Node; control?: Node; below: Node[] }; dispose: () => void };
const keyFacts = () => {
  const g = store.gemini;
  return [g.fingerprint ? `Key ${g.fingerprint}` : '', g.at ? `connected ${timeAgo(g.at)}` : '', g.checking ? 'checking now…' : g.checkedAt ? `checked ${timeAgo(g.checkedAt)}` : ''].filter(Boolean).join(' · ');
};
const rejectedText = () => (store.gemini.rejected ? `Key rejected: Google AI Studio turned it down (${store.gemini.rejected}). Check again or replace the key.` : '');
function geminiKeySettings(net: Net): Card {
  const keyInput = h('input.input', { type: 'password', placeholder: 'AIza…', 'aria-label': 'Gemini API key', spellcheck: 'false', autocomplete: 'new-password' }) as HTMLInputElement;
  const connect = h('button.btn.primary', { type: 'button' }, 'Connect') as HTMLButtonElement;
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const form = h('div.row.wrap', {}, h('div.input-group.grow', {}, keyInput, connect), cancel);
  const intro = h(
    'small.factory-intro',
    {},
    'Runs the inter-agent noise gate, optional memory reminders and Artificial Analysis benchmark matching with ',
    h('code', {}, GEMINI_DECISIONS_MODEL),
    ' (zero output tokens). Get a key at ',
    h('a', { href: GEMINI_AI_STUDIO_KEYS_URL, target: '_blank', rel: 'noopener noreferrer' }, 'aistudio.google.com/apikey'),
    '; it stays on this machine.',
  );
  const who = h('span.factory-who');
  const facts = h('span.setting-meta');
  const summary = h('small.stack.tight', {}, who, facts);
  const rejected = h('p.note.bad');
  const error = h('p.note.bad', { role: 'alert' });
  const check = h('button.btn.sm', { type: 'button' }, 'Check again') as HTMLButtonElement;
  const replace = h('button.btn.sm', { type: 'button' }, 'Replace key');
  const remove = h('button.btn.sm.danger', { type: 'button' }, 'Disconnect');
  const actions = h('div.row.wrap', {}, check, replace, remove);
  let busy = false;
  let replacing = false;
  let failure = '';
  const paint = () => {
    const g = store.gemini;
    const editing = !g.connected || replacing;
    for (const el of [summary, rejected, actions]) el.classList.toggle('hidden', !g.connected || replacing);
    void (form.classList.toggle('hidden', !editing), intro.classList.toggle('hidden', !editing), cancel.classList.toggle('hidden', !g.connected), (connect.disabled = busy));
    connect.textContent = busy ? 'Checking…' : g.connected ? 'Use this key' : 'Connect';
    void ((keyInput.disabled = busy), error.classList.toggle('hidden', !failure), (error.textContent = failure));
    if (!g.connected) return;
    void ((who.textContent = 'Connected'), (facts.textContent = keyFacts()));
    void (rejected.classList.toggle('hidden', !g.rejected), (rejected.textContent = rejectedText()));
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
    if (confirm('Disconnect Gemini? The office forgets the key. Gemini memory reminders, the smart wakeup filter and fallback benchmark matching stop working.')) net.send({ t: 'gemini.disconnect' });
  });
  const offSetup = net.onMessage((msg) => {
    if (msg.t !== 'gemini.setup') return;
    void ((busy = false), (failure = msg.error ?? ''));
    if (msg.ok) void ((replacing = false), (keyInput.value = ''));
    paint();
  });
  const offGemini = store.on('gemini', paint);
  const timer = setInterval(paint, 30_000);
  return paint(), { card: { desc: h('span.stack.tight', {}, intro, summary), below: [form, error, rejected, actions] }, dispose: () => void (offSetup(), offGemini(), clearInterval(timer)) };
}
export function geminiDecisionsSettings(net: Net): Card {
  const key = geminiKeySettings(net);
  const wakeToggle = toggle({
    label: 'Inter-agent noise gate & smart wakeup filter',
    description:
      'Holds clean completions until a batch of running teammates settles, records routine updates without waking the lead, and skips sibling notes that do not concern them. Questions, blockers, failures and new pull requests wake the lead at once, and every report stays readable in team status.',
    checked: true,
    onChange: (on) => net.send({ t: 'gemini.wakeFilter', on }),
  });
  const wakeStats = h('p.setting-note.info');
  const paint = () => {
    const g = store.gemini;
    for (const el of [wakeToggle, wakeStats]) el.classList.toggle('hidden', !g.connected);
    if (!g.connected) return;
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
  };
  const offGemini = store.on('gemini', paint);
  const timer = setInterval(paint, 30_000);
  return paint(), { card: { ...key.card, below: [...key.card.below, wakeToggle, wakeStats] }, dispose: () => void (key.dispose(), offGemini(), clearInterval(timer)) };
}
