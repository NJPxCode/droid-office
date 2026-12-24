import './term-engine/warm';
import './style.css';
import './scrollbars';
import * as THREE from 'three';
import { GONG, BEANBAGS, SEATING_BY_ID } from '../shared/layout';
import { OFFICE_SHELL_ID } from '../shared/office-shell';
import { orchestratorAwake } from './mission-office';
import type { CarriedIssue } from '../shared/protocol';
import { Net } from './net';
import { floorShortcut } from './floor-shortcuts';
import { nextTerminal, terminalShortcut } from './terminal-cycle';
import { guardLeaving } from './leave';
import { store, lastSpot, loadProfile, loadSettings, rememberSpot, words, type Profile, type Spot } from './state';
import { PlayerController, groundAt, isTyping } from './player';
import { gongRinging, skyFalling, type SceneMotion } from './render-pace';
import type { Grip } from './climb';
import { buildOffice } from './world/office';
import { loadPropManifest, propScene } from './world/props';
import { Person } from './world/character';
import { BrushPast } from './world/brush-past';
import { Hands } from './world/hands';
import { Smoke } from './world/smoke';
import { HAZE_MAX, Sky, type ScreenGlow } from './world/sky';
import { Laptop } from './world/laptop';
import { loadFonts } from './fonts';
import { Gallery } from './world/gallery';
import { TeamLines } from './world/team-lines';
import { MissionRoom } from './world/mission-control';
import { Confetti } from './world/confetti';
import { Hanger } from './hanging';
import { redrawText } from './world/toon';
import { OfficeSound } from './sound';
import { DesktopNotifier } from './notify';
import { $, lightboxOpen, modalOpen, readingNow, toast } from './ui/dom';
import { openOfficeShell, openTerminalFor, terminalOnTop } from './ui/terminal';
import { bindFactory } from './factory';
import { loadingScreen } from './ui/loading';
import { openHelp, renderWorkers } from './ui/hud';
import { openCharacter } from './ui/character';
import type { SettingsPane } from './ui/settings';
import { watchWelcome } from './ui/welcome';
import { elevatorPanelOpen } from './ui/elevator';
import { modelBadge } from './ui/models';
import { openJukebox } from './ui/jukebox';
import type { prepareShow } from './world/bliss/show';
import { trackTitle } from '../shared/jukebox';
import { preparePicking } from './world/picking';
import { warmOfficeShaders } from './shader-warmup';
import { mountWallBoards } from './runtime/wall-boards';
import { DYNAMIC_WARMUP_PROPS, loadOfficeModels } from './runtime/prop-models';
import { createSidearm } from './runtime/sidearm';
import { createWorkerScene } from './runtime/worker-scene';
import { createFloorTravel } from './runtime/floor-travel';
import { createNavigation } from './runtime/navigation';
import { createWorkerActions } from './runtime/worker-actions';
import { createWorldInteraction } from './runtime/world-interaction';
import { createOfficeWindows, mountFactoryTv } from './runtime/office-windows';
import { mountCommandPalette } from './runtime/command-palette';
import { createHudDock } from './runtime/hud-dock';
import { createOfficeSettings } from './runtime/office-settings';
import { mountOfficeConnection } from './runtime/office-connection';
import { createFrameLoop } from './runtime/frame-loop';
import { createRemasterPipeline } from './runtime/remaster-pipeline';
import { mountOfficeAutomation } from './runtime/office-automation';
import { createScenePresentation } from './runtime/scene-presentation';
import type { OfficeAutomation } from './automation';
const loading = loadingScreen(() => () => {});
loadPropManifest().catch(() => {});
void loadFonts();
const canvas = $('scene') as HTMLCanvasElement;
const { renderer, skipHiddenMatrixWorld, mountViewport, setRenderScale } = createScenePresentation(canvas);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#0a0720');
scene.fog = new THREE.Fog('#0a0720', 40, 90);
const FAR = HAZE_MAX + 20;
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, FAR);
const hemi = new THREE.HemisphereLight('#2b2a6b', '#1a0d2c', 0.3);
const ambient = new THREE.AmbientLight('#5a4a9c', 0.1);
scene.add(hemi, ambient);
const sun = new THREE.DirectionalLight('#8f9cff', 0.18);
sun.position.set(-8, 18, 10);
scene.add(sun);
const office = buildOffice();
scene.add(office.group);
const teamLines = new TeamLines();
office.group.add(teamLines.group);
const mission = new MissionRoom(office.mission, office.interactables);
office.group.add(mission.group);
const propsReady = loadOfficeModels({
  office,
  get roof() {
    return navigation.roof;
  },
});
const sky = new Sky(scene, { sun, hemi, ambient }, office.night);
const screenGlows: ScreenGlow[] = [];
const peopleScratch: { x: number; y: number; z: number }[] = [];
const climbersScratch: [{ x: number; y: number; z: number; grip: Grip | null }] = [{ x: 0, y: 0, z: 0, grip: null }];
store.on('sky', () => store.sky && sky.set(store.sky));
let readCarrying = (): CarriedIssue | null => null;
const wallBoards = mountWallBoards({
  store,
  office,
  get carrying() {
    return readCarrying();
  },
  get upTop() {
    return navigation.upTop;
  },
  get player() {
    return player;
  },
});
const gallery = new Gallery();
office.group.add(gallery.group);
store.on('decor', () => gallery.sync(store.decor));
const confetti = new Confetti((x, z, y) => groundAt(office.colliders, x, z, y, false));
scene.add(confetti.mesh);
const renderTv = mountFactoryTv(store, office, () => void (renderWorkers(openWorkerTerminal), invalidateHint()));
void loadFonts().then(() => void (wallBoards.repaint(), renderTv(), redrawText()));
const bossLaptop = new Laptop();
office.bossLaptopAnchor.add(bossLaptop.root);
const net = new Net(() => store.profile, whereNow, {
  pacing: (since) => frameStats.pacing({ since, fpsCap: settings.graphics.fpsCap, refreshMs: renderLoop.refreshMs }),
});
bindFactory(net);
const me = new Person(store.profile.name, store.profile.color, store.profile.look);
me.showLabel(false);
me.root.visible = false;
scene.add(me.root);
const settings = loadSettings();
const player = new PlayerController(camera, canvas, office.colliders);
const hands = new Hands(store.profile.color, me.skinColor);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const smoke = new Smoke();
scene.add(smoke.group);
const sound = new OfficeSound();
sound.setVolume(settings.volume, settings.muted);
sound.setAlertsMuted(settings.alertsMuted);
sound.setMusicVolume(settings.music, settings.musicMuted);
sound.onMusicError = (text) => toast(text, 'warn');
let concert: Awaited<ReturnType<typeof prepareShow>> | undefined;
function syncJukebox() {
  const j = store.jukebox;
  sound.setJukebox(j.on ? { track: j.track, url: j.url, startedAt: j.startedAt, since: j.since } : null);
  office.jukebox.show(j.on || !!concert, concert ? 'BLISS (WINDOWS XP)' : trackTitle(j));
}
store.on('jukebox', syncJukebox);
const notifier = new DesktopNotifier(
  () => settings.notify,
  (id) => openWorkerTerminal(id),
);
sky.onThunder = (delay, loud) => sound.thunder(delay, loud);
const hanger = new Hanger(net, camera, canvas, player, office, gallery);
scene.add(hanger.ghost.group);
hanger.onChange = () => void (hud.refresh(), invalidateHint());
const navigation = createNavigation({
  store,
  player,
  camera,
  scene,
  office,
  gallery,
  sky,
  sound,
  hanger,
  get trip(): boolean {
    return !!floorTravel.trip;
  },
  travel: (floor, how, at) => void floorTravel.travel(floor, how, at),
  standUp: () => world.standUp(),
  invalidateHint,
  skipHiddenMatrixWorld,
  renderWake,
});
const { climber } = navigation;
navigation.placeInCar();
let thud = 0;
const floorTravel = createFloorTravel({
  store,
  player,
  office,
  camera,
  sky,
  net,
  far: FAR,
  sound,
  hanger,
  climber,
  get roof() {
    return navigation.roof;
  },
  get upTop() {
    return navigation.upTop;
  },
  set upTop(value) {
    navigation.upTop = value;
  },
  get firstWelcome(): boolean {
    return connection.firstWelcome;
  },
  get walking() {
    return navigation.walking;
  },
  builtFloors: navigation.builtFloors,
  theRoof: navigation.theRoof,
  roofFloors: navigation.roofFloors,
  placeInCar: navigation.placeInCar,
  standUp: () => world.standUp(),
  stopWalking: navigation.stopWalking,
  holsterGun: (quiet) => sidearm.holsterGun(quiet),
  renderWake,
  liftOnto: navigation.liftOnto,
  renderProject: () => hud.renderProject(),
  syncStack: navigation.syncStack,
  showElevator: () => officeWindows.showElevator(),
  clearLinkedWorker: () => workers.clearLinkedWorker(),
  invalidateHint,
  lastSpot,
  rememberSpot,
});
const { saveSpot, ride, switchFloor, plainFloor, paintFloor } = floorTravel;
const officeWindows = createOfficeWindows({ store, net, office, me, hands, floorGithubRepo: wallBoards.floorGithubRepo, showSettings, ride });
const showMyProfile = (p: Profile) => void void (me.setColor(p.color), me.setLook(p.look), hands.setColor(p.color), hands.setSkin(me.skinColor));
const viewFrustum = new THREE.Frustum();
const projScreenMatrix = new THREE.Matrix4();
const brushPast = new BrushPast(
  [...[...office.desks.values()].filter((d) => !d.def.beanbag).map((d) => ({ chair: d.chair, free: () => !d.seatAnchor.children.length && !departures.seated(d.def.id) })), { chair: office.bossChair, free: () => !player.seat }],
  {
    x: GONG.x,
    z: GONG.z,
    nudge: office.gong.nudge,
  },
);
const bossSeat = SEATING_BY_ID.get('boss-chair')!;
const workerScene = createWorkerScene({
  scene,
  office,
  store,
  player,
  sound,
  notifier,
  reduceMotion,
  mission,
  teamLines,
  screenGlows,
  words,
  liftOnto: navigation.liftOnto,
  burstOver: (deskId, count) => world.burstOver(deskId, count),
  renderWorkers: () => renderWorkers((id) => openWorkerTerminal(id)),
  modelBadge,
  renderWaiting: () => hud.renderWaiting(),
  renderTitle: () => hud.renderTitle(),
  renderWake,
  // At rest, workers move only inside the burst of frames a hand fidget already pays for.
  get restless() {
    return !frames.resting() || (!modalOpen() && !!hands.fidgeting);
  },
  wandOut: () => wandOut(),
  get lastWandShip() {
    return lastWandShip;
  },
  screenVisible: (laptop) => !navigation.upTop && laptop.screenInView(viewFrustum, camera.position),
});
const { workerViews, departures, visitors, casualties, syncWorkers, syncMissionControl, paintPrs, sayVisit, workerMoving } = workerScene;
const sidearm = createSidearm({
  settings,
  store,
  scene,
  camera,
  player,
  hands,
  me,
  sound,
  smoke,
  net,
  office,
  bossLaptop,
  confetti,
  workerViews,
  reduceMotion,
  climber,
  hanger,
  get carrying() {
    return world.carrying;
  },
  get emoteWheel() {
    return world.emoteWheel;
  },
  get raycaster() {
    return world.raycaster;
  },
  get crosshair() {
    return world.crosshair;
  },
  get upTop() {
    return navigation.upTop;
  },
  get confettiDensity() {
    return world.confettiDensity;
  },
  get thud() {
    return thud;
  },
  set thud(value) {
    thud = value;
  },
  invalidateHint,
  openWorkerTerminal,
  openOfficeShell: () => void openOfficeShell(net),
  openPane: (target, runId) => world.openPane(target, runId),
  runUnder: (aim) => world.runUnder(aim),
  danceParty: () => world.danceParty(),
  floorArea: (area) => world.floorArea(area),
  ceilingOver: (x, z) => world.ceilingOver(x, z),
});
const { wandOut, gunMotion, wandMotion, shotCharge, lastWandShip, wandLight, tipTrail, puffs, tipWorld, tipDir, updateShotCharge, toggleGun, holsterGun, gunTrick, wandSpell, wandTipAt, gunCues, wandCues } = sidearm;
window.addEventListener('pagehide', saveSpot);
store.on('floors', paintFloor);
function whereNow(): Spot | null {
  return floorTravel.whereNow();
}
store.on('workers', syncWorkers);
store.on('missionControl', syncMissionControl);
store.on('visits', () => void (visitors.sync(store.visits), renderWake()));
store.on('visitSay', sayVisit);
store.on('pulls', paintPrs);
const workers = createWorkerActions({
  store,
  net,
  player,
  settings,
  office,
  switchFloor,
  plainFloor,
  get firstWelcome(): boolean {
    return connection.firstWelcome;
  },
  get trip() {
    return !!floorTravel.trip;
  },
  anyWorker: workerScene.anyWorker,
  goToDesk: navigation.goToDesk,
  pickUp: (issue) => world.pickUp(issue),
  showSettings,
});
mountCommandPalette({ store, words, net, office, mission, navigation, workers, windows: officeWindows, plainFloor, showSettings, startHanging });
const world = createWorldInteraction({
  store,
  words,
  net,
  player,
  camera,
  canvas,
  office,
  hands,
  me,
  confetti,
  sound,
  hanger,
  sidearm,
  navigation,
  workers,
  workerScene,
  wallBoards,
  windows: officeWindows,
  get trip() {
    return !!floorTravel.trip;
  },
  showJukebox,
  renderWake,
});
readCarrying = () => world.carrying;
const { emoteWheel, emoteKey, hangingKey, reach, putBack } = world;
function invalidateHint() {
  world.invalidateHint();
}
function startHanging() {
  hud.startHanging();
}
const orchestratorKey = () => void workers.orchestratorKey();
function openWorkerTerminal(id: string) {
  workers.openWorkerTerminal(id);
}
function showJukebox() {
  openJukebox(
    net,
    () => showSettings('sound'),
    async (audio, soft, signal) => {
      const { prepareShow } = await import('./world/bliss/show');
      signal.throwIfAborted();
      const show = await prepareShow(
        { renderer, remaster, scene, sky, camera },
        audio,
        soft,
        Array.from(store.workers.values(), (worker) => worker.color),
      );
      // An exit during shader warmup leaves only the unmounted stage to release.
      if (signal.aborted) return show.dispose;
      concert = show;
      sound.setConcert(audio);
      syncJukebox();
      renderWake();
      return () => {
        show.dispose();
        if (concert !== show) return;
        concert = undefined;
        sound.setConcert(null);
        syncJukebox();
        renderWake();
      };
    },
  );
}
const DESK_KEYS = { KeyE: 'E', KeyP: 'P', KeyR: 'R', KeyX: 'X', KeyB: 'B', KeyC: 'C', KeyO: 'O' } as const;
// These two shortcuts stop immediate propagation before the optional capture listener.
window.addEventListener('keydown', (e) => floorShortcut(e, store.floors, (floor) => void (net.capture?.key(e), switchFloor(floor, true))), true);
window.addEventListener(
  'keydown',
  (e) => {
    if (!store.floor || navigation.upTop || floorTravel.trip || climber.active || hanger.active) return;
    if (modalOpen() ? !terminalOnTop() : isTyping(e)) return;
    terminalShortcut(e, (direction) => {
      net.capture?.key(e);
      const o = orchestratorAwake(store.missionControl);
      const id = nextTerminal(o ? [...store.workers.values(), o] : store.workers.values(), openTerminalFor(), direction);
      if (id === OFFICE_SHELL_ID) openOfficeShell(net);
      else openWorkerTerminal(id);
    });
  },
  true,
);
window.addEventListener('keydown', (e) => {
  if (modalOpen() || isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (world.relookOnKey && e.key !== 'Escape' && player.canLock) player.lock();
  if (hanger.active && hangingKey(e.code)) {
    e.preventDefault();
    return;
  }
  if (climber.active && (e.code === 'KeyE' || e.code === 'KeyF' || e.code in DESK_KEYS)) {
    if (e.code === 'KeyE') climber.letGo();
    return;
  }
  if (e.code === 'Digit7' || e.code === 'Numpad7') {
    if (!e.repeat) toggleGun();
    return;
  }
  if (emoteKey(e)) return;
  if (officeKey(e)) player.clearKeys();
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'KeyG') emoteWheel.release();
});
function officeKey(e: KeyboardEvent): boolean {
  const deskKey = DESK_KEYS[e.code as keyof typeof DESK_KEYS];
  if (deskKey) {
    if (deskKey === 'P') e.preventDefault();
    if (deskKey === 'R') return !e.repeat && world.use(world.target, deskKey);
    return world.use(world.target, deskKey), true;
  }
  switch (e.code) {
    case 'Tab':
      e.preventDefault();
      hud.toggleMenu();
      return true;
    case 'KeyH':
      openHelp(settings.sidearm);
      return true;
    case 'KeyF':
      startHanging();
      return true;
    case 'KeyN':
      hud.goToNextWaiting();
      return true;
    case 'KeyM':
      orchestratorKey();
      return true;
    case 'KeyQ':
      if (!world.carrying) return false;
      reach();
      putBack();
      return true;
  }
  return e.key === '/' ? (e.preventDefault(), workers.showSearch(), true) : false;
}
world.mountControls();
let remasterResized: ((percent: number, height: number) => void) | undefined;
mountViewport(camera, hands, (percent, height) => remasterResized?.(percent, height), renderWake);
let spotSavedAt = 0;
const lookDir = new THREE.Vector3();
const hud = createHudDock({
  store,
  settings,
  net,
  office,
  player,
  camera,
  mission,
  workerViews,
  hanger,
  navigation,
  windows: officeWindows,
  workers,
  get trip() {
    return !!floorTravel.trip;
  },
  plainFloor,
  floorGithubRepo: wallBoards.floorGithubRepo,
  showSettings,
  switchFloor,
  ride,
});
const officeSettings = createOfficeSettings({
  net,
  settings,
  sound,
  notifier,
  showMyProfile,
  invalidateHint,
  hireForWorktreeSetup: workers.hireForWorktreeSetup,
  applyGraphics: () => void (setRenderScale(settings.graphics.renderScale), frames.applyGraphics(), renderWake()),
  get rendererSettings() {
    return remasterPipeline.rendererSettings;
  },
});
function showSettings(pane?: SettingsPane) {
  officeSettings(pane);
}
const connection = mountOfficeConnection({ store, net, sound, player, floorTravel, navigation, workers, workerScene, world, hud, automation: (): OfficeAutomation => automation, renderWake });
const frames = createFrameLoop({
  renderer,
  player,
  settings,
  sky,
  get remasterPipeline(): ReturnType<typeof createRemasterPipeline> {
    return remasterPipeline;
  },
  getSceneMotion,
  fidgeting: () => !modalOpen() && (!!hands.fidgeting || workerScene.fidgeting()),
  drawFrame,
});
const { renderLoop, gpuScene, gpuHands, frameStats } = frames;
frames.applyGraphics();
const remasterPipeline = createRemasterPipeline({
  renderer,
  scene,
  camera,
  sun,
  hemi,
  ambient,
  settings,
  get upTop() {
    return navigation.upTop;
  },
  get hasWelcome() {
    return connection.hasWelcome;
  },
  refreshMs: () => renderLoop.refreshMs,
  hideWhileBaking: () => [...office.occupants, teamLines.group, mission.group],
  renderWake,
  sceneChanged: frames.sceneChanged,
});
const { remaster } = remasterPipeline;
remasterPipeline.applyRemaster();
remasterResized = (percent, height) => remaster.resized(percent / 100, height);
setRenderScale(settings.graphics.renderScale);
frames.mountWakeListeners();
function renderWake() {
  frames.renderWake();
}
function getSceneMotion(now: number, lookedUntil: number): SceneMotion {
  const playerBusy =
    player.moving ||
    player.changingHeight ||
    !player.grounded ||
    player.vy !== 0 ||
    player.jitter > 0 ||
    thud > 0 ||
    climber.active ||
    hanger.active ||
    navigation.walking ||
    !!gunMotion.doing ||
    !!wandMotion.doing ||
    shotCharge.held ||
    !!me.emoteId ||
    (readingNow() && !reduceMotion.matches && !lightboxOpen()) ||
    now < lookedUntil;
  return {
    player: playerBusy || !!(concert && !concert.audio.paused),
    worker: workerMoving(),
    confetti: confetti.count > 0,
    gong: gongRinging(now, world.gongStruckAt),
    smoke: smoke.group.children.length > 0 || puffs.length > 0,
    cars: navigation.trafficInView(),
    elevator: !!floorTravel.trip,
    boardCard: false,
    sky: skyFalling(sky.rain, sky.snow),
  };
}
function drawFrame(dt: number, t: number, frame: { at: number; paced: boolean }) {
  const frameStart = performance.now();
  frames.beginFrame(frame);
  const now = performance.now();
  void ((thud = Math.max(0, thud - dt * 2.5)), (player.jitter = reduceMotion.matches ? 0 : thud), (player.steady = reduceMotion.matches), player.update(dt), navigation.recoverBelowFloor());
  if (sidearm.gunOut && (floorTravel.trip || hanger.active || climber.active || navigation.upTop)) holsterGun(true);
  const grip = climber.grip;
  if (sidearm.gunOut && sidearm.drawnArm !== settings.sidearm) void (holsterGun(true), toggleGun());
  updateShotCharge(now);
  const gunCuesNow = gunMotion.update(dt);
  const wandCuesNow = wandMotion.update(dt);
  if (me.root.visible || me.emoteId) {
    void (me.root.position.copy(player.pos), (me.root.position.y += player.stepOffset), (me.root.rotation.y = player.facing), me.setGrip(grip), me.setGunPose(gunMotion.pose));
    me.update(dt, t, (player.moving && player.grounded) || (grip === 'ladder' && player.moving), !player.grounded && !grip);
  }
  void (hands.setGunPose(gunMotion.pose), hands.setWandPose(wandMotion.pose));
  const wasFidgeting = hands.fidgeting;
  const handCues = hands.update(dt, t, {
    yaw: player.camYaw,
    pitch: player.lookPitch,
    walkPhase: player.walkPhase,
    walking: player.moving && player.grounded,
    airborne: !player.grounded,
    jitter: player.jitter,
    grip,
    running: player.running,
    still: reduceMotion.matches,
    fidgets: !modalOpen(),
    resting: frames.resting(),
    armBusy: !!gunMotion.doing || !!wandMotion.doing || shotCharge.held,
  });
  if (hands.fidgeting && !wasFidgeting) renderWake();
  for (const cue of handCues) sound.handCue(cue);
  void (gunCues(gunCuesNow), wandCues(wandCuesNow));
  const wandPose = wandMotion.pose;
  const tipNow = wandPose ? wandTipAt(tipWorld) : null;
  void (tipTrail.emit(tipWorld, tipNow && wandPose ? wandPose.trail : 0), tipTrail.update(dt));
  const wandGlow = 2.4 * hands.lumos + 1.6 * (wandPose?.glow ?? 0);
  void ((wandLight.intensity = tipNow && wandGlow > 0.02 ? wandGlow : 0), (wandLight.visible = wandLight.intensity > 0));
  if (tipNow) void (hands.wandDir(tipDir), wandLight.position.copy(tipNow).add(tipDir.transformDirection(camera.matrixWorld).multiplyScalar(0.12)));
  void (camera.getWorldDirection(lookDir), sound.update({ x: camera.position.x, y: camera.position.y, z: camera.position.z, fx: lookDir.x, fz: lookDir.z }));
  if (now - spotSavedAt > 1000) void ((spotSavedAt = now), saveSpot());
  void (camera.updateMatrixWorld(), projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), viewFrustum.setFromProjectionMatrix(projScreenMatrix));
  const camPos = camera.position;
  bossLaptop.update(dt, store.screens.get(OFFICE_SHELL_ID), Math.hypot(bossSeat.x - camPos.x, bossSeat.z - 1 - camPos.z), !navigation.upTop && bossLaptop.screenInView(viewFrustum, camPos));
  let screens = workerScene.updateWorkers(dt, t, camPos);
  const bossGlow = (screenGlows[screens] ??= { pos: new THREE.Vector3(), dir: new THREE.Vector3(), power: 0 });
  bossGlow.power = bossLaptop.glow(bossGlow.pos, bossGlow.dir);
  if (bossGlow.power > 0.01) screens++;
  void (workerScene.updateMission(dt, t, camPos), sky.setScreens(screenGlows, screens, camPos), departures.update(dt, t), casualties.update(dt, t));
  for (let i = puffs.length - 1; i >= 0; i--) {
    if (puffs[i].update(dt)) continue;
    void (scene.remove(puffs[i].group), puffs[i].dispose(), puffs.splice(i, 1));
  }
  if (!navigation.upTop) {
    void ((peopleScratch.length = 1), (peopleScratch[0] = player.pos), departures.fillPositions(peopleScratch), reduceMotion.matches || brushPast.update(dt, player.pos), office.update(t, dt, peopleScratch));
    const climberState = climbersScratch[0];
    void ((climberState.x = player.pos.x), (climberState.y = player.pos.y), (climberState.z = player.pos.z), (climberState.grip = grip), office.stack.update(dt, climbersScratch, camera.position));
    office.jukebox.update(t, dt, sound.beat());
  }
  void (smoke.update(dt, camera), confetti.update(dt));
  if (!navigation.upTop) teamLines.update(reduceMotion.matches ? 0 : dt);
  void (hanger.update(), sky.update(dt, t, camera));
  if (navigation.upTop) navigation.roof?.update(t, dt, { dark: sky.lampsOn });
  world.updateTarget();
  const timing = settings.graphics.stats;
  if (timing) gpuScene.begin();
  renderer.info.reset();
  const drawStart = performance.now();
  if (concert) concert.draw();
  else remasterPipeline.drawScene();
  const sceneEnd = performance.now();
  if (timing) void (gpuScene.end(), gpuHands.begin());
  void (frames.updateWarmup(drawStart, sceneEnd), hud.pointToWaiting(now));
  if (!concert) {
    remaster.drawLabels(scene, camera);
    void (hands.setLight(sky.lightAt(camera.position)), sky.shading(false));
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.render(hands.scene, hands.camera);
    } finally {
      void ((renderer.autoClear = autoClear), sky.shading(true));
    }
  }
  const handsEnd = performance.now();
  remaster.finishFrame();
  if (timing) gpuHands.end();
  void (loading.drew(), frameStats.record({ at: frame.at, paced: frame.paced, cpu: { update: drawStart - frameStart, scene: sceneEnd - drawStart, hands: handsEnd - sceneEnd, finish: performance.now() - handsEnd } }));
}
const boot = () => void void (net.connect(), void frames.startWhenReady(shadersReady));
guardLeaving();
const shadersReady = propsReady
  .then(async () => {
    navigation.theRoof();
    const extras = DYNAMIC_WARMUP_PROPS.flatMap((name) => {
      const loaded = propScene(name);
      return loaded ? [loaded] : [];
    });
    void (preparePicking(scene), office.freezeStatics([teamLines.group, mission.group, gallery.group]));
    await warmOfficeShaders({
      renderer,
      world: { scene, camera, wandLight },
      hands: { scene: hands.scene, camera: hands.camera },
      grid: remaster.gi.grid,
      passes: remaster.shaderPasses(),
      extras,
      pulse: () => loading.stillGoing(),
    });
    // Room lighting selects casters by matrixAutoUpdate during warmup. Only then fix the
    // two stationary roots so they stop forcing a world update through every frozen child.
    office.freezePostWarmup();
    scene.matrixAutoUpdate = false;
    office.group.matrixAutoUpdate = false;
    skipHiddenMatrixWorld(office.group);
    if (navigation.roof) skipHiddenMatrixWorld(navigation.roof.group);
    void (skipHiddenMatrixWorld(me.root), skipHiddenMatrixWorld(confetti.mesh), skipHiddenMatrixWorld(teamLines.group));
    for (const { id } of BEANBAGS) skipHiddenMatrixWorld(office.desks.get(id)!.group);
  })
  .catch((err) => console.warn('office: shader warmup failed', err));
