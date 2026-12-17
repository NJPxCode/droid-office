import type { WorkerInfo } from '../../shared/protocol';
import { isAsleep } from '../../shared/status';
import { ORCHESTRATOR_ID } from '../../shared/mission-control';
import { sessionWebUrl } from '../../shared/factory-sessions';
import { forkRefusal } from '../../shared/worker-fork';
import { orchestratorStarted } from '../mission';
import { store } from '../state';
import { h, toast } from '../ui/dom';
import { icon, type IconName } from '../ui/icons';
import type { PaneHost, PaneMode } from './types';
function safeLink(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '#';
  } catch {
    return '#';
  }
}
export function createPaneActions(host: PaneHost, actions: HTMLElement, findBtn: HTMLButtonElement, works: boolean, owns: boolean) {
  let actionsKey = '';
  function paintActions(w: WorkerInfo | undefined, mode: PaneMode | '') {
    const enabled = !!w && host.live() && !host.busy(w.id);
    const started = orchestratorStarted(host.mission());
    const plain = !!store.floors.find((f) => f.id === host.floor())?.plain;
    const calling = !!host.calling?.();
    const key = JSON.stringify(w ? [w.id, w.name, w.kind, w.status, w.cloud ? 1 : 0, w.ssh ? 1 : 0, w.remote ? 1 : 0, w.sessionId, w.pr, w.lost ? 1 : 0, forkRefusal(w), mode, enabled, started, plain, calling] : null);
    if (key === actionsKey) return;
    actionsKey = key;
    if (!w) return actions.replaceChildren();
    const find = mode === 'terminal' ? [findBtn] : [];
    const btn = (label: string, glyph: IconName, ok: boolean, run: () => void, cls = '', tip = '') =>
      h('button.btn.icon.sm.ghost', { type: 'button', class: cls, title: tip || label, 'aria-label': label, disabled: !enabled || !ok, onclick: run }, icon(glyph, 14));
    if (w.id === ORCHESTRATOR_ID)
      return actions.replaceChildren(
        ...find,
        ...(owns && host.call
          ? [
              h(
                'button.btn.sm.dash-orc-call',
                {
                  type: 'button',
                  class: calling ? 'danger' : 'accent',
                  'aria-pressed': String(calling),
                  'aria-label': calling ? 'End call' : 'Call',
                  title: calling ? 'End the call' : 'Talk to the Orchestrator by voice',
                  disabled: !host.live(),
                  onclick: () => host.call?.(),
                },
                icon(calling ? 'phoneOff' : 'phone', 13),
                h('span', {}, calling ? 'End call' : 'Call'),
              ),
            ]
          : []),
        ...(works ? [btn('Restart', 'refresh', started, () => host.resetOrchestrator(), 'dash-orc-reset', started ? 'Restart in a fresh session' : 'No session yet')] : []),
        ...(owns ? [btn('Orchestrator settings', 'settings', true, () => host.settings('orchestrator'), 'dash-orc-settings', 'Settings → Orchestrator')] : []),
      );
    if (w.remote) return actions.replaceChildren();
    const pull = w.pr ? [h('a.btn.sm.ghost.dash-pane-pr', { href: safeLink(w.pr.url), target: '_blank', rel: 'noopener noreferrer', title: `Pull request #${w.pr.number}` }, icon('pr', 13), h('span', {}, `#${w.pr.number}`))] : [];
    if (!works) return actions.replaceChildren(...find, ...pull);
    const asleep = isAsleep(w.status);
    const local = !w.cloud && !w.ssh;
    const intended = host.floor();
    const fork = local && w.kind === 'agent' ? forkRefusal(w) : 'none';
    actions.replaceChildren(
      ...find,
      ...(w.cloud && w.sessionId ? [h('a.btn.icon.sm.ghost', { href: sessionWebUrl(w.sessionId), target: '_blank', rel: 'noopener noreferrer', title: 'Factory session', 'aria-label': 'Factory session' }, icon('external', 14))] : []),
      ...(asleep
        ? [
            btn(
              w.kind === 'shell' ? 'Restart' : 'Resume',
              'play',
              !w.lost,
              () =>
                void host.action({ t: 'worker.resume', workerId: w.id }, w.id, intended, `${w.name} is waking up.`).then((error) => {
                  if (error) toast(error, 'warn');
                }),
              'dash-resume',
            ),
          ]
        : []),
      ...pull,
      ...(local && !plain && host.changes ? [btn('Changes', 'diff', !w.lost, () => host.changes?.(w.id), 'dash-changes', w.lost ? 'Its worktree is missing' : 'Review what it changed')] : []),
      ...(fork !== 'none'
        ? [btn('Fork', 'fork', !fork, () => void void import('../ui/fork-worker').then(({ openForkWorker }) => openForkWorker(host.net, w.id)), '', fork ?? 'Fork this conversation and its files into an independent worker')]
        : []),
      btn('Send home', 'home', true, () => host.sendHome(w), 'dash-home', 'Send it home'),
    );
  }
  return { paint: paintActions, reset: () => void (actionsKey = '') };
}
