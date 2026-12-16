import * as THREE from 'three';
import { SEATING_BY_ID } from '../../shared/layout';
import { orchestratorAwake } from '../mission-office';
import type { CarriedIssue, GhIssue, GongWhy } from '../../shared/protocol';
import { isBusy } from '../../shared/status';
import { isTyping } from '../player';
import type { Interactable } from '../world/office';
import type { BoardSpot } from '../world/board-layout';
import { restartOrchestrator, stopOrchestrator } from '../ui/orchestrator';
import { $, closeAllModals, modalOpen, onModalChange, readingNow, toast } from '../ui/dom';
import { openOfficeShell } from '../ui/terminal';
import { worktreePref } from '../ui/prompt';
import { issuePrompt, openBoard } from '../ui/boards';
import { openTicket } from '../ui/jira';
import { openIssue } from '../ui/pull';
import { rememberedChoice } from '../ui/models';
import { openWhiteboard } from '../ui/whiteboard';
import type { AutomationKey } from '../automation';
import type { Hint, WorldInteractionHost } from './world-interaction/types';
import { aimedAt, cantTakeCard, CROSSHAIR, freePlace, noteUnder, pickProximityTarget, rAction, runUnder as runUnderAim, spotUnder } from './world-interaction/targeting';
import { carryHint, climbHint, gunHint, hangHint, hintFor } from './world-interaction/hints';
import { burstOver as burstOverConfetti, ceilingOver, CONFETTI_DENSITY, floorArea, triggerDanceParty, triggerGongRang } from './world-interaction/celebration';
import { createEmoteControls } from './world-interaction/emotes';
export type { WorldInteractionHost } from './world-interaction/types';
export function createWorldInteraction(host: WorldInteractionHost) {
  const { store, net, player, canvas, hands, me, confetti, sound, hanger, sidearm, navigation, showJukebox, renderWake } = host;
  const { climber, usable, grabLadder, stopWalking } = navigation;
  const { openShell, promptAtDesk, openWorkerTerminal, hireAtDesk, openWorkerChanges, resumeWorker, killWorker, pullRequestFor, showBot, showOrchestrator, openOrchestratorTerminal, boardActions, officeIsFull, hire } = host.workers;
  const { focusTeam } = host.workerScene;
  const { issuesTex, pipelinesTex, renderIssuesBoard } = host.wallBoards;
  const { showElevator, showComputers, showPipelines, showCi, showBookshelf } = host.windows;
  const { holsterGun, shotCharge, clearChargeFeedback, cancelShotCharge, fireGun } = sidearm;
  let carrying: CarriedIssue | null = null;
  function interact(target: Interactable | null, key: AutomationKey, note = aimedNote, spot = aimedSpot) {
    if (!target) return;
    if (target.kind !== 'issues') void ((note = null), (spot = null));
    if (key === 'E' && carrying && dropCard(target, carrying, note)) return;
    if (useSpot(spot, key)) return;
    if (target.kind === 'desk' && target.deskId) {
      const w = store.workerAtDesk(target.deskId);
      if (key === 'B' && !w) return openShell(target.deskId);
      if (key === 'P') return promptAtDesk(target.deskId);
      if (key === 'E') return w ? openWorkerTerminal(w.id) : hireAtDesk(target.deskId);
      if (key === 'C' && w) return openWorkerChanges(w.id);
      if (key === 'X' && w) return killWorker(w.id);
      if (key === 'O' && w) return pullRequestFor(w);
      return;
    }
    if (target.kind === 'orchestrator') return useOrchestrator(key);
    if (target.kind === 'bot' && target.agentId) {
      if (key === 'E') showBot(target.agentId);
      return;
    }
    if (note && key === 'E') return pickUp(note);
    if (note && key === 'O') return openIssue(note, net, boardActions());
    if (key !== 'E') return;
    if (openPane(target, aimedRun)) return;
    if (target.kind === 'seat' && target.seatId) useSeat(target.seatId);
    else if (target.kind === 'gong') hitGong();
    else if (target.kind === 'ladder') grabLadder();
  }
  function useOrchestrator(key: AutomationKey) {
    if (key === 'E') return showOrchestrator();
    if (key === 'O') return openOrchestratorTerminal();
    const w = orchestratorAwake(store.missionControl);
    if (key === 'X' && w && isBusy(w.status)) stopOrchestrator(net, w.name);
  }
  function openPane(target: Interactable, runId?: number): boolean {
    if (target.off) return false;
    if (target.kind === 'elevator') showElevator();
    else if (target.kind === 'issues') openBoard('issues', net, boardActions(), issuesTex.tab);
    else if (target.kind === 'pulls') openBoard('pulls', net, boardActions());
    else if (target.kind === 'computers') showComputers();
    else if (target.kind === 'actions') showPipelines(runId !== undefined ? { runId } : {});
    else if (target.kind === 'ci') showCi();
    else if (target.kind === 'whiteboard') openWhiteboard(net);
    else if (target.kind === 'jukebox') showJukebox();
    else if (target.kind === 'bookshelf') showBookshelf();
    else if (target.kind === 'decor' && target.decorId) hanger.view(target.decorId);
    else return false;
    return true;
  }
  function setCarrying(card: CarriedIssue | null) {
    if ((card?.issue ?? 0) === (carrying?.issue ?? 0)) return;
    if (card) holsterGun(true);
    void ((carrying = card), me.carry(card), hands.carry(card), renderIssuesBoard(), (hintKey = ''));
  }
  function pickUp(it: GhIssue) {
    closeAllModals();
    if (carrying?.issue === it.number) return;
    if (carrying) toast(`📌 #${carrying.issue} went back on the board`);
    void (setCarrying({ issue: it.number, title: it.title }), sound.paper(), toast(`✋ You took #${it.number} off the board: take it to an empty desk or a worker and press E`));
  }
  function putBack() {
    if (!carrying) return;
    void (toast(`📌 #${carrying.issue} is back on the board`), setCarrying(null), sound.paper());
  }
  function dropCard(it: Interactable, card: CarriedIssue, note: GhIssue | null): boolean {
    if (it.kind === 'issues') {
      if (note) pickUp(note);
      else putBack();
      return true;
    }
    const prompt = issuePrompt({ number: card.issue, title: card.title });
    if (it.kind !== 'desk' || !it.deskId) return false;
    const w = store.workerAtDesk(it.deskId);
    const why = w ? cantTakeCard(w) : '';
    if (why) toast(why, 'warn');
    else if (w) void (net.send({ t: 'worker.prompt', workerId: w.id, prompt, issue: card.issue }), putDown());
    else if (!officeIsFull()) {
      const { model, effort } = rememberedChoice(`desk:${it.deskId}`);
      void (hire(it.deskId, prompt, !!store.project?.branch && worktreePref(), model, effort, card.issue), putDown());
    }
    return true;
  }
  function putDown() {
    void (setCarrying(null), sound.paper());
  }
  function useSeat(seatId: string) {
    const seat = SEATING_BY_ID.get(seatId);
    if (!seat) return;
    if (player.seat?.seatId === seatId) {
      if (seat.shell) openOfficeShell(net);
      else standUp();
      return;
    }
    sitOn(seatId);
  }
  function sitOn(seatId: string): boolean {
    const seat = SEATING_BY_ID.get(seatId);
    if (!seat) return false;
    const place = freePlace(seat, player.pos);
    return !place ? (toast(`No room on that ${seat.label.replace(/^\S+ /, '').toLowerCase()} right now`, 'warn'), false) : (player.sit(place), me.sit(place.hips), true);
  }
  function standUp() {
    void (player.stand(), gotUp());
  }
  function gotUp() {
    me.sit(null);
  }
  player.onStand = gotUp;
  function mySeat(): Interactable | null {
    const id = player.seat?.seatId;
    return (id && usable()[0].find((it) => it.kind === 'seat' && it.seatId === id)) || null;
  }
  let lastHit = 0;
  function hitGong() {
    const now = performance.now();
    if (now - lastHit < 500) return;
    void ((lastHit = now), net.send({ t: 'gong' }));
  }
  const burstOver = (deskId: string, n: number) => burstOverConfetti(confetti, deskId, n);
  const danceParty = () => triggerDanceParty(host);
  let gongStruckAt = 0;
  function gongRang(why: GongWhy, pr?: number) {
    void ((gongStruckAt = performance.now()), triggerGongRang(host, why, pr));
  }
  let target: Interactable | null = null;
  let hintKey = '';
  const pickTarget = () => pickProximityTarget(player.pos, usable);
  function applyHint(el: HTMLElement, hint: Hint, keyStr = hint.k) {
    if (keyStr === hintKey) return;
    void ((hintKey = keyStr), el.replaceChildren(...hint.parts()), el.classList.remove('hidden'));
  }
  function renderHint() {
    const el = $('hint');
    if (hanger.active && !modalOpen()) return applyHint(el, hangHint(hanger));
    if (climber.active && !modalOpen()) {
      const hint = climbHint(navigation);
      if (hint) applyHint(el, hint);
      return;
    }
    if (sidearm.gunOut && !modalOpen()) return applyHint(el, gunHint(sidearm, rAction(target, store, sidearm.drawnArm)?.label));
    if ((!target && !carrying) || modalOpen()) {
      if (hintKey || !el.classList.contains('hidden')) void (el.classList.add('hidden'), (hintKey = ''));
      return;
    }
    const ctx = { host, aimedNote, aimedSpot, aimedRun };
    const hint = carrying ? carryHint(carrying, target, ctx) : hintFor(target!, ctx);
    applyHint(el, hint, `${target?.kind}${target?.deskId ?? ''}|${carrying?.issue ?? ''}|${hint.k}`);
  }
  let crossKey = '';
  const finePointer = window.matchMedia('(pointer: fine)').matches;
  function renderCrosshair() {
    const show = !modalOpen();
    const free = show && finePointer && player.canLock && !player.locked;
    const k = `${show}|${!!target}|${free}|${relookOnKey}|${sidearm.gunOut}`;
    if (k === crossKey) return;
    crossKey = k;
    const el = $('crosshair');
    void (el.classList.toggle('hidden', !show), el.classList.toggle('on', !!target), el.classList.toggle('armed', sidearm.gunOut), el.classList.toggle('free', free));
    el.querySelector('.look-hint')!.textContent = relookOnKey ? 'Press a key or click to look around' : 'Click to look around';
  }
  function reach() {
    void (hands.reach(), me.reach());
  }
  const { emote, emoteWheel, emoteKey } = createEmoteControls(host);
  function use(it: Interactable | null, key: AutomationKey, note = aimedNote, spot = aimedSpot): boolean {
    if (key === 'R') {
      const action = rAction(it, store, sidearm.gunOut ? sidearm.drawnArm : null);
      if (!action) return false;
      if (action.kind === 'reload') {
        emoteWheel.close();
        sidearm.gunTrick('reload');
        return false;
      }
      reach();
      if (action.kind === 'resume') resumeWorker(action.worker);
      else restartOrchestrator(net);
      return true;
    }
    if (!it) return false;
    void (reach(), interact(it, key, note, spot));
    return true;
  }
  function hangingKey(code: string): boolean {
    switch (code) {
      case 'Escape':
      case 'KeyF':
        hanger.cancel();
        return true;
      case 'KeyE':
      case 'Enter':
        reach();
        hanger.place();
        return true;
      case 'BracketLeft':
      case 'Minus':
        hanger.resize(-1);
        return true;
      case 'BracketRight':
      case 'Equal':
        hanger.resize(1);
        return true;
    }
    return false;
  }
  let relookOnKey = false;
  let pressedMouse = false;
  function mountControls() {
    void (window.addEventListener('pointerdown', () => (pressedMouse = true), true), window.addEventListener('keydown', () => (pressedMouse = false), true));
    onModalChange((open) => {
      void ((player.enabled = !open), player.clearKeys());
      const reading = readingNow();
      void (me.read(reading), hands.read(reading));
      if (open && navigation.walking && !host.trip) stopWalking();
      if (open) {
        emoteWheel.close();
        if (finePointer) player.yieldMouse();
        else player.unlock();
        $('hint').classList.add('hidden');
      } else setTimeout(backToGame, 0);
      hintKey = '';
    });
    document.addEventListener('pointerlockchange', () => {
      if (player.locked) relookOnKey = false;
    });
  }
  function backToGame() {
    if (modalOpen()) return;
    if (!isTyping()) canvas.focus({ preventScroll: true });
    if (!player.canLock || player.hasMouse) return;
    void (player.lock(pressedMouse), (relookOnKey = true));
  }
  const raycaster = new THREE.Raycaster();
  const runUnder = (aim: { it: Interactable; hit: THREE.Intersection } | null) => runUnderAim(aim, host);
  function useSpot(spot: BoardSpot | null, key: AutomationKey): boolean {
    if (!spot || (key !== 'E' && key !== 'O')) return false;
    if (spot.kind === 'tab') {
      if (key !== 'E') return false;
      if (issuesTex.tab !== spot.tab) void (issuesTex.setTab(spot.tab), renderIssuesBoard(), sound.paper());
      return true;
    }
    const t = store.jiraBoard?.items.find((x) => x.key === spot.key);
    return !t ? false : (openTicket(t, boardActions()), true);
  }
  let aimedNote: GhIssue | null = null;
  let aimedRun: number | undefined;
  let aimedSpot: BoardSpot | null = null;
  player.onPress = () => (modalOpen() || emoteWheel.isOpen || !sidearm.gunOut ? false : (shotCharge.begin(performance.now()), renderWake(), true));
  player.onRelease = () => {
    const shot = shotCharge.release(performance.now());
    clearChargeFeedback();
    if (!shot || !sidearm.gunOut || modalOpen() || emoteWheel.isOpen) return cancelShotCharge();
    fireGun(shot.superShot);
  };
  player.onCancelPress = cancelShotCharge;
  player.onClick = () => {
    if (modalOpen()) return;
    if (emoteWheel.isOpen) return emoteWheel.click();
    if (sidearm.gunOut) return;
    if (hanger.active) {
      void (reach(), hanger.place());
      return;
    }
    reach();
    if (target) interact(target, 'E');
  };
  function updateTarget() {
    void ((aimedNote = null), (aimedSpot = null), (aimedRun = undefined));
    if (modalOpen() || hanger.active || climber.active) target = null;
    else {
      const aim = aimedAt(raycaster, host, CROSSHAIR);
      target = aim?.near ? aim.it : mySeat();
      if (aim?.near) void ((aimedNote = noteUnder(aim, host)), (aimedSpot = spotUnder(aim, host)), (aimedRun = runUnder(aim)));
    }
    void (focusTeam(target), issuesTex.lift(aimedNote?.number ?? null), issuesTex.hover(aimedSpot), pipelinesTex.hover(aimedRun ?? null), renderHint(), renderCrosshair());
  }
  return {
    get carrying() {
      return carrying;
    },
    get target() {
      return target;
    },
    get relookOnKey() {
      return relookOnKey;
    },
    get gongStruckAt() {
      return gongStruckAt;
    },
    invalidateHint: () => void (hintKey = 'stale'),
    standUp,
    setCarrying,
    pickUp,
    putBack,
    mySeat,
    pickTarget,
    reach,
    use,
    updateTarget,
    mountControls,
    hangingKey,
    emoteKey,
    emote,
    emoteWheel,
    raycaster,
    crosshair: CROSSHAIR,
    runUnder,
    openPane,
    gongRang,
    burstOver,
    danceParty,
    ceilingOver,
    confettiDensity: CONFETTI_DENSITY,
    floorArea,
  };
}