loading.until([
  { say: 'Unpacking the office', done: propsReady },
  { say: 'Compiling shaders', done: shadersReady },
]);
watchWelcome(net, shadersReady);
{
  try {
    localStorage.removeItem('droid-office.login-name');
  } catch {
    // storage blocked
  }
  const saved = loadProfile();
  if (saved?.look) void ((store.profile = { ...saved, look: saved.look }), showMyProfile(store.profile), boot());
  else {
    if (saved) Object.assign(store.profile, { name: saved.name, color: saved.color });
    void (void frames.startWhenReady(shadersReady), openCharacter(true, (p) => void (showMyProfile(p), net.connect())));
  }
}
const automation = mountOfficeAutomation({ store, office, player, camera, hanger, settings, sidearm, floorTravel, navigation, world, hud, workerScene, frames, renderWake });
(window as any).__office = {
  roof: () => navigation.roof,
  store,
  player,
  camera,
  workerViews,
  departures,
  casualties,
  visitors,
  scene,
  net,
  renderer,
  renderLoop,
  gpuScene,
  gpuHands,
  frameStats,
  hands,
  me,
  settings,
  gallery,
  hanger,
  office,
  ride,
  switchFloor,
  climber,
  elevatorPanelOpen,
  confetti,
  sky,
  carried: () => world.carrying,
  emoteWheel,
  emote: world.emote,
  gunMotion,
  wandMotion,
  toggleGun,
  gunTrick,
  wandSpell,
  lumos: () => sidearm.lumos,
};
(window as any).__sound = sound;
(window as any).__notify = notifier;
