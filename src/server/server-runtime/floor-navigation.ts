import { guestFloorIds } from '../../shared/guest-links.js';
import type { Floor } from '../floor.js';
import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';
import { elevatorSpot } from '../../shared/layout.js';
import { ROOF } from '../../shared/rooftop.js';
import type { Client } from './client.js';

import type { ClientTransport, WhiteboardRuntime } from './runtime-types.js';
import type { ThreadWatchHub } from '../thread-watch.js';
import type { RemoteOffice } from '../remote-office.js';
import type { FloorViews } from './floor-views.js';
import type { createFloorState } from './floor-state.js';

/**
 * Closes the terminals a connection had open on the floor it leaves. Mission Control is on every floor: the
 * Orchestrator's stays open through a ride, and still due a snapshot if a slow link was skipping its output.
 */
export function leaveFloorTerminals(c: Pick<Client, 'attached' | 'stale'>) {
  for (const id of c.attached) if (id !== ORCHESTRATOR_ID) c.attached.delete(id);
  for (const id of c.stale) if (id !== ORCHESTRATOR_ID) c.stale.delete(id);
}

interface FloorNavigationDependencies {
  transport: Pick<ClientTransport, 'sendTo'>;
  floorViews: Pick<FloorViews, 'floorView' | 'roofView' | 'screensOf'>;
  whiteboard: Pick<WhiteboardRuntime, 'sendBoard'>;
  floorState: Pick<ReturnType<typeof createFloorState>, 'floorOf' | 'floorsChanged' | 'publishBeforeRemoval' | 'floorActivity'>;
  floors: Map<string, Floor>;
  clients: Map<string, Client>;
  threadWatches: ThreadWatchHub;
  remoteOffice: RemoteOffice;
  missionChanged: () => void;
  joinChat: (c: Client, floor: Floor) => void;
  onFloorRemoved?: (floorId: string) => void;
}

export function createFloorNavigation({
  transport: { sendTo },
  floorViews: { floorView, roofView, screensOf },
  whiteboard: { sendBoard },
  floorState: { floorOf, floorsChanged, publishBeforeRemoval, floorActivity },
  floors,
  clients,
  threadWatches,
  remoteOffice,
  missionChanged,
  joinChat,
  onFloorRemoved,
}: FloorNavigationDependencies) {
  /**
   * Takes `c` to another floor: they get the new floor's everything. They arrive in the
   * elevator, or `at` the spot they came by.
   */
  const goToFloor = (c: Client, floor: Floor, at?: { x: number; y: number; z: number; rotY: number }) => {
    if (c.floor === floor.id) return;
    const left = leave(c, at);
    c.floor = floor.id;
    const spot = left.spot;
    sendTo(c, { t: 'floor.enter', arrival: { floor: floor.id, at: { x: spot.x, y: spot.y, z: spot.z, rotY: spot.rotY }, via: at ? 'requested' : 'elevator' }, ...floorView(floor) });
    screensOf(c, floor);
    sendBoard(c, floor);
    sendTo(c, { t: 'visits', visits: floor.visits.list() });
    joinChat(c, floor);
    floor.arrived(!c.guest);
    if (!c.guest) floor.workers.wakeAll();
    floorsChanged();
  };

  /** Up to the roof, by elevator. */
  const goToRoof = (c: Client) => {
    if (c.floor === ROOF) return;
    const left = leave(c);
    c.floor = ROOF;
    const spot = left.spot;
    sendTo(c, { t: 'floor.enter', arrival: { floor: ROOF, at: { x: spot.x, y: spot.y, z: spot.z, rotY: spot.rotY }, via: 'elevator' }, ...roofView() });
    floorsChanged();
  };

  /** Out to the lobby, where the elevator has nowhere to go: the building's last floor was taken off. */
  const toLobby = (c: Client) => {
    leave(c);
    c.floor = null;
    sendTo(c, { t: 'floor.enter', arrival: { floor: null, via: 'lobby' }, ...floorView(undefined) });
  };

  /**
   * Takes `floor` off the building (already out of floors.json): everyone on it rides the elevator to
   * the next floor, or out to the lobby if it was the last (the roof goes with it), and its workers stop.
   */
  const closeFloor = (floor: Floor, who: string) => {
    const name = floor.def.name;
    const next = [...floors.values()].find((f) => f !== floor);
    // The list without it first, so nobody arrives somewhere (the lobby's panel) that still shows it.
    publishBeforeRemoval(floor);
    for (const c of clients.values()) {
      // A floor or single-worker link reaches nothing outside its scope: move to another open shared floor if any, else wait in the lobby.
      const scoped = !!c.guest && c.guest.session.scope !== 'office';
      if (scoped) {
        if (c.floor === floor.id) {
          const other =
            c.guest!.session.scope === 'floor'
              ? guestFloorIds(c.guest!)
                  .map((id) => (id !== floor.id ? floors.get(id) : undefined))
                  .find((f): f is Floor => !!f)
              : undefined;
          if (other) {
            goToFloor(c, other);
            sendTo(c, { t: 'toast', text: `This floor closed, so you moved to ${other.def.name}.`, level: 'warn' });
          } else {
            toLobby(c);
            sendTo(c, { t: 'toast', text: 'This floor is no longer shared.', level: 'warn' });
          }
        }
        continue;
      }
      if (c.floor === floor.id || (!next && c.floor === ROOF)) {
        if (next) goToFloor(c, next);
        else toLobby(c);
        sendTo(c, { t: 'toast', text: next ? `🛗 ${who} took ${name} off the building, so you rode the elevator to ${next.def.name}` : `🛗 ${who} took ${name}, the last floor, off the building`, level: 'warn' });
      } else sendTo(c, { t: 'toast', text: `🛗 ${who} took ${name} off the building`, level: 'info' });
    }
    for (const w of floor.everyone()) threadWatches?.unwatchWorker(w.id);
    floors.delete(floor.id);
    floorActivity.forget(floor.id);
    onFloorRemoved?.(floor.id);
    remoteOffice.syncWatches();
    floor.shutdown();
    floorsChanged();
    missionChanged();
  };

  /** Off the floor (or the roof) `c` was on, to `at` on the next one, or into its elevator car. */
  const leave = (c: Client, at?: { x: number; y: number; z: number; rotY: number }) => {
    const was = floorOf(c);
    if (was) {
      was.chat.leave(c);
      was.workers.detachAll(c.id);
      was.shell.detach(c.id);
      was.cloud.detachAll(c.id);
      was.changes.unwatchAll(c.id);
    }
    threadWatches?.unwatchClient(c.id, true);
    leaveFloorTerminals(c);
    const spot = at ?? { ...elevatorSpot(), y: 0, rotY: 0 };
    return { spot };
  };

  return { goToFloor, goToRoof, closeFloor, leave };
}

export type FloorNavigation = ReturnType<typeof createFloorNavigation>;
