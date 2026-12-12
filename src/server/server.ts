import http from 'node:http';
import https from 'node:https';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';
import type { AddressInfo } from 'node:net';
import { lanIPv4s, mintLanToken, tailscaleIPv4s } from './lan.js';
import { DevicesStore } from './devices.js';
import { TailscaleWatch, useTailscaleBinary } from './tailscale.js';
import { WebCompanion } from './web-companion.js';
import { TailnetHttps } from './tailnet-https.js';
import { GuestLinks } from './guest-links.js';
import { GuestAudit } from './guest-audit.js';
import { GuestFunnel } from './guest-funnel.js';
import { resolveAgent } from './workers.js';
import { createDroidCommandCatalogue } from './droid-commands.js';
import { createDroidModelCatalogue, readDroidModels } from './droid-models.js';
import { HiddenModels } from './hidden-models.js';
import { Upgrader } from './upgrade.js';
import { HostUpdates } from './host-updates.js';
import { ANDROID_RELEASE_REPO, cachedLatestRelease } from './github-releases.js';
import { ImageProxy } from './decor.js';
import { JiraOffice } from './jira.js';
import type { Floor } from './floor.js';
import { HotReload, sourceAppDir } from './hot-reload.js';
import { TrackpadHaptics } from './haptics.js';
import { OFFICE_SHELL_ID } from '../shared/office-shell.js';
import { droidReady } from '../shared/setup.js';
import { factoryModelGate } from '../shared/factory-limits.js';
import { Jukebox } from './jukebox.js';
import { RenderEngine } from './whiteboard-render.js';
import { Answers } from './answers.js';
import type { ThreadWatchHub } from './thread-watch.js';
import { ThreadLiveTracker } from './thread-live.js';
import { WorkerThreadReader } from './worker-thread.js';
import { RemoteWorkers } from './remote-workers.js';
import { RemoteOffice } from './remote-office.js';
import { createBoardCommands } from './server-runtime/board-commands.js';
import { createClientTransport } from './server-runtime/transport.js';
import { createOwnerOffice } from './server-runtime/owner.js';
import { createAccess } from './server-runtime/access.js';
import { createHttpHandler } from './server-runtime/http.js';
import { createFloorHttp } from './server-runtime/floor-http.js';
import { createGuestHttp } from './server-runtime/guest-http.js';
import { createGuestGate } from './server-runtime/guest-gate.js';
import { createWhiteboardRuntime } from './server-runtime/whiteboard.js';
import { createWhiteboardPresenter, floorHasCard } from './server-runtime/whiteboard-present.js';
import type { Client, ToastLevel } from './server-runtime/client.js';
import { createStaticFiles } from './server-runtime/static-files.js';
import { createAutomation } from './server-runtime/automation.js';
import { startAgentEvents } from './server-runtime/agent-events.js';
import { createFloorState } from './server-runtime/floor-state.js';
import { createOfficePreferences } from './server-runtime/office-preferences.js';
import { createMissionControl } from './server-runtime/mission-control.js';
import { createOfficeFactory } from './server-runtime/office-factory.js';
import { createThreadWatches } from './server-runtime/thread-watches.js';
import { createWorkerLabels } from './server-runtime/worker-labels.js';
import { createOfficeServices } from './server-runtime/office-services.js';
import { createFloorOpener } from './server-runtime/open-floor.js';
import { createFloorViews } from './server-runtime/floor-views.js';
import { registerSocketUpgrade } from './server-runtime/ws-upgrade.js';
import { createWelcome } from './server-runtime/ws-welcome.js';
import { createSocketConnection } from './server-runtime/ws-connection.js';
import { createFloorNavigation } from './server-runtime/floor-navigation.js';
import { createWorkerRouting } from './server-runtime/ws-worker-routing.js';
import { createThreadActions } from './server-runtime/ws-thread-actions.js';
import { createMessageRouter } from './server-runtime/ws-dispatch.js';
import { createWorkersHandler } from './server-runtime/ws-workers.js';
import { createFloorsHandler } from './server-runtime/ws-floor.js';
import { createBoardsHandler } from './server-runtime/ws-boards.js';
import { createSettingsHandler } from './server-runtime/ws-settings.js';
import { createIntegrationsHandler } from './server-runtime/ws-integrations.js';
import { createWorldHandler } from './server-runtime/ws-world.js';
import { createMissionHandler } from './server-runtime/ws-mission.js';

function findPublicDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../../public'), path.resolve(here, '../../dist/public')];
  for (const c of candidates) if (existsSync(path.join(c, 'index.html'))) return c;
  throw new Error(`Client bundle not found (looked in ${candidates.join(', ')}). Run \`npm run build\`.`);
}

export { leaveFloorTerminals } from './server-runtime/floor-navigation.js';

export async function startServer(cfg: Config) {
  // Before anything asks Tailscale: an office pinned to a stub must never reach the real CLI.
  useTailscaleBinary(cfg.tailscaleBin);
  const publicDir = findPublicDir();
  const appDir = sourceAppDir();
  const hotReload = new HotReload({ appDir, dataDir: cfg.dataDir, publicDir });
  // Frozen at startup, outside the game bundle: a bad source edit cannot remove recovery.
  const reloadScriptFile = [path.join(publicDir, 'office-reload.js'), ...(appDir ? [path.join(appDir, 'src/client/public/office-reload.js')] : [])].find(existsSync);
  const reloadScript = reloadScriptFile ? readFileSync(reloadScriptFile, 'utf8') : '';
  // This start's LAN token (see lan.ts): in memory only, a new one next start.
  const lanToken = mintLanToken();
  // Paired phones (see devices.ts): a device token opens the office like the LAN token, across restarts.
  const devices = new DevicesStore(cfg.dataDir);
  const tailscale = new TailscaleWatch();
  void tailscale.get();
  const companion = new WebCompanion(cfg.dataDir);
  const hostUpdates = new HostUpdates();
  const clients = new Map<string, Client>();
  const floors = new Map<string, Floor>();
  let closed = false;
  const transport = createClientTransport({ clients, floors });

  const { sendTo, broadcast } = transport;

  // Share links for external guests (see guest-links.ts): token hashes only, sharing off until the owner turns it on.
  const guestLinks = new GuestLinks({
    dataDir: cfg.dataDir,
    names: ({ floorId, workerId }) => {
      const floor = floorId ? floors.get(floorId) : undefined;
      // A shell is never a link's worker: guests have no terminal.
      const worker = workerId ? floor?.everyone().find((w) => w.id === workerId && w.kind !== 'shell') : undefined;
      return { ...(floor ? { floorName: floor.def.name } : {}), ...(worker ? { workerName: worker.name } : {}) };
    },
  });
  // Owner pages re-read /api/guest-links on this signal; guests never receive it (see guest-policy.ts).
  let guestLinksTimer: NodeJS.Timeout | undefined;
  let guestAuditChanged = false;
  const guestLinksChanged = (audit = false) => {
    guestAuditChanged ||= audit;
    guestLinksTimer ??= setTimeout(() => {
      const withAudit = guestAuditChanged;
      guestLinksTimer = undefined;
      guestAuditChanged = false;
      broadcast({ t: 'guestLinks.changed', ...(withAudit ? { audit: true } : {}) });
    }, 250).unref();
  };
  guestLinks.onChange(() => guestLinksChanged());
  const guestAudit = new GuestAudit({ dataDir: cfg.dataDir, onAppend: () => guestLinksChanged(true) });
  const workerThreads = new WorkerThreadReader();
  let threadWatches: ThreadWatchHub | undefined;
  const threadLive = new ThreadLiveTracker();
  /** The office Mac's trackpad taps for a charging shot; a silent no-op off macOS (see haptics.ts). */
  const trackpadHaptics = new TrackpadHaptics();
  /** The droid every floor runs, by absolute path; null until it's installed (Setup sets it then). */
  let agentPath = resolveAgent(cfg.agentCmd);
  // Droid lists its own models (built-in and custom); its settings file is the fallback.
  const droidModels = createDroidModelCatalogue({ command: () => agentPath ?? cfg.agentCmd, cwd: cfg.dir });
  const modelGate = (model: string | undefined) => {
    const settings = readDroidModels();
    const catalogue = droidModels.peek() ?? settings;
    const modelId = model || settings.defaultModel || catalogue.defaultModel;
    const existing = subscriptions.gate(modelId);
    if (existing || !modelId) return existing;
    const descriptor = settings.models.find((m) => m.id === modelId && m.custom) ?? catalogue.models.find((m) => m.id === modelId) ?? catalogue.disabledModels?.find((m) => m.id === modelId) ?? { id: modelId };
    return factoryModelGate(factory.state(), descriptor, Date.now());
  };
  // And the skills and custom commands it offers as slash commands, in each worker's own folder.
  const droidCommands = createDroidCommandCatalogue({ command: () => agentPath ?? cfg.agentCmd });
  const hiddenModels = new HiddenModels(cfg.dataDir);

  /** The toasts an external worker's owner action raises, through every callback that action starts. */
  const acting = new AsyncLocalStorage<(text: string) => void>();
  const toastAll = (text: string, level: ToastLevel = 'info') => {
    acting.getStore()?.(text);
    broadcast({ t: 'toast', text, level });
  };

  const floorState = createFloorState({ cfg, floors, acting, transport });
  const { building, floorActivity, chatProfile, floorOf, workerFloor, toastFloor } = floorState;

  const remoteWorkers = new RemoteWorkers(cfg.dataDir, () => missionChanged());

  let tailnetHttps: TailnetHttps | undefined;
  const deepLinkBase = (): string | undefined => tailnetHttps?.state().origin;
  const remoteOffice = new RemoteOffice(remoteWorkers, () => [...floors.values()], { deepLinkBase });

  /** Tells just this person why their request didn't happen; nothing when there's no error. */
  const warn = (c: Client, error: string | undefined) => {
    if (!error) return;
    c.lastWarning = error;
    sendTo(c, { t: 'toast', text: error, level: 'warn' });
  };
  const answers = new Answers();

  const { hookServer, hookPort, setOfficeMcp } = await startAgentEvents({ dataDir: cfg.dataDir, workersOf: (id) => workersOf(id), notifyWorker: (id) => threadWatches?.notifyWorker(id) });
  const hookUrl = `http://127.0.0.1:${hookPort}`;
  let clearPendingPresent: (() => void) | undefined;
  const preferences = createOfficePreferences({
    cfg,
    transport,
    droidCommands,
    floors,
    hookUrl,
    missionChanged: () => missionChanged(),
    onPresentCardsOff: () => clearPendingPresent?.(),
  });
  const { sky, prompts, syncDroidSettings, subagents, droidSettingsFile } = preferences;
  const whiteboardPresent = createWhiteboardPresenter({
    subagents,
    companion,
    clients,
    sendTo,
    hasCard: (floorId, card) => floorHasCard(floors, floorId, card),
  });
  clearPendingPresent = () => whiteboardPresent.clearPending();
  const mission = createMissionControl({
    cfg,
    hookUrl,
    prompts,
    floors,
    subagents,
    whiteboardPresent,
    modelGate,
    answers,
    transport,
    toastAll,
    syncDroidSettings,
    workerFloor,
    remoteWorkers,
    remoteOffice,
    ownerOffice: () => ownerOffice,
    setOfficeMcp,
    deepLinkBase,
    droidReadyNow: () => droidReady(setup.state()),
    threadWatches: () => threadWatches,
  });
  const { orchestrator, workersOf, missionState, missionChanged } = mission;

  // Every floor's Whiteboard renders with one headless Chromium, downloaded on the first render if it's missing.
  const renderer = cfg.renders
    ? new RenderEngine({
        onStatus: (status) => broadcast({ t: 'whiteboard.renderer', status }),
        // A card's requests from the renderer never reach the office itself.
        office: () => {
          let port = cfg.port;
          try {
            port = (server.address() as AddressInfo | null)?.port ?? cfg.port;
          } catch {
            // not listening yet
          }
          return { hosts: [...lanIPv4s(), ...tailscaleIPv4s()], ports: [port, hookPort] };
        },
      })
    : undefined;

  // The office's one Jira Cloud account, which every floor's epic board reads through (⚙️ Settings).
  const jira = new JiraOffice(cfg.dataDir);

  const { factory, cloud, computerHires } = createOfficeFactory({
    cfg,
    transport,
    toastAll,
    toastFloor,
    floors,
    orchestrator,
    droidModels,
    prompts,
    notifyWorker: (id) => threadWatches?.notifyWorker(id),
    agentPath: () => agentPath,
  });
  const watches = createThreadWatches({ workerThreads, orchestrator, cloud, workerFloor, droidModels, threadLive, clients, transport });
  threadWatches = watches;
  const labels = createWorkerLabels({ cfg, agentPath: () => agentPath, factory, prompts, floors, transport });
  const { labelPreferences, workerLabels } = labels;
  const gemini = mission.connectGemini();
  const services = createOfficeServices({
    cfg,
    transport,
    missionChanged,
    toastAll,
    agentPath: () => agentPath,
    setAgentPath: (file) => {
      agentPath = file;
    },
    syncDroidSettings,
    droidModels,
    droidCommands,
    floors,
    orchestrator,
    geminiStore: mission.geminiStore,
    factory,
    subagents,
  });
  const { setup, subscriptions, benchmarks, machine, localDaemon } = services;

  const openFloor = createFloorOpener({
    cfg,
    syncDroidSettings,
    droidSettingsFile,
    hookPort,
    localDaemon,
    factory,
    modelGate,
    clients,
    answers,
    floors,
    threadWatches: watches,
    renderer,
    labelPreferences,
    subscriptions,
    benchmarks,
    machine,
    jira,
    goToFloor: (c, floor) => navigation.goToFloor(c, floor),
    droidModels,
    remoteWorkers,
    remoteOffice,
    floorState,
    transport,
    preferences,
    mission,
    onWhiteboardCardRemoved: (floorId, card) => whiteboardPresent.dropPending(floorId, card),
    onAppFirstBuild: (floorId, card, ok) => (ok ? Boolean(whiteboardPresent.flushPending(floorId, card)) : whiteboardPresent.dropPending(floorId, card)),
  });

  await building.recoverRemovedFloors(cfg.homeFloor);
  // Started in a project: it's a floor too (the one it has always been).
  if (cfg.project) building.ensureLocal(cfg.project, 'the office');
  // The home folder is always a floor, after the projects.
  if (cfg.homeFloor) building.ensureHome(cfg.homeFloor);
  for (const def of building.list()) openFloor(def);
  const jukebox = new Jukebox(
    cfg.dataDir,
    building.list().map((def) => path.join(def.dir, '.droid-office')),
  );
  // Workers still running from the last office are back at their desks before anyone walks in.
  await Promise.all([...floors.values()].map((f) => f.ready));
  // After the floors, so its team's news can wake it as it comes back.
  await orchestrator.start();

  mission.startRemoteMcp();

  const floorViews = createFloorViews({ jira, floors, orchestrator, transport });

  const images = new ImageProxy();

  const upgrader = new Upgrader(
    (state) => broadcast({ t: 'upgrade', state }),
    () => {
      // cli.ts shuts down gracefully, leaving the workers running in their terminal host; systemd
      // (Restart=always) then starts the new version, which picks them back up.
      process.kill(process.pid, 'SIGTERM');
    },
  );

  // --- HTTP ------------------------------------------------------------------------------------
  const staticFiles = createStaticFiles(hotReload);
  const accessRuntime = createAccess({ cfg, lanToken, devices, tailscale, companion, tailnetHttps: () => httpsGateway, clients, version: upgrader.version, address: () => server.address() });
  const { access, pairingState } = accessRuntime;

  const automation = createAutomation(clients, sendTo);
  const automationRequest = automation.request;

  const whiteboard = createWhiteboardRuntime({ floors, cardBases: () => (orchestrator ? [orchestrator.cwd] : []), prompts, sendTo, warn, sees: (c, workerId) => guestGate.sees(c, workerId) });
  const { serveCard, whiteboardRequest } = whiteboard;

  const floorRequest = createFloorHttp({ floors, orchestrator, workerFloor, workerThreads, factory, whiteboardRequest });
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
    automationRequest,
    trackpadHaptics,
    hotReload,
    reloadScript,
    availableDroidModels: droidModels.get,
    droidCommands,
    workersOf,
    images,
    serveCard,
    floorRequest,
    guestOwnerRequest: guestHttp.ownerRequest,
    chatProfile,

    remoteMcp: mission.remoteMcp,

    tailnetHttps: () => httpsGateway,
    ...accessRuntime,
    ...staticFiles,
  });

  const server = cfg.tls ? https.createServer({ cert: cfg.tls.cert, key: cfg.tls.key }, handler) : http.createServer(handler);

  registerSocketUpgrade({ server, guestLinks, onConnection: (...args) => onConnection(...args), access, cfg, companion, devices });

  const httpsGateway = new TailnetHttps({
    dataDir: cfg.dataDir,
    request: handler,
    upgrade: (req, socket, head) => server.emit('upgrade', req, socket, head),
  });
  tailnetHttps = httpsGateway;
  // The guest backend, published through Funnel only while external sharing is on (see guest-funnel.ts).
  const guestFunnel = new GuestFunnel({
    dataDir: cfg.dataDir,
    request: guestHttp.guestRequest,
    upgrade: (req, socket, head) => server.emit('upgrade', req, socket, head),
    onState: () => guestLinksChanged(),
    ...(cfg.guestSharing ? {} : { locked: 'External sharing is disabled by DROID_OFFICE_GUEST_SHARING=off.' }),
  });

  const sendWelcome = createWelcome({
    sendTo,
    floorInfos: floorState.floorInfos,
    building,
    upgrader,
    machine,
    jukebox,
    hiddenModels,
    workerLabels,
    factory,
    gemini,
    missionState,
    ...floorViews,
    preferences,
    services,
  });
  const workerInfo = (id: string) => workersOf(id)?.get(id) ?? cloud.find(id)?.info;
  const guestGate = createGuestGate({ floors, guestLinks, guestAudit, sendTo, workerInfo });
  const { onConnection, joinChat } = createSocketConnection({
    floors,
    guestGate,
    sendTo,
    leave: (c, at) => navigation.leave(c, at),
    threadWatches: watches,
    workersOf,
    screensOf: floorViews.screensOf,
    sendBoard: whiteboard.sendBoard,
    floorsChanged: floorState.floorsChanged,
    clients,
    guestLinks,
    floorActivity,
    handleMessage: (c, msg) => handleMessage(c, msg),
    floorOf,
    orchestrator,
    automation,
    factory,
    sendWelcome,
  });
  const navigation = createFloorNavigation({
    floors,
    clients,
    threadWatches: watches,
    remoteOffice,
    missionChanged,
    joinChat,
    transport,
    floorViews,
    whiteboard,
    floorState,
    onFloorRemoved: (floorId) => whiteboardPresent.dropFloor(floorId),
  });
  const routing = createWorkerRouting({ warn, floors, workersOf, workerFloor });
  const threadActions = createThreadActions({ sendTo, workerThreads, threadWatches: watches, droidModels });
  const handleMessage = createMessageRouter({
    guestGate,
    workerInfo,
    sendTo,
    warn,
    workerFloor,
    floors,
    cloud,
    floorOf,
    takeIssue: routing.takeIssue,
    handlers: {
      workers: createWorkersHandler({
        warn,
        toastFloor,
        floorOf,
        workerFloor,
        workersOf,
        floors,
        computerHires,
        cloud,
        guestGate,
        answers,
        threadWatches: watches,
        workerThreads,
        threadActions,
        transport,
        routing,
      }),
      floors: createFloorsHandler({ floors, warn, isClosed: () => closed, openFloor, toastAll, transport, floorState, navigation }),
      boards: createBoardsHandler({
        floors,
        handleBoardCommand: createBoardCommands({ floorOf, sendTo, toastFloor }),
        jira,
        toastAll,
        toastFloor,
        floorOf,
        workerFloor,
        transport,
        routing,
      }),
      settings: createSettingsHandler({ toastAll, floors, hiddenModels, droidModels, toastFloor, machine, transport, preferences, labels }),
      integrations: createIntegrationsHandler({ factory, gemini, flushWakeHolds: mission.flushWakeHolds, benchmarks, setup, subscriptions, upgrader, toastAll, transport }),
      world: createWorldHandler({ jukebox, floorOf, floors, warn, toastFloor, toastAll, automation, transport, whiteboard, whiteboardPresent }),
      mission: createMissionHandler({ floorOf, orchestrator, warn, answers, workerThreads, threadWatches: watches, toastAll, threadActions, transport }),
    },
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

  const stopClientTimers = transport.startTimers((wid, c) => (wid === OFFICE_SHELL_ID ? floorOf(c)?.shell.attach(c.id) : routing.attachTerminal(wid, c)), devices);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, '127.0.0.1', () => resolve());
  });
  try {
    const actualPort = (server.address() as AddressInfo | null)?.port ?? cfg.port;
    process.send?.({ t: 'office.listening', port: actualPort });
  } catch {
    // standalone CLI has no parent IPC channel or it already closed
  }
  await hotReload.start();
  workerLabels.start();
  void localDaemon?.prewarm(building.projectsDir).catch(() => {});
  const httpsReady = cfg.tailnetHttps ? httpsGateway.start() : Promise.resolve(httpsGateway.state());
  void guestFunnel.start(guestLinks.on);

  /** With `keep` (a restart), workers' terminals keep running for the next office to pick up. */
  const shutdown = (keep = false) => {
    closed = true;
    threadWatches?.close();
    const labelsStopped = workerLabels.stop();
    hostUpdates.dispose();
    stopClientTimers();

    floorState.stopFloorUpdates();

    transport.clearOffFloorScreens();
    upgrader.stop();
    void hotReload.stop().catch((err) => console.error('droid-office: source reload cleanup:', err));
    machine.stop();
    sky.stop();
    factory.stop();
    gemini.stop();
    setup.stop();
    subscriptions.stop();
    benchmarks.stop();
    for (const f of floors.values()) f.shutdown(keep);
    floorActivity.flush();
    orchestrator.shutdown(keep);
    if (localDaemon) {
      if (keep) localDaemon.disconnect();
      else localDaemon.stop();
    }

    mission.clearTimers();

    void renderer?.close();
    for (const c of clients.values()) c.ws.close();
    server.close();
    hookServer.close();
    remoteOffice.stop();

    mission.remoteMcp()?.stop();

    httpsGateway.stop();
    clearTimeout(guestLinksTimer);
    guestLinks.stop();
    guestAudit.stop();
    // Nothing public stays mapped while the office is closed; the port is remembered for a stable URL.
    const guestStopped = guestFunnel.stop();
    return Promise.all([labelsStopped, guestStopped]).then(() => undefined);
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
    /** Share links, their audit, and the guest backend's request handler (tests drive it without Funnel). */
    guests: { links: guestLinks, audit: guestAudit, request: guestHttp.guestRequest },
  };
}
