import type { MissionControlState } from '../../shared/mission-control';
import { ROOF } from '../../shared/rooftop';
import { Net } from '../net';
import { store } from '../state';
import { createVoiceCall } from './call';

type PanelEvent = { kind: 'ready' | 'thread' | 'answer' } | { kind: 'layout'; height: string } | { kind: 'ended'; duration: string; error?: string };
type Bridge = { postMessage(message: PanelEvent): void };
const bridge = (window as Window & { webkit?: { messageHandlers?: { quickCall?: Bridge } } }).webkit?.messageHandlers?.quickCall;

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
    mission: () => mission,
    live: () => net.up,
    openOrchestrator: () => panel.postMessage({ kind: 'thread' }),
    answerOrchestrator: () => panel.postMessage({ kind: 'answer' }),
    panel: {
      layout: (height) => panel.postMessage({ kind: 'layout', height: String(Math.ceil(height)) }),
      ready: () => panel.postMessage({ kind: 'ready' }),
      ended(duration, error) {
        net.close();
        panel.postMessage({ kind: 'ended', duration, ...(error ? { error } : {}) });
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
    call.start();
  });
  window.addEventListener('quick-fold', () => call.fold());
  window.addEventListener('pagehide', () => net.close());
  void net.connect();
}
