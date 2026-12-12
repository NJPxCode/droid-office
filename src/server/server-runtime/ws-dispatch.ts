import type { GuestGrant } from '../guest-links.js';
import type { Floor } from '../floor.js';
import type { ClientMsg } from '../../shared/protocol.js';
import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';
import type { Client } from './client.js';
import { str, num } from './validation.js';
import type { WsAction, WsDomain } from './ws-types.js';

import type { ClientTransport, Warn, FloorOf, WorkerFloor, WorkerInfoOf, OfficeFactory, GuestGate } from './runtime-types.js';
import type { WorkerRouting } from './ws-worker-routing.js';

interface MessageRouterDependencies {
  guestGate: GuestGate;
  workerInfo: WorkerInfoOf;
  sendTo: ClientTransport['sendTo'];
  warn: Warn;
  workerFloor: WorkerFloor;
  floors: Map<string, Floor>;
  cloud: NonNullable<OfficeFactory['cloud']>;
  floorOf: FloorOf;
  takeIssue: WorkerRouting['takeIssue'];
  handlers: {
    workers: WsDomain;
    floors: WsDomain;
    boards: WsDomain;
    settings: WsDomain;
    integrations: WsDomain;
    world: WsDomain;
    mission: (action: WsAction, msg: ClientMsg, workerTarget?: boolean) => void;
  };
}

