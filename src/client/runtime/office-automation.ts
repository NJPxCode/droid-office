import * as THREE from 'three';
import { orchestratorWorker } from '../mission';
import type { WorkerInfo } from '../../shared/protocol';
import type { store } from '../state';
import type { PlayerController } from '../player';
import type { buildOffice, Interactable } from '../world/office';
import type { Hanger } from '../hanging';
import { closeAllModals, openModalList } from '../ui/dom';
import { createAutomation } from '../automation';
import { openTerminalFor } from '../ui/terminal';
import type { createSidearm } from './sidearm';
import type { createWorkerScene } from './worker-scene';
import type { createFloorTravel } from './floor-travel';
import type { Settings } from '../state';
import type { createNavigation } from './navigation';
import type { createHudDock } from './hud-dock';
import type { createFrameLoop } from './frame-loop';
import type { createWorldInteraction } from './world-interaction';
export type OfficeAutomationHost = {
  store: typeof store;
  office: ReturnType<typeof buildOffice>;
  player: PlayerController;
  camera: THREE.PerspectiveCamera;
  hanger: Hanger;
  settings: Settings;
  sidearm: ReturnType<typeof createSidearm>;
  floorTravel: Pick<ReturnType<typeof createFloorTravel>, 'trip' | 'ride' | 'switchFloor'>;
  navigation: Pick<ReturnType<typeof createNavigation>, 'roof' | 'upTop' | 'climber' | 'usable' | 'walking' | 'stopWalking' | 'walkThen' | 'aimAt' | 'setCamera'>;
  world: Pick<ReturnType<typeof createWorldInteraction>, 'carrying' | 'standUp' | 'mySeat' | 'pickTarget' | 'use'>;
  hud: Pick<ReturnType<typeof createHudDock>, 'commands' | 'run'>;
  workerScene: Pick<ReturnType<typeof createWorkerScene>, 'workerViews' | 'visitors'>;
  frames: Pick<ReturnType<typeof createFrameLoop>, 'frames' | 'presenterStats' | 'reportStats'>;
  renderWake(): void;
};
export function mountOfficeAutomation(host: OfficeAutomationHost) {
  const { store, office, player, camera, hanger, settings, sidearm, floorTravel, navigation, world, renderWake } = host;
  const { ride, switchFloor } = floorTravel;
  const { climber, usable, stopWalking, walkThen, aimAt, setCamera } = navigation;
  const { standUp, mySeat, pickTarget, use } = world;
  const { workerViews, visitors } = host.workerScene;
  const { gunMotion, wandMotion } = sidearm;
  function centerOf(spot: Interactable): { x: number; y: number; z: number } | null {
    const { roof, upTop } = navigation;
    const root = upTop && roof ? roof.group : office.group;
    let found: THREE.Object3D | null = null;
    const box = new THREE.Box3();
    const partBox = new THREE.Box3();
    const instMat = new THREE.Matrix4();
    const worldMat = new THREE.Matrix4();
    root.traverse((o) => {
      if (!found && o.userData.interact === spot) found = o;
      if (o instanceof THREE.InstancedMesh && Array.isArray(o.userData.instanceInteract)) {
        const list = o.userData.instanceInteract as (Interactable | undefined)[];
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        const geoBox = o.geometry.boundingBox;
        if (!geoBox) return;
        for (let i = 0; i < list.length; i++) {
          if (list[i] !== spot) continue;
          o.getMatrixAt(i, instMat);
          worldMat.multiplyMatrices(o.matrixWorld, instMat);
          box.union(partBox.copy(geoBox).applyMatrix4(worldMat));
        }
      }
    });
    if (found) box.union(partBox.setFromObject(found));
    if (box.isEmpty()) return null;
    const c = box.getCenter(new THREE.Vector3());
    return { x: c.x, y: c.y, z: c.z };
  }
  function missionAgentsNow(): WorkerInfo[] {
    const mc = store.missionControl;
    const o = orchestratorWorker(mc);
    return [...(o ? [o] : []), ...(mc?.bots.map((b) => b.worker) ?? [])];
  }
  const automation = createAutomation({
    context: () => ({ workers: [...store.workers.values()], spots: usable().flat(), floors: store.floors, floor: store.floor, agents: missionAgentsNow() }),
    raw: () => ({
      floor: store.floor,
      floors: store.floors,
      riding: !!floorTravel.trip,
      player: {
        x: player.pos.x,
        y: player.pos.y,
        z: player.pos.z,
        eyeHeight: player.eyeHeight,
        facing: player.facing,
        lookPitch: player.lookPitch,
        seat: player.seat?.seatId ?? null,
        enabled: player.enabled,
        walking: navigation.walking,
        climbing: climber.active,
      },
      camera: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      using: null,
      modals: openModalList(),
      terminal: openTerminalFor(),
      workers: [...store.workers.values()],
      ...(store.missionControl ? { agents: missionAgentsNow() } : {}),
      carrying: world.carrying?.issue ?? null,
      hanging: hanger.active,
      gun: sidearm.gunOut,
      gunMove: sidearm.drawnArm === 'wand' ? wandMotion.doing : gunMotion.doing,
      sidearm: settings.sidearm,
    }),
    busy: () => (floorTravel.trip ? 'riding to another floor' : climber.active ? 'on the ladder: interact("E") gets off it' : !store.floor ? 'not on a floor yet: ride the elevator first' : null),
    blocked: (x, z, y) => player.blockedAt(x, z, y),
    centerOf,
    place: (pose) => {
      closeAllModals();
      if (player.seat) standUp();
      if (hanger.active) hanger.cancel();
      if (climber.active) climber.abort();
      if (navigation.walking) stopWalking();
      void (player.pos.set(pose.at.x, pose.at.y, pose.at.z), (player.vy = 0), aimAt(pose), renderWake());
    },
    aim: (pose) => void (aimAt(pose), renderWake()),
    walk: (at, label, done) => void (walkThen(at, label, () => {}, undefined, done), renderWake()),
    near: () => mySeat() ?? pickTarget(),
    use: (spot, key) => use(spot, key, null, null),
    letGo: () => {
      const why = climber.letGo();
      return renderWake(), why;
    },
    commands: host.hud.commands,
    run: host.hud.run,
    closeAll: closeAllModals,
    ride: (floor) => void (ride(floor), renderWake()),
    teleport: (floor) => switchFloor(floor, true),
    setCamera,
    setHeight: (scale) => void (player.setHeight(scale), renderWake()),
    frames: host.frames.frames,
    presenterStats: host.frames.presenterStats,
    frameStats: host.frames.reportStats,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    visits: () => ({
      visits: store.visits,
      workers: [...store.workers.values()].map((w) => {
        const model = workerViews.get(w.id)?.model;
        return { id: w.id, name: w.name, deskId: w.deskId, visit: visitors.info(w.id), says: model?.saying ?? null };
      }),
    }),
  });
  return ((window as unknown as { office: typeof automation }).office = automation), automation;
}
