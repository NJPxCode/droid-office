// HTTP for external guest sharing (docs/guest-sharing.md): the guest backend's whole request handler,
// and the owner's share-link management API on the main listener.
//
// The guest backend serves an explicit allowlist and nothing else: the companion's static bundle and
// `/dashboard` bootstrap without a token, then `GET /api/guest/hello` and the read routes the companion
// needs for in-scope floors and workers with a share link's token, plus picture uploads and terminal drops
// for write presets, in scope and audited. Every other path answers 404 whether or not it exists elsewhere.

import type http from 'node:http';
import type { Floor } from '../floor.js';
import type { Orchestrator } from '../orchestrator.js';
import type { WorkerManager } from '../workers.js';
import type { createDroidModelCatalogue } from '../droid-models.js';
import type { createDroidCommandCatalogue } from '../droid-commands.js';
import { cardResponse, CARD_ROUTE, type CardResponse } from '../whiteboard.js';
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
import type { createStaticFiles } from './static-files.js';
import { readBody, send } from './http-utils.js';
import { str } from './validation.js';

/** Response headers on everything the guest backend answers itself. */
const GUEST_HEADERS: Record<string, string> = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

const REFUSAL_STATUS: Record<GuestUnavailableReason, number> = { unavailable: 401, expired: 410, revoked: 410, disabled: 403 };

export function refuseGuest(res: http.ServerResponse, reason: GuestUnavailableReason, retryAfterMs?: number) {
  const body: GuestRefusal = { ok: false, reason, error: GUEST_UNAVAILABLE_TEXT[reason] };
  return send(res, retryAfterMs ? 429 : REFUSAL_STATUS[reason], body, retryAfterMs ? { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) } : {});
}

interface GuestHttpContext extends Pick<ReturnType<typeof createStaticFiles>, 'serveFile' | 'publicFile'> {
  guestLinks: GuestLinks;
  guestAudit: GuestAudit;
  guestFunnel(): GuestFunnel;
  floors: Map<string, Floor>;
  orchestrator: Orchestrator;
  workersOf(id: string): WorkerManager | undefined;
  availableDroidModels: ReturnType<typeof createDroidModelCatalogue>['get'];
  droidCommands: ReturnType<typeof createDroidCommandCatalogue>;
  floorRequest: ReturnType<typeof createFloorHttp>;
}

/**
 * Floor resources a guest may reach, by path: `methods` for every preset in scope, `write` only for write
 * presets. A route that reads a file by a path the guest chooses is write-only: a floor's directory can be
 * the owner's whole home folder, and a write guest already prompts the worker. `audit` marks the routes
 * that change something. Guests have no terminal, so none of the terminal's routes are here.
 */