export function createMessageRouter({ guestGate, workerInfo, sendTo, warn, workerFloor, floors, cloud, floorOf, takeIssue, handlers }: MessageRouterDependencies) {
  const handleMessage = (c: Client, msg: ClientMsg) => {
    // A share link's guest: default deny before anything else reads the message (shared/guest-policy.ts).
    let settleGuest: ((error: string | undefined) => void) | undefined;
    if (c.guest) {
      const guest = c as Client & { guest: GuestGrant };
      const admitted = guestGate.admit(guest, msg);
      if (!admitted) return;
      // An audit entry means the office acted: written once the handler settles without refusing, never before.
      let settled = false;
      c.lastWarning = undefined;
      settleGuest = (error) => {
        if (settled) return;
        settled = true;
        if (!error) guestGate.record(guest, msg, admitted, ask);
      };
    }
    // Taking the answer can clear the live ask before the guest audit records it.
    const ask = msg.t === 'worker.answer' ? workerInfo(msg.workerId)?.ask : undefined;
    const who = c.peer.name;
    const requestId = str(msg.requestId, 64);
    let finished = false;
    // An awaited action calls done() from a later callback. Do not complete the receipt at the end of this turn.
    let pending = false;
    // A handler that learns its outcome later (a forge call, a Whiteboard commit) takes the guest's audit:
    // done() and unanswered() then leave it to that handler's settle.
    let auditHeld = false;
    const auditOutcome = (): ((error?: string) => void) => {
      auditHeld = true;
      return (error) => settleGuest?.(error);
    };
    const done = (error?: string, workerId?: string, note?: string) => {
      if (!auditHeld) settleGuest?.(error);
      if (!requestId || finished) return;
      finished = true;
      sendTo(c, { t: 'action.result', requestId, ok: !error, ...(error ? { error } : {}), ...(workerId ? { workerId } : {}), ...(note ? { note } : {}) });
    };
    const refuse = (error: string | undefined) => {
      warn(c, error);
      if (error) done(error);
    };
    /** A refused action still closes a waiting receipt. */
    const stop = (error: string) => {
      warn(c, error);
      done(error);
    };
    const defer = () => {
      pending = true;
    };
    /** A request id is a receipt request. Sync handlers that did not answer, and actions the companion does not await, still close the receipt so the client does not wait out its timeout. */
    const unanswered = () => {
      if (pending || finished) return;
      if (!auditHeld) settleGuest?.(c.lastWarning);
      // A handler that neither answered nor warned may have done nothing at all (an unknown id it ignores).
      if (c.owner && !c.owner.refused) c.owner.unconfirmed = true;
      done(c.owner ? c.owner.refused : 'This action was not confirmed. Check the office before trying again; it was not replayed.');
    };
    if (requestId) {
      if (c.requests.has(requestId)) return done('That action was already received. It was not sent again.');
      c.requests.add(requestId);
      // No request is replayed on this connection. Close rather than forget old deduplication keys.
      if (c.requests.size > 4096) {
        done('Too many actions on this connection. Reconnect to continue.');
        return c.ws.close(1012, 'Reconnect to continue');
      }
    }
    const asked = (msg as { workerId?: unknown }).workerId;
    const crossFloorWorkerAction = (msg.t === 'worker.answer' || msg.t === 'worker.fork' || msg.t === 'worker.kill') && typeof asked === 'string' && asked !== ORCHESTRATOR_ID;
    const targetFloor = typeof asked === 'string' && asked !== ORCHESTRATOR_ID ? (workerFloor(asked) ?? floors.get(cloud.find(asked)?.floor.id ?? '')) : undefined;
    if (crossFloorWorkerAction) {
      if (msg.requestFloor) {
        if (!floors.has(msg.requestFloor)) return done('The active floor changed. Nothing was sent.');
        if (targetFloor && msg.requestFloor !== targetFloor.id) return done('That worker is not on that floor. Nothing was sent.');
      } else if (requestId && targetFloor && targetFloor.id !== c.floor) {
        return done('That worker is not on the active floor. Nothing was sent.');
      }
    } else {
      if (msg.requestFloor && msg.requestFloor !== c.floor) return done('The active floor changed. Nothing was sent.');
      if (requestId && targetFloor && targetFloor.id !== c.floor) {
        return done('That worker is not on the active floor. Nothing was sent.');
      }
    }
    /** The floor `c` is on, or a note to them that they have to be on one. */
    const here = (): Floor | undefined => {
      const f = floorOf(c);
      if (!f) refuse('Take the elevator to a floor first');
      return f;
    };
    const action: WsAction = { c, who, here, done, refuse, stop, defer, unanswered, auditOutcome };
    // The Orchestrator is in Mission Control on every floor: its terminal, thread and turn are reachable from any.
    if (asked === ORCHESTRATOR_ID && /^(worker|term|thread|changes)\./.test(msg.t)) {
      return handlers.mission(action, msg, true);
    }
    // A cloud worker's session runs on a Factory computer: factory/cloud.ts answers for it.
    const cloudie = typeof asked === 'string' && /^(worker|term|changes)\./.test(msg.t) ? cloud.find(asked) : undefined;
    if (cloudie) {
      const floor = floors.get(cloudie.floor.id);
      cloud.message(msg as Parameters<typeof cloud.message>[0], { who, client: c.id, warn: (text) => warn(c, text), done, takeIssue: (n) => floor && takeIssue(c, floor, n) });
      return;
    }
    switch (msg.t) {
      case 'worker.spawn':
      case 'worker.fork':
      case 'worker.resume':
      case 'worker.shoot':
      case 'worker.kill':
      case 'worker.worktree':
      case 'worker.rebuild':
      case 'worker.attach':
      case 'worker.detach':
      case 'shell.attach':
      case 'shell.detach':
      case 'shell.input':
      case 'shell.resize':
      case 'worker.prompt':
      case 'worker.answer':
      case 'worker.pr':
      case 'thread.read':
      case 'thread.watch':
      case 'worker.queue':
      case 'worker.rewind':
      case 'worker.setting':
      case 'worker.side':
      case 'worker.interrupt':
      case 'term.input':
      case 'term.resize':
        return handlers.workers(action, msg);
      case 'floor.go':
      case 'floor.reorder':
      case 'floor.repos':
      case 'floor.folders':
      case 'floor.branches':
      case 'floor.branch':
      case 'floor.add':
      case 'floor.remove':
      case 'floor.projectsDir':
        return handlers.floors(action, msg);
      case 'gh.refresh':
      case 'gh.merge':
      case 'gh.comment':
      case 'gh.close':
      case 'gh.labels':
      case 'pipelines.refresh':
      case 'pipelines.detail':
      case 'pipelines.rerun':
      case 'pipelines.cancel':
      case 'pipelines.run':
      case 'jira.connect':
      case 'jira.disconnect':
      case 'jira.epic':
      case 'jira.refresh':
      case 'changes.watch':
      case 'changes.unwatch':
      case 'changes.diff':
      case 'changes.commit':
      case 'changes.discard':
      case 'changes.pr':
        return handlers.boards(action, msg);
      case 'leaveOnMerge.set':
      case 'freshMain.set':
      case 'shellIntegration.set':
      case 'bundledSkills.set':
      case 'models.hide':
      case 'models.hideNative':
      case 'workerLabels.set':
      case 'workerLabels.test':
      case 'subagents.set':
      case 'prompts.set':
      case 'prompts.agent':
      case 'worktreeSetup.get':
      case 'worktreeSetup.set':
      case 'machine.limit':
        return handlers.settings(action, msg);
      case 'factory.connect':
      case 'factory.disconnect':
      case 'factory.refresh':
      case 'factory.watch':
      case 'gemini.connect':
      case 'gemini.disconnect':
      case 'gemini.check':
      case 'gemini.wakeFilter':
      case 'benchmarks.connect':
      case 'benchmarks.refresh':
      case 'benchmarks.disconnect':
      case 'setup.check':
      case 'setup.droid.install':
      case 'setup.droid.signIn':
      case 'setup.droid.signInCancel':
      case 'setup.onboarded':
      case 'subscriptions.proxy':
      case 'subscriptions.connect':
      case 'subscriptions.connectCancel':
      case 'subscriptions.disconnect':
      case 'subscriptions.provider':
      case 'subscriptions.models':
      case 'subscriptions.refresh':
      case 'upgrade.check':
      case 'upgrade.start':
        return handlers.integrations(action, msg);
      case 'chat.send':
      case 'chat.typing':
      case 'profile':
      case 'gong':
      case 'whiteboard.apply':
      case 'whiteboard.sync':
      case 'whiteboard.ping':
      case 'whiteboard.receipt':
      case 'decor.add':
      case 'decor.update':
      case 'decor.remove':
      case 'jukebox.play':
      case 'jukebox.skip':
      case 'jukebox.stop':
      case 'automation.result':
        return handlers.world(action, msg);
      case 'orchestrator.prompt':
      case 'orchestrator.interrupt':
      case 'orchestrator.reset':
      case 'orchestrator.set':
        return handlers.mission(action, msg);
      case 'ping':
        sendTo(c, { t: 'pong', at: num(msg.at), now: Date.now() });
        break;
    }
    unanswered();
  };

  return handleMessage;
}
