import type { FloorDef } from '../building.js';
import { ROOF } from '../../shared/rooftop.js';
import { str } from './validation.js';
import type { WsDomain } from './ws-types.js';
import { arrivalSpot } from './ws-validation.js';

import type { Floor } from '../floor.js';
import type { ClientTransport, ToastAll, Warn } from './runtime-types.js';
import type { FloorNavigation } from './floor-navigation.js';
import type { createFloorState } from './floor-state.js';

interface FloorsDependencies {
  transport: Pick<ClientTransport, 'sendTo' | 'broadcast'>;
  floorState: Pick<ReturnType<typeof createFloorState>, 'floorActivity' | 'floorsChanged' | 'building' | 'floorOf' | 'publishFloors'>;
  navigation: Pick<FloorNavigation, 'goToRoof' | 'goToFloor' | 'closeFloor'>;
  floors: Map<string, Floor>;
  warn: Warn;
  isClosed: () => boolean;
  openFloor: (def: FloorDef) => Floor | undefined;
  toastAll: ToastAll;
}

export function createFloorsHandler({
  transport: { sendTo, broadcast },
  floorState: { floorActivity, floorsChanged, building, floorOf, publishFloors },
  navigation: { goToRoof, goToFloor, closeFloor },
  floors,
  warn,
  isClosed,
  openFloor,
  toastAll,
}: FloorsDependencies) {
  const handleFloors: WsDomain = (action, msg) => {
    const { c, who, done, stop, defer } = action;
    switch (msg.t) {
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
          goToFloor(c, floor, arrivalSpot(msg.at));
          floorsChanged();
        }
        break;
      }
      case 'floor.reorder': {
        if (typeof msg.floor !== 'string' || msg.floor.length > 64 || (msg.before !== null && (typeof msg.before !== 'string' || msg.before.length > 64))) return stop('Invalid floor order');
        const error = building.reorder(msg.floor, msg.before);
        if (error) return stop(error);
        // Reinsert the same live floors in saved order. Default arrivals and every other Map
        // reader must agree with the numbered list, without reopening a floor or its workers.
        for (const def of building.list()) {
          const floor = floors.get(def.id);
          if (!floor) continue;
          floors.delete(def.id);
          floors.set(def.id, floor);
        }
        floorsChanged();
        done();
        break;
      }
      case 'floor.repos':
        void building.repos(msg.refresh === true).then(
          (repos) => sendTo(c, { t: 'floor.repos', repos }),
          (err: Error) => sendTo(c, { t: 'floor.repos', repos: [], error: `Couldn't look for checkouts: ${err.message}` }),
        );
        break;
      case 'floor.folders': {
        const request = str(msg.request, 80);
        const dir = msg.dir === undefined ? undefined : str(msg.dir, 1024);
        void building.folders(dir).then(
          (listing) => sendTo(c, { t: 'floor.folders', request, ...listing }),
          (err: Error) => sendTo(c, { t: 'floor.folders', request, dir: dir ?? '', shown: dir ?? '', git: false, folders: [], error: `Couldn't list folders: ${err.message}` }),
        );
        break;
      }
      case 'floor.branches':
      case 'floor.branch': {
        const floor = floorOf(c);
        if (!floor || floor.id !== msg.floor) return stop('Choose a branch on the floor you are on');
        const reply = (error?: string) => sendTo(c, { t: 'floor.branches', floor: floor.id, request: str(msg.request, 80), ...floor.workers.branchState(), ...(error ? { error } : {}) });
        if (msg.t === 'floor.branches') reply();
        else {
          if (msg.branch !== null && (typeof msg.branch !== 'string' || msg.branch.length > 1024)) return reply('Invalid branch name');
          void floor.workers.selectBranch(msg.branch).then((error) => {
            if (!error) floorsChanged();
            reply(error);
          });
        }
        break;
      }
      case 'floor.add': {
        const dir = str(msg.dir, 1024);
        const finishAdd = (r: FloorDef | string, cloned: boolean) => {
          if (isClosed()) return;
          if (typeof r === 'string') {
            sendTo(c, { t: 'floor.added', dir, error: r });
            return done(r);
          }
          const floor = openFloor(r);
          if (!floor) {
            const error = `Added ${r.name}, but couldn't open its floor — see the office's log`;
            floorsChanged();
            sendTo(c, { t: 'floor.added', dir, error });
            return done(error);
          }
          // Publish the updated floor list before floor.added, so switching to the new floor sees it in store.floors immediately.
          publishFloors();
          console.log(`  ${who} ${cloned ? 'cloned and added' : 'added'} a floor for ${r.repo ?? r.name} (${r.dir})`);
          toastAll(`🛗 New floor: ${r.name}, added by ${who}`);
          sendTo(c, { t: 'floor.added', dir, floor: floor.id });
          done();
        };
        const clone = building.isCloneUrl(dir);
        defer();
        void (clone ? building.cloneAndAdd(dir, who) : building.addFolder(dir, who)).then(
          (r) => finishAdd(r, clone),
          (err: Error) => finishAdd(err.message || "Couldn't add the floor", clone),
        );
        break;
      }
      case 'floor.remove': {
        const id = str(msg.floor, 64);
        const floor = floors.get(id);
        if (!floor || msg.addedAt !== floor.def.addedAt) return stop('That floor has changed. Reopen the floor list and try again.');
        if (floor.cloud.hiring) return stop('Wait for the cloud worker hire to finish before removing this floor.');
        const removed = building.remove(id, who, () => closeFloor(floor, who), floor.openedIdentity);
        if (typeof removed === 'string') return stop(removed);
        console.log(`  ${who} took the ${removed.name} floor off the building (${removed.dir} stays where it is)`);
        done();
        break;
      }
      case 'floor.projectsDir': {
        const err = building.setProjectsDir(str(msg.dir, 1024), who);
        if (err) return stop(err);
        const state = building.projectsDirState();
        broadcast({ t: 'projectsDir', state });
        toastAll(state.custom ? `📁 ${who} moved the workspace folder to ${state.dir}` : `📁 ${who} put the workspace folder back to ${state.dir}`);
        done();
        break;
      }
    }
    action.unanswered();
  };
  return handleFloors;
}
