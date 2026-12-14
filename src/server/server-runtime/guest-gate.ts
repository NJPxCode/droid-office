import type { GuestAudit } from '../guest-audit.js';
import type { GuestGrant, GuestLinks } from '../guest-links.js';
import type { Floor } from '../floor.js';
import { GUEST_CLOSE_DISABLED, GUEST_CLOSE_ENDED, type GuestAuditAction, type GuestAuditTarget } from '../../shared/guest-links.js';
import { GUEST_REFUSED, guestAdmit, guestSeesWorker, repoFloors, type GuestAdmitted, type GuestWorld } from '../../shared/guest-policy.js';
import type { ClientMsg, WorkerInfo } from '../../shared/protocol.js';
import type { Client, SendTo } from './client.js';
export function guestWorld(floors: Map<string, Floor>): GuestWorld {
  const find = (workerId: string) => {
    for (const f of floors.values()) {
      const w = f.workers.get(workerId) ?? f.cloud.get(workerId);
      if (w) return { floor: f.id, w };
    }
    return undefined;
  };
  return {
    floorOf: (id) => find(id)?.floor,
    isOpen: (id) => floors.has(id),
    reposOf: (id) => {
      const hit = find(id);
      return hit ? repoFloors(hit.w) : undefined;
    },
    kindOf: (id) => find(id)?.w.kind,
    visitOf(visitId) {
      for (const f of floors.values()) {
        const v = f.visits.participants(visitId);
        if (v) return v;
      }
      return undefined;
    },
  };
}
export const guestName = (grant: Pick<GuestGrant, 'label'>): string => `${grant.label} (guest)`;
type GuestGateContext = { floors: Map<string, Floor>; guestLinks: Pick<GuestLinks, 'check'>; guestAudit: Pick<GuestAudit, 'record' | 'tty'>; sendTo: SendTo; workerInfo(workerId: string): WorkerInfo | undefined };
const clip = (s: unknown, n = 160): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const DENY = /^\s*(no\b|deny|reject|cancel|don['’]?t|skip|abort)/i;
export function guestAuditDetail(msg: ClientMsg, worker: Pick<WorkerInfo, 'ask'> | undefined): { action?: GuestAuditAction; detail?: string } {
  switch (msg.t) {
    case 'worker.prompt':
    case 'orchestrator.prompt':
      return { detail: clip(msg.prompt) || undefined };
    case 'worker.answer': {
      const label = (n: number) => msg.menu?.choices?.find((c) => c?.number === n)?.label ?? `#${n}`;
      const labels = typeof msg.choice === 'number' ? [label(msg.choice)] : Array.isArray(msg.choices) ? msg.choices.map(label) : [];
      const typed = clip(msg.text);
      const answer = typed || labels.map((l) => clip(l, 80)).join(', ');
      if (worker?.ask?.kind === 'permission') {
        const deny = typed !== '' || labels.some((l) => DENY.test(l));
        const about = clip(worker.ask.command ?? worker.ask.file ?? worker.ask.tool, 80);
        return { action: deny ? 'permission.deny' : 'permission.approve', detail: [about, answer].filter(Boolean).join(': ') || undefined };
      }
      return { detail: [clip(msg.menu?.question, 80), answer].filter(Boolean).join(' → ') || undefined };
    }
    case 'worker.spawn':
      return { detail: [msg.kind === 'shell' ? 'Shell' : msg.cloud ? 'Cloud worker' : 'Worker', clip(msg.prompt, 140)].filter(Boolean).join(': ') };
    case 'worker.fork':
      return { detail: ['Forked', clip(msg.prompt, 140)].filter(Boolean).join(': ') };
    case 'worker.kill':
      return { detail: msg.cleanup ? `Sent home (worktree: ${clip(msg.cleanup, 20)})` : 'Sent home' };
    case 'worker.shoot':
      return { detail: msg.superShot ? 'Sent home with a super shot' : 'Shot' };
    case 'worker.resume':
      return { detail: 'Resumed' };
    case 'worker.rebuild':
      return { detail: msg.all ? 'Rebuilt every lost worktree on the floor' : 'Rebuilt its worktree' };
    case 'worker.queue':
      return { detail: `Queued message: ${clip(msg.action, 20)}${msg.text ? ` (${clip(msg.text, 100)})` : ''}` };
    case 'worker.rewind':
      return { detail: `Rewound the conversation${msg.restore ? ` (${clip(msg.restore, 20)})` : ''}` };
    case 'worker.setting':
      return { detail: `${msg.setting === 'model' ? 'Model' : 'Reasoning effort'} → ${clip(msg.value, 80)}` };
    case 'worker.side':
      return { detail: 'Closed the side chat' };
    case 'worker.pr':
      return { detail: 'Opened a pull request' };
    case 'gh.merge':
      return { detail: `Merged #${msg.number}${msg.method ? ` (${clip(msg.method, 10)})` : ''}${msg.auto ? ' when ready' : ''}` };
    case 'gh.comment':
      return { detail: `Commented on #${msg.number}: ${clip(msg.body, 140)}` };
    case 'gh.close':
      return { detail: `Closed ${msg.kind === 'pull' ? 'pull request' : 'issue'} #${msg.number}` };
    case 'gh.labels':
      return { detail: `Labels on #${msg.number}: ${[...(Array.isArray(msg.add) ? msg.add.map((l) => `+${clip(l, 40)}`) : []), ...(Array.isArray(msg.remove) ? msg.remove.map((l) => `-${clip(l, 40)}`) : [])].join(' ')}` };
    case 'pipelines.rerun':
      return { detail: `Re-ran ${msg.failed ? 'the failed jobs of ' : ''}run ${msg.id}` };
    case 'pipelines.cancel':
      return { detail: `Cancelled run ${msg.id}` };
    case 'pipelines.run':
      return { detail: `Started ${clip(msg.workflow, 80)} on ${clip(msg.ref, 80)}` };
    case 'changes.commit':
      return { detail: `Committed: ${clip(msg.message, 140)}` };
    case 'changes.discard':
      return { detail: msg.path ? `Discarded changes to ${clip(msg.path, 140)}` : 'Discarded every uncommitted change' };
    case 'changes.pr':
      return { detail: `Opened a pull request: ${clip(msg.title, 140)}` };
    case 'whiteboard.apply':
      return { detail: `${Array.isArray(msg.envelope?.ops) ? msg.envelope.ops.length : 0} Whiteboard change(s)` };
    case 'whiteboard.ping':
      return { detail: 'Pointed the worker at the Whiteboard' };
    case 'orchestrator.reset':
      return { detail: 'Started a new conversation with the Orchestrator' };
    default:
      return {};
  }
}
export function createGuestGate({ floors, guestLinks, guestAudit, sendTo, workerInfo }: GuestGateContext) {
  const world = guestWorld(floors);
  const targetOf = (admitted: GuestAdmitted): GuestAuditTarget => {
    const t = admitted.target;
    if (t.kind === 'missionControl' || t.kind === 'none') return { kind: 'missionControl' };
    const floor = floors.get(t.floorId);
    const floorPart = { floorId: t.floorId, ...(floor ? { floorName: floor.def.name } : {}) };
    if (t.kind === 'floor') return { kind: 'floor', ...floorPart };
    const name = workerInfo(t.workerId)?.name;
    return { kind: 'worker', ...floorPart, workerId: t.workerId, ...(name ? { workerName: name } : {}) };
  };
  return {
    world,
    sees(c: Client, workerId: string): boolean {
      if (!c.guest) return true;
      const floorId = world.floorOf(workerId);
      return !floorId ? c.guest.session.scope === 'office' : world.isOpen(floorId) && guestSeesWorker(c.guest, workerId, floorId, world.reposOf(workerId), world.kindOf(workerId));
    },
    admit(c: Client & { guest: GuestGrant }, msg: ClientMsg): GuestAdmitted | undefined {
      const ended = guestLinks.check(c.guest.linkId);
      if (ended) return c.ws.close(ended === 'disabled' ? GUEST_CLOSE_DISABLED : GUEST_CLOSE_ENDED, ended), undefined;
      const admitted = guestAdmit(c.guest, msg, c.floor, world);
      if (!admitted) {
        const requestId = typeof msg?.requestId === 'string' ? msg.requestId.slice(0, 64) : '';
        if (requestId) sendTo(c, { t: 'action.result', requestId, ok: false, error: GUEST_REFUSED });
      }
      return admitted;
    },
    record(c: Client & { guest: GuestGrant }, msg: ClientMsg, admitted: GuestAdmitted, ask: WorkerInfo['ask']) {
      if (!admitted.write || !admitted.audit) return;
      const target = targetOf(admitted);
      if (msg.t === 'term.input') {
        if (typeof msg.workerId === 'string' && c.attached.has(msg.workerId) && typeof msg.data === 'string') guestAudit.tty({ grant: c.guest, target }, msg.data);
        return;
      }
      const { action, detail } = guestAuditDetail(msg, { ask });
      guestAudit.record({ grant: c.guest, target, action: action ?? admitted.audit, ...(detail ? { detail } : {}) });
    },
  };
}
