import type { Floor } from '../floor.js';
import { STREAM } from '../../shared/jukebox.js';
import { str } from './validation.js';
import type { WsDomain } from './ws-types.js';
import type { WhiteboardPresenter } from './whiteboard-present.js';
import { COLOR_RE } from './ws-validation.js';

import type { ClientTransport, ToastAll, ToastFloor, Warn, FloorOf, WhiteboardRuntime, Automation } from './runtime-types.js';
import type { Jukebox } from '../jukebox.js';

interface WorldDependencies {
  transport: Pick<ClientTransport, 'toFloor' | 'broadcast'>;
  whiteboard: Pick<WhiteboardRuntime, 'sendBoard' | 'applyBoard' | 'pingWorker'>;
  whiteboardPresent: Pick<WhiteboardPresenter, 'receive'>;
  jukebox: Jukebox;
  floorOf: FloorOf;
  floors: Map<string, Floor>;
  warn: Warn;
  toastFloor: ToastFloor;
  toastAll: ToastAll;
  automation: Automation;
}

export function createWorldHandler({ transport: { toFloor, broadcast }, whiteboard: { sendBoard, applyBoard, pingWorker }, whiteboardPresent, jukebox, floorOf, floors, warn, toastFloor, toastAll, automation }: WorldDependencies) {
  const decorChanged = (floor: Floor) => toFloor(floor, { t: 'decor', items: floor.decor.list() });
  const jukeboxChanged = () => broadcast({ t: 'jukebox', state: jukebox.state() });

  const handleWorld: WsDomain = (action, msg) => {
    const { c, who, here, done, stop, auditOutcome } = action;
    switch (msg.t) {
      case 'chat.send':
      case 'chat.typing': {
        const room = floorOf(c)?.chat;
        if (!c.dashboard || !room || c.floor !== msg.floor) return done('Join this floor before chatting.');
        if (msg.t === 'chat.send') return done(room.post(c, msg));
        room.typing(c, msg.typing === true);
        return done();
      }
      case 'profile': {
        // Display provenance only (see Client.peer).
        const name = str(msg.name, 24).trim();
        if (name) c.peer.name = name;
        if (COLOR_RE.test(msg.color)) c.peer.color = msg.color;
        break;
      }
      case 'gong': {
        const floor = floorOf(c);
        const now = Date.now();
        if (!floor || now - c.lastGongAt < 500) break;
        c.lastGongAt = now;
        toFloor(floor, { t: 'gong', why: 'hit', by: who });
        break;
      }
      case 'whiteboard.apply':
        applyBoard(c, str(msg.floor, 64), msg.envelope, auditOutcome());
        break;
      case 'whiteboard.sync': {
        const floor = floors.get(str(msg.floor, 64));
        if (floor) sendBoard(c, floor);
        else warn(c, 'That floor is no longer in the building');
        break;
      }
      case 'whiteboard.ping':
        pingWorker(c, msg, auditOutcome());
        break;
      case 'whiteboard.receipt':
        whiteboardPresent.receive(c, msg);
        break;
      case 'decor.add': {
        const floor = here();
        if (!floor) break;
        const d = floor.decor.add(msg.decor, who);
        if (typeof d === 'string') return stop(d);
        decorChanged(floor);
        toastFloor(floor, `🖼️ ${who} hung ${d.title ? `“${d.title}”` : 'a picture'}`);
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
        if (!floor) break;
        const d = floor.decor.remove(str(msg.id, 32));
        if (!d) break;
        decorChanged(floor);
        toastFloor(floor, `${who} took down ${d.title ? `“${d.title}”` : 'a picture'}`);
        break;
      }
      case 'jukebox.play': {
        const r = jukebox.play({ track: msg.track, url: msg.url }, who);
        if ('error' in r) return stop(r.error);
        if (!r.changed) break;
        jukeboxChanged();
        toastAll(jukebox.state().track === STREAM ? `📻 ${who} tuned the jukebox to ${jukebox.title()}` : `🎵 ${who} put on “${jukebox.title()}”`);
        break;
      }
      case 'jukebox.skip': {
        jukebox.skip(who);
        jukeboxChanged();
        toastAll(`⏭️ ${who} skipped to “${jukebox.title()}”`);
        break;
      }
      case 'jukebox.stop': {
        if (!jukebox.stop(who)) break;
        jukeboxChanged();
        toastAll(`🔇 ${who} turned the jukebox off`);
        break;
      }
      case 'automation.result':
        automation.answer(c, msg);
        break;
    }
    action.unanswered();
  };
  return handleWorld;
}
