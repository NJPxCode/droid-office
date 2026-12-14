import type * as THREE from 'three';
import { floorPalette } from '../../shared/floors';
import { SLAB, STOREY, inElevator, roofDrop } from '../../shared/layout';
import { ROOF, ROOF_NAME } from '../../shared/rooftop';
import type { Arrival, Climber, Grip } from '../climb';
import type { Hanger } from '../hanging';
import type { Net } from '../net';
import type { PlayerController } from '../player';
import type { OfficeSound } from '../sound';
import type { Spot, store } from '../state';
import { $, closeAllModals, modalOpen, toast } from '../ui/dom';
import type { buildOffice, Collider } from '../world/office';
import type { Rooftop } from '../world/rooftop';
import type { Sky } from '../world/sky';
export type FloorTravelHost = {
  store: typeof store;
  player: PlayerController;
  office: ReturnType<typeof buildOffice>;
  camera: THREE.PerspectiveCamera;
  sky: Sky;
  readonly sound: OfficeSound;
  readonly hanger: Hanger;
  readonly climber: Climber;
  readonly roof: Rooftop | null;
  upTop: boolean;
  readonly firstWelcome: boolean;
  readonly walking: boolean;
  far: number;
  builtFloors(): typeof store.floors;
  theRoof(): Rooftop;
  roofFloors(): number;
  placeInCar(at?: { x: number; z: number }): void;
  standUp(): void;
  stopWalking(): void;
  holsterGun(quiet: boolean): void;
  renderWake(): void;
  clearLinkedWorker(): void;
  liftOnto(appeared: Collider[]): void;
  invalidateHint(): void;
  renderProject(): void;
  syncStack(): void;
  showElevator(): void;
  lastSpot(): Spot | null;
  rememberSpot(spot: Spot): void;
  net: Net;
};
export function createFloorTravel(host: FloorTravelHost) {
  const { store, player, office, camera, sky, net, builtFloors, placeInCar } = host;
  function takenAway() {
    closeAllModals();
    if (host.hanger.active) host.hanger.cancel();
    if (host.climber.active) host.climber.abort();
    if (host.walking) host.stopWalking();
    placeInCar();
  }
  function spotHere(): Spot | null {
    if (!store.floor || trip || host.climber.active) return null;
    const at = player.standingSpot() ?? player.pos;
    if (store.floor !== ROOF && at.y < -SLAB - 0.05 && builtFloors().findIndex((f) => f.id === store.floor) > 0) return null;
    const name = store.floor === ROOF ? ROOF_NAME : (store.currentFloor()?.name ?? '');
    return { floor: store.floor, name, x: at.x, y: at.y, z: at.z, facing: player.facing };
  }
  function whereNow(): Spot | null {
    return host.firstWelcome ? host.lastSpot() : spotHere();
  }
  let lastSavedSpotKey = '';
  function saveSpot() {
    const s = spotHere();
    if (!s) return;
    const key = `${s.floor}\0${s.name}\0${s.x}\0${s.y}\0${s.z}\0${s.facing}`;
    if (key === lastSavedSpotKey) return;
    void ((lastSavedSpotKey = key), host.rememberSpot(s));
  }
  function fade(on: boolean, quick = false) {
    void ($('fade').classList.toggle('quick', quick), $('fade').classList.toggle('on', on));
  }
  type TripKind = 'elevator' | 'switch' | Grip;
  let trip: { floor: string; how: TripKind; timer: number } | null = null;
  function lift() {
    return host.upTop && host.roof ? host.roof.elevator : office.elevator;
  }
  function ride(floorId: string) {
    if (trip || floorId === store.floor) return;
    void (host.holsterGun(true), closeAllModals());
    if (host.hanger.active) host.hanger.cancel();
    if (host.climber.active) host.climber.abort();
    const inside = inElevator(player.pos.x, player.pos.z);
    void ((trip = { floor: floorId, how: 'elevator', timer: window.setTimeout(tripFailed, 10_000) }), (player.enabled = false), player.clearKeys(), lift().setOpen(false));
    setTimeout(() => void (fade(true), setTimeout(() => void (placeInCar(inside ? player.pos : undefined), net.send({ t: 'floor.go', floor: floorId })), 320)), inside ? 650 : 0);
  }
  function standingAt(to: string): Arrival {
    const floors = builtFloors();
    const from = floors.findIndex((f) => f.id === store.floor);
    const there = floors.findIndex((f) => f.id === to);
    const below = player.pos.y < -SLAB - 0.05 && from >= 0 && there >= 0;
    return { x: player.pos.x, y: below ? player.pos.y + (from - there) * STOREY : player.pos.y, z: player.pos.z, rotY: player.facing };
  }
  function switchFloor(floorId: string, instant = false) {
    if (floorId === ROOF || (host.upTop && !instant)) return ride(floorId);
    if (trip || floorId === store.floor) return;
    void (host.holsterGun(true), closeAllModals());
    if (host.hanger.active) host.hanger.cancel();
    if (host.climber.active) host.climber.abort();
    if (player.seat) host.standUp();
    if (host.walking) host.stopWalking();
    void ((trip = { floor: floorId, how: 'switch', timer: window.setTimeout(tripFailed, 10_000) }), (player.enabled = false), player.clearKeys());
    if (instant) {
      void (net.send({ t: 'floor.go', floor: floorId, at: standingAt(floorId) }), host.renderWake());
      return;
    }
    void (fade(true, true), setTimeout(() => net.send({ t: 'floor.go', floor: floorId, at: standingAt(floorId) }), 170));
  }
  function travel(floorId: string, how: Grip, at: Arrival) {
    if (trip) return;
    void (host.holsterGun(true), (trip = { floor: floorId, how, timer: window.setTimeout(tripFailed, 10_000) }), fade(true, true), setTimeout(() => net.send({ t: 'floor.go', floor: floorId, at }), 170));
  }
  function tripFailed() {
    const t = trip;
    if (!t) return;
    void ((trip = null), host.clearLinkedWorker(), fade(false));
    if (t.how === 'elevator') lift().setOpen(!!store.floor);
    if (t.how === 'ladder') host.climber.abort();
    player.enabled = !modalOpen();
  }
  function plainFloor(): boolean {
    return !!store.currentFloor()?.plain;
  }
  let painted = -1;
  function paintFloor() {
    host.liftOnto(office.setPlain(plainFloor()));
    const p = store.currentFloor()?.palette ?? 0;
    if (p === painted) return;
    void ((painted = p), office.setLook(floorPalette(p)));
  }
  function setPlace() {
    const up = store.floor === ROOF;
    if (up === host.upTop) return;
    host.upTop = up;
    const r = up ? host.theRoof() : host.roof;
    office.group.visible = !up;
    if (r) r.group.visible = up;
    void ((player.colliders = up ? r!.colliders : office.colliders), sky.setRoof(up, roofDrop(host.roofFloors())), (camera.far = up ? 700 : host.far), camera.updateProjectionMatrix());
    if (host.hanger.active) host.hanger.cancel();
    host.invalidateHint();
  }
  function arrive(how: TripKind | 'back' = trip?.how ?? 'elevator') {
    void (setPlace(), paintFloor(), host.renderProject(), noticeWaiting(), host.syncStack());
    if (trip) void (clearTimeout(trip.timer), (trip = null));
    if (!store.floor) {
      void (office.elevator.setOpen(false), fade(false), (player.enabled = !modalOpen()), host.showElevator());
      return;
    }
    fade(false);
    if (how === 'back') {
      void (lift().setOpen(true), (player.enabled = !modalOpen()));
      return;
    }
    if (how !== 'elevator') {
      player.enabled = !modalOpen();
      if (how === 'ladder') host.climber.arrived();
      return;
    }
    setTimeout(() => void (lift().setOpen(true), host.sound.floorChime(), (player.enabled = !modalOpen())), 450);
  }
  const waitingOn = new Map<string, number>();
  function noticeWaiting() {
    let elsewhere = 0;
    for (const f of store.floors) {
      const before = waitingOn.get(f.id);
      waitingOn.set(f.id, f.waiting);
      if (f.id === store.floor) continue;
      elsewhere += f.waiting;
      if (before !== undefined && f.waiting > before) void (toast(`🙋 A worker on the ${f.name} floor is waiting on someone — take the elevator up`, 'warn'), host.sound.ding('needs_input'));
    }
    const badge = $('floors-waiting');
    void ((badge.textContent = elsewhere ? String(elsewhere) : ''), badge.classList.toggle('hidden', !elsewhere));
    $('project').title = elsewhere ? `${elsewhere} worker${elsewhere === 1 ? '' : 's'} on other floors waiting on someone — click to go there` : 'Floors: go to another project';
  }
  return {
    takenAway,
    spotHere,
    whereNow,
    saveSpot,
    fade,
    lift,
    ride,
    standingAt,
    switchFloor,
    travel,
    tripFailed,
    plainFloor,
    paintFloor,
    setPlace,
    arrive,
    noticeWaiting,
    get trip() {
      return trip;
    },
  };
}
