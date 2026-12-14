import type http from 'node:http';
import type { Floor } from '../floor.js';
import type { Orchestrator } from '../orchestrator.js';
import type { WorkerManager } from '../workers.js';
import type { createDroidModelCatalogue } from '../droid-models.js';
import type { createDroidCommandCatalogue } from '../droid-commands.js';
import { CARD_ROUTE } from '../whiteboard.js';
import type { GuestAudit } from '../guest-audit.js';
import type { GuestFunnel } from '../guest-funnel.js';
import { guestTokenOf, type GuestGrant, type GuestLinks } from '../guest-links.js';
import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';
import {
  GUEST_AUDIT_PAGE_MAX,
  GUEST_LINKS_MAX,
  GUEST_PRESET_INFO,
  GUEST_UNAVAILABLE_TEXT,
  guestFloorIds,
  guestShareUrl,
  type GuestAuditTarget,
  type GuestHello,
  type GuestLinkCreated,
  type GuestLinksState,
  type GuestManage,
  type GuestRefusal,
  type GuestTargetFloor,
  type GuestUnavailableReason,
} from '../../shared/guest-links.js';
import { GUEST_CHAT_ROUTES, guestSeesChat, guestSeesWorker, repoFloors } from '../../shared/guest-policy.js';
import { guestWorld } from './guest-gate.js';
import type { createFloorHttp } from './floor-http.js';
import { readJsonObj, send, serveCardFrom, str } from './http-utils.js';
const REFUSAL_STATUS: Record<GuestUnavailableReason, number> = { unavailable: 401, expired: 410, revoked: 410, disabled: 403 };
export function refuseGuest(res: http.ServerResponse, reason: GuestUnavailableReason, retryAfterMs?: number) {
  const body: GuestRefusal = { ok: false, reason, error: GUEST_UNAVAILABLE_TEXT[reason] };
  return send(res, retryAfterMs ? 429 : REFUSAL_STATUS[reason], body, retryAfterMs ? { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) } : {});
}
type GuestHttpContext = {
  serveFile(res: http.ServerResponse, file: string, cache: boolean | 'revalidate', req?: http.IncomingMessage): void;
  publicFile(p: string): string | undefined;
  guestLinks: GuestLinks;
  guestAudit: GuestAudit;
  guestFunnel(): GuestFunnel;
  floors: Map<string, Floor>;
  orchestrator: Orchestrator;
  workersOf(id: string): WorkerManager | undefined;
  availableDroidModels: ReturnType<typeof createDroidModelCatalogue>['get'];
  droidCommands: ReturnType<typeof createDroidCommandCatalogue>;
  floorRequest: ReturnType<typeof createFloorHttp>;
};
const GUEST_FLOOR_ROUTES: Record<string, { methods: readonly string[]; write?: readonly string[]; worker: 'required' | 'optional' | 'none'; audit?: boolean }> = {
  '/api/thread/image': { methods: ['GET'], worker: 'required' },
  '/api/thread/file': { methods: [], write: ['GET'], worker: 'required' },
  '/api/thread/files': { methods: [], write: ['GET'], worker: 'required' },
  '/api/changes/file': { methods: ['GET'], worker: 'required' },
  '/api/prompt/image': { methods: [], write: ['POST', 'DELETE'], worker: 'optional', audit: true },
  '/api/whiteboard/file': { methods: ['GET'], worker: 'none' },
  '/api/whiteboard/render': { methods: ['GET'], worker: 'none' },
  '/api/whiteboard/render/status': { methods: ['GET'], worker: 'none' },
  '/api/whiteboard/blob': { methods: [], write: ['POST'], worker: 'none', audit: true },
  '/api/gh/pull': { methods: ['GET'], worker: 'none' },
  '/api/gh/issue': { methods: ['GET'], worker: 'none' },
  '/api/gh/pull/diff': { methods: ['GET'], worker: 'none' },
  '/api/gh/labels': { methods: [], write: ['GET'], worker: 'none' },
};
const publicGuestPath = (p: string) => p.startsWith('/assets/') || p.startsWith('/themes/') || p.startsWith('/icons/') || p.startsWith('/fonts/') || p === '/favicon.svg' || p === '/factory-glyph.svg' || p === '/dashboard.webmanifest';
export function createGuestHttp(ctx: GuestHttpContext) {
  const { guestLinks, guestAudit, floors, orchestrator, workersOf, availableDroidModels, droidCommands, floorRequest, serveFile, publicFile } = ctx;
  const world = guestWorld(floors);
  const floorOfWorker = (workerId: string): Floor | undefined => {
    for (const f of floors.values()) if (f.everyone().some((w) => w.id === workerId)) return f;
    return undefined;
  };
  const floorInScope = (grant: GuestGrant, floorId: string) => !!floors.get(floorId) && (grant.session.scope === 'office' || guestFloorIds(grant).includes(floorId));
  const workerInScope = (grant: GuestGrant, workerId: string): boolean => {
    if (!workerId) return false;
    if (workerId === ORCHESTRATOR_ID) return grant.session.missionControl;
    const floor = floorOfWorker(workerId);
    const worker = floor?.everyone().find((w) => w.id === workerId);
    return !!floor && !!worker && guestSeesWorker(grant, workerId, floor.id, repoFloors(worker), worker.kind);
  };
  const auditTarget = (workerId: string, floorId: string | undefined): GuestAuditTarget => {
    if (workerId === ORCHESTRATOR_ID) return { kind: 'missionControl' };
    const floor = (floorId ? floors.get(floorId) : undefined) ?? (workerId ? floorOfWorker(workerId) : undefined);
    const worker = workerId ? floor?.everyone().find((w) => w.id === workerId) : undefined;
    if (worker && floor) return { kind: 'worker', floorId: floor.id, floorName: floor.def.name, workerId: worker.id, workerName: worker.name };
    return { kind: 'floor', ...(floor ? { floorId: floor.id, floorName: floor.def.name } : {}) };
  };
  const guestCardFloor = (grant: GuestGrant | undefined, floorId: string): boolean =>
    grant
      ? grant.session.scope !== 'worker' && floorInScope(grant, floorId)
      : guestLinks.list().some((l) => l.status === 'active' && (GUEST_PRESET_INFO[l.preset].scope === 'office' || (GUEST_PRESET_INFO[l.preset].scope === 'floor' && guestFloorIds(l).includes(floorId))));
  const guestRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    void (res.setHeader('x-content-type-options', 'nosniff'), res.setHeader('referrer-policy', 'no-referrer'));
    try {
      let url: URL;
      let p: string;
      try {
        void ((url = new URL(req.url ?? '/', 'http://x')), (p = decodeURIComponent(url.pathname)));
      } catch {
        return send(res, 400, { error: 'Bad request' });
      }
      if (url.pathname.startsWith(CARD_ROUTE)) {
        if (!guestLinks.on) return refuseGuest(res, 'disabled');
        let grant: GuestGrant | undefined;
        if (guestTokenOf(req, url, true)) {
          const gate = guestLinks.authenticate(req, url, true);
          if (!gate.ok) return refuseGuest(res, gate.reason, gate.retryAfterMs);
          grant = gate.grant;
        }
        return await serveCardFrom(req, res, floors, url.pathname.slice(CARD_ROUTE.length), (id) => guestCardFloor(grant, id));
      }
      res.setHeader('x-frame-options', 'DENY');
      if (publicGuestPath(p)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Use GET' });
        const file = publicFile(p);
        return file ? serveFile(res, file, p.startsWith('/assets/') ? true : p.startsWith('/themes/') ? 'revalidate' : false, req) : send(res, 404, { error: 'Not found' });
      }
      if (p === '/dashboard' || p === '/dashboard/' || p === '/dashboard.html') {
        const file = publicFile('/dashboard.html');
        return file ? serveFile(res, file, false, req) : send(res, 503, { error: 'This office is updating. Try again in a minute.' });
      }
      const floorRoute = GUEST_FLOOR_ROUTES[p];
      const chatRoute = GUEST_CHAT_ROUTES[p];
      if (p !== '/api/guest/hello' && p !== '/api/agents/droid/models' && p !== '/api/agents/droid/commands' && !floorRoute && !chatRoute) return send(res, 404, { error: 'Not found' });
      const method = req.method ?? 'GET';
      const gate = guestLinks.authenticate(req, url, method === 'GET');
      if (!gate.ok) return refuseGuest(res, gate.reason, gate.retryAfterMs);
      const { grant } = gate;
      const { write } = grant.session;
      if (chatRoute) {
        const floor = url.searchParams.get('floor');
        return !floor || !chatRoute.includes(method) || !guestSeesChat(grant, floor, world) ? send(res, 404, { error: 'Not found' }) : await floorRequest(req, res, p, url, () => method === 'POST');
      }
      if (p === '/api/guest/hello') return method === 'GET' ? send(res, 200, { ok: true, session: grant.session } satisfies GuestHello) : send(res, 405, { error: 'Use GET' });
      if (p === '/api/agents/droid/models') {
        if (method !== 'GET' || !write) return send(res, 404, { error: 'Not found' });
        try {
          const { models, defaultModel, defaultReasoningEffort } = await availableDroidModels();
          return send(res, 200, { models, defaultModel, defaultReasoningEffort });
        } catch {
          return send(res, 502, { error: 'Could not load Droid models' });
        }
      }
      if (p === '/api/agents/droid/commands') {
        if (method !== 'GET' || !write) return send(res, 404, { error: 'Not found' });
        const workerId = str(url.searchParams.get('worker'), 32);
        if (url.searchParams.has('worker')) {
          if (!workerInScope(grant, workerId)) return send(res, 404, { error: 'No such worker' });
          const folder = workerId === ORCHESTRATOR_ID ? orchestrator.cwd : workersOf(workerId)?.agentFolder(workerId);
          return folder ? send(res, 200, { commands: await droidCommands.get(folder) }) : send(res, 404, { error: 'No such worker' });
        }
        const floorId = str(url.searchParams.get('floor'), 64);
        return !floorInScope(grant, floorId) || grant.session.scope === 'worker' ? send(res, 404, { error: 'No such floor' }) : send(res, 200, { commands: await droidCommands.get(floors.get(floorId)!.dir) });
      }
      const route = floorRoute!;
      if (!route.methods.includes(method) && !(write && route.write?.includes(method))) return send(res, 404, { error: 'Not found' });
      const floorId = url.searchParams.get('floor');
      const workerId = str(url.searchParams.get('worker'), 32);
      const mission = workerId === ORCHESTRATOR_ID;
      const floorOnly = p === '/api/thread/files' && !url.searchParams.has('worker');
      if ((route.worker === 'required' && !floorOnly && !workerInScope(grant, workerId)) || (route.worker === 'optional' && url.searchParams.has('worker') && !workerInScope(grant, workerId)))
        return send(res, 404, { error: 'No such worker' });
      if ((route.worker === 'none' || floorOnly) && grant.session.scope === 'worker') return send(res, 404, { error: 'Not found' });
      if (floorId !== null && !floorInScope(grant, floorId)) return send(res, 404, { error: 'No such floor' });
      const repo = url.searchParams.get('repo');
      if (repo && !floorInScope(grant, repo)) return send(res, 404, { error: 'No such worker' });
      if (route.worker !== 'none' && !mission && workerId && floorId !== null && floorOfWorker(workerId)?.id !== floorId) return send(res, 404, { error: 'No such worker' });
      if ((route.worker === 'none' || floorOnly || (route.worker === 'optional' && !mission)) && floorId === null) return send(res, 404, { error: 'No such floor' });
      const mutation = method !== 'GET';
      if (route.audit && mutation) {
        const target = auditTarget(workerId, floorId ?? undefined);
        const detail = p === '/api/prompt/image' ? (method === 'DELETE' ? 'Removed a picture from a prompt' : `Picture for a prompt: ${str(url.searchParams.get('name'), 120) || 'untitled'}`) : 'File added to the Whiteboard';
        res.once('finish', () => {
          if (res.statusCode < 300) guestAudit.record({ grant, target, action: p === '/api/whiteboard/blob' ? 'whiteboard' : 'upload', detail });
        });
      }
      return await floorRequest(
        req,
        res,
        p,
        url,
        () => mutation,
        () => false,
      );
    } catch (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong' });
    }
  };
  const targets = (): GuestTargetFloor[] =>
    [...floors.values()].map((f) => ({
      id: f.id,
      name: f.def.name,
      workers: f
        .everyone()
        .filter((w) => w.kind !== 'shell')
        .map((w) => ({ id: w.id, name: w.name })),
    }));
  const state = (manage: GuestManage = 'full'): GuestLinksState => ({ manage, on: guestLinks.on, transport: ctx.guestFunnel().state(), links: guestLinks.list(), guests: guestLinks.liveCount(), max: GUEST_LINKS_MAX, targets: targets() });
  const ownerRequest = async (req: http.IncomingMessage, res: http.ServerResponse, p: string, url: URL, manage: GuestManage) => {
    const method = req.method ?? 'GET';
    const ownMachineOnly = { error: 'Share links are created, and sharing is turned on, only from the office itself on its own computer.' };
    if (p === '/api/guest-links/audit') {
      if (method !== 'GET') return send(res, 405, { error: 'Use GET' });
      const limit = Number(url.searchParams.get('limit') ?? 50);
      return send(res, 200, guestAudit.read({ before: str(url.searchParams.get('before'), 64) || undefined, limit: Number.isFinite(limit) ? Math.min(GUEST_AUDIT_PAGE_MAX, limit) : 50 }));
    }
    if (p.startsWith('/api/guest-links/')) {
      const id = p.slice('/api/guest-links/'.length);
      if (method === 'PATCH') {
        if (manage !== 'full') return send(res, 403, ownMachineOnly);
        const body = await readJsonObj(req, 4096);
        if (!body) return send(res, 400, { error: 'Send JSON' });
        const updated = guestLinks.updateFloors(id, body.floorIds);
        return !updated.ok ? send(res, updated.status, { error: updated.error }) : (console.log(`  🔗  Share link “${updated.link.label}” updated`), send(res, 200, state(manage)));
      }
      if (method !== 'DELETE') return send(res, 405, { error: 'Use PATCH or DELETE' });
      const label = guestLinks.get(id)?.label;
      return !guestLinks.revoke(id) ? send(res, 404, { error: 'No such active share link' }) : (console.log(`  🔗  Share link “${label}” revoked`), send(res, 200, state(manage)));
    }
    if (p !== '/api/guest-links') return send(res, 404, { error: 'Not found' });
    if (method === 'GET') return send(res, 200, state(manage));
    if (method === 'POST' && manage !== 'full') return send(res, 403, ownMachineOnly);
    const body = await readJsonObj(req, 4096);
    if (!body) return send(res, 400, { error: 'Send JSON' });
    if (method === 'PUT') {
      if (typeof body.on !== 'boolean') return send(res, 400, { error: 'Send JSON: {"on": true}' });
      if (body.on && manage !== 'full') return send(res, 403, ownMachineOnly);
      const locked = ctx.guestFunnel().state().locked;
      if (body.on && locked) return send(res, 403, { error: locked });
      return guestLinks.setOn(body.on), await ctx.guestFunnel().set(body.on), console.log(`  🔗  External sharing is ${body.on ? 'on' : 'off'}`), send(res, 200, state(manage));
    }
    if (method === 'POST') {
      if (!guestLinks.on) return send(res, 409, { error: 'Turn on external sharing first.' });
      const origin = ctx.guestFunnel().origin();
      if (!origin) {
        const t = ctx.guestFunnel().state();
        return send(res, 409, { error: t.reason ? `Sharing isn’t reachable yet: ${t.reason}` : 'Sharing isn’t reachable yet. Wait for Tailscale Funnel to start.' });
      }
      const made = guestLinks.create({ label: body.label, preset: body.preset, floorId: body.floorId, floorIds: body.floorIds, workerId: body.workerId, expiry: body.expiry ?? 'never' });
      if (!made.ok) return send(res, made.status, { error: made.error });
      return console.log(`  🔗  Share link “${made.link.label}” created`), send(res, 200, { link: made.link, url: guestShareUrl(origin, made.token), state: state(manage) } satisfies GuestLinkCreated);
    }
    return send(res, 405, { error: 'Use GET, PUT or POST' });
  };
  return { guestRequest, ownerRequest };
}
