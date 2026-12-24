import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, type Stats } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { DROID_MODEL_MAX } from '../agents.js';
import { Answers } from '../answers.js';
import { Benchmarks } from '../benchmarks.js';
import { missionTeam, type BuildingAgents } from '../building-agent.js';
import { Building, type FloorDef } from '../building.js';
import { BundledSkills } from '../bundled-skills.js';
import { ChatProfile } from '../chat-profile.js';
import type { Config } from '../config.js';
import { ImageProxy } from '../decor.js';
import { DevicesStore, machineName, pairingAddresses } from '../devices.js';
import { createDroidCommandCatalogue } from '../droid-commands.js';
import { createDroidModelCatalogue, readDroidModels } from '../droid-models.js';
import { mountFactory } from '../factory/index.js';
import { FloorActivity } from '../floor-activity.js';
import { Floor, type FloorContext } from '../floor.js';
import { GeminiConnection } from '../gemini-connection.js';
import { GeminiDecisionsStore } from '../gemini-decisions.js';
import { ANDROID_RELEASE_REPO, cachedLatestRelease } from '../github-releases.js';
import { GuestAudit } from '../guest-audit.js';
import { GuestFunnel } from '../guest-funnel.js';
import { GuestLinks, type GuestGrant } from '../guest-links.js';
import { TrackpadHaptics } from '../haptics.js';
import { EnabledModels } from '../enabled-models.js';
import { resolveHireSession } from '../hire-sessions.js';
import { HostUpdates } from '../host-updates.js';
import { HotReload, sourceAppDir } from '../hot-reload.js';
import { JiraOffice } from '../jira.js';
import { Jukebox } from '../jukebox.js';
import { bearerToken, hostHeader, isGuestRequest, isLocalRequest, lanAllowed, lanIPv4s, lanTokenOk, loopbackHost, mintLanToken, reboundLoopback, tailscaleIPv4s } from '../lan.js';
import { LeaveOnMerge } from '../leave-on-merge.js';
import { LimitAutoContinueCoordinator, LimitAutoContinuePreferences } from '../limit-auto-continue.js';
import { LocalDaemon } from '../local-daemon.js';
import { MAX_WORKER_LIMIT, Machine, parseWorkerLimit } from '../machine.js';
import { createOfficeMcp, syncOfficeMcpConnection } from '../office-mcp/index.js';
import type { OwnerOffice } from '../office-mcp/owner.js';
import { Orchestrator } from '../orchestrator.js';
import { PhoneSizes } from '../phone-sizes.js';
import { OfficePrompts, officePrompt } from '../prompts.js';
import { RemoteMcp } from '../remote-mcp-http.js';
import { RemoteOffice } from '../remote-office.js';
import { RemoteWorkers } from '../remote-workers.js';
import { FreshMain, SavedSwitch } from '../saved-switch.js';
import { mountSetup } from '../setup/index.js';
import { Sky } from '../sky.js';
import { Subagents, removeBundledSkills } from '../subagents.js';
import { MemoryChecks } from '../worker-runtime/memory.js';
import { mountSubscriptions } from '../subscriptions/index.js';
import { TailnetHttps } from '../tailnet-https.js';
import { TailscaleWatch, useTailscaleBinary } from '../tailscale.js';
import { Telemetry } from '../telemetry.js';
import { ThreadLiveTracker } from '../thread-live.js';
import { ThreadWatchHub } from '../thread-watch.js';
import { Upgrader } from '../upgrade.js';
import { VoiceProviders, synthVoice } from '../voice-providers.js';
import { voiceRewriter } from '../voice-rewrite.js';
import { VoiceCalls } from '../voice-session.js';
import { VoiceSettingsStore, readRewriteEndpoint, selectedVoiceProfile, testVoicePhrase, voiceProviderSetupTask } from '../voice-settings.js';
import { VoiceTranscript } from '../voice-transcript.js';
import { WakeFilter } from '../wake-filter.js';
import { WebCompanion } from '../web-companion.js';
import { RenderEngine } from '../whiteboard-render.js';
import { LabelModelError, WorkerLabelModel, openAiLabel } from '../worker-label-model.js';
import { WorkerLabelPreferences } from '../worker-label-settings.js';
import { WorkerLabels } from '../worker-labels.js';
import { formatBlockingSteerWarning } from '../worker-queue.js';
import type { DroidSetting } from '../worker-settings.js';
import { WorkerThreadReader } from '../worker-thread.js';
import { MAX_REPOS, childEnv, resolveAgent, syncDroidProfile, type RepoSource, type WorkerManager } from '../workers.js';
import { pairingLink, type PairedDevice, type PairingState } from '../../shared/devices.js';
import { splitImages } from '../../shared/drops.js';
import { factoryModelGate, factoryModelTier } from '../../shared/factory-limits.js';
import { MAX_FLOORS, forgeWords, returnLanding } from '../../shared/floors.js';
import { GUEST_WS_PROTOCOL, guestFloorIds } from '../../shared/guest-links.js';
import { GUEST_ORCHESTRATOR_BLOCKED, guestSeesChat, guestSeesFloor, type GuestNamed } from '../../shared/guest-policy.js';
import { STREAM } from '../../shared/jukebox.js';
import { elevatorSpot, nextFreeSeat, streetBelow } from '../../shared/layout.js';
import { normalizeLimitAutoContinueSettings } from '../../shared/limit-auto-continue.js';
import { ORCHESTRATOR_ID, type MissionControlState, type OrchestratorSettings } from '../../shared/mission-control.js';
import { OFFICE_SHELL_ID } from '../../shared/office-shell.js';
import { NO_PIPELINES } from '../../shared/pipelines.js';
import { PROMPTS, PROMPT_MAX, isPromptId } from '../../shared/prompts.js';
import { AUTO_DESK, isAgentEffort, type Arrival, type ClientMsg, type FloorInfo, type FloorView, type WorkerInfo } from '../../shared/protocol.js';
import { VOICE_CALL_PATH } from '../../shared/voice-wire.js';
import { VOICE_LOCAL_MODELS, type VoiceLocalModel } from '../../shared/voice-settings.js';
import { ROOF } from '../../shared/rooftop.js';
import { droidReady } from '../../shared/setup.js';
import { isAsleep } from '../../shared/status.js';
import { sameEndpointOrigin } from '../../shared/worker-labels.js';
import { startAgentEvents } from './agent-events.js';
import { createBoardCommands } from './board-commands.js';
import type { Client, ToastLevel } from './client.js';
import { createFloorHttp } from './floor-http.js';
import { createGuestGate, guestName } from './guest-gate.js';
import { createGuestHttp } from './guest-http.js';
import { imageIds, num, readBody, refuseUpgrade, repoOf, sameOrigin, send, str } from './http-utils.js';
import { createHttpHandler } from './http.js';
import { createOwnerOffice } from './owner.js';
import { createClientTransport } from './transport.js';
import { createWhiteboardPresenter, floorHasCard } from './whiteboard-present.js';
import { createWhiteboardRuntime } from './whiteboard.js';
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);
const CLEANUPS = new Set(['keep', 'worktree', 'all']);
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MIME: Record<string, string> = Object.fromEntries(
  '.html=text/html; charset=utf-8|.js=text/javascript; charset=utf-8|.css=text/css; charset=utf-8|.svg=image/svg+xml|.png=image/png|.jpg=image/jpeg|.webp=image/webp|.ico=image/x-icon|.json=application/json|.webmanifest=application/manifest+json|.woff2=font/woff2|.wasm=application/wasm|.glb=model/gltf-binary|.gltf=model/gltf+json|.mp3=audio/mpeg|.ogg=audio/ogg'
    .split('|')
    .map((e) => e.split('=')),
);
const issueNumber = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);
function arrivalSpot(at: unknown): { x: number; y: number; z: number; rotY: number } | undefined {
  if (!at || typeof at !== 'object') return undefined;
  const a = at as Record<string, unknown>;
  const clamp = (v: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, num(v)));
  return { x: clamp(a.x, -60, 60), y: clamp(a.y, streetBelow(MAX_FLOORS - 1), 10), z: clamp(a.z, -60, 60), rotY: num(a.rotY) };
}
function spotFrom(q: URLSearchParams) {
  const [x, y, z, rotY] = ['x', 'y', 'z', 'rotY'].map((k) => (q.get(k) ? Number(q.get(k)) : NaN));
  return Number.isFinite(x) && Number.isFinite(z) ? arrivalSpot({ x, y, z, rotY }) : undefined;
}
function negotiateEncoding(req?: http.IncomingMessage): 'br' | 'gzip' | null {
  if (!req || req.method === 'HEAD') return null;
  const accept = Array.isArray(req.headers['accept-encoding']) ? req.headers['accept-encoding'].join(',') : (req.headers['accept-encoding'] ?? '');
  return !accept ? null : /\bbr\b(?:\s*;\s*q=(?!0(?:\.0+)?\b)[0-9.]+|(?!\s*;\s*q=))/.test(accept) ? 'br' : /\bgzip\b(?:\s*;\s*q=(?!0(?:\.0+)?\b)[0-9.]+|(?!\s*;\s*q=))/.test(accept) ? 'gzip' : null;
}
const compressBuffer = (body: Buffer, enc: 'br' | 'gzip') => (enc === 'br' ? brotliAsync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }) : gzipAsync(body, { level: 6 }));
function createStaticFiles(hotReload: HotReload) {
  const cacheMap = new Map<string, Promise<Buffer>>();
  const serveFile = (res: http.ServerResponse, file: string, cache: boolean | 'revalidate', req?: http.IncomingMessage) => {
    const ext = path.extname(file);
    const compressible = COMPRESSIBLE.has(ext);
    const headers: http.OutgoingHttpHeaders = {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': cache === 'revalidate' ? 'no-cache' : cache ? 'public, max-age=31536000, immutable' : 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...(compressible ? { vary: 'Accept-Encoding' } : {}),
    };
    let st: Stats | undefined;
    if (cache === 'revalidate' || compressible)
      try {
        st = statSync(file);
      } catch {}
    if (cache === 'revalidate' && st) {
      headers.etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      if (req?.headers['if-none-match'] === headers.etag) return void res.writeHead(304, headers).end();
    }
    const enc = compressible && st && st.size >= 512 ? negotiateEncoding(req) : null;
    if (enc) {
      void (async () => {
        let compressed: Buffer;
        if (cache === true) {
          const key = `${enc}:${file}`;
          let cached = cacheMap.get(key);
          if (!cached) {
            void ((cached = readFile(file).then((raw) => compressBuffer(raw, enc))), cached.catch(() => cacheMap.delete(key)));
            if (cacheMap.size >= 256) {
              const oldest = cacheMap.keys().next().value;
              if (oldest !== undefined) cacheMap.delete(oldest);
            }
            cacheMap.set(key, cached);
          }
          compressed = await cached;
        } else compressed = await compressBuffer(await readFile(file), enc);
        void ((headers['content-encoding'] = enc), (headers['content-length'] = String(compressed.length)), res.writeHead(200, headers).end(compressed));
      })().catch((err) => !res.headersSent && res.destroy(err as Error));
      return;
    }
    void (res.writeHead(200, headers),
    createReadStream(file)
      .on('error', (err) => res.destroy(err))
      .pipe(res));
  };
  const publicFile = (p: string) => hotReload.file(p);
  const serveIndex = (res: http.ServerResponse, token: string | null, req: http.IncomingMessage, page: 'index.html' | 'dashboard.html') => {
    let html = readFileSync(path.join(hotReload.publicDir, page), 'utf8')
      .replace(/<meta\b[^>]*name=["']office-revision["'][^>]*>/gi, '')
      .replace(/<script\b[^>]*src=["']\/api\/hot-reload\/client\.js["'][^>]*>\s*<\/script>/gi, '');
    const recovery = `<meta name="office-revision" content="${hotReload.state().revision}"><script src="/api/hot-reload/client.js${token ? `?t=${encodeURIComponent(token)}` : ''}" defer></script>`;
    html = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (head) => head + recovery) : recovery + html;
    const headers: http.OutgoingHttpHeaders = { 'content-type': MIME['.html'], 'cache-control': 'no-store', vary: 'Accept-Encoding', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };
    const enc = html.length >= 512 ? negotiateEncoding(req) : null;
    if (enc) {
      void compressBuffer(Buffer.from(html, 'utf8'), enc)
        .then((buf) => res.writeHead(200, { ...headers, 'content-encoding': enc, 'content-length': String(buf.length) }).end(buf))
        .catch((err) => !res.headersSent && res.destroy(err as Error));
      return;
    }
    res.writeHead(200, headers).end(html);
  };
  return { serveFile, publicFile, serveIndex };
}
export function leaveFloorTerminals(c: Pick<Client, 'attached' | 'stale'>) {
  for (const id of c.attached) if (id !== ORCHESTRATOR_ID) c.attached.delete(id);
  for (const id of c.stale) if (id !== ORCHESTRATOR_ID) c.stale.delete(id);
}
function findPublicDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../../../public'), path.resolve(here, '../../../dist/public')];
  for (const c of candidates) if (existsSync(path.join(c, 'index.html'))) return c;
  throw new Error(`Client bundle not found (looked in ${candidates.join(', ')}). Run \`npm run build\`.`);
}
export async function startServer(cfg: Config) {
  useTailscaleBinary(cfg.tailscaleBin);
  const publicDir = findPublicDir();
  const appDir = sourceAppDir();
  const hotReload = new HotReload({ appDir, dataDir: cfg.dataDir, publicDir });
  const reloadScriptFile = [path.join(publicDir, 'office-reload.js'), ...(appDir ? [path.join(appDir, 'src/client/public/office-reload.js')] : [])].find(existsSync);
  const reloadScript = reloadScriptFile ? readFileSync(reloadScriptFile, 'utf8') : '';
  const lanToken = mintLanToken();
  const devices = new DevicesStore(cfg.dataDir);
  const tailscale = new TailscaleWatch();
  void tailscale.get();
  const companion = new WebCompanion(cfg.dataDir);
  const hostUpdates = new HostUpdates();
  const clients = new Map<string, Client>();
  const floors = new Map<string, Floor>();
  let closed = false;
  const transport = createClientTransport({ clients, floors, sent: (c, msg) => telemetry.out(c, msg) });
  const { sendTo, broadcast, toFloor, termData, termGeometry, clearOffFloorThrottle, broadcastOffFloorScreen } = transport;
  const upgrader = new Upgrader(
    (state) => broadcast({ t: 'upgrade', state }),
    () => process.kill(process.pid, 'SIGTERM'),
  );
  const telemetry = await Telemetry.start({
    dataDir: cfg.dataDir,
    override: cfg.telemetry,
    version: upgrader.version,
    changed: (state) => broadcast({ t: 'telemetry', state }),
    clients: () => clients.size,
    workers: () => allWorkers(),
  });
  const guestLinks = new GuestLinks({
    dataDir: cfg.dataDir,
    names: ({ floorId, workerId }) => {
      const floor = floorId ? floors.get(floorId) : undefined;
      const w = workerId ? floor?.everyone().find((x) => x.id === workerId && x.kind !== 'shell') : undefined;
      return { ...(floor ? { floorName: floor.def.name } : {}), ...(w ? { workerName: w.name } : {}) };
    },
  });
  let guestLinksTimer: NodeJS.Timeout | undefined;
  let guestAuditChanged = false;
  const guestLinksChanged = (audit = false) => {
    guestAuditChanged ||= audit;
    guestLinksTimer ??= setTimeout(() => {
      const withAudit = guestAuditChanged;
      void ((guestLinksTimer = undefined), (guestAuditChanged = false), broadcast({ t: 'guestLinks.changed', ...(withAudit ? { audit: true } : {}) }));
    }, 250).unref();
  };
  guestLinks.onChange(() => guestLinksChanged());
  const guestAudit = new GuestAudit({ dataDir: cfg.dataDir, onAppend: () => guestLinksChanged(true) });
  const workerThreads = new WorkerThreadReader();
  const threadLive = new ThreadLiveTracker();
  const trackpadHaptics = new TrackpadHaptics();
  let agentPath = resolveAgent(cfg.agentCmd);
  const droidModels = createDroidModelCatalogue({ command: () => agentPath ?? cfg.agentCmd, cwd: cfg.dir });
  const droidCommands = createDroidCommandCatalogue({ command: () => agentPath ?? cfg.agentCmd });
  const enabledModels = new EnabledModels(cfg.dataDir);
  const acting = new AsyncLocalStorage<(text: string) => void>();
  const toastAll = (text: string, level: ToastLevel = 'info') => void (acting.getStore()?.(text), broadcast({ t: 'toast', text, level }));
  const warn = (c: Client, error: string | undefined) => {
    if (!error) return;
    void ((c.lastWarning = error), sendTo(c, { t: 'toast', text: error, level: 'warn' }));
  };
  const answers = new Answers();
  const building = new Building(cfg.dataDir, cfg.projectsDir);
  if (cfg.projects) {
    const err = building.setProjectsDir(cfg.projects, 'the command line');
    if (err) console.error(`droid-office: --projects: ${err}`);
  }
  const floorActivity = new FloorActivity(cfg.dataDir);
  const chatProfile = new ChatProfile(cfg.dataDir);
  const floorOf = (c: Client) => (c.floor ? floors.get(c.floor) : undefined);
  const workerFloor = (workerId: string) => {
    for (const f of floors.values()) if (f.workers.get(workerId)) return f;
    return undefined;
  };
  const toastFloor = (floor: Floor | undefined, text: string, level: ToastLevel = 'info', workerId?: string, about?: readonly GuestNamed[]) => {
    if (!floor) return;
    void (acting.getStore()?.(text), toFloor(floor, workerId === undefined ? { t: 'toast', text, level } : { t: 'toast', text, level, workerId }, false, about));
  };
  const floorInfos = (): FloorInfo[] =>
    [...floors.values()].map(
      (f) => (
        floorActivity.observe(
          f.id,
          f.everyone().map((w) => w.id),
        ),
        { ...f.info(), ...floorActivity.info(f.id), ...(building.isLocal(f.id) ? { local: true } : {}), ...(building.isHome(f.id) ? { home: true } : {}) }
      ),
    );
  let floorsSent = '';
  let floorsTimer: NodeJS.Timeout | undefined;
  const publishFloors = () => {
    void (clearTimeout(floorsTimer), (floorsTimer = undefined));
    const list = floorInfos();
    const json = JSON.stringify(list);
    if (json === floorsSent) return;
    void ((floorsSent = json), broadcast({ t: 'floors', floors: list }));
  };
  const floorsChanged = () => void (floorsTimer ??= setTimeout(publishFloors, 250));
  const remoteWorkers = new RemoteWorkers(cfg.dataDir, () => missionChanged());
  let tailnetHttps: TailnetHttps | undefined;
  const deepLinkBase = () => tailnetHttps?.state().origin;
  const remoteOffice = new RemoteOffice(remoteWorkers, () => [...floors.values()], { deepLinkBase });
  let threadWatches: ThreadWatchHub;
  const { hookServer, hookPort, setOfficeMcp } = await startAgentEvents({ dataDir: cfg.dataDir, workersOf: (id) => workersOf(id), notifyWorker: (id) => threadWatches?.notifyWorker(id) });
  const hookUrl = `http://127.0.0.1:${hookPort}`;
  const sky = new Sky({ city: cfg.city, weather: cfg.weather }, (state) => broadcast({ t: 'sky', state }));
  sky.start();
  const leaveOnMerge = new LeaveOnMerge(cfg.dataDir, (state) => broadcast({ t: 'leaveOnMerge', state }));
  const freshMain = new FreshMain(cfg.dataDir, (state) => broadcast({ t: 'freshMain', state }));
  const limitAutoContinuePrefs = new LimitAutoContinuePreferences(cfg.dataDir, (state) => broadcast({ t: 'limitAutoContinue', state }));
  const shellIntegration = new SavedSwitch(cfg.dataDir, 'shell-integration.json', true, (state) => broadcast({ t: 'shellIntegration', state }));
  const prompts = new OfficePrompts(cfg.dataDir, (state) => (broadcast({ t: 'prompts', state }), missionChanged()));
  for (const problem of removeBundledSkills(cfg.skillsDir)) console.warn(problem);
  const bundledSkills = new BundledSkills(cfg.dataDir, cfg.skillsDir, (state) => (droidCommands.forget(), broadcast({ t: 'bundledSkills', state })));
  for (const problem of bundledSkills.sync()) console.warn(problem);
  const droidSettingsFile = cfg.skillsDir ? path.join(path.dirname(cfg.skillsDir), 'settings.json') : undefined;
  const syncDroidSettings = () => {
    const problem = syncDroidProfile(droidSettingsFile, { extraPaths: [cfg.dir, cfg.projectsDir, ...[...floors.values()].map((f) => f.dir)] });
    if (problem) console.warn(problem);
  };
  syncDroidSettings();
  let mcpProfile = Promise.resolve();
  const syncOfficeMcp = (on: boolean) => {
    mcpProfile = mcpProfile.then(async () => {
      const problem = await syncOfficeMcpConnection(cfg.skillsDir ? path.join(path.dirname(cfg.skillsDir), 'mcp.json') : undefined, hookUrl, on);
      if (problem) console.warn(problem);
    });
  };
  let wasPresentCardsOn = true;
  const geminiStore = new GeminiDecisionsStore(cfg.dataDir);
  const memoryChecks = new MemoryChecks(geminiStore);
  const subagents = new Subagents(cfg.dataDir, (state) => {
    memoryChecks?.setMode(state.memoryChecks ?? 'off');
    if (wasPresentCardsOn && !state.presentCards) whiteboardPresent.clearPending();
    void ((wasPresentCardsOn = state.presentCards), syncOfficeMcp(state.officeMcp), broadcast({ t: 'subagents', state }), missionChanged());
    for (const floor of floors.values()) floor.whiteboard.apps.settingsChanged();
  });
  void ((wasPresentCardsOn = subagents.settings.presentCards), syncOfficeMcp(subagents.settings.officeMcp), setInterval(() => (syncDroidSettings(), syncOfficeMcp(subagents.settings.officeMcp)), 30_000).unref());
  const whiteboardPresent = createWhiteboardPresenter({ subagents, companion, clients, sendTo, hasCard: (floorId, card) => floorHasCard(floors, floorId, card) });
  const modelGate = (model: string | undefined) => {
    const settings = readDroidModels();
    const catalogue = droidModels.peek() ?? settings;
    const modelId = model || settings.defaultModel || catalogue.defaultModel;
    const existing = subscriptions.gate(modelId);
    if (existing || !modelId) return existing;
    const descriptor = settings.models.find((m) => m.id === modelId && m.custom) ?? catalogue.models.find((m) => m.id === modelId) ?? catalogue.disabledModels?.find((m) => m.id === modelId) ?? { id: modelId };
    return factoryModelGate(factory.state(), descriptor, Date.now());
  };
  const orchestrator = new Orchestrator({
    dataDir: cfg.dataDir,
    agentCmd: cfg.agentCmd,
    agentArgs: cfg.agentArgs,
    hook: { url: hookUrl, token: '' },
    prompts,
    floors: () => [...floors.values()],
    modelGate,
    data: termData,
    resize: termGeometry,
    toast: toastAll,
    unready: () =>
      !droidReady(setup.state())
        ? { why: 'Droid isn’t ready on this computer. Install it and sign in from ⚙️ Settings → Connections → Droid.', pane: 'connections' }
        : subagents.settings.officeMcp === false
          ? { why: 'Office tools (the Office MCP) are off. Turn them on in ⚙️ Settings → Subagents & visits → Office MCP.', pane: 'subagents' }
          : undefined,
    narrationWake: () => voiceSessions.wake(),
    changed: () => {
      voiceSessions.wake();
      telemetry.worker(undefined, orchestrator.info ?? ORCHESTRATOR_ID);
      answers.changed(ORCHESTRATOR_ID, orchestrator.info?.status);
      if (orchestrator.info) threadWatches?.notifyWorker(ORCHESTRATOR_ID);
      else threadWatches?.unwatchWorker(ORCHESTRATOR_ID);
      missionChanged();
    },
    screen: (workerId, frame) => (threadWatches?.screenChanged(workerId), broadcast({ t: 'screen', workerId, ...frame }, undefined, true)),
  });
  void ((orchestrator.workers.beforeLaunch = syncDroidSettings), orchestrator.workers.setSharedImages(remoteOffice.images));
  const traceWorker = (floor: string | undefined, w: WorkerInfo | string, d: Record<string, unknown>) =>
    telemetry.record({ src: 'server', surface: 'agent', type: 'worker.lifecycle', worker: typeof w === 'string' ? w : w.id, floor, sessionId: typeof w === 'string' ? undefined : w.sessionId, d });
  orchestrator.workers.onTrace = (w, d) => traceWorker(undefined, w, d);
  const workersOf = (workerId: string) => (workerId === ORCHESTRATOR_ID ? orchestrator.workers : workerFloor(workerId)?.workers);
  const buildingAgents: BuildingAgents = {
    identity: (id) => (id === ORCHESTRATOR_ID ? orchestrator.identity() : remoteWorkers.identity(id)),
    known: (id) => id === ORCHESTRATOR_ID || !!remoteWorkers.identity(id),
    tell: (id, text, floor) => (id === ORCHESTRATOR_ID ? orchestrator.tell(text) : remoteOffice.tell(id, text, floor)),
    awaitingBackground: (id) => id === ORCHESTRATOR_ID && orchestrator.workers.awaitingBackground(id),
  };
  orchestrator.workers.onBackgroundHold = (info) => {
    for (const f of floors.values()) f.team.leadRested(info.id);
  };
  const missionState = (): MissionControlState => {
    const open = [...floors.values()];
    return {
      orchestrator: orchestrator.state(),
      bots: remoteWorkers.workers().map((w) => {
        const lastUsedAt = remoteWorkers.lastUsedAt(w.id);
        return { worker: w, team: missionTeam(open, w.id), ...(lastUsedAt ? { lastUsedAt } : {}), ...(remoteWorkers.isGrokBot(w.id) ? { grokBot: true } : {}) };
      }),
    };
  };
  let missionSent = '';
  let missionTimer: NodeJS.Timeout | undefined;
  const missionChanged = () => {
    missionTimer ??= setTimeout(() => {
      missionTimer = undefined;
      const state = missionState();
      const json = JSON.stringify(state);
      if (json !== missionSent) void ((missionSent = json), broadcast({ t: 'missionControl', state }), voiceSessions.missionChanged());
    }, 150);
  };
  const officeMcpFloor = (id: string) => {
    const f = workerFloor(id);
    return f ? { id: f.id, name: f.def.name, dir: f.dir, workers: f.workers, team: f.team, visits: f.visits, whiteboard: f.whiteboard } : undefined;
  };
  const ownerBridge: OwnerOffice = {
    floors: () => ownerOffice.floors(),
    mission: () => ownerOffice.mission(),
    tail: (...a) => ownerOffice.tail(...a),
    inspect: (...a) => ownerOffice.inspect?.(...a),
    labelsOn: () => ownerOffice.labelsOn?.() ?? true,
    workerMeta: (id) => ownerOffice.workerMeta?.(id),
    threadImages: (...a) => ownerOffice.threadImages?.(...a) ?? Promise.resolve([]),
    act: (...a) => ownerOffice.act(...a),
  };
  const voiceSettings = new VoiceSettingsStore(cfg.dataDir);
  const voiceProviders = new VoiceProviders(cfg.dataDir);
  const rewriteEndpoint = (model: string) => readRewriteEndpoint(voiceProviders.root, model, voiceSettings.rewriteKey());
  const voiceRewrite = voiceRewriter(rewriteEndpoint);
  const voiceState = () => {
    const settings = voiceSettings.get();
    const { key, url } = rewriteEndpoint(settings.rewriteModel);
    return { settings, rewriteConfigured: !!(key || url), hasRewriteKey: Boolean(voiceSettings.rewriteKey()) };
  };
  const voiceFloor = (device?: string) => {
    let at: Floor | undefined;
    for (const c of clients.values()) if (device && c.device === device && c.floor) at = floorOf(c) ?? at;
    return at;
  };
  const voiceSessions = new VoiceCalls({
    config: async () => {
      const saved = voiceSettings.get();
      const selected = selectedVoiceProfile(saved);
      if (!selected) return { error: 'Choose a voice profile in Settings → Voice.' };
      const provider = await voiceProviders.get(selected.provider);
      if (!provider?.ready) return { error: 'Set up the selected voice provider in Settings → Voice to make a call.' };
      const profile = { ...selected, providerNotes: [provider.notes, selected.providerNotes].filter(Boolean).join('\n\n') };
      return {
        rewrite: (message, cancel) => voiceRewrite(message, profile, saved.rewriteModel, cancel),
        synth: async (text, cancel) => ({ ...(await synthVoice(provider, profile.voice, text, cancel)), format: provider.format, sampleRate: provider.sampleRate }),
      };
    },
    mission: missionState,
    turn: () => orchestrator.callTurn(),
    interrupt: () => orchestrator.interrupt(),
    prompt: (text, device, interruption) => {
      const at = voiceFloor(device);
      return orchestrator.prompt(text, undefined, false, at && { name: at.def.name, dir: at.dir }, { interruption });
    },
    watch: (startedAt, message, rewound) =>
      new VoiceTranscript(
        {
          source: () => orchestrator.workers.threadSession(ORCHESTRATOR_ID),
          reader: workerThreads,
          message,
          rewound,
        },
        startedAt,
      ),
  });
  const voiceSetup = async (description: string, device?: string, local?: VoiceLocalModel) => {
    if (!droidReady(setup.state())) return { error: 'Install and sign in to Droid from Settings → Connections before hiring a setup worker.' };
    if (local && (process.platform !== 'darwin' || process.arch !== 'arm64')) return { error: 'Local voice models need a Mac with Apple silicon.' };
    const current = voiceFloor(device);
    const floor = current && !current.plain ? current : [...floors.values()].find((floor) => !floor.plain);
    if (!floor) return { error: 'Open a git project floor where the setup worker can use its own worktree.' };
    if (!floor.workers.pickSeat(nextFreeSeat)) return { error: 'Every desk and bean bag on this floor is taken.' };
    await voiceProviders.initialize();
    try {
      await floor.workers.fetchBase();
    } catch {
      return { error: 'Could not refresh the setup worker’s starting branch.' };
    }
    if (floors.get(floor.id) !== floor) return { error: 'The project floor was closed before hiring.' };
    const desk = floor.workers.pickSeat(nextFreeSeat)?.id;
    if (!desk) return { error: 'Every desk and bean bag on this floor is taken.' };
    const worker = floor.workers.spawn(desk, 'owner', voiceProviderSetupTask(voiceProviders.root, description, local), true, 'agent');
    if (typeof worker === 'string') return { error: worker };
    toastFloor(floor, `You hired ${worker.name} to set up a voice provider`, 'info', worker.id);
    return { workerId: worker.id, floorId: floor.id };
  };
  let wakeTelemetryTimer: NodeJS.Timeout | undefined;
  const flushWakeHolds = () => {
    for (const f of floors.values()) f.team.flushHolds();
  };
  const wakeFilter = new WakeFilter({
    store: geminiStore,
    onChange: () => void ((wakeTelemetryTimer ??= setTimeout(() => void ((wakeTelemetryTimer = undefined), broadcast({ t: 'gemini', state: gemini.state() })), 400)), wakeTelemetryTimer.unref?.()),
  });
  setOfficeMcp(
    createOfficeMcp({
      telemetry,
      wakeFilter,
      hookUrl,
      deepLinkBase,
      answers,
      settings: () => subagents.settings,
      floor: officeMcpFloor,
      remote: remoteOffice,
      images: remoteOffice.images,
      owner: ownerBridge,
      orchestrator: { authenticate: (id, token) => orchestrator.authenticate(id, token), cwd: orchestrator.cwd },
      present: whiteboardPresent.present,
      queuePresent: whiteboardPresent.queuePending,
    }),
  );
  const renderer = cfg.renders
    ? new RenderEngine({
        onStatus: (status) => broadcast({ t: 'whiteboard.renderer', status }),
        office: () => {
          let port = cfg.port;
          try {
            port = (server.address() as AddressInfo | null)?.port ?? cfg.port;
          } catch {}
          return { hosts: [...lanIPv4s(), ...tailscaleIPv4s()], ports: [port, hookPort] };
        },
      })
    : undefined;
  const jira = new JiraOffice(cfg.dataDir);
  const allWorkers = () => [...[...floors.values()].flatMap((f) => f.everyone()), ...orchestrator.workers.list()];
  let limitAutoContinue: LimitAutoContinueCoordinator | undefined;
  const factory = mountFactory({
    dataDir: cfg.dataDir,
    broadcast: (state) => broadcast({ t: 'factory', state }),
    toast: toastAll,
    hostedWorkers: () => {
      if (limitAutoContinue?.hasPausedWorkers()) return true;
      const active = allWorkers().filter((w) => w.kind === 'agent' && (w.status === 'working' || w.status === 'starting'));
      if (!active.length) return false;
      const settings = readDroidModels();
      const models = droidModels.peek() ?? settings;
      return active.some((w) => {
        const id = w.activeModel ?? w.model ?? models.defaultModel;
        return Boolean(id && factoryModelTier(settings.models.find((m) => m.id === id && m.custom) ?? models.models.find((m) => m.id === id) ?? { id }));
      });
    },
    onLimits: () => limitAutoContinue?.onLimitsUpdated(),
    cloud: {
      floors: () =>
        [...floors.values()].map((f) => ({ id: f.id, name: f.def.name, repo: f.def.repo, branch: () => (f.plain ? undefined : f.workers.baseBranch), cloud: f.cloud, unstage: (ids: readonly string[]) => f.workers.unstage(ids) })),
      agentArgs: cfg.agentArgs,
      modelName: (id) => droidModels.peek()?.models.find((m) => m.id === id)?.displayName,
      toast: (floorId, text, level) => toastFloor(floors.get(floorId), text, level),
      prompt: (id, vars) => officePrompt(prompts, id, vars),
      onThreadChange: (id) => threadWatches?.notifyWorker(id),
    },
    officeSessions: () =>
      [...floors.values()].flatMap((f) =>
        f.everyone().flatMap((w) => (w.sessionId ? [{ sessionId: w.sessionId, workerId: w.id, name: w.name, floor: f.def.name, color: w.color, working: w.status === 'working', createdAt: w.createdAt }] : [])),
      ),
    wiki: { floors: () => [...floors.values()].map((f) => ({ id: f.id, dir: f.dir, repo: f.def.repo, name: f.def.name })), runner: { command: () => agentPath, env: childEnv } },
  });
  const cloud = factory.cloud!;
  const attachLimitManager = (key: string, floorId: string | null, mgr: WorkerManager) => {
    mgr.onTurnStart = (info) => limitAutoContinue?.onTurnStart(key, info);
    mgr.onTurnProgress = (info) => limitAutoContinue?.onTurnProgress(key, info);
    mgr.onManualInput = (info) => limitAutoContinue?.onManualInput(key, info);
    mgr.onManualModelSwitch = (info, modelId, effort) => limitAutoContinue?.onManualModelSwitch(key, info, modelId, effort);
    mgr.onObserve = () => limitAutoContinue?.observeManager(key);
    mgr.onWorkerHalted = (id) => limitAutoContinue?.onWorkerHalted(key, id);
    mgr.onWorkerRemoved = (id) => limitAutoContinue?.onWorkerRemoved(id);
    limitAutoContinue?.attachManager(key, floorId, mgr.limitManager());
  };
  const findCatalogModel = (pred: (m: { id: string; displayName: string; custom?: boolean }) => boolean) => droidModels.peek()?.models.find(pred) ?? readDroidModels().models.find(pred);
  limitAutoContinue = new LimitAutoContinueCoordinator({
    settings: () => limitAutoContinuePrefs.settings,
    factory: () => factory.state(),
    recheckLimits: (force) => factory.recheckLimits(force),
    defaultModel: () => readDroidModels().defaultModel ?? droidModels.peek()?.defaultModel,
    modelName: async (id) => {
      const cat = droidModels.peek() ?? (await droidModels.get().catch(() => undefined));
      return cat?.models.find((m) => m.id === id)?.displayName ?? readDroidModels().models.find((m) => m.id === id)?.displayName;
    },
    modelIdByName: (name) => {
      const lower = name.trim().toLowerCase();
      return findCatalogModel((m) => m.displayName.toLowerCase() === lower)?.id;
    },
    isCustomModel: (id) => Boolean(findCatalogModel((m) => m.id === id)?.custom),
    toast: (floorId, text, level = 'info', workerId) => {
      if (floorId) toastFloor(floors.get(floorId), text, level, workerId);
      else toastAll(text, level);
    },
  });
  attachLimitManager(ORCHESTRATOR_ID, null, orchestrator.workers);
  const holds = new Set<string>();
  const resuming = new Set<string>();
  const pendingHires = new Set<Promise<unknown>>();
  const computerInUse = (cid: string) => [...floors.values()].flatMap((f) => f.everyone()).find((w) => w.ssh?.computerId === cid || w.cloud?.computerId === cid);
  const computerConflict = (cid: string) => {
    const existing = computerInUse(cid);
    return existing ? `${existing.name} already uses ${existing.ssh?.computerName ?? existing.cloud?.computerName ?? cid}: one worker per computer` : undefined;
  };
  const claimComputer = (cid: string) => {
    const clash = computerConflict(cid);
    return clash ? clash : holds.has(cid) ? 'That computer already has a worker being prepared' : (holds.add(cid), undefined);
  };
  threadWatches = new ThreadWatchHub({
    workerThreads,
    resolveWorker: (workerId) => {
      if (workerId === ORCHESTRATOR_ID) return orchestrator.info ? { kind: 'local', floorId: null, busy: orchestrator.workers.threadBusy(ORCHESTRATOR_ID), local: orchestrator.workers.threadSession(ORCHESTRATOR_ID) } : undefined;
      const co = cloud.find(workerId);
      if (co) return { kind: 'cloud', floorId: co.floor.id, busy: co.info.status === 'working' || co.info.status === 'starting', cloudSessionId: co.info.sessionId };
      const f = workerFloor(workerId);
      const info = f?.workers.get(workerId);
      return f && info?.kind === 'agent' ? { kind: 'local', floorId: f.id, busy: f.workers.threadBusy(workerId), local: f.workers.threadSession(workerId) } : undefined;
    },
    readCloud: (workerId) => cloud.thread(workerId),
    live: async (workerId, entries, session) => {
      if (!session) {
        const inputs = cloud.feature.threadLive(workerId);
        return inputs ? (await threadLive.compute(workerId, inputs, entries)).live : undefined;
      }
      const manager = workerId === ORCHESTRATOR_ID ? orchestrator.workers : workerFloor(workerId)?.workers;
      const inputs = manager?.threadLive(workerId);
      if (!inputs) return undefined;
      void ((inputs.modelName = (id) => droidModels.peek()?.models.find((m) => m.id === id)?.displayName), (inputs.modelId = (name) => droidModels.peek()?.models.find((m) => m.displayName === name)?.id));
      const file = session.transcript ?? (await workerThreads.sessionPaths(session))?.file;
      return (await threadLive.compute(workerId, inputs, entries, file)).live;
    },
    send: (clientId, msg) => {
      const target = clients.get(clientId);
      if (target) sendTo(target, msg);
    },
  });
  const labelPreferences = new WorkerLabelPreferences(cfg.dataDir);
  const labelThreads = new WorkerThreadReader(undefined, { sessions: 500, entries: 0, bytes: 0 }, true);
  const labelModel = new WorkerLabelModel({
    droid: () => agentPath,
    key: () => factory.office.key(),
    endpointApiKey: (s) => (sameEndpointOrigin(labelPreferences.get().baseUrl, s.baseUrl) ? labelPreferences.apiKey() : undefined),
    system: () => officePrompt(prompts, 'office.namer'),
  });
  let workerLabelsSent = '';
  const workerLabels = new WorkerLabels({
    settings: () => labelPreferences.get(),
    workers: () =>
      [...floors.values()].flatMap((floor) =>
        floor.workers.list().flatMap((w) => {
          const source = floor.workers.labelSession(w.id);
          return !source
            ? []
            : [
                {
                  ...source,
                  id: `${floor.id}:${w.id}`,
                  status: w.status,
                  task: w.task,
                  apply: (task) => {
                    const cur = floor.workers.labelSession(w.id);
                    if (cur && cur.sessionId === source.sessionId && cur.cwd === source.cwd && cur.epoch === source.epoch && cur.since === source.since) floor.workers.setTask(w.id, task);
                  },
                },
              ];
        }),
      ),
    read: (source) => labelThreads.readTextWithStamp(source),
    generate: (input, settings, signal) => labelModel.generate(input, settings, signal),
    changed: (state) => {
      const next = JSON.stringify(state);
      if (next !== workerLabelsSent) void ((workerLabelsSent = next), broadcast({ t: 'workerLabels', state }));
    },
  });
  const gemini = new GeminiConnection({
    store: geminiStore,
    broadcastGemini: (state) => {
      memoryChecks?.connectionChanged();
      broadcast({ t: 'gemini', state });
    },
    wakeTelemetry: () => wakeFilter.telemetry(),
  });
  const setup = mountSetup({
    dataDir: cfg.dataDir,
    agentCmd: cfg.agentCmd,
    broadcast: (state) => (broadcast({ t: 'setup', state }), missionChanged()),
    toast: toastAll,
    agentChanged: (file) => {
      void ((agentPath = file), syncDroidSettings(), droidModels.forget(), droidCommands.forget());
      for (const f of floors.values()) f.workers.setAgentPath(file);
      void (orchestrator.workers.setAgentPath(file), missionChanged());
    },
  });
  let subscriptionsSent = '';
  const subscriptions = mountSubscriptions({
    dataDir: cfg.dataDir,
    toast: toastAll,
    modelsChanged: () => (syncDroidSettings(), droidModels.forget(), missionChanged()),
    broadcast: (state) => {
      const next = JSON.stringify(state);
      if (next !== subscriptionsSent) void ((subscriptionsSent = next), broadcast({ t: 'subscriptions', state }), missionChanged());
    },
    busyModels: () =>
      allWorkers()
        .filter((w) => w.kind === 'agent' && !w.remote && w.status === 'working')
        .map((w) => w.activeModel ?? w.model)
        .filter((m): m is string => Boolean(m)),
  });
  const benchmarks = new Benchmarks({ dataDir: cfg.dataDir, broadcast: (state) => broadcast({ t: 'benchmarks', state }), decisions: geminiStore });
  const machine = new Machine(
    cfg.dataDir,
    cfg.maxWorkers,
    () => [...floors.values()].reduce((n, f) => n + f.workers.list().length + f.workers.reservedDesks.size, 0),
    (state) => broadcast({ t: 'machine', state }),
  );
  machine.start();
  const localDaemon = cfg.skillsDir ? new LocalDaemon({ dataDir: cfg.dataDir, agentCmd: () => agentPath ?? cfg.agentCmd, apiKey: () => factory.office.key(), home: path.dirname(path.dirname(cfg.skillsDir)) }) : undefined;
  void ((orchestrator.workers.sessionProvisioner = localDaemon), (orchestrator.workers.officeMcpOn = () => subagents.settings.officeMcp));
  orchestrator.workers.denyTask = () => subagents.settings.denyTask && subagents.settings.on && subagents.settings.officeMcp;
  orchestrator.workers.memoryChecks = memoryChecks;
  const worksIn = (from: Floor, on: Floor) => from.workers.list().some((w) => w.repos?.some((r) => r.floor === on.id));
  const namesElsewhere = (floor: Floor, liveOnly: boolean) => [
    ...[...floors.values()]
      .filter((o) => o !== floor)
      .flatMap((o) =>
        o
          .everyone()
          .filter((w) => !liveOnly || !isAsleep(w.status))
          .map((w) => w.name)
          .concat([...o.workers.reservedDesks.values()]),
      ),
    ...(orchestrator.rosterAgent()?.worker ? [orchestrator.rosterAgent()!.worker.name] : []),
    ...remoteWorkers.list().map((b) => b.name),
  ];
  const floorContext: FloorContext = {
    chatProfile: () => chatProfile.get(),
    building: buildingAgents,
    agentCmd: cfg.agentCmd,
    agentArgs: cfg.agentArgs,
    beforeLaunch: syncDroidSettings,
    sshApiKey: () => factory.office.key(),
    droidSettingsFile,
    sessionProvisioner: localDaemon,
    hook: { url: hookUrl, token: '' },
    capacity: machine,
    pendingHires,
    jira,
    prompts,
    emit: toFloor,
    toast: toastFloor,
    termData,
    termGeometry,
    changes: (state, ids) => {
      for (const id of ids) {
        const c = clients.get(id);
        if (c) sendTo(c, { t: 'changes', state });
      }
    },
    workerChanged: (floor, w, about) => {
      telemetry.worker(floor.id, w);
      const wid = typeof w === 'string' ? w : w.id;
      answers.changed(wid, typeof w === 'string' ? undefined : w.status);
      if (typeof w === 'string') {
        threadWatches.unwatchWorker(w);
        threadLive.forget(w);
        for (const c of clients.values()) if (c.guest?.workerId === w) floor.chat.leave(c);
      } else threadWatches.notifyWorker(w.id);
      if (typeof w === 'string' || w.status !== 'needs_input') clearOffFloorThrottle(wid);
      if (floors.get(floor.id) === floor) {
        if (typeof w === 'string') broadcast({ t: 'building.remove', floor: floor.id, workerId: w }, undefined, false, about);
        else {
          broadcast({ t: 'building.worker', floor: floor.id, worker: w });
          if (w.status === 'needs_input') broadcastOffFloorScreen(floor, w.id);
        }
        floorActivity.observe(
          floor.id,
          floor.everyone().map((x) => x.id),
        );
      }
      if (typeof w !== 'string' && w.lead) for (const f of floors.values()) if (f !== floor) f.team.recheckHolds(w.lead);
      void (machine.workersChanged(), floorsChanged(), missionChanged());
    },
    offFloorScreen: broadcastOffFloorScreen,
    screenChanged: (id) => threadWatches.screenChanged(id),
    hasScreenViewer: (floor) => {
      for (const c of clients.values()) if (c.floor === floor.id && c.ws.readyState === WebSocket.OPEN) return true;
      return false;
    },
    connections: (floor) => [...clients.values()].filter((c) => c.floor === floor.id && !c.guest).length,
    watches: (clientId) => !clients.get(clientId)?.guest,
    leaveOnMerge: () => leaveOnMerge.on,
    freshMain: () => freshMain.on,
    shellIntegration: () => shellIntegration.on,
    onWhiteboardCardRemoved: (floorId, card) => whiteboardPresent.dropPending(floorId, card),
    onAppFirstBuild: (floorId, card, ok) => (ok ? Boolean(whiteboardPresent.flushPending(floorId, card)) : whiteboardPresent.dropPending(floorId, card)),
    appCacheDir: path.join(cfg.dataDir, 'whiteboard-app-cache'),
    subagents: () => subagents.settings,
    memoryChecks,
    droidModels: droidModels.get,
    modelGate,
    modelAvailability: (m) => subscriptions.availability(m),
    modelUsage: (m, now) => subscriptions.usage(m, now),
    modelBenchmarks: (name) => benchmarks.forModel(name),
    recheckModels: () => subscriptions.recheck(),
    factory: () => factory.state(),
    recheckFactoryLimits: () => factory.recheckLimits(),
    workerLabelsOn: () => labelPreferences.get().on,
    floor: (id) => floors.get(id),
    liveDeskElsewhere: (floor, deskId) => {
      for (const other of floors.values()) {
        if (other === floor) continue;
        if (other.workers.reservedDesks.has(deskId) || other.everyone().some((w) => w.deskId === deskId && !w.remote && !isAsleep(w.status))) return true;
      }
      return false;
    },
    liveNamesElsewhere: (floor) => namesElsewhere(floor, true),
    allNamesElsewhere: (floor) => namesElsewhere(floor, false),
    pullsChanged: (floor) => {
      if (floors.get(floor.id) === floor) broadcast({ t: 'building.pulls', floor: floor.id, pulls: floor.board.pulls.items });
      for (const f of floors.values()) if (f !== floor && worksIn(f, floor)) f.sendLandedHome();
    },
    lent: (floor) => [...floors.values()].some((f) => f !== floor && worksIn(f, floor)),
    renderer,
    sharedImages: remoteOffice.images,
    wakeFilter,
    leadView: (lead) => {
      if (lead === ORCHESTRATOR_ID) {
        const w = orchestrator.workers.get(lead);
        const steps = orchestrator.workers.runtime(lead)?.todoSteps;
        return {
          name: w?.name ?? 'Orchestrator',
          building: true,
          ...(w?.status ? { status: w.status } : {}),
          ...(w?.task ? { task: `${w.task.name}: ${w.task.summary}` } : {}),
          ...(steps?.length ? { steps: steps.map((s) => ({ content: s.content, status: s.status })) } : {}),
          ...(w ? { tail: orchestrator.workers.tail(lead, 30) } : {}),
        };
      }
      const bot = remoteWorkers.identity(lead);
      return bot ? { name: bot.name, building: true, status: remoteWorkers.isGrokBot(lead) ? 'remote Grok Bot (woken by webhook push)' : 'remote bot (reads its office_inbox)' } : undefined;
    },
    teammatesElsewhere: (floor, lead, rich) => [...floors.values()].filter((f) => f !== floor).flatMap((f) => f.team.localTeammates(lead, rich).map((t) => ({ ...t, floor: f.def.name }))),
    trace: (floor, w, d) => traceWorker(floor.id, w === ORCHESTRATOR_ID && orchestrator.info ? orchestrator.info : w, d),
  };
  const openFloor = (def: FloorDef): Floor | undefined => {
    if (!existsSync(def.dir)) return console.error(`droid-office: the ${def.name} floor's checkout is gone (${def.dir}) — it stays closed until it's back`), undefined;
    try {
      const floor = new Floor(def, floorContext);
      floor.workers.onSetup = (w, phase, failures, key) => {
        telemetry.record({ src: 'server', surface: 'agent', type: 'worker.lifecycle', worker: w.id, floor: floor.id, sessionId: w.sessionId, d: { event: 'setup', phase, failures } });
        if (phase === 'done' && key && !w.repos?.length && !w.lead && !w.forkedFrom) {
          floor.refreshSetup(floor.worktreeSetup.completed(failures > 0, key));
        }
      };
      void (floors.set(def.id, floor), attachLimitManager(def.id, def.id, floor.workers), syncDroidSettings(), remoteOffice.syncWatches());
      for (const w of floor.everyone()) {
        telemetry.worker(floor.id, w);
        broadcast({ t: 'building.worker', floor: floor.id, worker: w });
        if (w.status === 'needs_input') broadcastOffFloorScreen(floor, w.id);
      }
      if (floor.board.pulls.items.length) broadcast({ t: 'building.pulls', floor: floor.id, pulls: floor.board.pulls.items });
      for (const c of clients.values()) if (c.guest && c.guest.session.scope !== 'office' && c.floor === null && guestFloorIds(c.guest).includes(floor.id)) goToFloor(c, floor);
      return floor;
    } catch (err) {
      return console.error(`droid-office: couldn't open the ${def.name} floor: ${(err as Error).message}`), undefined;
    }
  };
  await building.recoverRemovedFloors(cfg.homeFloor);
  if (cfg.project) building.ensureLocal(cfg.project, 'the office');
  if (cfg.homeFloor) building.ensureHome(cfg.homeFloor);
  for (const def of building.list()) openFloor(def);
  const jukebox = new Jukebox(
    cfg.dataDir,
    building.list().map((def) => path.join(def.dir, '.droid-office')),
  );
  void (await Promise.all([...floors.values()].map((f) => f.ready)), await orchestrator.start());
  let remoteMcp: RemoteMcp | undefined;
  if (cfg.remoteMcp) {
    remoteMcp = new RemoteMcp({ dataDir: cfg.dataDir, office: remoteOffice, mcp: { telemetry, deepLinkBase, answers, images: remoteOffice.images, owner: ownerBridge, settings: () => subagents.settings, floor: officeMcpFloor } });
    void remoteMcp.start();
  }
  const floorView = (floor: Floor | undefined): FloorView => ({
    floor: floor?.id ?? null,
    project: floor?.project ?? null,
    workers: floor?.everyone() ?? [],
    issues: floor?.board.issues ?? { items: [], fetchedAt: 0, loading: false },
    pulls: floor?.board.pulls ?? { items: [], fetchedAt: 0, loading: false },
    pipelines: floor?.pipelines.state ?? NO_PIPELINES,
    decor: floor?.decor.list() ?? [],
    jira: floor?.jira.state() ?? { connection: jira.connection() },
    jiraBoard: floor?.jira.board ?? null,
  });
  const roofView = (): FloorView => ({ ...floorView(undefined), floor: ROOF });
  const buildingRoster = () => [...floors.values()].map((f) => ({ floor: f.id, workers: f.everyone(), pulls: f.board.pulls.items }));
  const screensOf = (c: Client, floor: Floor | undefined) => {
    const frames = [...(floor?.workers.fullScreens() ?? []), ...(floor?.cloud.fullScreens() ?? []), ...orchestrator.workers.fullScreens()];
    const shell = floor?.shell.fullScreen();
    if (shell) frames.push({ workerId: OFFICE_SHELL_ID, frame: shell });
    for (const f of floors.values())
      if (f !== floor)
        for (const w of f.workers.list())
          if (w.status === 'needs_input') {
            const frame = f.workers.fullScreen(w.id);
            if (frame) frames.push({ workerId: w.id, frame });
          }
    for (const { workerId, frame } of frames) sendTo(c, { t: 'screen', workerId, ...frame, full: true });
  };
  const joinChat = (c: Client, floor: Floor) => {
    if (c.dashboard && (!c.guest || guestSeesChat(c.guest, floor.id, guestGate.world))) floor.chat.join(c, sendTo);
  };
  const leave = (c: Client, at?: { x: number; y: number; z: number; rotY: number }) => {
    const was = floorOf(c);
    if (was) void (was.chat.leave(c), was.workers.detachAll(c.id), was.shell.detach(c.id), was.cloud.detachAll(c.id), was.changes.unwatchAll(c.id));
    return threadWatches.unwatchClient(c.id, true), leaveFloorTerminals(c), { spot: at ?? { ...elevatorSpot(), y: 0, rotY: 0 } };
  };
  const goToFloor = (c: Client, floor: Floor, at?: { x: number; y: number; z: number; rotY: number }) => {
    if (c.floor === floor.id) return;
    const { spot } = leave(c, at);
    void ((c.floor = floor.id), sendTo(c, { t: 'floor.enter', arrival: { floor: floor.id, at: { x: spot.x, y: spot.y, z: spot.z, rotY: spot.rotY }, via: at ? 'requested' : 'elevator' }, ...floorView(floor) }));
    void (screensOf(c, floor), whiteboard.sendBoard(c, floor), sendTo(c, { t: 'visits', visits: floor.visits.list() }), joinChat(c, floor), floor.arrived(!c.guest));
    if (!c.guest) floor.workers.wakeAll();
    floorsChanged();
  };
  const goToRoof = (c: Client) => {
    if (c.floor === ROOF) return;
    const { spot } = leave(c);
    void ((c.floor = ROOF), sendTo(c, { t: 'floor.enter', arrival: { floor: ROOF, at: { x: spot.x, y: spot.y, z: spot.z, rotY: spot.rotY }, via: 'elevator' }, ...roofView() }), floorsChanged());
  };
  const toLobby = (c: Client) => void (leave(c), (c.floor = null), sendTo(c, { t: 'floor.enter', arrival: { floor: null, via: 'lobby' }, ...floorView(undefined) }));
  const closeFloor = (floor: Floor, who: string) => {
    const { name } = floor.def;
    const next = [...floors.values()].find((f) => f !== floor);
    const list = floorInfos().filter((f) => f.id !== floor.id);
    void ((floorsSent = JSON.stringify(list)), broadcast({ t: 'floors', floors: list }));
    for (const c of clients.values()) {
      if (c.guest && c.guest.session.scope !== 'office') {
        if (c.floor === floor.id) {
          const other =
            c.guest.session.scope === 'floor'
              ? guestFloorIds(c.guest)
                  .map((id) => (id !== floor.id ? floors.get(id) : undefined))
                  .find((f): f is Floor => !!f)
              : undefined;
          if (other) void (goToFloor(c, other), sendTo(c, { t: 'toast', text: `This floor closed, so you moved to ${other.def.name}.`, level: 'warn' }));
          else void (toLobby(c), sendTo(c, { t: 'toast', text: 'This floor is no longer shared.', level: 'warn' }));
        }
        continue;
      }
      if (c.floor === floor.id || (!next && c.floor === ROOF)) {
        if (next) goToFloor(c, next);
        else toLobby(c);
        sendTo(c, { t: 'toast', text: next ? `🛗 ${who} took ${name} off the building, so you rode the elevator to ${next.def.name}` : `🛗 ${who} took ${name}, the last floor, off the building`, level: 'warn' });
      } else sendTo(c, { t: 'toast', text: `🛗 ${who} took ${name} off the building`, level: 'info' });
    }
    for (const w of floor.everyone()) threadWatches.unwatchWorker(w.id);
    void (limitAutoContinue?.detachManager(floor.id), floors.delete(floor.id), floorActivity.forget(floor.id), whiteboardPresent.dropFloor(floor.id), remoteOffice.syncWatches(), floor.shutdown(), floorsChanged(), missionChanged());
  };
  const images = new ImageProxy();
  const staticFiles = createStaticFiles(hotReload);
  const access = (req: http.IncomingMessage, url: URL): { ok: boolean; device?: PairedDevice; header?: boolean; unpaired?: boolean; rebound?: boolean } => {
    if (isGuestRequest(req)) return { ok: false };
    const header = bearerToken(req);
    const token = header ?? url.searchParams.get('d');
    if (token) {
      const device = devices.verify(token);
      return device ? { ok: true, device, header: header !== undefined } : { ok: false, unpaired: true };
    }
    return reboundLoopback(req) && !lanTokenOk(url.searchParams.get('t'), lanToken) ? { ok: false, rebound: true } : { ok: lanAllowed(req, url, lanToken) };
  };
  const ownPage = (req: http.IncomingMessage) => isLocalRequest(req) && loopbackHost(hostHeader(req)) && !bearerToken(req) && (sameOrigin(req, cfg) || (!req.headers.origin && req.headers['sec-fetch-site'] === 'same-origin'));
  const officeCard = () => ({ name: machineName(), version: upgrader.version });
  const pairingState = async (): Promise<PairingState> => {
    const port = (server.address() as AddressInfo | null)?.port ?? cfg.port;
    const tailnet = await tailscale.get();
    const httpsState = cfg.tailnetHttps === false ? { on: false, status: 'off' as const, locked: 'Tailscale HTTPS is disabled by DROID_OFFICE_TAILNET_HTTPS=off.' } : httpsGateway.state();
    const addresses = pairingAddresses(httpsState.origin);
    const office = officeCard();
    const reachable = addresses.length > 0;
    const reason = reachable
      ? undefined
      : (httpsState.locked ??
        httpsState.reason ??
        (httpsState.on ? 'Tailscale HTTPS is not ready. Start Tailscale on both devices and check HTTPS in the Web companion window.' : 'Tailscale HTTPS is off. Turn it on in the Web companion window to pair phones or browsers.'));
    const link = addresses.length
      ? pairingLink(
          office.name,
          lanToken,
          addresses.map((a) => a.url),
        )
      : undefined;
    return {
      office,
      companion: companion.on,
      https: httpsState,
      local: `${cfg.tls ? 'https' : 'http'}://localhost:${port}`,
      reachable,
      tailscale: !!tailnet,
      ...(link ? { link } : {}),
      addresses,
      ...(reason ? { reason } : {}),
      devices: devices.list(),
    };
  };
  const setCompanion = (on: boolean) => {
    if (companion.on === on) return;
    void (companion.set(on, 'owner'), console.log(`  🌐  The web companion is ${on ? 'on' : 'off'}`));
    if (!on) {
      voiceSessions.closeWhere((c) => c.dashboard, 'The web companion was turned off.');
      for (const c of clients.values()) if (c.dashboard && !c.guest) c.ws.close(4403, 'The web companion was turned off');
    }
  };
  const forgetDevice = (id: string) => {
    const name = devices.list().find((d) => d.id === id)?.name;
    if (!devices.forget(id)) return false;
    voiceSessions.closeWhere((c) => c.device === id, 'This device was unpaired.');
    for (const c of clients.values()) if (c.device === id) c.ws.close(4401, 'This device was unpaired');
    return console.log(`  📱 ${name} is no longer paired with the office`), true;
  };
  const refuseHttp = (res: http.ServerResponse, api: boolean, unpaired = false) => {
    if (unpaired) return send(res, 401, { error: 'This device is not paired with the office any more. Pair it again from ⚙️ Settings → Phone & web.' });
    const hint = 'Open the join link from the office’s terminal (it prints a QR code on startup).';
    if (api) return send(res, 401, { error: `This office needs its join link (?t=). ${hint}` });
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
    res.end(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Join link needed · Droid Office</title></head><body style="font:16px/1.5 system-ui,sans-serif;color:#2b2d42;background:#bfe3ff;display:grid;place-items:center;min-height:100vh;margin:0"><main style="background:#fffaf3;border:3px solid #2b2d42;border-radius:18px;padding:28px 32px;max-width:440px;margin:16px"><h1 style="margin:0 0 8px;font-size:22px">🔒 Join link needed</h1><p style="margin:0">This office only opens with its join link. ${hint}</p></main></body></html>`,
    );
  };
  type AutoAnswer = { ok: boolean; value?: unknown; error?: string; timedOut?: boolean };
  const autoWaits = new Map<string, { client: string; done: (a: AutoAnswer) => void }>();
  const automation = {
    async request(req: http.IncomingMessage, res: http.ServerResponse, own: boolean) {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST a JSON command' }, { allow: 'POST' });
      if (req.headers.origin && !own) return send(res, 403, { error: 'Forbidden' });
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'Send JSON (content-type: application/json)' });
      let body: { cmd?: unknown; args?: unknown; timeout?: unknown } | null = null;
      try {
        body = JSON.parse(await readBody(req, 64 * 1024));
      } catch {}
      const cmd = body && typeof body === 'object' ? str(body.cmd, 32) : '';
      if (!body || !cmd) return send(res, 400, { error: 'Send JSON: {"cmd": "goTo", "args": ["desk-3"]}' });
      const args = Array.isArray(body.args) ? body.args : body.args === undefined ? [] : [body.args];
      const timeout = Math.min(Math.max(num(body.timeout) || 90_000, 1000), 5 * 60_000);
      let tab: Client | undefined;
      for (const c of clients.values()) if (!c.device && !c.dashboard && !c.quickCall && c.ws.readyState === WebSocket.OPEN) tab = c;
      if (!tab) return send(res, 409, { ok: false, error: 'No office tab is open: open the office in a browser first' });
      const id = randomBytes(6).toString('hex');
      const answer = await new Promise<AutoAnswer>((resolve) => {
        const timer = setTimeout(() => void (autoWaits.delete(id), resolve({ ok: false, error: `The office tab didn't answer within ${Math.round(timeout / 1000)}s`, timedOut: true })), timeout);
        void (autoWaits.set(id, { client: tab.id, done: (a) => void (clearTimeout(timer), autoWaits.delete(id), resolve(a)) }), sendTo(tab, { t: 'automation.run', id, cmd, args }));
      });
      const { timedOut, ...out } = answer;
      return send(res, answer.ok ? 200 : timedOut ? 504 : 422, out);
    },
    answer(c: Client, msg: Extract<ClientMsg, { t: 'automation.result' }>) {
      const w = autoWaits.get(str(msg.id, 16));
      if (w?.client === c.id) w.done(msg.ok === true ? { ok: true, value: msg.value } : { ok: false, error: str(msg.error, 2000) || 'The command failed' });
    },
    disconnect(id: string) {
      for (const w of autoWaits.values()) if (w.client === id) w.done({ ok: false, error: 'The office tab closed before it answered' });
    },
  };
  const workerInfo = (id: string) => workersOf(id)?.get(id) ?? cloud.find(id)?.info;
  const guestGate = createGuestGate({ floors, guestLinks, guestAudit, sendTo, workerInfo });
  const whiteboard = createWhiteboardRuntime({ floors, cardBases: () => [orchestrator.cwd], prompts, sendTo, warn, sees: (c, wid) => guestGate.sees(c, wid) });
  const floorRequest = createFloorHttp({ floors, orchestrator, workerFloor, workerThreads, factory, whiteboardRequest: whiteboard.whiteboardRequest });
  const guestHttp = createGuestHttp({ guestLinks, guestAudit, guestFunnel: () => guestFunnel, floors, orchestrator, workersOf, availableDroidModels: droidModels.get, droidCommands, floorRequest, ...staticFiles });
  const handler = createHttpHandler({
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
    androidRelease: cachedLatestRelease(ANDROID_RELEASE_REPO),
    automationRequest: automation.request,
    trackpadHaptics,
    hotReload,
    reloadScript,
    availableDroidModels: droidModels.get,
    droidCommands,
    workersOf,
    images,
    serveCard: whiteboard.serveCard,
    floorRequest,
    guestOwnerRequest: guestHttp.ownerRequest,
    chatProfile,
    voice: {
      settings: voiceState,
      change: (value) => {
        const error = voiceSettings.change(value);
        return error ? { error } : voiceState();
      },
      providers: async () => {
        const providers = await voiceProviders.list();
        const localModels = process.platform === 'darwin' && process.arch === 'arm64' ? VOICE_LOCAL_MODELS.map((model) => model.id).filter((id) => !providers.some((provider) => provider.id === id && provider.ready)) : [];
        return { providers, localModels };
      },
      setup: voiceSetup,
      test: (value, signal) => testVoicePhrase(voiceSettings, voiceProviders, value, signal),
    },
    remoteMcp: () => remoteMcp,
    tailnetHttps: () => httpsGateway,
    access,
    ownPage,
    officeCard,
    pairingState,
    setCompanion,
    forgetDevice,
    refuseHttp,
    ...staticFiles,
  });
  const server = cfg.tls ? https.createServer({ cert: cfg.tls.cert, key: cfg.tls.key }, handler) : http.createServer(handler);
  const handleBoardCommand = createBoardCommands({ floorOf, sendTo, toastFloor });
  let labelSettingsRevision = 0;
  const worker = (id: unknown) => {
    const wid = str(id, 32);
    const floor = workerFloor(wid);
    return floor ? { wid, floor, info: floor.workers.get(wid)! } : undefined;
  };
  const takeIssue = (c: Client, floor: Floor, n: number) => void floor.board.claim(n).then((err) => warn(c, err && `Couldn't assign issue #${n} on ${forgeWords(floor.board.forge).site}: ${err}`));
  const attachTerminal = (wid: string, c: Client) => workersOf(wid)?.attach(wid, c.id, !c.guest);
  const sendCheckpoint = (workerId: string, c: Client, additional?: boolean) => {
    const snap = attachTerminal(workerId, c);
    if (!snap) return false;
    // A dropped update requires every renderer on this socket to recover.
    const fresh = !c.stale.delete(workerId) && c.attached.has(workerId);
    c.attached.add(workerId);
    sendTo(c, { t: 'term.snapshot', workerId, ...snap, ...(additional === true && fresh ? { additional: true } : {}) });
    return true;
  };
  const withFreshBase = (c: Client, floor: Floor | Floor[], go: () => void, checkout = false, onAbort?: () => void) => {
    const all = Array.isArray(floor) ? floor : [floor];
    const fetching = all.map((f) => f.workers.fetchBase(checkout)).filter((p): p is Promise<void> => p !== undefined);
    if (!fetching.length) return go();
    void Promise.all(fetching).then(
      () => (c.ws.readyState !== WebSocket.OPEN || all.some((f) => floors.get(f.id) !== f) ? onAbort?.() : go()),
      () => onAbort?.(),
    );
  };
  const legacyUsage = { calls: 0, inputTokens: 0 };
  const sendWelcome = (client: Client, floor: Floor | undefined, onRoof: boolean, arrival: Arrival) =>
    sendTo(client, {
      t: 'welcome',
      connection: client.id,
      localOwner: !!client.localOwner,
      arrival,
      floors: floorInfos(),
      projectsDir: building.projectsDirState(),
      version: upgrader.version,
      upgrade: upgrader.state,
      machine: machine.state(),
      sky: sky.state,
      jukebox: jukebox.state(),
      leaveOnMerge: leaveOnMerge.state(),
      freshMain: freshMain.state(),
      limitAutoContinue: limitAutoContinuePrefs.state(),
      shellIntegration: shellIntegration.state(),
      subagents: subagents.state(),
      bundledSkills: bundledSkills.state(),
      enabledModels: enabledModels.state(),
      hideNativeModels: enabledModels.hideNative(),
      workerLabels: workerLabels.state(),
      workerAnswerMultiSelect: true,
      threadActions: true,
      prompts: prompts.state(),
      factory: factory.state(),
      gemini: { ...gemini.state(), ...legacyUsage },
      benchmarks: benchmarks.state(),
      setup: setup.state(),
      subscriptions: subscriptions.state(),
      missionControl: missionState(),
      building: buildingRoster(),
      ...(client.guest ? { guest: client.guest.session } : {}),
      ...(onRoof ? roofView() : floorView(floor)),
    });
  const guestLanding = (grant: GuestGrant, wanted: string | null): Floor | undefined => {
    if (grant.session.scope === 'worker') return grant.floorId ? floors.get(grant.floorId) : undefined;
    if (grant.session.scope === 'floor') {
      const allowed = guestFloorIds(grant);
      return wanted && allowed.includes(wanted) && floors.has(wanted) ? floors.get(wanted) : allowed.map((id) => floors.get(id)).find(Boolean);
    }
    return (wanted ? floors.get(wanted) : undefined) ?? floors.values().next().value;
  };
  const resyncGuest = (client: Client, nextGrant: GuestGrant) => {
    const prevFloor = client.floor;
    client.guest = nextGrant;
    const keepFloor = prevFloor !== null && floors.has(prevFloor) && guestSeesFloor(nextGrant, prevFloor) ? floors.get(prevFloor) : undefined;
    const targetFloor = keepFloor ?? guestLanding(nextGrant, null);
    const moved = prevFloor !== (targetFloor?.id ?? null);
    if (moved) void (leave(client), (client.floor = targetFloor?.id ?? null));
    else {
      void (targetFloor?.changes.unwatchAll(client.id), threadWatches.unwatchClient(client.id, true));
      for (const wid of [...client.attached]) if (!guestGate.sees(client, wid)) void (workersOf(wid)?.detach(wid, client.id), client.attached.delete(wid));
    }
    const spot = { ...elevatorSpot(), y: 0, rotY: 0 };
    void (sendWelcome(client, targetFloor, false, { floor: targetFloor?.id ?? null, ...(targetFloor ? { at: spot } : {}), via: !targetFloor ? 'lobby' : moved ? 'elevator' : 'saved' }), screensOf(client, targetFloor));
    if (targetFloor) void (whiteboard.sendBoard(client, targetFloor), sendTo(client, { t: 'visits', visits: targetFloor.visits.list() }), joinChat(client, targetFloor));
    if (moved) {
      if (prevFloor !== null && !keepFloor) sendTo(client, { t: 'toast', text: targetFloor ? `Access for this link was updated, so you moved to ${targetFloor.def.name}.` : 'This floor is no longer shared.', level: 'warn' });
      floorsChanged();
    }
  };
  const onConnection = (ws: WebSocket, url: URL, localPage: boolean, device?: PairedDevice, guest?: GuestGrant) => {
    const id = randomBytes(5).toString('hex');
    const wanted = url.searchParams.get('floor');
    const landing = guest ? { onRoof: false, floorId: guestLanding(guest, wanted)?.id, back: false, gone: false } : returnLanding(wanted, [...floors.keys()], ROOF);
    const floor = landing.floorId ? floors.get(landing.floorId) : undefined;
    const saved = landing.back ? spotFrom(url.searchParams) : undefined;
    const spot = saved ?? { ...elevatorSpot(), y: 0, rotY: 0 };
    const arrival: Arrival = {
      floor: landing.onRoof ? ROOF : (floor?.id ?? null),
      ...(landing.onRoof || floor ? { at: { x: spot.x, y: spot.y, z: spot.z, rotY: spot.rotY } } : {}),
      via: !landing.onRoof && !floor ? 'lobby' : saved ? 'saved' : landing.gone ? 'roof' : 'elevator',
      ...(landing.gone ? { removed: true } : {}),
    };
    const colorParam = url.searchParams.get('color') ?? '';
    const dashboard = !!guest || url.searchParams.get('client') === 'dashboard' || device?.kind === 'browser';
    const mac = url.searchParams.get('mac') === '1';
    const client: Client = {
      id,
      ws,
      localOwner: localPage && !device && !guest,
      openedAt: Date.now(),
      surface: guest ? 'guest' : device && device.kind !== 'browser' ? 'android' : mac ? (dashboard ? 'mac-companion' : 'mac') : dashboard ? 'dashboard' : 'office',
      floor: landing.onRoof ? ROOF : (floor?.id ?? null),
      attached: new Set(),
      stale: new Set(),
      lastGongAt: 0,
      isAlive: true,
      peer: { name: guest ? guestName(guest) : str(url.searchParams.get('name'), 24).trim() || `Guest ${id.slice(0, 3)}`, color: COLOR_RE.test(colorParam) ? colorParam : '#4f86f7' },
      ...(device ? { device: device.id, ...(device.kind !== 'browser' ? { phoneSizes: new PhoneSizes() } : {}) } : {}),
      dashboard,
      ...(url.searchParams.get('client') === 'quick-call' ? { quickCall: true } : {}),
      requests: new Set(),
      boards: new Map(),
      ...(guest ? { guest } : {}),
    };
    void (clients.set(id, client), ws.on('pong', () => (client.isAlive = true)));
    telemetry.session(client, url.searchParams.get('reconnect') === '1' ? 'reconnect' : 'open');
    const unregisterGuest = guest
      ? guestLinks.register(
          guest,
          (code, reason) => ws.close(code, reason),
          (nextGrant) => resyncGuest(client, nextGrant),
        )
      : undefined;
    if (floor && !guest) floorActivity.visited(floor.id);
    void (sendWelcome(client, floor, landing.onRoof, arrival), screensOf(client, floor));
    if (!guest) sendTo(client, { t: 'telemetry', state: telemetry.state });
    if (floor) void (whiteboard.sendBoard(client, floor), sendTo(client, { t: 'visits', visits: floor.visits.list() }), joinChat(client, floor));
    floorsChanged();
    if (floor) {
      floor.arrived(!guest);
      if (!guest) floor.workers.wakeAll();
    }
    ws.on('message', (raw) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      let msg: ClientMsg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg && typeof msg === 'object') telemetry.action(client, msg, (finish) => handleMessage(client, msg, finish));
    });
    ws.on('close', (code, reason) => {
      telemetry.session(client, 'close', code, reason.toString());
      void (clients.delete(id), floorOf(client)?.chat.leave(client), unregisterGuest?.());
      for (const r of client.phoneSizes?.restores((wid) => workersOf(wid)?.targetSize(wid)) ?? []) workersOf(r.workerId)?.resize(r.workerId, r.size.cols, r.size.rows);
      void (orchestrator.workers.detachAll(id), automation.disconnect(id));
      for (const f of floors.values()) void (f.workers.detachAll(id), f.shell.detach(id), f.cloud.detachAll(id), f.changes.unwatchAll(id));
      void (factory.drop(id), threadWatches.unwatchClient(id), floorsChanged());
    });
    ws.on('error', () => ws.terminate());
  };
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: { zlibDeflateOptions: { level: 3, memLevel: 7 }, zlibInflateOptions: { chunkSize: 16 * 1024 } },
    handleProtocols: (protocols, req) => (isGuestRequest(req) ? (protocols.has(GUEST_WS_PROTOCOL) ? GUEST_WS_PROTOCOL : false) : (protocols.values().next().value ?? false)),
  });
  // Call audio doesn't compress: no deflate, and frames stay small.
  const voiceWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://x');
    } catch {
      return socket.destroy();
    }
    const voice = url.pathname === VOICE_CALL_PATH;
    if (url.pathname !== '/ws' && !voice) return refuseUpgrade(socket);
    if (isGuestRequest(req)) {
      if (voice) return refuseUpgrade(socket);
      const verdict = guestLinks.authenticate(req, url);
      return verdict.ok ? wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url, false, undefined, verdict.grant)) : refuseUpgrade(socket);
    }
    if (
      String(req.headers['sec-websocket-protocol'] ?? '')
        .split(',')
        .some((p) => p.trim() === GUEST_WS_PROTOCOL)
    )
      return refuseUpgrade(socket);
    const gate = access(req, url);
    if (gate.rebound) return refuseUpgrade(socket, 403);
    if (!gate.ok || (!(gate.device && gate.header) && !sameOrigin(req, cfg))) return refuseUpgrade(socket);
    const dashboard = gate.device?.kind === 'browser' || url.searchParams.get('client') === 'dashboard';
    if (!companion.on && dashboard) return refuseUpgrade(socket);
    if (gate.device) devices.seen(gate.device.id);
    if (voice) return voiceWss.handleUpgrade(req, socket, head, (ws) => voiceSessions.accept(ws, { device: gate.device?.id, dashboard }));
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, url, ownPage(req), gate.device));
  });
  const handleMessage = (c: Client, msg: ClientMsg, finish?: (error?: string, worker?: string) => void) => {
    if (finish) c.lastWarning = undefined;
    let settleGuest: ((error: string | undefined) => void) | undefined;
    if (c.guest) {
      const guest = c as Client & { guest: GuestGrant };
      const admitted = guestGate.admit(guest, msg);
      if (!admitted) return finish?.('Guest access denied');
      let settled = false;
      void ((c.lastWarning = undefined),
      (settleGuest = (error) => {
        if (!settled) {
          settled = true;
          if (!error) guestGate.record(guest, msg, admitted, ask);
        }
      }));
    }
    const ask = msg.t === 'worker.answer' ? workerInfo(msg.workerId)?.ask : undefined;
    const who = c.peer.name;
    const requestId = str(msg.requestId, 64);
    let finished = false;
    let pending = false;
    let auditHeld = false;
    const auditOutcome = () => ((auditHeld = true), (error?: string) => void (settleGuest?.(error), finish?.(error)));
    const done = (error?: string, workerId?: string, note?: string) => {
      if (!auditHeld) void (settleGuest?.(error), finish?.(error, workerId));
      if (!requestId || finished) return;
      void ((finished = true), sendTo(c, { t: 'action.result', requestId, ok: !error, ...(error ? { error } : {}), ...(workerId ? { workerId } : {}), ...(note ? { note } : {}) }));
    };
    const refuse = (error: string | undefined) => {
      warn(c, error);
      if (error) done(error);
    };
    const stop = (error: string) => void (warn(c, error), done(error));
    const defer = () => void (pending = true);
    const unanswered = () => {
      if (pending || finished) return;
      if (!requestId && !auditHeld) finish?.(c.lastWarning);
      if (!auditHeld) settleGuest?.(c.lastWarning);
      if (c.owner && !c.owner.refused) c.owner.unconfirmed = true;
      done(c.owner ? c.owner.refused : 'This action was not confirmed. Check the office before trying again; it was not replayed.');
    };
    if (requestId) {
      if (c.requests.has(requestId)) return done('That action was already received. It was not sent again.');
      c.requests.add(requestId);
      if (c.requests.size > 4096) return done('Too many actions on this connection. Reconnect to continue.'), c.ws.close(1012, 'Reconnect to continue');
    }
    const asked = (msg as { workerId?: unknown }).workerId;
    const crossFloor = (msg.t === 'worker.answer' || msg.t === 'worker.fork' || msg.t === 'worker.kill') && typeof asked === 'string' && asked !== ORCHESTRATOR_ID;
    const targetFloor = typeof asked === 'string' && asked !== ORCHESTRATOR_ID ? (workerFloor(asked) ?? floors.get(cloud.find(asked)?.floor.id ?? '')) : undefined;
    if (crossFloor) {
      if (msg.requestFloor) {
        if (!floors.has(msg.requestFloor)) return done('The active floor changed. Nothing was sent.');
        if (targetFloor && msg.requestFloor !== targetFloor.id) return done('That worker is not on that floor. Nothing was sent.');
      } else if (requestId && targetFloor && targetFloor.id !== c.floor) return done('That worker is not on the active floor. Nothing was sent.');
    } else {
      if (msg.requestFloor && msg.requestFloor !== c.floor) return done('The active floor changed. Nothing was sent.');
      if (requestId && targetFloor && targetFloor.id !== c.floor) return done('That worker is not on the active floor. Nothing was sent.');
    }
    const here = () => {
      const f = floorOf(c);
      if (!f) refuse('Take the elevator to a floor first');
      return f;
    };
    const doAnswer = (wid: string, mgr: WorkerManager, m: Extract<ClientMsg, { t: 'worker.answer' }>, live: () => boolean) => {
      const [hasChoice, hasChoices, hasText] = [typeof m.choice === 'number', Array.isArray(m.choices), typeof m.text === 'string'];
      if (m.choices !== undefined && !hasChoices) return done('Send checkbox selections as numbered choices.');
      if (hasChoice ? hasChoices || hasText : !hasChoices && !hasText) return done('Send one choice, a checkbox selection, or a typed answer.');
      defer();
      void answers
        .answer(wid, m.menu, hasChoice ? { choice: m.choice } : { ...(hasChoices ? { choices: m.choices } : {}), ...(hasText ? { text: str(m.text, 20000) } : {}) }, {
          worker: () => mgr.get(wid),
          lines: () => mgr.screenLines(wid),
          menu: () => mgr.screenMenu(wid),
          write: (data) => mgr.write(wid, data),
          live,
        })
        .then(
          (error) => done(error, wid),
          () => done('The answer could not be verified. Check the terminal.'),
        );
    };
    const doQueue = (target: { wid: string; workers: WorkerManager } | undefined, m: Extract<ClientMsg, { t: 'worker.queue' }>) => {
      if (!target) return done('No such worker');
      const { action } = m;
      if (action !== 'promote' && action !== 'delete' && action !== 'clear') return stop('Unknown queue action.');
      const rawIndex = typeof m.index === 'number' && Number.isSafeInteger(m.index) && m.index > 0 ? m.index : undefined;
      const text = str(m.text, 20000) || undefined;
      const group = m.group === 'steering' || m.group === 'queued' ? m.group : undefined;
      const items = target.workers.queueState(target.wid)?.items ?? [];
      let index: number | undefined;
      if (action !== 'clear') {
        const delivery = group === 'queued' ? 'after_turn' : group === 'steering' ? 'steering' : undefined;
        const pool = delivery ? items.filter((i) => i.source === 'droid' && i.delivery === delivery) : items;
        let selected = rawIndex !== undefined ? (delivery ? pool[rawIndex - 1] : items.find((i) => i.index === rawIndex)) : undefined;
        if (text) {
          const match = (s: string) => s === text || splitImages(s)?.text === text;
          if (!selected && rawIndex === undefined) {
            const matches = pool.filter((i) => match(i.text));
            if (matches.length === 1) selected = matches[0];
          }
          if (!selected || !match(selected.text)) return stop('That queued message changed. Read the queue again.');
        }
        if (delivery && (!selected || selected.delivery !== delivery)) return stop('That queued message changed groups. Read the queue again.');
        index = selected?.index ?? (delivery ? undefined : rawIndex);
        if (index === undefined) return stop('Choose a queued message first.');
      }
      defer();
      void (async () => {
        const r = action === 'promote' ? await target.workers.promoteQueue(target.wid, { index }) : await target.workers.clearQueue(target.wid, action === 'delete' ? index : undefined);
        return r.error ? refuse(r.error) : done(undefined, target.wid);
      })();
    };
    const doRewind = (target: { wid: string; name: string; workers: WorkerManager } | undefined, m: Extract<ClientMsg, { t: 'worker.rewind' }>) => {
      const entryId = str(m.entryId, 180);
      const files = Array.isArray(m.files)
        ? m.files
            .slice(0, 200)
            .map((f) => str(f, 1000))
            .filter(Boolean)
        : [];
      const restore = m.restore === 'files' ? 'files' : m.restore === 'choose' ? { files } : 'conversation';
      const reply = (ok: boolean, error?: string, text?: string, note?: string) => {
        const sessionId = target?.workers.threadSession(target.wid)?.sessionId;
        sendTo(c, { t: 'worker.rewound', workerId: target?.wid ?? str(m.workerId, 32), entryId, ok, ...(sessionId ? { sessionId } : {}), ...(text ? { text } : {}), ...(error ? { error } : {}), ...(note ? { note } : {}) });
      };
      if (!target || !entryId) return reply(false, 'No such worker or conversation entry.'), stop('No such worker or conversation entry.');
      const source = target.workers.threadSession(target.wid);
      if (!source) return reply(false, `${target.name} has no conversation to rewind.`), refuse(`${target.name} has no conversation to rewind.`);
      defer();
      void (async () => {
        const point = await workerThreads.rewindPoint(source, entryId);
        if (!point) return reply(false, 'That user message is no longer in the active conversation.'), refuse('That user message is no longer in the active conversation.');
        threadWatches.notifyWorker(target.wid);
        const r = await target.workers.rewind(target.wid, entryId, source.sessionId, point, restore);
        threadWatches.notifyWorker(target.wid);
        if (!r.ok) {
          const error = `Failed to rewind conversation: ${r.error ?? 'Droid did not finish the rewind.'}`;
          return reply(false, error), refuse(error);
        }
        void (reply(true, undefined, point.text, r.note), done(undefined, target.wid, r.note));
      })().catch((err: unknown) => {
        const error = `Failed to rewind conversation: ${err instanceof Error ? err.message : String(err)}`;
        void (reply(false, error), refuse(error));
      });
    };
    const doSetting = (target: { wid: string; workers: WorkerManager } | undefined, m: Extract<ClientMsg, { t: 'worker.setting' }>) => {
      if (!target) return done('No such worker');
      const value = str(m.value, 120);
      const effort = str(m.effort, 40) || undefined;
      let want: DroidSetting | undefined = m.setting === 'effort' && /^[a-z]{2,16}$/.test(value) ? { setting: 'effort', value } : undefined;
      if (!want && (m.setting !== 'model' || !value)) return stop('Choose a reasoning effort or model.');
      defer();
      void (async () => {
        if (!want) {
          const name = (droidModels.peek() ?? (await droidModels.get().catch(() => undefined)))?.models.find((x) => x.id === value)?.displayName;
          if (!name) return refuse('That model is not one Droid offers here.');
          want = { setting: 'model', name, ...(effort ? { effort } : {}) };
        }
        const error = await target.workers.setting(target.wid, want, m.setting === 'model' ? value : undefined);
        if (!error && m.setting === 'model') {
          const info = target.workers.get(target.wid);
          const managerKey = info ? (info.id === ORCHESTRATOR_ID ? ORCHESTRATOR_ID : workerFloor(info.id)?.id) : undefined;
          if (info && managerKey) limitAutoContinue?.onManualModelSwitch(managerKey, info, value, isAgentEffort(effort) ? effort : undefined);
        }
        return threadWatches.notifyWorker(target.wid), error ? refuse(error) : done(undefined, target.wid);
      })().catch((err: unknown) => refuse(err instanceof Error ? err.message : String(err)));
    };
    const doSide = (target: { wid: string; workers: WorkerManager } | undefined) => {
      if (!target) return done('No such worker');
      const error = target.workers.closeSideChat(target.wid);
      return error ? refuse(error) : done(undefined, target.wid);
    };
    const promptOrchestrator = (m: { prompt: string; images?: string[]; queue?: boolean }) => {
      const images = imageIds(m.images);
      const at = floorOf(c);
      const blocked = c.guest ? orchestrator.blocked()?.why : undefined;
      const said = orchestrator.prompt(str(m.prompt, 20000), images, m.queue === true, at && { name: at.def.name, dir: at.dir });
      const err = blocked !== undefined && said === blocked ? GUEST_ORCHESTRATOR_BLOCKED : said;
      void (orchestrator.workers.unstage(images), warn(c, err), done(err, ORCHESTRATOR_ID));
    };
    if (asked === ORCHESTRATOR_ID && /^(worker|term|thread|changes)\./.test(msg.t)) {
      const orch = orchestrator.workers;
      const target = orch.get(ORCHESTRATOR_ID) ? { wid: ORCHESTRATOR_ID, name: orch.get(ORCHESTRATOR_ID)!.name, workers: orch } : undefined;
      switch (msg.t) {
        case 'worker.attach': {
          if (msg.stream === false || c.guest)
            return !orch.open(ORCHESTRATOR_ID, c.id, !c.guest) ? done('The Orchestrator has no terminal yet. Send it a prompt first.') : (c.attached.add(ORCHESTRATOR_ID), c.stale.delete(ORCHESTRATOR_ID), done());
          return sendCheckpoint(ORCHESTRATOR_ID, c, msg.additional) ? done() : done('The Orchestrator has no terminal yet. Send it a prompt first.');
        }
        case 'worker.detach':
          c.attached.delete(ORCHESTRATOR_ID);
          orch.detach(ORCHESTRATOR_ID, c.id);
          return done();
        case 'worker.prompt':
          return promptOrchestrator(msg);
        case 'worker.interrupt':
          return done(orchestrator.interrupt() ? undefined : 'The Orchestrator isn’t in the middle of a turn. Nothing was stopped.');
        case 'worker.answer':
          return doAnswer(ORCHESTRATOR_ID, orch, msg, () => c.ws.readyState === WebSocket.OPEN);
        case 'term.input':
          if (!c.attached.has(ORCHESTRATOR_ID)) return done('Open the Orchestrator first. Nothing was typed.');
          return done(orch.write(ORCHESTRATOR_ID, str(msg.data, 64 * 1024)) ? undefined : 'The Orchestrator is not running. Nothing was typed.');
        case 'term.resize': {
          const before = orch.targetSize(ORCHESTRATOR_ID);
          if (c.attached.has(ORCHESTRATOR_ID) && before) {
            const size = { cols: before.cols, rows: before.rows };
            orch.resize(ORCHESTRATOR_ID, num(msg.cols), num(msg.rows));
            const after = orch.targetSize(ORCHESTRATOR_ID);
            if (after) c.phoneSizes?.resized(ORCHESTRATOR_ID, size, after);
          }
          return unanswered();
        }
        case 'thread.read': {
          const [request, before, child, have] = [str(msg.request, 128), typeof msg.before === 'number' ? msg.before : undefined, str(msg.child, 160) || undefined, str(msg.have, 64) || undefined];
          const reply = { t: 'thread.snapshot' as const, workerId: ORCHESTRATOR_ID, request, ...(before !== undefined ? { before } : {}), ...(child ? { child } : {}) };
          const none = (error: string) => sendTo(c, { ...reply, entries: [], hasMore: false, error });
          const source = orch.threadSession(ORCHESTRATOR_ID);
          const busy = orch.threadBusy(ORCHESTRATOR_ID);
          if (msg.before !== undefined && (before === undefined || !Number.isSafeInteger(before) || before < 0)) none('Invalid conversation page.');
          else if (!source) none('The Orchestrator has no conversation yet.');
          else
            void (async () => {
              const selected = child ? await workerThreads.childSession(source, child) : source;
              if (!selected) return none('That subagent conversation does not belong to the Orchestrator.');
              const page = await workerThreads.read(selected, before, busy);
              if (!c.owner && clients.get(c.id) !== c) return;
              if (orch.threadSession(ORCHESTRATOR_ID)?.sessionId !== source.sessionId) return none('The Orchestrator’s conversation changed. Read the thread again.');
              sendTo(c, c.owner ? { ...reply, ...page } : threadWatches.prepareReadReply(c.id, ORCHESTRATOR_ID, request, page, { before, child, have }));
            })();
          return unanswered();
        }
        case 'thread.watch':
          if (typeof msg.on !== 'boolean') return stop('Send {"on": true} or {"on": false}.');
          threadWatches.watch(c.id, ORCHESTRATOR_ID, msg.on, str(msg.child, 160) || undefined, { have: str(msg.have, 64) || undefined });
          return done(undefined, ORCHESTRATOR_ID);
        case 'worker.queue':
          return doQueue(target, msg);
        case 'worker.rewind':
          return doRewind(target, msg);
        case 'worker.setting':
          return doSetting(target, msg);
        case 'worker.side':
          return doSide(target);
        default:
          return done('The Orchestrator works from Mission Control: it has no desk, worktree or changes of its own.');
      }
    }
    const cloudie = typeof asked === 'string' && /^(worker|term|changes)\./.test(msg.t) ? cloud.find(asked) : undefined;
    if (cloudie) {
      const floor = floors.get(cloudie.floor.id);
      return cloud.message(msg as Parameters<typeof cloud.message>[0], { who, client: c.id, warn: (text) => warn(c, text), done, takeIssue: (n) => floor && takeIssue(c, floor, n) });
    }
    const jiraChanged = () => {
      for (const f of floors.values()) void f.jira.connectionChanged();
    };
    const decorChanged = (floor: Floor) => toFloor(floor, { t: 'decor', items: floor.decor.list() });
    const jukeboxChanged = () => broadcast({ t: 'jukebox', state: jukebox.state() });
    switch (msg.t) {
      case 'worker.spawn': {
        const images = imageIds(msg.images);
        const floor = here();
        if (!floor) break;
        const { resumeSessionId, forkSessionId } = msg;
        const savedSessionId = resumeSessionId !== undefined ? resumeSessionId : forkSessionId;
        const rejectHire = (error: string) => void (floor.workers.unstage(images), refuse(error));
        if (msg.setupRevision !== undefined && (c.guest || c.owner || msg.requestFloor !== floor.id || msg.kind !== 'agent' || msg.worktree !== true || msg.cloud || msg.ssh || msg.repos?.length || savedSessionId !== undefined))
          return rejectHire('A setup worker must be a local Droid in its own worktree on this floor.');
        if (savedSessionId !== undefined) {
          if (c.guest || c.owner) return refuse('Only the office owner can hire from a saved session');
          if (resumeSessionId !== undefined && forkSessionId !== undefined) return rejectHire('Choose either resume or fork, not both');
          if ((msg.kind !== undefined && msg.kind !== 'agent') || msg.cloud !== undefined || msg.ssh !== undefined) return rejectHire('Only a local Droid can resume or fork a saved session');
          if (typeof savedSessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,159}$/.test(savedSessionId)) return rejectHire('Invalid Droid session ID');
        }
        const kind = msg.kind === 'shell' ? 'shell' : 'agent';
        let model = msg.model === undefined ? undefined : str(msg.model, DROID_MODEL_MAX + 1);
        let effort = isAgentEffort(msg.effort) ? msg.effort : undefined;
        const ssh = msg.ssh && typeof msg.ssh === 'object' ? msg.ssh : undefined;
        if (ssh) {
          if (kind === 'shell') return refuse('A shell runs on this machine: only a Droid can work on a Factory computer');
          if (images.length) return refuse('Pictures are not available to SSH workers yet');
          const wanted = str(msg.deskId, 32);
          if (!wanted || (wanted === AUTO_DESK && !floor.workers.pickSeat(nextFreeSeat))) return refuse('Every desk and bean bag on this floor is taken');
          const computerId = str(ssh.computerId, 128);
          const conflict = computerId ? claimComputer(computerId) : undefined;
          if (conflict) return refuse(conflict);
          defer();
          void cloud
            .prepareSsh({ floor: floor.id, computerId: computerId || undefined, environmentId: typeof ssh.environmentId === 'string' ? ssh.environmentId : undefined, cwd: typeof ssh.cwd === 'string' ? ssh.cwd : undefined, model })
            .then(async (target) => {
              if (typeof target === 'string') return refuse(target);
              const cleanup = async () => {
                const err = await cloud.releaseSsh(target).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
                if (err) toastFloor(floor, err, 'warn');
              };
              if (c.floor !== floor.id) return await cleanup(), done('The active floor changed before hiring. No worker was hired.');
              const denied = c.owner?.checkModel?.();
              if (denied) return await cleanup(), refuse(denied);
              const deskId = wanted === AUTO_DESK ? floor.workers.pickSeat(nextFreeSeat)?.id : wanted;
              if (!deskId) return await cleanup(), refuse('Every desk and bean bag on this floor is taken');
              const clash = computerConflict(target.computerId);
              if (clash) return await cleanup(), refuse(clash);
              const r = floor.workers.spawn(deskId, who, str(msg.prompt, 20000) || undefined, false, kind, model, effort, [], undefined, [], undefined, undefined, target);
              if (typeof r === 'string') return await cleanup(), refuse(r);
              void (toastFloor(floor, `${who} hired ${r.name} on ${target.computerName} over SSH`, 'info', r.id), done(undefined, r.id));
            }, refuse)
            .finally(() => {
              if (computerId) holds.delete(computerId);
            });
          break;
        }
        const where = msg.cloud && typeof msg.cloud === 'object' ? msg.cloud : undefined;
        if (where) {
          if (kind === 'shell') return refuse('A shell runs on this machine: only a Droid can work on a Factory computer');
          const wanted = str(msg.deskId, 32);
          const deskId = wanted === AUTO_DESK ? floor.workers.pickSeat(nextFreeSeat)?.id : wanted;
          if (!deskId) return refuse('Every desk and bean bag on this floor is taken');
          const computerId = str(where.computerId, 128);
          const conflict = computerId ? claimComputer(computerId) : undefined;
          if (conflict) return refuse(conflict);
          defer();
          void cloud
            .hire({ floor: floor.id, deskId, computerId: computerId || undefined, environmentId: where.environmentId, cwd: where.cwd, prompt: msg.prompt, model, effort, images }, who, c.owner?.checkModel)
            .then((r) => (typeof r === 'string' ? refuse(r) : done(undefined, r.id)))
            .finally(() => {
              if (computerId) holds.delete(computerId);
            });
          break;
        }
        const projects: Floor[] = [];
        for (const id of Array.isArray(msg.repos) ? [...new Set(msg.repos.slice(0, MAX_REPOS + 1).map((x) => str(x, 64)))] : []) {
          const other = floors.get(id);
          if (!other || other === floor) return floor.workers.unstage(images), refuse(other ? "The worker's own floor's project is already in its workspace" : 'That project is no longer in the building');
          if (other.plain) return floor.workers.unstage(images), refuse(`${other.def.name} is a plain folder, not a git checkout, so a worker can't have a worktree of it`);
          projects.push(other);
        }
        const repos: RepoSource[] = projects.map((other) => ({ floor: other.id, name: other.def.name, repo: other.def.repo, dir: other.dir }));
        const checkHire = () => {
          if (c.floor !== floor.id || floors.get(floor.id) !== floor || c.ws.readyState !== WebSocket.OPEN) return 'The active floor changed before hiring. No worker was hired.';
          if (projects.some((other) => floors.get(other.id) !== other)) return 'A workspace project changed before hiring. No worker was hired.';
          if (msg.setupRevision !== undefined && msg.setupRevision !== floor.worktreeSetup.read().revision) {
            floor.refreshSetup();
            return 'The setup changed. Reopen worktree setup to review the current plan.';
          }
          if (resumeSessionId && allWorkers().some((w) => w.sessionId === resumeSessionId)) return 'A worker in this office already uses that session';
          return c.owner?.checkModel?.();
        };
        const hire = () => {
          const why = checkHire();
          if (why) return rejectHire(why);
          if (resumeSessionId && resuming.has(resumeSessionId)) return rejectHire('A worker in this office already uses that session');
          const wanted = str(msg.deskId, 32);
          const deskId = wanted === AUTO_DESK ? floor.workers.pickSeat(nextFreeSeat)?.id : wanted;
          if (!deskId) return floor.workers.unstage(images), refuse('Every desk and bean bag on this floor is taken');
          const prompt = str(msg.prompt, 20000) || undefined;
          if (msg.worktree === true) {
            const releases = projects.map((other) => other.workers.holdWorkspaceBranch());
            const release = () => releases.forEach((unlock) => unlock?.());
            if (releases.includes(undefined)) return release(), rejectHire('Wait for the floor branch switch to finish before hiring');
            if (resumeSessionId) resuming.add(resumeSessionId);
            const pending = floor.workers
              .spawnIsolated(deskId, who, prompt, kind, model, effort, images, checkHire, resumeSessionId, forkSessionId, repos)
              .then(finishHire)
              .catch(abortHire)
              .finally(() => {
                release();
                pendingHires.delete(pending);
                if (resumeSessionId) resuming.delete(resumeSessionId);
              });
            pendingHires.add(pending);
          } else finishHire(floor.workers.spawn(deskId, who, prompt, false, kind, model, effort, repos, undefined, images, undefined, undefined, undefined, resumeSessionId, forkSessionId));
        };
        const finishHire = (r: WorkerInfo | string) => {
          floor.workers.unstage(images);
          if (typeof r === 'string') return refuse(r);
          const issue = kind === 'agent' ? issueNumber(msg.issue) : undefined;
          const across = repos.length ? ` across ${[floor.def.name, ...repos.map((x) => x.name)].join(' + ')}` : '';
          void (toastFloor(floor, kind === 'shell' ? `${who} opened a shell at a desk` : `${who} hired ${r.name}${issue ? ` for issue #${issue}` : r.prompt ? ' with a task' : ''}${across}`, 'info', r.id), done(undefined, r.id));
          if (issue) takeIssue(c, floor, issue);
        };
        const abortHire = () => void (floor.workers.unstage(images), done('The office could not confirm the hire. Check the floor before trying again; it was not replayed.'));
        const prepare = () => {
          if (msg.worktree === true) void (defer(), withFreshBase(c, [floor, ...projects], hire, false, abortHire));
          else if (kind === 'agent') void (defer(), withFreshBase(c, floor, hire, true, abortHire));
          else hire();
        };
        if (savedSessionId) {
          defer();
          void resolveHireSession(savedSessionId).then(
            (session) => {
              if (session?.id !== savedSessionId) return rejectHire('That Droid session is no longer available');
              // Validate the saved choice rather than a model supplied by the client.
              model = session.model;
              effort = session.effort;
              const why = checkHire();
              if (why) return rejectHire(why);
              prepare();
            },
            () => rejectHire('Could not read that Droid session'),
          );
        } else prepare();
        break;
      }
      case 'worker.fork': {
        const w = worker(msg.workerId);
        if (!w) return done('No such worker');
        if ((msg.requestFloor ?? c.floor) !== w.floor.id) return refuse('Take the elevator to that worker’s floor before forking');
        const projects = (w.info.repos ?? []).map((r) => floors.get(r.floor));
        const releases = projects.map((p) => p?.workers.holdWorkspaceBranch());
        const release = () => releases.forEach((unlock) => unlock?.());
        if (releases.includes(undefined)) return release(), refuse('A workspace floor is missing or switching branches');
        const check = () => {
          if (c.ws.readyState !== WebSocket.OPEN || (msg.requestFloor ?? c.floor) !== w.floor.id || floors.get(w.floor.id) !== w.floor || projects.some((p) => p && floors.get(p.id) !== p))
            return 'The office connection or workspace changed during the fork';
        };
        defer();
        const pending = w.floor.workers
          .fork(w.wid, who, str(msg.prompt, 20000) || undefined, check)
          .then(
            (r) => {
              if (typeof r === 'string') return refuse(r);
              void (toastFloor(w.floor, `${who} forked ${w.info.name} into ${r.name}`, 'info', r.id, [w.info]), done(undefined, r.id));
            },
            (e: unknown) => refuse(e instanceof Error ? e.message : 'The office could not confirm the fork. Check the floor before trying again.'),
          )
          .finally(() => {
            release();
            pendingHires.delete(pending);
          });
        pendingHires.add(pending);
        break;
      }
      case 'worker.resume': {
        const w = worker(msg.workerId);
        const error = w ? w.floor.workers.resume(w.wid) : 'No such worker';
        void (warn(c, error), done(error, w?.wid));
        break;
      }
      case 'worker.shoot': {
        const w = worker(msg.workerId);
        if (!w) break;
        const shot = w.floor.team.sendingHome(w.wid, 'owner', () => w.floor.workers.shoot(w.wid, msg.superShot === true));
        warn(c, shot);
        if (w.info.ssh && msg.superShot === true && !shot)
          void cloud.releaseSsh(w.info.ssh).then(
            (e) => e && toastFloor(w.floor, e, 'warn', undefined, [w.info]),
            (e: unknown) => toastFloor(w.floor, e instanceof Error ? e.message : String(e), 'warn', undefined, [w.info]),
          );
        break;
      }
      case 'worker.kill': {
        const w = worker(msg.workerId);
        if (!w) return done('No such worker');
        if ((msg.requestFloor ?? c.floor) !== w.floor.id) return refuse('Take the elevator to that worker’s floor before sending it home');
        const { floor, info } = w;
        const cleanup = floor.team.sendingHome(info.id, 'owner', () => floor.workers.kill(info.id, CLEANUPS.has(String(msg.cleanup)) ? msg.cleanup : undefined));
        void (toastFloor(floor, `${who} sent ${info.name} home`, 'info', undefined, [info]), defer());
        const releaseSsh = async () => {
          const e = info.ssh ? await cloud.releaseSsh(info.ssh).catch((err: unknown) => (err instanceof Error ? err.message : String(err))) : undefined;
          if (e) toastFloor(floor, e, 'warn', undefined, [info]);
          return e;
        };
        void cleanup.then(
          async ({ note, error }) => {
            if (note) toastFloor(floor, note, 'info', undefined, [info]);
            if (error) toastFloor(floor, error, 'warn', undefined, [info]);
            done(error ?? (await releaseSsh()), info.id);
          },
          async (err: unknown) => {
            const remoteError = await releaseSsh();
            refuse(err instanceof Error ? err.message : (remoteError ?? 'The office could not confirm sending the worker home.'));
          },
        );
        break;
      }
      case 'worker.worktree': {
        const w = worker(msg.workerId);
        if (w) void w.floor.workers.inspectWorktree(w.wid).then((state) => state && sendTo(c, { t: 'worker.worktree', workerId: w.wid, inspectionId: msg.inspectionId, state }));
        break;
      }
      case 'worker.rebuild': {
        const w = worker(msg.workerId);
        if (!w) break;
        const { floor } = w;
        const ids = [
          w.wid,
          ...(msg.all === true
            ? floor.workers
                .list()
                .filter((x) => x.lost && x.id !== w.wid && guestGate.sees(c, x.id))
                .map((x) => x.id)
            : []),
        ];
        const settle = auditOutcome();
        void (async () => {
          const [names, rebuilt, notes]: [string[], GuestNamed[], string[]] = [[], [], []];
          for (const id of ids) {
            const info = floor.workers.get(id);
            if (!info || (id !== w.wid && !info.lost)) continue;
            const r = await floor.workers.rebuild(id);
            if (r.error) warn(c, r.error);
            else if (!r.rebuilt) sendTo(c, { t: 'toast', text: r.note ?? `${info.name}'s worktree is already there`, level: 'info' });
            else {
              void (names.push(info.name), rebuilt.push(info));
              if (r.note) notes.push(r.note);
            }
          }
          settle(names.length ? undefined : 'Nothing was rebuilt');
          if (!names.length) return;
          const whose = names.length === 1 ? `${names[0]}'s worktree` : `the worktrees of ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
          toastFloor(floor, `🌿 ${who} rebuilt ${whose}${notes.length ? ` — ${notes.join('; ')}` : ''}`, 'info', undefined, rebuilt);
        })();
        break;
      }
      case 'worker.attach': {
        const wid = str(msg.workerId, 32);
        if (msg.stream === false || c.guest) {
          if (workersOf(wid)?.open(wid, c.id, !c.guest)) void (c.attached.add(wid), c.stale.delete(wid));
          break;
        }
        sendCheckpoint(wid, c, msg.additional);
        break;
      }
      case 'worker.detach': {
        const wid = str(msg.workerId, 32);
        void (c.attached.delete(wid), workerFloor(wid)?.workers.detach(wid, c.id));
        break;
      }
      case 'shell.attach': {
        const snap = here()?.shell.attach(c.id);
        if (snap) void (c.attached.add(OFFICE_SHELL_ID), c.stale.delete(OFFICE_SHELL_ID), sendTo(c, { t: 'term.snapshot', workerId: OFFICE_SHELL_ID, ...snap }));
        break;
      }
      case 'shell.detach':
        c.attached.delete(OFFICE_SHELL_ID);
        floorOf(c)?.shell.detach(c.id);
        break;
      case 'shell.input':
        if (c.attached.has(OFFICE_SHELL_ID)) floorOf(c)?.shell.write(str(msg.data, 64 * 1024));
        break;
      case 'shell.resize':
        if (c.attached.has(OFFICE_SHELL_ID)) floorOf(c)?.shell.resize(num(msg.cols), num(msg.rows));
        break;
      case 'worker.prompt': {
        const w = worker(msg.workerId);
        const images = imageIds(msg.images);
        if (msg.queue === true && msg.urgent === true) {
          w?.floor.workers.unstage(images);
          const err = 'Choose either queue: true (after turn) or urgent: true (interrupt and steer now), not both.';
          return warn(c, err), done(err, w?.wid);
        }
        const finishPrompt = (target: typeof w, err: string | undefined, infoText?: string, fallbackFloor = w?.floor) => {
          void ((target?.floor ?? fallbackFloor)?.workers.unstage(images), warn(c, err));
          if (!err && infoText) sendTo(c, { t: 'toast', text: infoText, level: 'info' });
          done(err, target?.wid ?? w?.wid);
          const issue = target?.info.kind === 'agent' ? issueNumber(msg.issue) : undefined;
          if (target && !err && issue) void (toastFloor(target.floor, `${who} handed issue #${issue} to ${target.info.name}`, 'info', target.info.id), takeIssue(c, target.floor, issue));
        };
        if (msg.urgent === true) {
          if (!w) {
            finishPrompt(undefined, 'No such worker');
            break;
          }
          const { wid, floor: origFloor } = w;
          defer();
          void origFloor.workers.urgentPrompt(wid, str(msg.prompt, 20000), images).then(
            (res) => {
              const fresh = worker(wid);
              if (!fresh) return finishPrompt(undefined, res.error ?? 'That worker is no longer on this floor', undefined, origFloor);
              finishPrompt(fresh, res.error, res.interrupted ? `Interrupted ${fresh.info.name}'s running turn and delivered the urgent prompt` : undefined, origFloor);
            },
            () => finishPrompt(worker(wid), 'The urgent prompt could not be delivered.', undefined, origFloor),
          );
          break;
        }
        const blocking = w && msg.queue !== true && w.info.status === 'working' ? w.floor.workers.blockingTool(w.wid) : undefined;
        finishPrompt(w, w ? w.floor.workers.prompt(w.wid, str(msg.prompt, 20000), images, msg.queue === true) : 'No such worker', blocking && w ? formatBlockingSteerWarning(w.info.name, blocking) : undefined);
        break;
      }
      case 'worker.answer': {
        const w = worker(msg.workerId);
        if (!w || (msg.requestFloor ?? c.floor) !== w.floor.id) return done('That worker is no longer on this floor.');
        return doAnswer(w.wid, w.floor.workers, msg, () => c.ws.readyState === WebSocket.OPEN && floors.get(w.floor.id) === w.floor && (msg.requestFloor ? msg.requestFloor === w.floor.id : c.floor === w.floor.id));
      }
      case 'worker.pr': {
        const w = worker(msg.workerId);
        if (!w) return done('No such worker');
        const { floor, wid } = w;
        defer();
        void floor.workers.openPr(wid, who).then(
          (r) => {
            if (typeof r === 'string') return refuse(r);
            done(r.failed.length ? r.failed.join('; ') : undefined, wid);
            const info = floor.workers.get(wid);
            const name = info?.name ?? 'the worker';
            const words = forgeWords(floor.board.forge);
            const [one] = r.prs;
            if (r.prs.length === 1 && one && !one.repo) toastFloor(floor, one.existed ? `${name}'s branch already has ${words.pr} ${words.ref(one.number)}` : `${who} opened ${words.pr} ${words.ref(one.number)} for ${name}`, 'info', wid);
            else {
              const list = r.prs.map((p) => `${p.repo} ${words.ref(p.number)}`).join(', ');
              toastFloor(floor, r.prs.every((p) => p.existed) ? `${name}'s ${words.pull}s are already open: ${list}` : `${who} opened ${name}'s ${words.pull}s: ${list}`, 'info', wid);
            }
            const dirty = r.prs.filter((p) => p.dirty);
            if (dirty.length)
              warn(c, `${name} still has uncommitted changes in ${dirty.some((p) => p.repo) ? `its worktree${dirty.length > 1 ? 's' : ''} of ${dirty.map((p) => p.repo).join(', ')}` : 'its worktree'} — they are not in the ${words.pr}`);
            for (const line of r.failed) warn(c, line);
            const own = r.prs.find((p) => !p.repo || p.repo === info?.worktree?.path.split(/[\\/]/).pop());
            void floor.board.refresh().then(() => own && !floor.board.pulls.items.some((p) => p.number === own.number) && setTimeout(() => void floor.board.refresh(), 3000));
            for (const x of info?.repos ?? []) void floors.get(x.floor)?.board.refresh();
          },
          (e: unknown) => refuse(e instanceof Error ? e.message : 'The office could not confirm the pull request.'),
        );
        break;
      }
      case 'thread.read': {
        const [workerId, request, before, child, have] = [str(msg.workerId, 32), str(msg.request, 128), typeof msg.before === 'number' ? msg.before : undefined, str(msg.child, 160) || undefined, str(msg.have, 64) || undefined];
        const cloudOwner = cloud.find(workerId);
        const floor = workerFloor(workerId) ?? (cloudOwner ? floors.get(cloudOwner.floor.id) : undefined) ?? floorOf(c);
        const source = floor?.workers.threadSession(workerId);
        const reply = { t: 'thread.snapshot' as const, workerId, request, ...(before !== undefined ? { before } : {}), ...(child ? { child } : {}) };
        const none = (error: string) => sendTo(c, { ...reply, entries: [], hasMore: false, error });
        if (msg.before !== undefined && (before === undefined || !Number.isSafeInteger(before) || before < 0)) {
          none('Invalid conversation page.');
          break;
        }
        const remote = !child && floor && cloudOwner?.floor.id === floor.id ? cloud.thread(workerId, before) : undefined;
        if (remote && floor) {
          const sessionId = cloudOwner?.info.sessionId;
          void remote.then((page) => {
            if (!c.owner && clients.get(c.id) !== c) return;
            const still = cloud.find(workerId);
            if (floors.get(floor.id) !== floor || still?.info.sessionId !== sessionId) return none('The active floor or worker session changed. Read the thread again.');
            sendTo(c, c.owner ? { ...reply, ...page } : threadWatches.prepareReadReply(c.id, workerId, request, page, { before, child, have }));
          });
          break;
        }
        if (!source || !floor) {
          none('Thread is available only for office-owned Droid workers with a session on this floor. Shells have no thread.');
          break;
        }
        const busy = floor.workers.threadBusy(workerId);
        void (async () => {
          const selected = child ? await workerThreads.childSession(source, child) : source;
          if (!selected) return none('That subagent conversation does not belong to this worker.');
          const page = await workerThreads.read(selected, before, busy);
          if (!c.owner && clients.get(c.id) !== c) return;
          const current = floor.workers.threadSession(workerId);
          if (floors.get(floor.id) !== floor || current?.sessionId !== source.sessionId || current.cwd !== source.cwd) return none('The active floor or worker session changed. Read the thread again.');
          sendTo(c, c.owner ? { ...reply, ...page } : threadWatches.prepareReadReply(c.id, workerId, request, page, { before, child, have }));
        })();
        break;
      }
      case 'thread.watch': {
        if (typeof msg.on !== 'boolean') return stop('Send {"on": true} or {"on": false}.');
        const workerId = str(msg.workerId, 32);
        if (workerId) threadWatches.watch(c.id, workerId, msg.on, str(msg.child, 160) || undefined, { have: str(msg.have, 64) || undefined });
        done(undefined, workerId || undefined);
        break;
      }
      case 'worker.queue': {
        const w = worker(msg.workerId);
        doQueue(w && { wid: w.wid, workers: w.floor.workers }, msg);
        break;
      }
      case 'worker.rewind': {
        const w = worker(msg.workerId);
        doRewind(w && { wid: w.wid, name: w.info.name, workers: w.floor.workers }, msg);
        break;
      }
      case 'worker.setting': {
        const w = worker(msg.workerId);
        doSetting(w && { wid: w.wid, workers: w.floor.workers }, msg);
        break;
      }
      case 'worker.side': {
        const w = worker(msg.workerId);
        doSide(w && { wid: w.wid, workers: w.floor.workers });
        break;
      }
      case 'worker.interrupt': {
        const w = worker(msg.workerId);
        if (!w) return done('No such worker');
        return w.info.kind !== 'agent' ? done(`${w.info.name} is a shell: there is no turn to stop`) : done(w.floor.workers.write(w.wid, '\u001b') ? undefined : `${w.info.name} is not running. Nothing was stopped.`);
      }
      case 'term.input': {
        const f = c.attached.has(msg.workerId) ? workerFloor(msg.workerId) : undefined;
        done(!f ? 'Open this worker first. Nothing was typed.' : f.workers.write(msg.workerId, str(msg.data, 64 * 1024)) ? undefined : 'This worker is not running. Nothing was typed.');
        break;
      }
      case 'term.resize': {
        const w = c.attached.has(msg.workerId) ? worker(msg.workerId) : undefined;
        if (!w) break;
        const before = w.floor.workers.targetSize(w.wid) ?? { cols: w.info.cols, rows: w.info.rows };
        w.floor.workers.resize(w.wid, num(msg.cols), num(msg.rows));
        const after = w.floor.workers.targetSize(w.wid);
        if (after) c.phoneSizes?.resized(w.wid, before, after);
        break;
      }
      case 'floor.go': {
        if (msg.floor === ROOF) {
          if (floors.size) goToRoof(c);
          else warn(c, 'There is no building to go up on yet');
          break;
        }
        const floor = floors.get(str(msg.floor, 64));
        if (!floor) warn(c, 'No such floor');
        else {
          if (!c.guest) floorActivity.visited(floor.id);
          void (goToFloor(c, floor, arrivalSpot(msg.at)), floorsChanged());
        }
        break;
      }
      case 'floor.reorder': {
        if (typeof msg.floor !== 'string' || msg.floor.length > 64 || (msg.before !== null && (typeof msg.before !== 'string' || msg.before.length > 64))) return stop('Invalid floor order');
        const error = building.reorder(msg.floor, msg.before);
        if (error) return stop(error);
        for (const def of building.list()) {
          const f = floors.get(def.id);
          if (f) void (floors.delete(def.id), floors.set(def.id, f));
        }
        void (floorsChanged(), done());
        break;
      }
      case 'floor.repos':
        void building.repos(msg.refresh === true).then(
          (repos) => sendTo(c, { t: 'floor.repos', repos }),
          (e: Error) => sendTo(c, { t: 'floor.repos', repos: [], error: `Couldn't look for checkouts: ${e.message}` }),
        );
        break;
      case 'floor.folders': {
        const [request, dir] = [str(msg.request, 80), msg.dir === undefined ? undefined : str(msg.dir, 1024)];
        void building.folders(dir).then(
          (l) => sendTo(c, { t: 'floor.folders', request, ...l }),
          (e: Error) => sendTo(c, { t: 'floor.folders', request, dir: dir ?? '', shown: dir ?? '', git: false, folders: [], error: `Couldn't list folders: ${e.message}` }),
        );
        break;
      }
      case 'floor.branches':
      case 'floor.branch': {
        const floor = floorOf(c);
        if (!floor || floor.id !== msg.floor) return stop('Choose a branch on the floor you are on');
        const reply = (error?: string) => sendTo(c, { t: 'floor.branches', floor: floor.id, request: str(msg.request, 80), ...floor.workers.branchState(), ...(error ? { error } : {}) });
        if (msg.t === 'floor.branches') reply();
        else if (msg.branch !== null && (typeof msg.branch !== 'string' || msg.branch.length > 1024)) reply('Invalid branch name');
        else
          void floor.workers.selectBranch(msg.branch).then((error) => {
            if (!error) floorsChanged();
            reply(error);
          });
        break;
      }
      case 'floor.add': {
        const dir = str(msg.dir, 1024);
        const finishAdd = (r: FloorDef | string, cloned: boolean) => {
          if (isClosed()) return;
          if (typeof r === 'string') return sendTo(c, { t: 'floor.added', dir, error: r }), done(r);
          const floor = openFloor(r);
          if (!floor) {
            const error = `Added ${r.name}, but couldn't open its floor — see the office's log`;
            return floorsChanged(), sendTo(c, { t: 'floor.added', dir, error }), done(error);
          }
          void (publishFloors(), console.log(`  ${who} ${cloned ? 'cloned and added' : 'added'} a floor for ${r.repo ?? r.name} (${r.dir})`), toastAll(`🛗 New floor: ${r.name}, added by ${who}`));
          void (sendTo(c, { t: 'floor.added', dir, floor: floor.id }), done());
        };
        const clone = building.isCloneUrl(dir);
        void (defer(),
        void (clone ? building.cloneAndAdd(dir, who) : building.addFolder(dir, who)).then(
          (r) => finishAdd(r, clone),
          (e: Error) => finishAdd(e.message || "Couldn't add the floor", clone),
        ));
        break;
      }
      case 'floor.remove': {
        const id = str(msg.floor, 64);
        const floor = floors.get(id);
        if (!floor || msg.addedAt !== floor.def.addedAt) return stop('That floor has changed. Reopen the floor list and try again.');
        if (floor.cloud.hiring) return stop('Wait for the cloud worker hire to finish before removing this floor.');
        const removed = building.remove(id, who, () => closeFloor(floor, who), floor.openedIdentity);
        if (typeof removed === 'string') return stop(removed);
        void (console.log(`  ${who} took the ${removed.name} floor off the building (${removed.dir} stays where it is)`), done());
        break;
      }
      case 'floor.projectsDir': {
        const err = building.setProjectsDir(str(msg.dir, 1024), who);
        if (err) return stop(err);
        const state = building.projectsDirState();
        void (broadcast({ t: 'projectsDir', state }), toastAll(state.custom ? `📁 ${who} moved the workspace folder to ${state.dir}` : `📁 ${who} put the workspace folder back to ${state.dir}`), done());
        break;
      }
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
        handleBoardCommand(c, msg, here, auditOutcome(), finish);
        break;
      case 'jira.connect':
        void jira.connect(str(msg.site, 300), str(msg.email, 254), str(msg.token, 2000), who).then((error) => {
          sendTo(c, { t: 'jira.setup', step: 'connect', ok: !error, error });
          if (!error) void (console.log(`  ${who} connected the office to Jira at ${jira.connection()?.site}`), toastAll(`🎫 ${who} connected the office to Jira`), jiraChanged());
        });
        break;
      case 'jira.disconnect':
        if (jira.connection()) void (jira.disconnect(), console.log(`  ${who} disconnected the office from Jira`), toastAll(`${who} disconnected the office from Jira`), jiraChanged());
        break;
      case 'jira.epic': {
        const floor = here();
        if (!floor) break;
        if (!str(msg.key, 40).trim()) {
          void (floor.jira.clearEpic(), toastFloor(floor, `${who} took the Jira epic off this floor`), sendTo(c, { t: 'jira.setup', step: 'epic', ok: true }));
          break;
        }
        void floor.jira.setEpic(str(msg.key, 40), who).then((r) => {
          if ('error' in r) return sendTo(c, { t: 'jira.setup', step: 'epic', error: r.error });
          void (sendTo(c, { t: 'jira.setup', step: 'epic', ok: true }), toastFloor(floor, `🎫 ${who} put Jira epic ${r.epic.key} on this floor's issue board`));
        });
        break;
      }
      case 'jira.refresh':
        void floorOf(c)?.jira.refresh(true);
        break;
      case 'changes.watch': {
        const w = worker(msg.workerId);
        if (w) w.floor.changes.watch(w.wid, c.id, repoOf(msg.repo));
        break;
      }
      case 'changes.unwatch': {
        const wid = str(msg.workerId, 32);
        for (const f of floors.values()) f.changes.unwatch(wid, c.id, repoOf(msg.repo));
        break;
      }
      case 'changes.diff': {
        const [workerId, file, repo] = [str(msg.workerId, 32), str(msg.path, 4096), repoOf(msg.repo)];
        const reply = { t: 'changes.diff', workerId, repo, path: file, request: str(msg.request, 64) } as const;
        const floor = workerFloor(workerId);
        if (!floor) {
          sendTo(c, { ...reply, diff: '', truncated: false, error: 'No such worker' });
          break;
        }
        void floor.changes.diff(workerId, file, repo).then((r) => sendTo(c, typeof r === 'string' ? { ...reply, diff: '', truncated: false, error: r } : { ...reply, ...r }));
        break;
      }
      case 'changes.commit':
      case 'changes.discard':
      case 'changes.pr': {
        const w = worker(msg.workerId);
        if (!w) return done('No such worker');
        const repo = repoOf(msg.repo);
        defer();
        const change =
          msg.t === 'changes.commit'
            ? w.floor.changes.commit(w.wid, str(msg.message, 5000), who, repo)
            : msg.t === 'changes.discard'
              ? w.floor.changes.discard(w.wid, typeof msg.path === 'string' ? str(msg.path, 4096) : undefined, who, repo)
              : w.floor.changes.pullRequest(w.wid, str(msg.title, 300), str(msg.body, 20000), who, repo);
        void change.then(
          (err) => (err ? refuse(err) : done(undefined, w.wid)),
          (e: unknown) => refuse(e instanceof Error ? e.message : 'The office could not confirm the change.'),
        );
        break;
      }
      case 'leaveOnMerge.set': {
        const on = msg.on === true;
        if (on === leaveOnMerge.on) return done();
        void (leaveOnMerge.set(on, who), toastAll(on ? `🏠 ${who} set workers to go home by themselves once their pull request merges` : `🪑 ${who} set workers whose pull request merged to stay until they're sent home`));
        if (on) for (const f of floors.values()) f.sendLandedHome();
        done();
        break;
      }
      case 'freshMain.set': {
        const on = msg.on === true;
        if (on === freshMain.on) return done();
        void (freshMain.set(on, who), toastAll(on ? `🌿 ${who} set fresh workers to start from the latest main` : `🌿 ${who} set fresh workers to start from the branch the checkout is on`));
        for (const f of floors.values()) f.refreshSetup();
        done();
        break;
      }
      case 'limitAutoContinue.set': {
        const next = normalizeLimitAutoContinueSettings(msg.settings);
        if (!next) return stop('Invalid usage limit auto-continue settings.');
        const prev = limitAutoContinuePrefs.settings;
        if (next.on === prev.on && next.droidCoreFallback === prev.droidCoreFallback && next.resumeOn === prev.resumeOn) return done();
        limitAutoContinuePrefs.set(next, who);
        limitAutoContinue?.onSettingsChanged();
        if (next.on !== prev.on) toastAll(next.on ? `⏳ ${who} enabled auto-continue when Factory usage limits restore` : `⏸️ ${who} turned off auto-continue on usage limits`);
        else if (next.droidCoreFallback !== prev.droidCoreFallback) toastAll(next.droidCoreFallback === 'block' ? `🛡️ ${who} blocked mid-run Droid Core fallback` : `🔄 ${who} allowed mid-run Droid Core fallback`);
        done();
        break;
      }
      case 'telemetry.batch':
        telemetry.batch(c, msg.events);
        break;
      case 'telemetry.set':
      case 'telemetry.open':
      case 'telemetry.delete':
        if (!c.localOwner) return stop('Manage local telemetry on the computer running the office.');
        defer();
        void telemetry.control(msg, who).then(
          () => done(),
          (err: Error) => done(err.message),
        );
        break;
      case 'shellIntegration.set':
        if (typeof msg.on !== 'boolean') return stop('Shell prompt integration must be on or off.');
        if (msg.on !== shellIntegration.on) shellIntegration.set(msg.on, who);
        done();
        break;
      case 'bundledSkills.set': {
        const wasOn = bundledSkills.on;
        const problems = bundledSkills.set(msg, who);
        for (const problem of problems) console.warn(problem);
        if (problems.length) return stop(problems[0]);
        if (typeof msg.on === 'boolean' && msg.on !== wasOn) toastAll(msg.on ? `🧩 ${who} turned bundled skills on` : `🧩 ${who} turned bundled skills off`);
        done();
        break;
      }
      case 'models.enable':
      case 'models.hideNative': {
        const finish = (error?: string) => {
          if (error) return stop(error);
          void (broadcast({ t: 'models.enabled', ids: enabledModels.state(), hideNative: enabledModels.hideNative() }), done());
        };
        if (msg.t === 'models.hideNative') {
          finish(enabledModels.setHideNative(msg.hidden));
          break;
        }
        const { id, on } = msg;
        if (!enabledModels.needsCatalogue(id, on)) {
          finish(enabledModels.set(id, on));
          break;
        }
        defer();
        void droidModels.get().then(
          (cat) => {
            // Ask Droid again on the next try instead of reusing the partial list until it expires.
            if (cat.settingsOnly) droidModels.forget();
            finish(enabledModels.set(id, on, cat.settingsOnly ? undefined : cat.models.map((m) => m.id)));
          },
          () => finish(enabledModels.set(id, on)),
        );
        break;
      }
      case 'workerLabels.set': {
        const resolved = labelPreferences.resolve(msg.settings);
        if ('error' in resolved) return stop(resolved.error);
        const next = resolved.settings;
        const revision = ++labelSettingsRevision;
        const save = () => {
          if (revision !== labelSettingsRevision) return stop('Worker label settings changed while verifying this selection. Try again.');
          const error = labelPreferences.set(msg.settings);
          if (error) return stop(error);
          void (workerLabels.settingsChanged(), done());
        };
        if (!next.on || next.implementation === 'openai') {
          save();
          break;
        }
        defer();
        void droidModels.get().then(
          (cat) => {
            const m = cat.models.find((x) => x.id === next.model);
            const efforts: readonly string[] = m?.labelReasoningEfforts ?? m?.supportedReasoningEfforts ?? [];
            return !m || !efforts.includes(next.effort) ? stop('Choose an available label model and one of its supported reasoning efforts.') : save();
          },
          () => stop('Could not verify the selected label model. Settings are unchanged.'),
        );
        break;
      }
      case 'workerLabels.test': {
        const resolved = labelPreferences.resolve(msg.settings);
        if ('error' in resolved) return stop(resolved.error);
        if (resolved.settings.implementation !== 'openai') return stop('Choose OpenAI-compatible endpoint to test an endpoint.');
        const keyToSend = msg.settings?.apiKey !== undefined ? resolved.apiKey : sameEndpointOrigin(labelPreferences.get().baseUrl, resolved.settings.baseUrl) ? labelPreferences.apiKey() : undefined;
        defer();
        const startedAt = Date.now();
        void openAiLabel(
          { text: 'user: Fix the expired-session redirect loop on /dashboard\n\nassistant: Tracing the auth middleware check that sends expired cookies back to /dashboard instead of /login' },
          resolved.settings,
          keyToSend,
          officePrompt(prompts, 'office.namer'),
          AbortSignal.timeout(15_000),
          15_000,
        ).then(
          (task) => done(undefined, undefined, `Connected (${Date.now() - startedAt} ms) · sample label: “${task.name}” — ${task.summary}`),
          (err) => stop(err instanceof LabelModelError ? err.message : 'Endpoint test failed.'),
        );
        break;
      }
      case 'subagents.set': {
        const before = subagents.settings;
        const err = subagents.set(msg.settings, who);
        if (err) return stop(err);
        if (before.memoryChecks !== subagents.settings.memoryChecks) {
          toastAll(`${who} changed memory reminders`);
          return done();
        }
        toastAll(before.on !== subagents.settings.on ? (subagents.settings.on ? `🧭 ${who} let workers hire subagents` : `🧭 ${who} turned subagents off: nobody hires new ones`) : `🧭 ${who} changed the Subagents settings`);
        done();
        break;
      }
      case 'prompts.set': {
        if (!isPromptId(msg.id) || (msg.text !== null && typeof msg.text !== 'string')) return finish?.('Invalid prompt');
        const was = !!prompts.state().custom[msg.id];
        const err = prompts.setPrompt(msg.id, msg.text === null ? null : str(msg.text, PROMPT_MAX + 1), who);
        if (err) return stop(err);
        if (msg.id === 'office.namer') workerLabels.settingsChanged();
        const { label } = PROMPTS[msg.id];
        if (prompts.state().custom[msg.id]) toastAll(`📝 ${who} rewrote the “${label}” prompt`);
        else if (was) toastAll(`📝 ${who} put the default “${label}” prompt back`);
        break;
      }
      case 'prompts.agent': {
        const ch = msg.choice;
        if (ch !== null && (!ch || typeof ch !== 'object')) return finish?.('Invalid agent choice');
        const choice = ch && { model: ch.model === undefined || ch.model === '' ? undefined : str(ch.model, DROID_MODEL_MAX + 1), effort: ch.effort === undefined ? undefined : ch.effort };
        const err = prompts.setAgent(choice, who);
        if (err) return stop(err);
        toastAll(choice ? `🤖 ${who} set the office’s default worker` : `🤖 ${who} put the office’s default worker back to Droid’s own default`);
        done();
        break;
      }
      case 'worktreeSetup.get': {
        const floor = here();
        if (floor) void (sendTo(c, { t: 'worktreeSetup', state: floor.worktreeSetup.read(true) }), done());
        break;
      }
      case 'worktreeSetup.set': {
        const floor = here();
        if (!floor) break;
        if (!floor.project.branch) return stop("This floor's project isn't a git checkout, so its workers have no worktrees to set up");
        try {
          toFloor(floor, { t: 'worktreeSetup', state: floor.worktreeSetup.save(msg.setup, who, msg.revision) });
        } catch (err) {
          sendTo(c, { t: 'worktreeSetup', state: floor.worktreeSetup.read() });
          return stop(`Could not save the worktree setup: ${(err as Error).message}`);
        }
        toastFloor(floor, msg.setup ? `Worktree setup saved for ${floor.def.name}.` : `Worktree setup reset for ${floor.def.name}.`);
        done();
        break;
      }
      case 'machine.limit': {
        const limit = msg.limit === null ? undefined : parseWorkerLimit(msg.limit);
        if (msg.limit !== null && limit === undefined) return stop(`The worker limit is a whole number from 1 to ${MAX_WORKER_LIMIT}`);
        const err = machine.setLimit(limit, who);
        if (err) return stop(err);
        const now = machine.limit;
        toastAll(limit !== undefined ? `⚙️ ${who} set the worker limit to ${now}` : now === undefined ? `⚙️ ${who} took the worker limit off` : `⚙️ ${who} put the worker limit back to ${now} (--max-workers)`);
        done();
        break;
      }
      case 'factory.connect':
      case 'factory.disconnect':
      case 'factory.refresh':
      case 'factory.watch':
        factory.message(c.id, who, msg, (reply) => sendTo(c, reply));
        break;
      case 'gemini.connect':
        void gemini.connect(str(msg.key, 512), who, (reply) => sendTo(c, reply)).catch(() => sendTo(c, { t: 'gemini.setup', ok: false, error: 'Gemini connection check failed.' }));
        break;
      case 'gemini.disconnect': {
        const err = gemini.disconnect();
        if (err) return stop(err);
        void (flushWakeHolds(), toastAll(`${who} disconnected Gemini Decisions`), done());
        break;
      }
      case 'gemini.check':
        void gemini.check((reply) => sendTo(c, reply)).catch(() => sendTo(c, { t: 'gemini.setup', ok: false, error: 'Gemini connection check failed.' }));
        break;
      case 'gemini.wakeFilter': {
        if (typeof msg.on !== 'boolean') return stop('Send {"on": true} or {"on": false}.');
        const err = gemini.setWakeFilterOn(msg.on);
        if (err) return stop(err);
        if (!msg.on) flushWakeHolds();
        done();
        break;
      }
      case 'benchmarks.connect':
      case 'benchmarks.refresh': {
        const isConnect = msg.t === 'benchmarks.connect';
        void (isConnect ? benchmarks.connect(str(msg.key, 512), who) : benchmarks.refresh())
          .then((error) => {
            sendTo(c, { t: 'benchmarks.setup', ok: !error, ...(error ? { error } : {}) });
            if (!error && isConnect) toastAll(`${who} connected Artificial Analysis benchmarks`);
          })
          .catch(() => sendTo(c, { t: 'benchmarks.setup', ok: false, error: 'Artificial Analysis check failed.' }));
        break;
      }
      case 'benchmarks.disconnect': {
        const err = benchmarks.disconnect();
        if (err) return stop(err);
        done();
        break;
      }
      case 'setup.check':
        setup.message(who, msg);
        subscriptions.message(who, { t: 'subscriptions.refresh' });
        break;
      case 'setup.droid.install':
      case 'setup.droid.signIn':
      case 'setup.droid.signInCancel':
      case 'setup.onboarded':
        setup.message(who, msg);
        break;
      case 'subscriptions.proxy':
      case 'subscriptions.connect':
      case 'subscriptions.connectCancel':
      case 'subscriptions.disconnect':
      case 'subscriptions.provider':
      case 'subscriptions.models':
      case 'subscriptions.refresh':
        subscriptions.message(who, msg);
        break;
      case 'upgrade.check':
        void upgrader.check();
        break;
      case 'upgrade.start':
        defer();
        void upgrader.start(who).then(
          (err) => {
            if (err) return refuse(err);
            void (toastAll(`${who} is upgrading the office — it restarts when the new version is built`), done());
          },
          (e: unknown) => refuse(e instanceof Error ? e.message : 'The upgrade could not start.'),
        );
        break;
      case 'chat.send':
      case 'chat.typing': {
        const room = floorOf(c)?.chat;
        return !c.dashboard || !room || c.floor !== msg.floor ? done('Join this floor before chatting.') : msg.t === 'chat.send' ? done(room.post(c, msg)) : (room.typing(c, msg.typing === true), done());
      }
      case 'profile': {
        const name = str(msg.name, 24).trim();
        if (name) c.peer.name = name;
        if (COLOR_RE.test(msg.color)) c.peer.color = msg.color;
        break;
      }
      case 'gong': {
        const floor = floorOf(c);
        const now = Date.now();
        if (floor && now - c.lastGongAt >= 500) void ((c.lastGongAt = now), toFloor(floor, { t: 'gong', why: 'hit', by: who }));
        break;
      }
      case 'whiteboard.apply':
        whiteboard.applyBoard(c, str(msg.floor, 64), msg.envelope, auditOutcome());
        break;
      case 'whiteboard.sync': {
        const f = floors.get(str(msg.floor, 64));
        if (f) whiteboard.sendBoard(c, f);
        else warn(c, 'That floor is no longer in the building');
        break;
      }
      case 'whiteboard.ping':
        whiteboard.pingWorker(c, msg, auditOutcome());
        break;
      case 'whiteboard.receipt':
        whiteboardPresent.receive(c, msg);
        break;
      case 'decor.add': {
        const floor = here();
        if (!floor) break;
        const d = floor.decor.add(msg.decor, who);
        if (typeof d === 'string') return stop(d);
        void (decorChanged(floor), toastFloor(floor, `🖼️ ${who} hung ${d.title ? `“${d.title}”` : 'a picture'}`));
        break;
      }
      case 'decor.update': {
        const floor = here();
        if (!floor) break;
        const d = floor.decor.update(str(msg.id, 32), msg.decor);
        if (typeof d === 'string') return stop(d);
        decorChanged(floor);
        break;
      }
      case 'decor.remove': {
        const floor = here();
        const d = floor?.decor.remove(str(msg.id, 32));
        if (floor && d) void (decorChanged(floor), toastFloor(floor, `${who} took down ${d.title ? `“${d.title}”` : 'a picture'}`));
        break;
      }
      case 'jukebox.play': {
        const r = jukebox.play({ track: msg.track, url: msg.url }, who);
        if ('error' in r) return stop(r.error);
        if (!r.changed) break;
        void (jukeboxChanged(), toastAll(jukebox.state().track === STREAM ? `📻 ${who} tuned the jukebox to ${jukebox.title()}` : `🎵 ${who} put on “${jukebox.title()}”`));
        break;
      }
      case 'jukebox.skip':
        jukebox.skip(who);
        jukeboxChanged();
        toastAll(`⏭️ ${who} skipped to “${jukebox.title()}”`);
        break;
      case 'jukebox.stop':
        if (jukebox.stop(who)) void (jukeboxChanged(), toastAll(`🔇 ${who} turned the jukebox off`));
        break;
      case 'automation.result':
        automation.answer(c, msg);
        break;
      case 'orchestrator.prompt':
        promptOrchestrator(msg);
        break;
      case 'orchestrator.interrupt':
        done(orchestrator.interrupt() ? undefined : 'The Orchestrator isn’t in the middle of a turn. Nothing was stopped.');
        break;

      case 'orchestrator.reset':
        threadWatches.unwatchWorker(ORCHESTRATOR_ID);
        toastAll(orchestrator.reset() ? `${who} restarted the Orchestrator in a fresh session` : `${who} restarted the Orchestrator. A fresh session starts on the next prompt`);
        done();
        break;
      case 'orchestrator.set': {
        const s = (msg.settings ?? {}) as Partial<OrchestratorSettings>;
        if (typeof s.on !== 'boolean') return stop('Send the Orchestrator’s settings: {"on": true}');
        const model = typeof s.model === 'string' && s.model.trim() ? str(s.model.trim(), 128) : undefined;
        const effort = isAgentEffort(s.effort) ? s.effort : undefined;
        const err = orchestrator.set({ on: s.on, ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
        if (err) return stop(err);
        done();
        break;
      }
      case 'ping':
        sendTo(c, { t: 'pong', at: num(msg.at), now: Date.now() });
        break;
    }
    unanswered();
  };
  const isClosed = () => closed;
  const httpsGateway = new TailnetHttps({ dataDir: cfg.dataDir, request: handler, upgrade: (req, socket, head) => server.emit('upgrade', req, socket, head) });
  tailnetHttps = httpsGateway;
  const guestFunnel = new GuestFunnel({
    dataDir: cfg.dataDir,
    request: guestHttp.guestRequest,
    upgrade: (req, socket, head) => server.emit('upgrade', req, socket, head),
    onState: () => guestLinksChanged(),
    ...(cfg.guestSharing ? {} : { locked: 'External sharing is disabled by DROID_OFFICE_GUEST_SHARING=off.' }),
  });
  const ownerOffice = createOwnerOffice({
    floors,
    orchestrator,
    missionState,
    workerFloor,
    workersOf,
    cloud,
    factory,
    subscriptions,
    subagents,
    labelPreferences,
    remoteOffice,
    workerThreads,
    acting,
    handleMessage,
    isCustomModel: (id) => Boolean((droidModels.peek() ?? readDroidModels()).models.find((m) => m.id === id)?.custom || readDroidModels().models.find((m) => m.id === id)?.custom),
  });
  const stopClientTimers = transport.startTimers((wid, c) => (wid === OFFICE_SHELL_ID ? floorOf(c)?.shell.attach(c.id) : attachTerminal(wid, c)), devices);
  await new Promise<void>((resolve, reject) => void (server.once('error', reject), server.listen(cfg.port, '127.0.0.1', () => resolve())));
  memoryChecks.setMode(subagents.settings.memoryChecks ?? 'off');
  try {
    process.send?.({ t: 'office.listening', port: (server.address() as AddressInfo | null)?.port ?? cfg.port });
  } catch {}
  void (await hotReload.start(), workerLabels.start(), void localDaemon?.prewarm(building.projectsDir).catch(() => {}));
  const httpsReady = cfg.tailnetHttps ? httpsGateway.start() : Promise.resolve(httpsGateway.state());
  void guestFunnel.start(guestLinks.on);
  const shutdown = (keep = false) => {
    if (pendingHires.size && process.connected) process.send?.({ t: 'office.drainingHires' }, () => {});
    memoryChecks?.setMode('off');
    void ((closed = true), threadWatches.close(), voiceSessions.closeAll('The office is shutting down.'));
    const labelsStopped = workerLabels.stop();
    void (hostUpdates.dispose(), stopClientTimers(), clearTimeout(floorsTimer), transport.clearOffFloorScreens(), upgrader.stop());
    void (void hotReload.stop().catch((err) => console.error('droid-office: source reload cleanup:', err)),
    machine.stop(),
    sky.stop(),
    factory.stop(),
    gemini.stop(),
    setup.stop(),
    subscriptions.stop(),
    benchmarks.stop(),
    limitAutoContinue?.stop());
    for (const f of floors.values()) f.shutdown(keep);
    void (floorActivity.flush(), orchestrator.shutdown(keep));
    if (localDaemon)
      if (keep) localDaemon.disconnect();
      else localDaemon.stop();
    void (clearTimeout(missionTimer), clearTimeout(wakeTelemetryTimer), void renderer?.close());
    for (const c of clients.values()) c.ws.close();
    void (server.close(), hookServer.close(), remoteOffice.stop(), remoteMcp?.stop(), httpsGateway.stop(), clearTimeout(guestLinksTimer), guestLinks.stop(), guestAudit.stop());
    return Promise.all([labelsStopped, guestFunnel.stop(), telemetry.stop(), ...pendingHires]).then(() => undefined);
  };
  return {
    server,
    shutdown,
    lanToken,
    pairing: pairingState,
    httpsReady,
    companion: () => companion.on,
    devices,
    publicDir,
    hookPort,
    floors: () => [...floors.values()],
    owner: ownerOffice,
    projectsDir: () => building.projectsDir,
    resolvedAgent: agentPath,
    guests: { links: guestLinks, audit: guestAudit, request: guestHttp.guestRequest },
  };
}
