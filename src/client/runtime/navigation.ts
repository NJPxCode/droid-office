import type * as THREE from 'three';
import { DESK_BY_ID, ELEVATOR, ELEVATOR_CAR, FLOOR, LADDER, SLAB, WALL_HEIGHT, inElevator, roofDrop, streetBelow, type DeskDef } from '../../shared/layout';
import { ORCHESTRATOR_SPOT, missionStand } from '../mission-office';
import type { FloorInfo } from '../../shared/protocol';
import type { store } from '../state';
import type { PlayerController } from '../player';
import { Climber, type Arrival, type Grip, type Way } from '../climb';
import type { buildOffice, Collider, Interactable } from '../world/office';
import { propScene } from '../world/props';
import { buildRooftop, type Rooftop } from '../world/rooftop';
import { ROOF } from '../../shared/rooftop';
import type { Sky } from '../world/sky';
import type { Gallery } from '../world/gallery';
import type { Hanger } from '../hanging';
import type { OfficeSound } from '../sound';
import { closeAllModals, toast } from '../ui/dom';
import { deskApproach, type ApproachPose } from '../approach';
import { facingToward, pitchToward, type CameraPose } from '../automation';
import { wayTo } from '../walkto';
import { installElevatorPanels } from '../world/elevator-panels';
import { installRoofPlanters } from '../world/rooftop-planter';
import { installCityFacades } from '../world/city-facades';
export type NavigationHost = {
  store: typeof store;
  player: PlayerController;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
  office: ReturnType<typeof buildOffice>;
  gallery: Gallery;
  sky: Sky;
  sound: OfficeSound;
  hanger: Hanger;
  readonly trip: boolean;
  travel(floor: string, how: Grip, at: Arrival): void;
  standUp(): void;
  invalidateHint(): void;
  noOutline(root: THREE.Object3D): void;
  skipHiddenMatrixWorld(root: THREE.Object3D): void;
  renderWake(): void;
};
export function createNavigation(host: NavigationHost) {
  const { store, player, camera, scene, office, gallery, sky, sound, hanger, standUp, noOutline, skipHiddenMatrixWorld, renderWake } = host;
  let roof: Rooftop | null = null;
  function theRoof(): Rooftop {
    if (!roof) {
      roof = buildRooftop(office.night, roofFloors());
      const rooftopPlanter = propScene('rooftop-planter');
      if (rooftopPlanter) installRoofPlanters(rooftopPlanter, roof.group);
      const cityFacades = propScene('city-facades');
      if (cityFacades) installCityFacades(cityFacades, roof.group);
      const elevatorPanels = propScene('elevator-panels');
      if (elevatorPanels) installElevatorPanels(elevatorPanels, roof.elevator.group);
      void ((roof.group.visible = false), scene.add(roof.group), noOutline(roof.group), skipHiddenMatrixWorld(roof.group));
    }
    return roof;
  }
  function roofFloors(): number {
    return Math.max(1, builtFloors().length);
  }
  function syncRoof() {
    if (!roof) return;
    const floors = roofFloors();
    roof.setFloors(floors);
    if (upTop) sky.setRoof(true, roofDrop(floors));
  }
  store.on('floors', syncRoof);
  let upTop = false;
  function builtFloors(): FloorInfo[] {
    return store.floors;
  }
  function floorThere(way: Way): FloorInfo | undefined {
    const floors = builtFloors();
    const i = floors.findIndex((f) => f.id === store.floor);
    return i < 0 ? undefined : floors[i + way];
  }
  const climber = new Climber(player, {
    floorThere: (way) => floorThere(way)?.name,
    travel: (way, how, at) => {
      const f = floorThere(way);
      if (f) host.travel(f.id, how, at);
      else climber.abort();
    },
    sound: (kind) => {
      if (kind === 'grab') sound.rung(true);
      else if (kind === 'rung') sound.rung();
      else if (kind === 'bonk') void (sound.bonk(), toast(`🔝 ${store.currentFloor()?.name ?? 'This'} is the top floor — the hatch won't budge`));
    },
    done: () => void host.invalidateHint(),
  });
  office.stack.onHatch = (where, open) => sound.hatch({ x: LADDER.x + 0.3, y: where === 'floor' ? 0 : WALL_HEIGHT, z: LADDER.z }, open);
  function grabLadder() {
    if (host.trip || climber.active) return;
    if (!floorThere(1) && !floorThere(-1)) return toast('No other floors yet — add a project in the elevator', 'warn');
    if (player.seat) standUp();
    if (hanger.active) hanger.cancel();
    if (errand) stopWalking();
    climber.grabLadder();
  }
  function syncStack() {
    const floors = builtFloors();
    const index = floors.findIndex((f) => f.id === store.floor);
    const up = store.floor === ROOF ? undefined : floors[index + 1]?.name;
    const down = index > 0 ? floors[index - 1]?.name : undefined;
    const count = index < 0 ? 1 : floors.length;
    const s = office.stack.state;
    if (s.index === Math.max(0, index) && s.count === count && s.up === up && s.down === down) return;
    void (office.stack.set({ index: Math.max(0, index), count, up, down }), office.setLevel(Math.max(0, index), count), (player.street = streetBelow(index)));
  }
  store.on('floors', syncStack);
  function placeInCar(at?: { x: number; z: number }) {
    const spot = at && inElevator(at.x, at.z) ? at : { x: ELEVATOR.x, z: (ELEVATOR_CAR.minZ + ELEVATOR_CAR.maxZ) / 2 };
    placeAt({ x: spot.x, y: 0, z: spot.z, rotY: 0 });
  }
  function placeAt(at: { x: number; y: number; z: number; rotY: number }) {
    if (player.seat) standUp();
    void (player.pos.set(at.x, at.y, at.z), (player.vy = 0), (player.facing = at.rotY), (player.camYaw = player.facing - Math.PI), (player.lookPitch = -0.08));
  }
  function usable(): Interactable[][] {
    return upTop && roof ? [roof.interactables] : [office.interactables, gallery.interactables];
  }
  let errand: { at: { x: number; z: number }; what: string; pose?: ApproachPose; then: () => void; end?: (why: WalkEnd) => void } | null = null;
  type WalkEnd = 'arrived' | 'cancelled' | 'stuck';
  function stopWalking() {
    const e = errand;
    void ((errand = null), player.stopWalking(), e?.end?.('cancelled'));
  }
  function arrivedAt(pose: ApproachPose) {
    void (stopWalking(), (player.facing = pose.facing), (player.camYaw = pose.facing - Math.PI), (player.lookPitch = pose.lookPitch));
  }
  player.onPathEnd = (why) => {
    if (errand) return errandEnd(why);
  };
  function walkThen(at: { x: number; y?: number; z: number }, what: string, then: () => void, pose?: ApproachPose, end?: (why: WalkEnd) => void) {
    const now = () => void (then(), end?.('arrived'));
    if (upTop || host.trip || climber.active) return now();
    closeAllModals();
    if (player.seat) standUp();
    if (hanger.active) hanger.cancel();
    if (errand) stopWalking();
    const to = { x: at.x, y: at.y ?? 0, z: at.z };
    const path = wayTo(player.pos, to);
    if (!path.length) return now();
    void ((errand = { at, what, pose, then, end }), toast(`🚶 Walking over to ${what}`), player.walkPath(path));
  }
  function errandEnd(why: WalkEnd) {
    const e = errand!;
    errand = null;
    if (why === 'cancelled') return e.end?.(why);
    if (why === 'stuck') toast(`🚧 Couldn't find a way over to ${e.what}, so here it is from where you are`, 'warn');
    else if (e.pose) arrivedAt(e.pose);
    else stopWalking();
    void (e.then(), e.end?.(why));
  }
  function goToDesk(deskId: string) {
    const desk = DESK_BY_ID.get(deskId);
    if (!desk) return;
    void (closeAllModals(), standAt(desk));
    const w = store.workerAtDesk(deskId);
    toast(w ? `You're at ${desk.label}, ${w.name}'s desk` : `You're at ${desk.label}`);
  }
  function standAt(desk: DeskDef) {
    if (player.seat) standUp();
    if (hanger.active) hanger.cancel();
    if (climber.active) climber.abort();
    if (errand) stopWalking();
    const pose = deskApproach(desk);
    void (player.pos.set(pose.at.x, pose.at.y, pose.at.z), (player.vy = 0), (player.facing = pose.facing), (player.camYaw = pose.facing - Math.PI), (player.lookPitch = pose.lookPitch));
  }
  function standAtOrchestrator() {
    if (player.seat) standUp();
    if (hanger.active) hanger.cancel();
    if (climber.active) climber.abort();
    if (errand) stopWalking();
    const pose = missionPose('orchestrator', ORCHESTRATOR_SPOT);
    void (player.pos.set(pose.at.x, pose.at.y, pose.at.z), (player.vy = 0), aimAt(pose), renderWake());
  }
  function missionPose(kind: 'orchestrator' | 'bot', spot: { x: number; z: number }): ApproachPose {
    const { at, face } = missionStand({ kind, x: spot.x, z: spot.z });
    return { at, face, facing: facingToward(at, face), lookPitch: pitchToward({ x: at.x, y: at.y + player.eyeHeight, z: at.z }, face), pitchFixed: false };
  }
  function aimAt(pose: ApproachPose) {
    if (pose.pitchFixed) {
      void ((player.facing = pose.facing), (player.camYaw = pose.facing - Math.PI), (player.lookPitch = pose.lookPitch), player.updateCamera());
      return;
    }
    void ((player.facing = facingToward(player.pos, pose.face)), (player.camYaw = player.facing - Math.PI), player.updateCamera(), (player.lookPitch = pitchToward(camera.position, pose.face)), player.updateCamera());
  }
  function setCamera(pose: CameraPose) {
    void ((player.camYaw = pose.camYaw), (player.lookPitch = pose.lookPitch), (player.facing = pose.camYaw + Math.PI), player.updateCamera(), renderWake());
  }
  function recoverBelowFloor() {
    if (
      !upTop &&
      !host.trip &&
      !climber.active &&
      !hanger.active &&
      !player.seat &&
      store.floor &&
      player.pos.y < -SLAB - 0.05 &&
      player.pos.x > FLOOR.minX &&
      player.pos.x < FLOOR.maxX &&
      player.pos.z > FLOOR.minZ &&
      player.pos.z < FLOOR.maxZ &&
      builtFloors().findIndex((f) => f.id === store.floor) > 0
    )
      if (player.blockedAt(player.pos.x, player.pos.z, 0)) placeInCar();
      else placeAt({ x: player.pos.x, y: 0, z: player.pos.z, rotY: player.facing });
  }
  function trafficInView(): boolean {
    if (upTop) return true;
    const { x, y, z } = player.pos;
    return y < -0.4 ? true : x < FLOOR.minX || x > FLOOR.maxX || z < FLOOR.minZ || z > FLOOR.maxZ;
  }
  function liftOnto(appeared: Collider[]) {
    const p = player.pos;
    for (const c of appeared) if (p.y > -0.1 && p.y < c.top && p.x > c.minX - 0.3 && p.x < c.maxX + 0.3 && p.z > c.minZ - 0.3 && p.z < c.maxZ + 0.3) p.y = c.top;
  }
  return {
    get roof() {
      return roof;
    },
    get upTop() {
      return upTop;
    },
    set upTop(value: boolean) {
      upTop = value;
    },
    get walking() {
      return !!errand;
    },
    builtFloors,
    theRoof,
    roofFloors,
    climber,
    floorThere,
    grabLadder,
    syncStack,
    placeInCar,
    placeAt,
    usable,
    walkThen,
    stopWalking,
    goToDesk,
    standAt,
    standAtOrchestrator,
    missionPose,
    aimAt,
    setCamera,
    recoverBelowFloor,
    trafficInView,
    liftOnto,
  };
}
