import * as THREE from 'three';
import { beanbagsOut, DESK_BY_ID, vacantSeats } from '../../shared/layout';
import type { WorkerInfo } from '../../shared/protocol';
import type { VisitKind } from '../../shared/visits';
import { workerActivity, workerPr } from '../../shared/status';
import { forkLinks } from '../../shared/worker-fork';
import { teamLinks } from '../../shared/team';
import { cloudBadge, sshWhere } from '../../shared/factory-cloud';
import { missionWorker } from '../mission';
import { missionBadge, missionLinks, missionTeamBadge, missionView } from '../mission-office';
import { waitingOnSomeone, type DesktopNotifier } from '../notify';
import { groundAt, type PlayerController } from '../player';
import type { OfficeSound } from '../sound';
import type { store, words } from '../state';
import type { modelBadge } from '../ui/models';
import { Worker, type PrBadge } from '../world/character';
import { Laptop } from '../world/laptop';
import { Departures } from '../world/leaving';
import { Visitors } from '../world/visitors';
import { Casualties } from '../world/casualties';
import type { MissionAgentView, MissionRoom } from '../world/mission-control';
import type { TeamLines, TeamLink } from '../world/team-lines';
import { focusTeamKit } from '../world/team-kit';
import { plainLabel } from '../world/toon';
import { sayFor, trimSay } from '../world/visit-path';
import type { buildOffice, Collider, Interactable } from '../world/office';
import type { ScreenGlow } from '../world/sky';
export type WorkerView = { model: Worker; name: string; laptop: Laptop; deskId: string; status: string; acked: boolean; action?: string; heard: boolean; worldReady?: boolean };
export type WorkerSceneHost = {
  scene: THREE.Scene;
  office: ReturnType<typeof buildOffice>;
  store: typeof store;
  player: PlayerController;
  sound: OfficeSound;
  notifier: DesktopNotifier;
  reduceMotion: MediaQueryList;
  mission: MissionRoom;
  teamLines: TeamLines;
  screenGlows: ScreenGlow[];
  screenVisible?: (laptop: Laptop) => boolean;
  readonly lastWandShip: Map<string, number>;
  wandOut(): boolean;
  liftOnto(appeared: Collider[]): void;
  burstOver(deskId: string, count: number): void;
  renderWorkers(): void;
  modelBadge: typeof modelBadge;
  renderWaiting(): void;
  renderTitle(): void;
  renderWake(): void;
  /** Workers may start idle fidgets now. */
  readonly restless: boolean;
  words: typeof words;
};
export function createWorkerScene(host: WorkerSceneHost) {
  const { scene, office, store, player, sound, notifier, reduceMotion, mission, teamLines, screenGlows, words } = host;
  const workerViews = new Map<string, WorkerView>();
  const sentHome = new Set<string>();
  const shotWorkers = new Set<string>();
  const departures = new Departures(
    scene,
    (x, z, y) => groundAt(office.colliders, x, z, y),
    () => arrangeSeats(),
    () => office.stack.state.index > 0,
  );
  const visitors = new Visitors(
    scene,
    (x, z, y) => groundAt(office.colliders, x, z, y),
    (id) => {
      const v = workerViews.get(id);
      const desk = v && office.desks.get(v.deskId);
      return v && desk ? { model: v.model, desk } : undefined;
    },
    () => store.officeNow(),
  );
  const casualties = new Casualties(scene, (x, z, y) => groundAt(office.colliders, x, z, y));
  function syncWorkers() {
    for (const w of store.workers.values()) {
      let v = workerViews.get(w.id);
      const desk = office.desks.get(w.deskId);
      if (!desk) continue;
      if (!v) {
        departures.vacate(w.deskId);
        const model = new Worker(w.name, w.color);
        void (model.setSeat(desk.def.beanbag ? 'beanbag' : 'chair'), desk.seatAnchor.add(model.root), model.setPropSpot(model.root.worldToLocal(desk.group.localToWorld(desk.propSpot.clone()))));
        const original = w.forkedFrom && workerViews.get(w.forkedFrom.workerId);
        if (original && Date.now() - w.createdAt < 5000 && !reduceMotion.matches) model.splitFrom(desk.seatAnchor.worldToLocal(original.model.root.getWorldPosition(new THREE.Vector3())));
        const laptop = new Laptop();
        void (desk.laptopAnchor.add(laptop.root), (desk.chair.rotation.y = 0), (v = { model, name: w.name, laptop, deskId: w.deskId, status: '', acked: true, heard: false }), workerViews.set(w.id, v));
      }
      if (v.status !== w.status || v.acked !== w.acked) {
        if (waitingOnSomeone(w) && v.status !== '' && w.status !== v.status) void (sound.ding(w.status), notifier.alert(w));
        if (w.status === 'done' && (v.status === 'working' || v.status === 'needs_input')) void (v.model.celebrate(), host.burstOver(w.deskId, 40));
        void ((v.status = w.status), (v.acked = w.acked), v.model.setStatus(w.status, waitingOnSomeone(w)));
      }
      void ((v.name = w.name), v.model.setAction(w.action), v.model.setTeam(missionTeamBadge(w)));
      if (v.heard && w.action === 'failing' && v.action !== 'failing') sound.ding('error');
      void ((v.action = w.action), (v.heard = true), v.model.setPr(prBadge(w)), v.model.setLost(!!w.lost), v.model.setTodos(w.kind === 'shell' ? undefined : w.todos));
      const engineBadge = engineOf(w);
      const deskDef = DESK_BY_ID.get(w.deskId);
      const task = w.task ?? (w.cloud ? { name: 'Ready', summary: w.cloud.error ?? 'Waiting for a prompt' } : undefined);
      v.model.setTask(task && w.kind !== 'shell' ? { ...task, summary: workerActivity(w) ?? task.summary, name: engineBadge ? `${engineBadge} · ${task.name}` : task.name } : task);
      if (deskDef) sound.setTyping(w.id, deskDef.x, deskDef.z, w.status === 'working' && (!w.action || w.action === 'edit'));
      const again = w.kind === 'shell' ? 'restart' : 'resume';
      const lost = `🌿 ${w.name}'s worktree was deleted — press E to fix it`;
      const outside = w.cloud ? (w.cloud.error ? `☁ ${w.cloud.error}` : `☁ Running on ${w.cloud.computerName} · E to open`) : w.ssh && `☁ SSH ${sshWhere(w.ssh)} · E for Raw TTY`;
      v.laptop.setPlaceholder(outside ? outside : w.lost ? lost : w.status === 'offline' ? `💤 ${w.name} is asleep — press R to ${again}` : w.status === 'exited' ? `${w.name} exited` : 'booting…');
    }
    for (const [id, v] of workerViews) {
      if (store.workers.has(id)) continue;
      visitors.release(id);
      const desk = office.desks.get(v.deskId);
      if (shotWorkers.has(id)) casualties.ascend(id, v.model, v.laptop, host.wandOut() ? 'spell' : 'blood');
      else if (desk && sentHome.has(id)) departures.add(v.model, v.laptop, desk);
      else void (v.model.root.removeFromParent(), v.laptop.root.removeFromParent(), v.model.dispose(), v.laptop.dispose());
      void (sound.removeTypist(id), host.lastWandShip.delete(id), workerViews.delete(id));
    }
    void (arrangeSeats(), visitors.sync(store.visits), host.renderWorkers(), syncMissionControl());
  }
  function syncMissionControl() {
    void (syncMission(), syncTeamLines(), host.renderWaiting(), notifier.sync(store.workers, (id) => missionWorker(store.missionControl, id)), host.renderTitle());
  }
  function anyWorker(id: string): WorkerInfo | undefined {
    return store.workers.get(id) ?? missionWorker(store.missionControl, id);
  }
  function engineOf(w: WorkerInfo): string | undefined {
    return w.cloud ? cloudBadge(w.cloud) : w.ssh ? `☁ SSH ${sshWhere(w.ssh)}` : w.kind === 'agent' ? host.modelBadge(w.activeModel ?? w.model, w.activeEffort ?? w.effort) : undefined;
  }
  function syncMission() {
    const floorWorkers = [...store.workers.values()];
    const view = missionView(store.missionControl, floorWorkers, { model: engineOf, activity: workerActivity });
    mission.sync(store.missionControl, floorWorkers, view, dressAgent);
  }
  function dressAgent(v: MissionAgentView, w: WorkerInfo) {
    const waiting = !w.remote && waitingOnSomeone(w);
    if (v.status !== w.status || v.acked !== w.acked) {
      if (waiting && v.status !== '' && w.status !== v.status) void (sound.ding(w.status), notifier.alert(w));
      if (w.status === 'done' && (v.status === 'working' || v.status === 'needs_input')) v.model.celebrate();
      void ((v.status = w.status), (v.acked = w.acked), v.model.setStatus(w.status, waiting));
    }
    void (v.model.setAction(w.action), v.model.setTodos(w.todos));
    const engine = w.remote ? 'External bot' : engineOf(w);
    const task = w.task;
    v.model.setTask(task ? { ...task, summary: workerActivity(w) ?? task.summary, name: engine ? `${engine} · ${task.name}` : task.name } : undefined);
  }
  function syncTeamLines() {
    const seat = (deskId: string) => {
      const desk = office.desks.get(deskId);
      if (!desk) return undefined;
      const p = desk.seatAnchor.getWorldPosition(new THREE.Vector3());
      return { x: p.x, y: desk.group.position.y, z: p.z };
    };
    const links: TeamLink[] = [];
    for (const l of teamLinks(store.workers.values())) {
      const from = seat(l.lead.deskId);
      const to = seat(l.member.deskId);
      if (from && to) links.push({ from, to, color: l.accent, team: l.team, moving: l.moving });
    }
    for (const { source, twin } of forkLinks(store.workers.values())) {
      const from = seat(source.deskId);
      const to = seat(twin.deskId);
      if (from && to) links.push({ from, to, color: twin.color, team: `fork:${source.id}`, moving: twin.status === 'working' });
    }
    void (links.push(...missionLinks(store.missionControl, [...store.workers.values()], seat)), teamLines.set(links));
  }
  let focusedTeam: string | null = null;
  function focusTeam(it: Interactable | null) {
    const agent = it?.agentId ? anyWorker(it.agentId) : undefined;
    const w = it?.deskId ? store.workerAtDesk(it.deskId) : undefined;
    const badge = agent ? missionBadge(agent, store.workers.values()) : w?.team;
    const id = badge?.id ?? (w ? `fork:${w.forkedFrom?.workerId ?? w.id}` : null);
    if (id === focusedTeam) return;
    void ((focusedTeam = id), teamLines.focus(id), focusTeamKit(badge));
  }
  function arrangeSeats() {
    const free = vacantSeats(store.workers.values(), (id) => departures.seated(id));
    host.liftOnto(office.setBeanbags(beanbagsOut((id) => !free.has(id))));
  }
  function prBadge(w: WorkerInfo): PrBadge | undefined {
    const pr = workerPr(w, store.pulls.items);
    if (!pr) return undefined;
    const { pr: kind, ref } = words();
    return { state: pr.state, label: `${pr.state === 'open' ? '🔀' : '🎉'} ${kind} ${ref(pr.number)} ${pr.state}` };
  }
  const paintPrs = () => {
    for (const [id, v] of workerViews) {
      const w = store.workers.get(id);
      if (w) v.model.setPr(prBadge(w));
    }
  };
  const SAY_CHIP: Record<VisitKind, string> = { tell: 'TELLS', ask: 'ASKS', handoff: 'HANDS OFF' };
  function sayVisit() {
    const said = store.lastSay;
    const view = said && workerViews.get(said.worker);
    if (!said || !view) return;
    const text = trimSay(said.text);
    if (!text) return;
    const visit = store.visits.find((v) => v.id === said.visit);
    const how = !visit ? 'SAYS' : said.worker === visit.visitor ? SAY_CHIP[visit.kind] : 'REPLIES';
    const name = plainLabel(store.workers.get(said.worker)?.name ?? '').toUpperCase();
    const chip = name ? `${name} ${how}` : how;
    const other = visit && (said.worker === visit.visitor ? visit.host : visit.visitor);
    if (other) workerViews.get(other)?.model.hush(said.visit);
    void (view.model.speak(text, chip, said.visit, sayFor(text)), host.renderWake());
  }
  function workerMoving(): boolean {
    for (const v of workerViews.values()) if (v.model.animating) return true;
    return departures.hasLeavers || casualties.active || visitors.moving || mission.animating;
  }
  const workerPos = new THREE.Vector3();
  function fidgeting(): boolean {
    for (const v of workerViews.values()) if (v.model.fidgeting) return true;
    for (const v of mission.views.values()) if (v.model.fidgeting) return true;
    return false;
  }
  function enliven(model: Worker, camPos: THREE.Vector3) {
    void ((model.still = reduceMotion.matches), (model.restless = host.restless), (model.watcher = model.held ? camPos : null));
  }
  function updateWorkers(dt: number, t: number, camPos: THREE.Vector3): number {
    let screens = 0;
    visitors.update(dt);
    for (const [id, v] of workerViews) {
      const desk = DESK_BY_ID.get(v.deskId)!;
      if (!v.worldReady || v.model.animating || visitors.moving) void (v.model.root.getWorldPosition(workerPos), (v.worldReady = true));
      else workerPos.setFromMatrixPosition(v.model.root.matrixWorld);
      const d = workerPos.distanceTo(player.pos);
      void ((v.model.held = d < (v.model.held ? HOLD_LEAVE : HOLD_NEAR)), (workerPos.y += WORKER_HEAD), v.model.seenFrom(workerPos.distanceTo(camPos)), enliven(v.model, camPos), v.model.update(dt, t));
      const screenVisible = host.screenVisible ? host.screenVisible(v.laptop) : true;
      v.laptop.update(dt, store.screens.get(id), Math.hypot(desk.x - camPos.x, desk.z - camPos.z), screenVisible);
      const glow = (screenGlows[screens] ??= { pos: new THREE.Vector3(), dir: new THREE.Vector3(), power: 0 });
      glow.power = v.laptop.glow(glow.pos, glow.dir);
      if (glow.power > 0.01) screens++;
    }
    return screens;
  }
  function updateMission(dt: number, t: number, camPos: THREE.Vector3) {
    for (const v of mission.views.values()) {
      const d = v.model.root.getWorldPosition(workerPos).distanceTo(player.pos);
      void ((v.model.held = d < (v.model.held ? HOLD_LEAVE : HOLD_NEAR)), (workerPos.y += WORKER_HEAD), v.model.seenFrom(workerPos.distanceTo(camPos)), enliven(v.model, camPos), v.model.update(dt, t));
    }
    mission.update(reduceMotion.matches ? 0 : dt);
  }
  return {
    workerViews,
    sentHome,
    shotWorkers,
    departures,
    visitors,
    casualties,
    syncWorkers,
    syncMissionControl,
    anyWorker,
    engineOf,
    focusTeam,
    arrangeSeats,
    prBadge,
    paintPrs,
    sayVisit,
    workerMoving,
    fidgeting,
    updateWorkers,
    updateMission,
  };
}
export const WORKER_HEAD = 1.6;
const HOLD_NEAR = 4;
const HOLD_LEAVE = 5;
