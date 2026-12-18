import { formatCost, tokenTotal, type VoiceCallsState, type VoiceSpend } from '../../../shared/voice-cost';
import { VOICE_MODELS, VOICE_THINKING_LEVELS, VOICE_THINKING_NOTE, VOICE_THINKING_SOURCE, VOICE_TOOL_DEFS, voiceModelLabel, voiceToolOn } from '../../../shared/voice-settings';
import type { Net } from '../../net';
import { store } from '../../state';
import { withToken } from '../../token';
import { h } from '../dom';
import { geminiKeySettings } from '../gemini-settings';
import { choices, toggle } from '../kit';
import { card, choiceLabel, desc, group, radios } from './helpers';
const money = (s: VoiceSpend) => `${formatCost(s.cost)}${s.unpriced ? ` + ${s.unpriced} unpriced` : ''}`;
const calls = (n: number) => `${n} ${n === 1 ? 'call' : 'calls'}`;
const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** Recorded calls from `GET /api/voice/calls`: today, the last 7 days, this month, and recent calls. */
function voiceCosts() {
  const el = h('div.stack.tight.voice-costs');
  let voice: VoiceCallsState | undefined;
  let failure = '';
  let reads = 0;
  let disposed = false;
  const paint = () => {
    const historyOpen = el.querySelector<HTMLDetailsElement>('details.voice-history')?.open ?? false;
    if (failure) return void el.replaceChildren(h('p.setting-note.info', {}, `Voice call costs unavailable: ${failure}`));
    if (!voice) return void el.replaceChildren(h('small.setting-meta', {}, 'Reading recorded calls…'));
    const totals = h(
      'div.stack.tight.voice-totals',
      {},
      h('small', {}, `Today ${money(voice.today)} · ${calls(voice.today.calls)}`),
      h('small', {}, `Last 7 days ${money(voice.week)} · ${calls(voice.week.calls)}`),
      h('small', {}, `This month ${money(voice.month)} · ${calls(voice.month.calls)}`),
      h('small.setting-meta', {}, 'Paid-tier estimate; free-tier calls are not charged. ', h('a', { href: voice.prices.source, target: '_blank', rel: 'noopener noreferrer' }, 'Gemini rates'), ` checked ${voice.prices.checked}.`),
    );
    const history = voice.calls.length
      ? h(
          'details.disclosure.voice-history',
          {},
          h('summary', {}, h('span.disclosure-label', {}, `Recent calls (${voice.calls.length})`)),
          h(
            'div.disclosure-body.stack.tight',
            {},
            ...voice.calls.map((c) => {
              const when = new Date(c.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
              const via = c.via === 'quick-send' ? 'Quick Send' : c.via === 'android' ? 'Android' : 'Web';
              return h(
                'div.stack.tight.voice-call-row',
                { 'data-call': c.id },
                h('small', {}, `${when} · ${via} · ${c.endedAt ? duration(c.endedAt - c.startedAt) : 'in progress'} · ${formatCost(c.cost)}`),
                h('small.setting-meta', {}, `${voiceModelLabel(c.model)} · ${tokenTotal(c.tokens).toLocaleString()} tokens · ${c.turns} ${c.turns === 1 ? 'turn' : 'turns'}${c.cost === undefined ? ' · cost unknown' : ''}`),
              );
            }),
          ),
        )
      : h('small.setting-meta', {}, 'No voice calls recorded yet.');
    el.replaceChildren(totals, history);
    const disclosure = el.querySelector<HTMLDetailsElement>('details.voice-history');
    if (disclosure) disclosure.open = historyOpen;
  };
  const load = async () => {
    const read = ++reads;
    try {
      const res = await fetch(withToken('/api/voice/calls'), { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error(`the office answered ${res.status}`);
      const next = (await res.json()) as VoiceCallsState;
      if (disposed || read !== reads) return;
      void ((voice = next), (failure = ''), paint());
    } catch (err) {
      if (disposed || read !== reads) return;
      void ((failure = err instanceof Error ? err.message : 'couldn’t read them'), paint());
    }
  };
  const timer = setInterval(() => void load(), 30_000);
  void (paint(), load());
  return { el, dispose: () => void ((disposed = true), clearInterval(timer)) };
}
/** Settings → Voice calls: everything about calling the Orchestrator through Gemini Live. */
export function voiceRows(net: Net) {
  const key = geminiKeySettings(net);
  const model = choices(
    'voice-model',
    VOICE_MODELS.map((m) => ({ value: m.id, title: m.label, description: `${m.note} (${m.id})` })),
    store.voice.model,
    (id) => net.send({ t: 'voice.settings', model: id }),
  );
  const thinking = radios(
    'Voice model thinking',
    VOICE_THINKING_LEVELS.map((l) => [l.level, l.label] as const),
    () => store.voice.thinkingLevel,
    (thinkingLevel) => net.send({ t: 'voice.settings', thinkingLevel }),
  );
  const orchestratorRuns = h('span');
  const thinkingWhy = h(
    'span.stack.tight',
    {},
    h('small', {}, `${VOICE_THINKING_NOTE} A change applies from the next call. `, h('a', { href: VOICE_THINKING_SOURCE, target: '_blank', rel: 'noopener noreferrer' }, 'Thinking in the Live API')),
    h('small.setting-meta', {}, 'This is Gemini’s thinking: it only relays speech. Your requests are answered by the Orchestrator, which uses its own model and effort. ', orchestratorRuns),
  );
  const tools = VOICE_TOOL_DEFS.map((t) => ({
    def: t,
    el: toggle({
      label: t.label,
      description: t.always ? `${t.description} ${t.always}` : t.description,
      checked: true,
      disabled: !!t.always,
      onChange: (on) => net.send({ t: 'voice.settings', tools: { [t.name]: on } }),
    }),
  }));
  for (const { def, el } of tools) el.querySelector('.toggle-text')?.append(h('code.voice-tool-name', {}, def.name));
  const costs = voiceCosts();
  const paint = () => {
    void (model.select(store.voice.model), thinking.paint());
    const choice = store.missionControl?.orchestrator.choice;
    orchestratorRuns.textContent = choice ? `It runs on ${choiceLabel(choice)} (Settings → Orchestrator).` : '';
    for (const { def, el } of tools) el.input.checked = !!def.always || voiceToolOn(store.voice, def.name);
  };
  const offVoice = store.on('voice', paint);
  const offMission = store.on('missionControl', paint);
  paint();
  return {
    groups: [
      group(
        'Gemini Live',
        card('Gemini API key', key.card),
        card('Voice model', { desc: desc('The Gemini Live model that hears you and relays to the Orchestrator. A change applies from the next call.'), below: [model] }),
        card('Voice model thinking', { desc: thinkingWhy, control: thinking.row }),
      ),
      group(
        'What Gemini can do on a call',
        card('Voice tools', {
          desc: desc('Gemini only relays: these are the tools it may use. A tool that is off is left out of the call’s setup and its brief. A change applies from the next call.'),
          below: [h('div.stack', {}, ...tools.map((t) => t.el))],
        }),
      ),
      group('Costs', card('Voice call costs', { desc: desc('Every call this office recorded, from the web companion, Android and Quick Send.'), below: [costs.el] })),
    ],
    dispose: () => void (key.dispose(), offVoice(), offMission(), costs.dispose()),
  };
}