const GUEST_FLOOR_ROUTES: Record<string, { methods: readonly string[]; write?: readonly string[]; worker: 'required' | 'optional' | 'none'; audit?: boolean }> = {
  '/api/thread/image': { methods: ['GET'], worker: 'required' },
  '/api/thread/file': { methods: [], write: ['GET'], worker: 'required' },
  '/api/thread/files': { methods: [], write: ['GET'], worker: 'required' },
  // Only pictures in the worker's own list of changes, inside its checkout (changes.ts).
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

/** Static files the companion page loads, served without a token like on every listener. */
function publicGuestPath(p: string): boolean {
  return p.startsWith('/assets/') || p.startsWith('/themes/') || p.startsWith('/icons/') || p.startsWith('/fonts/') || p === '/favicon.svg' || p === '/factory-glyph.svg' || p === '/dashboard.webmanifest';
}

export function createGuestHttp(ctx: GuestHttpContext) {
  const { guestLinks, guestAudit, floors, orchestrator, workersOf, availableDroidModels, droidCommands, floorRequest, serveFile, publicFile } = ctx;
  const world = guestWorld(floors);

  /** The floor a worker sits on (any worker kind on the floor's roster). */
  const floorOfWorker = (workerId: string): Floor | undefined => {
    for (const f of floors.values()) if (f.everyone().some((w) => w.id === workerId)) return f;
    return undefined;
  };
  const floorInScope = (grant: GuestGrant, floorId: string): boolean => !!floors.get(floorId) && (grant.session.scope === 'office' || guestFloorIds(grant).includes(floorId));
  /** Whether a worker (or the Orchestrator) is inside a grant's scope right now. */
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

  /** A Whiteboard card's files, only from floors in the grant's scope. Its capability path authenticates it, as everywhere. */
  const serveGuestCard = async (req: http.IncomingMessage, res: http.ServerResponse, grant: GuestGrant | undefined, rest: string) => {
    const slash = rest.indexOf('/');
    const cap = slash < 0 ? rest : rest.slice(0, slash);
    let rel: string;
    try {
      rel =
        slash < 0
          ? ''
          : rest
              .slice(slash + 1)
              .split('/')
              .map(decodeURIComponent)
              .join('/');
    } catch {
      rel = '\0';
    }
    const ifRange = req.headers['if-range'];
    const opts = { method: req.method, ifNoneMatch: req.headers['if-none-match'], range: req.headers.range, ifRange: Array.isArray(ifRange) ? ifRange[0] : ifRange };
    let out: CardResponse | undefined;
    if (/^[ks][A-Za-z0-9_-]{20,80}$/.test(cap)) {
      for (const f of floors.values()) {
        if (!guestCardFloor(grant, f.id)) continue;
        if ((out = await f.whiteboard.readCard(cap, rel, opts))) break;
      }
    }
    out ??= cardResponse(undefined, rel, () => undefined, opts);
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  };
  /**
   * Card frames and their relative assets cannot carry a token, so without one the capability in the path
   * authenticates them (as on every other listener), but only on floors an active link shows Whiteboards
   * for: an office link, or a floor link for that floor. A request that does carry a token is held to its
   * scope: a worker-only link sees no Whiteboard.
   */
  const guestCardFloor = (grant: GuestGrant | undefined, floorId: string): boolean => {
    if (grant) return grant.session.scope !== 'worker' && floorInScope(grant, floorId);
    return guestLinks.list().some((l) => {
      const scope = GUEST_PRESET_INFO[l.preset].scope;
      return l.status === 'active' && (scope === 'office' || (scope === 'floor' && guestFloorIds(l).includes(floorId)));
    });
  };

  /** The guest backend's request listener. */
  const guestRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    for (const [k, v] of Object.entries(GUEST_HEADERS)) res.setHeader(k, v);
    try {
      let url: URL;
      let p: string;
      try {
        url = new URL(req.url ?? '/', 'http://x');
        p = decodeURIComponent(url.pathname);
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
        return await serveGuestCard(req, res, grant, url.pathname.slice(CARD_ROUTE.length));
      }
      res.setHeader('x-frame-options', 'DENY');
      if (publicGuestPath(p)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Use GET' });
        const file = publicFile(p);
        if (file) return serveFile(res, file, p.startsWith('/assets/') ? true : p.startsWith('/themes/') ? 'revalidate' : false, req);
        return send(res, 404, { error: 'Not found' });
      }
      if (p === '/dashboard' || p === '/dashboard/' || p === '/dashboard.html') {
        const file = publicFile('/dashboard.html');
        if (!file) return send(res, 503, { error: 'This office is updating. Try again in a minute.' });
        return serveFile(res, file, false, req);
      }
      const floorRoute = GUEST_FLOOR_ROUTES[p];
      const chatRoute = GUEST_CHAT_ROUTES[p];
      const known = p === '/api/guest/hello' || p === '/api/agents/droid/models' || p === '/api/agents/droid/commands' || !!floorRoute || !!chatRoute;
      if (!known) return send(res, 404, { error: 'Not found' });
      const method = req.method ?? 'GET';
      // Embedded pictures (<img src>) cannot send a header, so read-only GETs may carry ?g=.
      const gate = guestLinks.authenticate(req, url, method === 'GET');
      if (!gate.ok) return refuseGuest(res, gate.reason, gate.retryAfterMs);
      const grant = gate.grant;
      const write = grant.session.write;

      if (chatRoute) {
        const floor = url.searchParams.get('floor');
        if (!floor || !chatRoute.includes(method) || !guestSeesChat(grant, floor, world)) return send(res, 404, { error: 'Not found' });
        return await floorRequest(req, res, p, url, () => method === 'POST');
      }
      if (p === '/api/guest/hello') {
        if (method !== 'GET') return send(res, 405, { error: 'Use GET' });
        return send(res, 200, { ok: true, session: grant.session } satisfies GuestHello);
      }
      if (p === '/api/agents/droid/models') {
        if (method !== 'GET' || !write) return send(res, 404, { error: 'Not found' });
        try {
          const catalogue = await availableDroidModels();
          return send(res, 200, { models: catalogue.models, defaultModel: catalogue.defaultModel, defaultReasoningEffort: catalogue.defaultReasoningEffort });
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
          if (!folder) return send(res, 404, { error: 'No such worker' });
          return send(res, 200, { commands: await droidCommands.get(folder) });
        }
        const floorId = str(url.searchParams.get('floor'), 64);
        if (!floorInScope(grant, floorId) || grant.session.scope === 'worker') return send(res, 404, { error: 'No such floor' });
        return send(res, 200, { commands: await droidCommands.get(floors.get(floorId)!.dir) });
      }

      // Floor resources: the method must be allowed for this preset, and every floor and worker named must be in scope.
      const route = floorRoute!;
      const allowed = route.methods.includes(method) || (write && (route.write ?? []).includes(method));
      if (!allowed) return send(res, 404, { error: 'Not found' });
      const floorId = url.searchParams.get('floor');
      const workerId = str(url.searchParams.get('worker'), 32);
      const mission = workerId === ORCHESTRATOR_ID;
      // The Hire dialog's @ list names its floor and no worker: the floor's folder, like a floor resource.
      const floorOnly = p === '/api/thread/files' && !url.searchParams.has('worker');
      if (route.worker === 'required' && !floorOnly && !workerInScope(grant, workerId)) return send(res, 404, { error: 'No such worker' });
      if (route.worker === 'optional' && url.searchParams.has('worker') && !workerInScope(grant, workerId)) return send(res, 404, { error: 'No such worker' });
      if ((route.worker === 'none' || floorOnly) && grant.session.scope === 'worker') return send(res, 404, { error: 'Not found' });
      if (floorId !== null && !floorInScope(grant, floorId)) return send(res, 404, { error: 'No such floor' });
      // Another floor's repository of a worker across repositories (?repo= names that floor).
      const repo = url.searchParams.get('repo');
      if (repo && !floorInScope(grant, repo)) return send(res, 404, { error: 'No such worker' });
      // A worker route without ?floor= resolves the worker's own floor; one with it must name that floor.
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
      // The guest page's own requests: its Origin was checked against the guest origin by the backend listener.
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

  /** The create form's choices: every open floor and the workers on it now (never a shell: guests have no terminal). */
  const targets = (): GuestTargetFloor[] =>
    [...floors.values()].map((f) => ({
      id: f.id,
      name: f.def.name,
      workers: f
        .everyone()
        .filter((w) => w.kind !== 'shell')
        .map((w) => ({ id: w.id, name: w.name })),
    }));

  /** The owner's Share list, and what this requester may do with it. */
  const state = (manage: GuestManage = 'full'): GuestLinksState => ({
    manage,
    on: guestLinks.on,
    transport: ctx.guestFunnel().state(),
    links: guestLinks.list(),
    guests: guestLinks.liveCount(),
    max: GUEST_LINKS_MAX,
    targets: targets(),
  });

  /** The kill switch: off disconnects every guest at once, then removes the Funnel mapping. */
  const setSharing = async (on: boolean, manage: GuestManage = 'full'): Promise<GuestLinksState> => {
    guestLinks.setOn(on);
    await ctx.guestFunnel().set(on);
    console.log(`  🔗  External sharing is ${on ? 'on' : 'off'}`);
    return state(manage);
  };

  /**
   * `/api/guest-links*` for an authenticated owner request (never a guest). `full` is the office's own page
   * on its own machine; `limited` may read, revoke and turn sharing off, never create a link or turn it on.
   */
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
        let body: Record<string, unknown>;
        try {
          const raw: unknown = JSON.parse(await readBody(req, 4096));
          body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
        } catch {
          return send(res, 400, { error: 'Send JSON' });
        }
        const updated = guestLinks.updateFloors(id, body.floorIds);
        if (!updated.ok) return send(res, updated.status, { error: updated.error });
        console.log(`  🔗  Share link “${updated.link.label}” updated`);
        return send(res, 200, state(manage));
      }
      if (method !== 'DELETE') return send(res, 405, { error: 'Use PATCH or DELETE' });
      const label = guestLinks.get(id)?.label;
      if (!guestLinks.revoke(id)) return send(res, 404, { error: 'No such active share link' });
      console.log(`  🔗  Share link “${label}” revoked`);
      return send(res, 200, state(manage));
    }
    if (p !== '/api/guest-links') return send(res, 404, { error: 'Not found' });
    if (method === 'GET') return send(res, 200, state(manage));
    if (method === 'POST' && manage !== 'full') return send(res, 403, ownMachineOnly);
    let body: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(await readBody(req, 4096));
      body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    } catch {
      return send(res, 400, { error: 'Send JSON' });
    }
    if (method === 'PUT') {
      if (typeof body.on !== 'boolean') return send(res, 400, { error: 'Send JSON: {"on": true}' });
      if (body.on && manage !== 'full') return send(res, 403, ownMachineOnly);
      const locked = ctx.guestFunnel().state().locked;
      if (body.on && locked) return send(res, 403, { error: locked });
      return send(res, 200, await setSharing(body.on, manage));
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
      console.log(`  🔗  Share link “${made.link.label}” created`);
      return send(res, 200, { link: made.link, url: guestShareUrl(origin, made.token), state: state(manage) } satisfies GuestLinkCreated);
    }
    return send(res, 405, { error: 'Use GET, PUT or POST' });
  };

  return { guestRequest, ownerRequest };
}
