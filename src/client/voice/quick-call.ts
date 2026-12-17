import type { MissionControlState } from '../../shared/mission-control';
import { ROOF } from '../../shared/rooftop';
import { Net } from '../net';
import { store } from '../state';
import { createVoiceCall } from './call';

type PanelEvent = { kind: 'ready' | 'expand' | 'fold' | 'thread' | 'answer' | 'settings' } | { kind: 'ended'; duration: string; error?: string; cost?: string };
type Bridge = { postMessage(message: PanelEvent): void };
const bridge = (window as Window & { webkit?: { messageHandlers?: { quickCall?: Bridge } } }).webkit?.messageHandlers?.quickCall;

// A normal browser opening the static entry must never mint a session or request the mic.
if (bridge && window === window.top && location.hostname === '127.0.0.1') startPanel(bridge);

function startPanel(panel: Bridge) {
  let mission: MissionControlState | undefined;
  let started = false;
  const net = new Net(
    () => ({ ...store.profile, name: 'Owner' }),
    () => null,
    { floor: () => ROOF, client: 'quick-call' },
  );
  const call = createVoiceCall({
    net,
    mission: () => mission,
    live: () => net.up,
    openOrchestrator: () => panel.postMessage({ kind: 'thread' }),
    answerOrchestrator: () => panel.postMessage({ kind: 'answer' }),
    geminiSettings: () => panel.postMessage({ kind: 'settings' }),
    panel: {
      fold: (expanded) => panel.postMessage({ kind: expanded ? 'expand' : 'fold' }),
      ended(duration, error, cost) {
        net.close();
        panel.postMessage({ kind: 'ended', duration, ...(error ? { error } : {}), ...(cost ? { cost } : {}) });
      },
    },
  });
  net.onMessage((message) => {
    if (message.t === 'missionControl') {
      mission = message.state;
      if (started) call.missionChanged();
      return;
    }
    if (message.t !== 'welcome') return;
    mission = message.missionControl;
    if (started) return call.missionChanged();
    started = true;
    void call.start().catch(() => {
      net.close();
      panel.postMessage({ kind: 'ended', duration: '0:00', error: 'Couldn’t start call audio.' });
    });
    if (call.active) panel.postMessage({ kind: 'ready' });
  });
  window.addEventListener('quick-fold', () => call.fold(false));
  window.addEventListener('quick-expand', () => call.fold(true));
  window.addEventListener('pagehide', () => net.close());
  void net.connect();
}
