import { realpath } from 'node:fs/promises';
import type http from 'node:http';
import type { Config } from '../config.js';
import { serveDeepLinkBounce } from '../deep-links.js';
import { DEEP_LINK_OPEN_PREFIX } from '../../shared/deep-links.js';
import { COMPANION_OFF, type PairedDevice, type PairingState } from '../../shared/devices.js';
import { CHAT_PICTURE_MAX, CHAT_PROFILE_PATH } from '../../shared/floor-chat.js';
import { parseChatProfile, type ChatProfile } from '../chat-profile.js';
import { isGuestRequest, isLocalRequest, lanAllowed, lanTokenOk, reboundLoopback } from '../lan.js';
import type { DevicesStore } from '../devices.js';
import type { WebCompanion } from '../web-companion.js';
import type { TailnetHttps } from '../tailnet-https.js';
import { hostUpdateCommand, type HostUpdates } from '../host-updates.js';
import type { GitHubRelease } from '../github-releases.js';
import type { HotReload } from '../hot-reload.js';
import { officeStatus } from '../office-status.js';
import { orchestratorNeedsOwner, ORCHESTRATOR_ID, type MissionControlState } from '../../shared/mission-control.js';
import { readGpuStats } from '../gpu-stats.js';
import { mintGeminiLiveSession, validResumeHandle } from '../gemini-live.js';
import { createDroidUsage } from '../droid-usage.js';
import type { VoiceCallsState } from '../../shared/voice-cost.js';
import type { VoiceOfficeSnapshot, VoiceStopResult, VoiceTerminalResult } from '../../shared/voice-relay.js';
import type { VoiceSettingsState } from '../../shared/voice-settings.js';
import { voiceResumeConfig, type VoiceSessionConfig } from '../voice-settings.js';
import { hireSessions } from '../hire-sessions.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import { SEARCH_MAX } from '../../shared/search.js';
import type { TrackpadHaptics } from '../haptics.js';
import type { Floor } from '../floor.js';
import type { Orchestrator } from '../orchestrator.js';
import type { WorkerManager } from '../workers.js';
import type { RemoteMcp } from '../remote-mcp-http.js';
import type { RemoteMcpState } from '../../shared/remote-mcp.js';
import type { createDroidModelCatalogue } from '../droid-models.js';
import type { createDroidCommandCatalogue } from '../droid-commands.js';
import { resolveSoundCloudStation } from '../soundcloud.js';
import type { ImageProxy } from '../decor.js';
import { CARD_ROUTE } from '../whiteboard.js';
import type { Client } from './client.js';
import { isFloorHttpPath, type createFloorHttp } from './floor-http.js';
import type { createGuestHttp } from './guest-http.js';
import { readBody, readJsonObj, sameOrigin, send, sendSandboxed, statusRequest, str } from './http-utils.js';
type HttpContext = {
  access(req: http.IncomingMessage, url: URL): { ok: boolean; device?: PairedDevice; header?: boolean; unpaired?: boolean; rebound?: boolean };
  ownPage(req: http.IncomingMessage): boolean;
  officeCard(): { name: string; version: string };
  pairingState(): Promise<PairingState>;
  setCompanion(on: boolean): void;
  forgetDevice(id: string): boolean;
  refuseHttp(res: http.ServerResponse, api: boolean, unpaired?: boolean): void;
  serveFile(res: http.ServerResponse, file: string, cache: boolean | 'revalidate', req?: http.IncomingMessage): void;
  publicFile(p: string): string | undefined;
  serveIndex(res: http.ServerResponse, token: string | null, req: http.IncomingMessage, page: 'index.html' | 'dashboard.html'): void;
  cfg: Config;
  lanToken: string;
  devices: DevicesStore;
  companion: WebCompanion;
  clients: Map<string, Client>;
  floors: Map<string, Floor>;
  orchestrator: Orchestrator;
  missionState(): MissionControlState;
  remoteMcp(): RemoteMcp | undefined;
  tailnetHttps(): TailnetHttps;
  deepLinkBase(): string | undefined;
  toastAll(text: string): void;
  hostUpdates: HostUpdates;
  androidRelease(): Promise<GitHubRelease>;
  automationRequest(req: http.IncomingMessage, res: http.ServerResponse, own: boolean): Promise<void>;
  trackpadHaptics: TrackpadHaptics;
  hotReload: HotReload;
  reloadScript: string;
  availableDroidModels: ReturnType<typeof createDroidModelCatalogue>['get'];
  droidCommands: ReturnType<typeof createDroidCommandCatalogue>;
  workersOf(id: string): WorkerManager | undefined;
  images: ImageProxy;
  serveCard(req: http.IncomingMessage, res: http.ServerResponse, rest: string): Promise<void>;
  floorRequest: ReturnType<typeof createFloorHttp>;
  guestOwnerRequest: ReturnType<typeof createGuestHttp>['ownerRequest'];
  chatProfile: ChatProfile;
  voiceSession(): VoiceSessionConfig;
  voiceSettings(): VoiceSettingsState;
  voiceCalls(): VoiceCallsState;
  voiceOffice?(floor?: string): VoiceOfficeSnapshot | { error: string };
  voiceTerminal?(name: string, floor?: string, lines?: number): VoiceTerminalResult | { error: string };
  voiceStop?(name?: string, floor?: string): VoiceStopResult | { error: string };
};
const PUBLIC_NO_CACHE = new Set(['/favicon.svg', '/factory-glyph.svg', '/manifest.webmanifest', '/dashboard.webmanifest']);
export function createHttpHandler(ctx: HttpContext) {
  const droidUsage = createDroidUsage();
  const {
    cfg,
    lanToken,
    devices,
    companion,
    clients,
    floors,
    orchestrator,
    missionState,
    deepLinkBase,
    toastAll,
    hostUpdates,
    androidRelease,
    automationRequest,
    trackpadHaptics,
    hotReload,
    reloadScript,
    availableDroidModels,
    droidCommands,
    workersOf,
    images,
    serveCard,
    floorRequest,
    guestOwnerRequest,
    access,
    ownPage,
    officeCard,
    pairingState,
    setCompanion,
    forgetDevice,
    refuseHttp,
    serveFile,
    publicFile,
    serveIndex,
    voiceSession,
    voiceSettings,
    voiceCalls,
  } = ctx;
  const servePublic = (res: http.ServerResponse, req: http.IncomingMessage, p: string, cache: boolean | 'revalidate') => {
    const file = publicFile(p);
    if (file) serveFile(res, file, cache, req);
    else res.writeHead(404).end();
  };
  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (isGuestRequest(req)) return send(res, 404, { error: 'Not found' });
    try {
      let url: URL;
      let p: string;
      try {
        void ((url = new URL(req.url ?? '/', 'http://x')), (p = decodeURIComponent(url.pathname)));
      } catch {
        return send(res, 400, { error: 'Bad request' });
      }
      if (p.startsWith('/assets/')) return servePublic(res, req, p, true);
      if (p.startsWith('/props/') || p.startsWith('/themes/') || p.startsWith('/fonts/') || p === '/terminal/ghostty-vt.wasm') return servePublic(res, req, p, 'revalidate');
      if (PUBLIC_NO_CACHE.has(p) || p.startsWith('/icons/')) return servePublic(res, req, p, false);
      if (url.pathname.startsWith(CARD_ROUTE)) return await serveCard(req, res, url.pathname.slice(CARD_ROUTE.length));
      if (p === '/open' || p.startsWith(DEEP_LINK_OPEN_PREFIX)) return serveDeepLinkBounce(req, res, req.url ?? p, cfg.tls || !isLocalRequest(req) ? 'https' : 'http', deepLinkBase());
      if (p === '/dashboard' || p === '/dashboard/' || p === '/dashboard.html') {
        const file = publicFile('/dashboard.html');
        if (!file) return send(res, 503, { error: 'Companion bundle missing. Rebuild or update Droid Office.' });
        return isLocalRequest(req) && !reboundLoopback(req) ? serveIndex(res, null, req, 'dashboard.html') : serveFile(res, file, false, req);
      }
      if (p === '/api/mobile/pair' && req.method === 'POST') {
        if (reboundLoopback(req) && !lanTokenOk(url.searchParams.get('t'), lanToken)) return send(res, 403, { error: 'Forbidden' });
        if (!lanAllowed(req, url, lanToken)) return refuseHttp(res, true);
        if (req.headers.origin && !sameOrigin(req, cfg)) return send(res, 403, { error: 'Forbidden' });
        let body: { device?: unknown; kind?: unknown } | null;
        try {
          const text = await readBody(req, 4096);
          body = text.trim() ? JSON.parse(text) : {};
        } catch {
          return send(res, 400, { error: 'Send JSON: {"device": "Pixel 10 Pro XL"}' });
        }
        const browser = body?.kind === 'browser';
        if (browser && !companion.on) return send(res, 403, { error: COMPANION_OFF, companionOff: true });
        if (browser && !sameOrigin(req, cfg)) return send(res, 403, { error: 'Pair this browser from the office’s own address.' });
        const paired = devices.pair(body && typeof body === 'object' ? body.device : undefined, browser ? 'browser' : undefined);
        if (!paired) return send(res, 409, { error: 'Too many devices are paired with this office. Forget one in ⚙️ Settings → Phone & web first.' });
        void (console.log(`  📱 ${paired.device.name} paired with the office`), toastAll(`📱 ${paired.device.name} paired with the office`));
        return send(res, 200, { deviceId: paired.device.id, token: paired.token, office: officeCard(), ...(browser ? { device: paired.device } : {}) });
      }
      const gate = access(req, url);
      if (gate.rebound) return send(res, 403, { error: 'Forbidden' });
      if (!gate.ok) return refuseHttp(res, p.startsWith('/api/'), gate.unpaired);
      if (!companion.on && (gate.device?.kind === 'browser' || (p === '/api/mobile/hello' && url.searchParams.get('client') === 'dashboard'))) return send(res, 403, { error: COMPANION_OFF, companionOff: true });
      if (req.headers.origin && !sameOrigin(req, cfg)) return send(res, 403, { error: 'Forbidden' });
      if (gate.device) devices.seen(gate.device.id);
      const ownRequest = () => sameOrigin(req, cfg) || (!!gate.device && !!gate.header);
      if (p === '/api/health') return send(res, 200, { ok: true });
      if (p === '/api/host/update') {
        if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST' });
        if (req.method === 'POST' && !ownRequest()) return send(res, 403, { error: 'Forbidden' });
        let command = hostUpdateCommand(null);
        if (req.method === 'POST') {
          try {
            command = hostUpdateCommand(JSON.parse(await readBody(req, 1024)));
          } catch {
            return send(res, 400, { error: 'Send an update action as JSON.' });
          }
          if (!command) return send(res, 400, { error: 'Use check, or install with the offered version.' });
        }
        try {
          return send(res, 200, await hostUpdates.request(command ?? { action: 'status' }));
        } catch (err) {
          return send(res, 409, { error: (err as Error).message });
        }
      }
      if (p === '/api/automation') return automationRequest(req, res, ownRequest());
      if (p === '/api/mobile/hello' && req.method === 'GET') return send(res, 200, { ok: true, office: officeCard(), ...(gate.device ? { deviceId: gate.device.id } : {}) });
      if (p === '/api/mobile/app-release' && req.method === 'GET')
        try {
          return send(res, 200, await androidRelease());
        } catch (err) {
          return send(res, 502, { error: `The office couldn't read the newest release from GitHub: ${(err as Error).message}` });
        }
      if (p === '/api/mobile/pair' && req.method === 'DELETE') {
        if (!gate.device) return send(res, 400, { error: 'Send the device token to unpair (Authorization: Bearer <token>)' });
        return !ownRequest() ? send(res, 403, { error: 'Forbidden' }) : (forgetDevice(gate.device.id), send(res, 200, { ok: true }));
      }
      if (p === '/api/mobile/pairing' || p === '/api/mobile/companion' || p === '/api/mobile/https' || p.startsWith('/api/mobile/devices/')) {
        if (gate.device || !ownPage(req)) return send(res, 403, { error: 'Pair devices from the office itself, on its own machine' });
        if (p === '/api/mobile/pairing' && req.method === 'GET') return send(res, 200, await pairingState());
        if ((p === '/api/mobile/companion' || p === '/api/mobile/https') && req.method === 'PUT') {
          const body = await readJsonObj(req, 1024);
          if (typeof body?.on !== 'boolean') return send(res, 400, { error: 'Send JSON: {"on": true}' });
          if (p === '/api/mobile/https') {
            if (cfg.tailnetHttps === false) return send(res, 403, { error: 'Tailscale HTTPS is disabled by DROID_OFFICE_TAILNET_HTTPS=off.' });
            await ctx.tailnetHttps().set(body.on);
          } else setCompanion(body.on);
          return send(res, 200, await pairingState());
        }
        if (p.startsWith('/api/mobile/devices/') && req.method === 'DELETE') return forgetDevice(p.slice('/api/mobile/devices/'.length)) ? send(res, 200, await pairingState()) : send(res, 404, { error: 'No such phone' });
        return send(res, 405, { error: 'Method not allowed' });
      }
      if (p === '/api/guest-links' || p.startsWith('/api/guest-links/')) {
        const manage = !gate.device && ownPage(req) ? 'full' : 'limited';
        return manage === 'limited' && req.method !== 'GET' && !ownRequest() ? send(res, 403, { error: 'Forbidden' }) : await guestOwnerRequest(req, res, p, url, manage);
      }
      if (p === CHAT_PROFILE_PATH) {
        if (req.method === 'GET') return send(res, 200, ctx.chatProfile.get());
        if (req.method !== 'PUT') return send(res, 405, { error: 'Use GET or PUT' });
        if (!ownRequest()) return send(res, 403, { error: 'Forbidden' });
        const profile = parseChatProfile(
          await readBody(req, CHAT_PICTURE_MAX + 1024)
            .then((t) => JSON.parse(t))
            .catch(() => null),
        );
        if (!profile) return send(res, 400, { error: 'Invalid chat profile. Check your name and picture.' });
        ctx.chatProfile.set(profile);
        for (const floor of floors.values()) floor.chat.ownerChanged();
        return send(res, 200, profile);
      }
      if (p === '/api/remote-mcp') {
        const remoteMcp = ctx.remoteMcp();
        if (gate.device || !ownPage(req)) return send(res, 403, { error: 'External workers are set up from the office itself, on its own computer' });
        if (!remoteMcp) return send(res, 200, { on: false, status: 'off', locked: 'This office was started with DROID_OFFICE_REMOTE_MCP=off.', bots: [] } satisfies RemoteMcpState);
        if (req.method === 'GET') return send(res, 200, await remoteMcp.refresh());
        if (req.method !== 'PUT' && req.method !== 'POST') return send(res, 405, { error: 'Use GET, PUT or POST' });
        const body = await readJsonObj(req, 8192);
        if (!body) return send(res, 400, { error: 'Send JSON' });
        if (req.method === 'PUT') return typeof body.on === 'boolean' ? send(res, 200, await remoteMcp.set(body.on)) : send(res, 400, { error: 'Send JSON: {"on": true}' });
        const [name, id] = [typeof body.name === 'string' ? body.name.trim() : '', typeof body.id === 'string' ? body.id : ''];
        const parseGrok = (raw: unknown): { webhookUrl: string; webhookToken?: string } | null | undefined => {
          if (raw === undefined || raw === null) return raw;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('grokBot takes null or {webhookUrl, webhookToken}');
          const g = raw as Record<string, unknown>;
          return { webhookUrl: typeof g.webhookUrl === 'string' ? g.webhookUrl : '', ...(typeof g.webhookToken === 'string' ? { webhookToken: g.webhookToken } : {}) };
        };
        try {
          if (body.action === 'add' && name && name.length <= 60) {
            const grokBot = parseGrok(body.grokBot);
            return grokBot === null ? send(res, 400, { error: 'Omit grokBot or pass {webhookUrl, webhookToken} when adding a bot' }) : send(res, 200, remoteMcp.add(name, grokBot));
          }
          if (body.action === 'set-grok-bot' && id && 'grokBot' in body) {
            const grokBot = parseGrok(body.grokBot);
            if (grokBot !== undefined) return send(res, 200, remoteMcp.setGrokBot(id, grokBot));
          }
          if (body.action === 'test-webhook' && id) {
            const { state, result } = await remoteMcp.testWebhook(id);
            return result.ok ? send(res, 200, state) : send(res, 502, { error: result.error ?? 'Webhook test failed', state });
          }
          if (body.action === 'rotate' && id) return send(res, 200, remoteMcp.rotate(id));
          if (body.action === 'revoke' && id) return send(res, 200, remoteMcp.revoke(id));
          if (body.action === 'add-key' && id && name && name.length <= 60) return send(res, 200, remoteMcp.addKey(id, name));
          if (body.action === 'revoke-key' && id && typeof body.key === 'string' && body.key) return send(res, 200, remoteMcp.revokeKey(id, body.key));
        } catch (err) {
          return send(res, 409, { error: (err as Error).message });
        }
        return send(res, 400, {
          error:
            'Send {"action": "add", "name", "grokBot"?}, {"action": "set-grok-bot", "id", "grokBot"}, {"action": "test-webhook", "id"}, {"action": "rotate" | "revoke", "id"}, {"action": "add-key", "id", "name"} or {"action": "revoke-key", "id", "key"}',
        });
      }
      if (p === '/api/status' && req.method === 'GET') {
        if (gate.device || !statusRequest(req)) return send(res, 403, { error: 'Forbidden' });
        const ownerDevs = [...clients.values()].filter((c) => !c.guest).map((c) => ({ device: c.device, phone: !!c.phoneSizes }));
        return send(
          res,
          200,
          officeStatus(
            [...floors.values()].map((f) => ({ id: f.id, name: f.def.name, workers: f.everyone() })),
            ownerDevs,
            orchestratorNeedsOwner(missionState()) ? [orchestrator.info!] : [],
          ),
        );
      }
      if (p === '/api/voice/calls') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' }, { allow: 'GET' });
        return send(res, 200, voiceCalls());
      }
      if (p === '/api/voice/settings') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' }, { allow: 'GET' });
        return send(res, 200, voiceSettings());
      }
      // Read-only like /api/voice/calls: browsers send no Origin on a same-origin GET, so the owner gate alone decides.
      if (p === '/api/voice/office') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' }, { allow: 'GET' });
        if (!ctx.voiceOffice) return send(res, 503, { error: 'Office status is unavailable.' });
        const floor = url.searchParams.get('floor') ?? undefined;
        return send(res, 200, ctx.voiceOffice(floor));
      }
      if (p === '/api/voice/terminal') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' }, { allow: 'GET' });
        if (!ctx.voiceTerminal) return send(res, 503, { error: 'Worker terminals are unavailable.' });
        const name = url.searchParams.get('name') ?? '';
        const floor = url.searchParams.get('floor') ?? undefined;
        const rawLines = url.searchParams.get('lines');
        const lines = rawLines !== null && rawLines !== '' ? Number(rawLines) : undefined;
        return send(res, 200, ctx.voiceTerminal(name, floor, Number.isFinite(lines) ? lines : undefined));
      }
      if (p === '/api/voice/stop') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' }, { allow: 'POST' });
        if (!ownRequest()) return send(res, 403, { error: 'Stop work from the companion or the office itself.' });
        if (!ctx.voiceStop) return send(res, 503, { error: 'Stopping work is unavailable.' });
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req, 1024));
        } catch {}
        // Anything but a JSON object with string fields must not fall through to the no-name default, which stops the Orchestrator.
        const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
        const field = (v: unknown) => (v === undefined || typeof v === 'string' ? (v?.trim() ?? '') : null);
        const name = field(obj?.name);
        const floor = field(obj?.floor);
        if (!obj || name === null || floor === null) return send(res, 400, { error: 'Nothing was stopped. Send a JSON object with an optional string name and floor, such as {} or {"name":"Kai"}.' });
        return send(res, 200, ctx.voiceStop(name || undefined, floor || undefined));
      }
      if (p === '/api/live/session') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' }, { allow: 'POST' });
        if (!ownRequest()) return send(res, 403, { error: 'Start a call from the companion or the office itself.' });
        const config = voiceSession();
        if (!config.key) return send(res, 409, { error: 'Calls need a Gemini key. Connect one in the office under Settings → Voice calls.', noKey: true });
        const body = await readJsonObj(req, 2048);
        const handle = validResumeHandle(body?.handle);
        const kept = handle ? voiceResumeConfig(body) : {};
        const session = await mintGeminiLiveSession(config.key, {
          handle,
          model: kept.model ?? config.model,
          tools: kept.tools ?? config.tools,
          thinkingLevel: kept.thinkingLevel ?? config.thinkingLevel,
        });
        return 'error' in session ? send(res, 502, session) : send(res, 200, session);
      }
      if (p === '/api/droid-usage' && req.method === 'GET') {
        try {
          return send(res, 200, await droidUsage());
        } catch {
          return send(res, 503, { error: 'Droid usage unavailable' });
        }
      }
      if (p === '/api/gpu' && req.method === 'GET') {
        if (!ownPage(req)) return send(res, 200, { stats: null, reason: 'not on the office’s machine' });
        const stats = await readGpuStats();
        return send(res, 200, stats ? { stats } : { stats: null, reason: process.platform === 'darwin' ? 'ioreg failed' : 'macOS only' });
      }
      if (p === '/api/haptics') {
        if (req.method !== 'POST') return send(res, 405, { error: 'POST' }, { allow: 'POST' });
        if (!ownPage(req)) return send(res, 200, { ok: false, supported: false, reason: 'not on the office’s machine' });
        const body = await readJsonObj(req, 1024);
        if (!body) return send(res, 400, { error: 'Send JSON: {"pattern": "tick" | "charged" | "super"}' });
        const result = trackpadHaptics.perform(body.pattern);
        return result.ok ? send(res, 200, result) : send(res, result.supported ? 400 : 200, { ...result, ...(result.supported ? { error: 'Unknown pattern' } : {}) });
      }
      if (p === '/api/hot-reload/client.js' && req.method === 'GET') return res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }), res.end(reloadScript);
      if (p === '/api/hot-reload') {
        if (req.method === 'GET') return send(res, 200, hotReload.state());
        if (req.method !== 'POST') return send(res, 405, { error: 'GET or POST' }, { allow: 'GET, POST' });
        if (!sameOrigin(req, cfg)) return send(res, 403, { error: 'Use source hot reload from the office itself' });
        const body = await readJsonObj(req, 4096);
        if (!body) return send(res, 400, { error: 'Send JSON with enabled or rebuild' });
        if ((typeof body.enabled === 'boolean') === (body.rebuild === true)) return send(res, 400, { error: 'Choose enabled (boolean) or rebuild (true)' });
        const error = typeof body.enabled === 'boolean' ? await hotReload.setEnabled(body.enabled) : hotReload.rebuild();
        return error ? send(res, 400, { error }) : send(res, 200, hotReload.state());
      }
      if (p === '/api/hire/sessions') {
        if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' });
        const params = url.searchParams;
        const floor = floors.get(params.get('floor') ?? '');
        if (!floor) return send(res, 404, { error: 'No such floor' });
        const scope = params.get('scope') ?? 'floor';
        const offset = Number(params.get('offset') ?? 0);
        const limit = Number(params.get('limit') ?? 30);
        if ((scope !== 'floor' && scope !== 'all') || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return send(res, 400, { error: 'Invalid scope or page' });
        const cwd = scope === 'floor' ? floor.dir : params.get('cwd') || undefined;
        // The CLI records physical paths even when a floor was opened through a symlink.
        const library = params.get('library') === '1';
        const dirs = library ? [...floors.values()] : [floor];
        const paths = new Map(await Promise.all(dirs.map(async ({ dir }) => [dir, await realpath(dir).catch(() => dir)] as const)));
        const physical = paths.get(floor.dir);
        const workers = new Map<string, WorkerInfo>();
        for (const f of floors.values()) {
          for (const worker of f.workers.list()) if (worker.sessionId && !worker.remote) workers.set(worker.sessionId, worker);
        }
        const q = str(params.get('q'), SEARCH_MAX);
        const crew = library && params.get('crew') === '1';
        // The two-row recent list doesn't show counts. Stop as soon as we know there's another row.
        const recent = !library && scope === 'floor' && !q && !offset && limit === 2;
        const alias = cwd && (library || scope === 'floor') ? paths.get(cwd) : undefined;
        const page = await hireSessions.list({ cwd, alias, q, offset, limit, recent, library, crew, workers });
        for (const folder of page.folders ?? []) if (folder.cwd === floor.dir || folder.cwd === physical) folder.onFloor = true;
        if (physical !== floor.dir) page.sessions = page.sessions.map((s) => (s.cwd === physical ? { ...s, onFloor: true } : s));
        const aliases = Object.fromEntries([...paths].filter(([dir, path]) => dir !== path).map(([dir, path]) => [path, dir]));
        return send(res, 200, library ? { ...page, aliases } : page);
      }
      if (p === '/api/agents/droid/models' && req.method === 'GET')
        try {
          const { models, defaultModel, defaultReasoningEffort } = await availableDroidModels();
          return send(res, 200, { models, defaultModel, defaultReasoningEffort });
        } catch {
          return send(res, 502, { error: 'Could not load Droid models' });
        }
      if (p === '/api/agents/droid/commands' && req.method === 'GET') {
        const workerId = str(url.searchParams.get('worker'), 32);
        const folder = url.searchParams.has('worker') ? (workerId === ORCHESTRATOR_ID ? orchestrator.cwd : workerId ? workersOf(workerId)?.agentFolder(workerId) : undefined) : floors.get(str(url.searchParams.get('floor'), 64))?.dir;
        return !folder ? send(res, 404, { error: url.searchParams.has('worker') ? 'No such worker' : 'No such floor' }) : send(res, 200, { commands: await droidCommands.get(folder) });
      }
      if (p === '/api/jukebox/soundcloud' && req.method === 'GET') {
        const r = await resolveSoundCloudStation(url.searchParams.get('url') ?? '');
        return 'error' in r ? send(res, r.status, { error: r.error }) : send(res, 200, r);
      }
      if (p === '/api/image' && req.method === 'GET') {
        const r = await images.get(url.searchParams.get('url') ?? '');
        return 'error' in r ? send(res, r.status, { error: r.error }) : sendSandboxed(res, r.type, r.body, 'private, max-age=3600');
      }
      if (isFloorHttpPath(p, req.method)) return await floorRequest(req, res, p, url, ownRequest, () => !gate.device && ownPage(req), true);
      if (p === '/' || p === '/index.html') return serveIndex(res, url.searchParams.get('t'), req, 'index.html');
      const file = publicFile(p);
      if (file) return serveFile(res, file, false, req);
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    } catch (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'Internal error' });
    }
  };
}
