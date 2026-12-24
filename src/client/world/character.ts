import * as THREE from 'three';
import type { TeamBadge, TodoProgress, WorkerAction, WorkerStatus, WorkerTask } from '../../shared/protocol';
import { isAsleep } from '../../shared/status';
import { isSharedGeometry } from './character/crew-kit';
import { emoteEnvelope, Person, type Pose, REACH_TIME, reachCurve } from './character/person';
import { boxOfStuff, globe, papers } from './character/props';
import {
  ACT_MIN,
  type Act,
  buildWorkerBubble,
  CHIP_BG,
  DESPAIR_MIN,
  ease,
  type PrBadge,
  popIn,
  SPEECH_SCALE,
  STANCE_KEYS,
  STATUS_BULB,
  type Stance,
  stanceOf,
  TWIRL_TIME,
  type VisitPose,
  WAIT_CYCLE,
  WAIT_HOPS,
  type WorkerSeat,
} from './character/stances';
import {
  BROW_LOCAL_L,
  BROW_LOCAL_R,
  buildProceduralWorkerRig,
  FADE_FAR,
  FADE_NEAR,
  fillWorkerModel,
  getWorkerModel,
  LEVITATE_HEIGHT,
  LEVITATE_TIME,
  labelFade,
  PUPIL_LOCAL_L,
  PUPIL_LOCAL_R,
  parseWorker,
  registerWaitingWorker,
  setTeamKit,
  setWorkerModel,
  unregisterWaitingWorker,
  WORKER_PIVOTS,
  workerReady,
} from './character/worker-model';
import { WorkerLife, type WorkerFidgetId } from './character/worker-life';
import { applyWorkerLegs, applyWorkerStride, DANCE, type DancingState, type LeavingState, resetWorkerLimbs, type Stage, stepWorkerBoogie, stepWorkerCarry, type WorkerMotionRig } from './character/worker-motion';
import { TeamKit } from './team-kit';
import { cardSprite, disposeSprite, textSprite, toonUnique } from './toon';
export { emoteEnvelope, FADE_FAR, FADE_NEAR, isSharedGeometry, LEVITATE_HEIGHT, LEVITATE_TIME, labelFade, Person, parseWorker, REACH_TIME, reachCurve, STATUS_BULB, setTeamKit, setWorkerModel, WORKER_PIVOTS, workerReady };
export type { Pose, PrBadge, Stage, VisitPose, WorkerSeat };
const eyes = new THREE.Vector3();
export class Worker {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  private skinMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>;
  private chassis = new THREE.Group();
  private rotor = new THREE.Group();
  readonly head = new THREE.Group();
  private headShell = new THREE.Group();
  private bulb: { mat: THREE.MeshToonMaterial; mesh: THREE.Mesh };
  readonly armL = new THREE.Group();
  readonly armR = new THREE.Group();
  private upperArmL = new THREE.Group();
  private upperArmR = new THREE.Group();
  readonly forearmL = new THREE.Group();
  readonly forearmR = new THREE.Group();
  readonly thighL = new THREE.Group();
  readonly thighR = new THREE.Group();
  private upperLegL = new THREE.Group();
  private upperLegR = new THREE.Group();
  readonly shinL = new THREE.Group();
  readonly shinR = new THREE.Group();
  private lowerLegL = new THREE.Group();
  private lowerLegR = new THREE.Group();
  readonly footL = new THREE.Group();
  readonly footR = new THREE.Group();
  private bubble: THREE.Sprite | null = null;
  private bubbleKey = '';
  private bubbleIsCard = false;
  private task: WorkerTask | undefined;
  private todos: TodoProgress | undefined;
  private pr: PrBadge | undefined;
  private lost = false;
  private nameTag: THREE.Sprite | null = null;
  private kit = new TeamKit();
  private teamAccent: string | undefined;
  private labelAlpha = 1;
  private name = '';
  private eyeMeshes: [THREE.Mesh, THREE.Mesh];
  private pupilGroups: [THREE.Group, THREE.Group];
  private browMeshes: [THREE.Mesh, THREE.Mesh];
  private mouthMesh: THREE.Mesh;
  private blinkAt = Math.random() * 4;
  private phase = Math.random() * Math.PI * 2;
  private asleep = false;
  status: WorkerStatus = 'starting';
  bouncing = false;
  held = false;
  private bounceT = 0;
  private spawnT = 0;
  private split: { from: THREE.Vector3; t: number } | null = null;
  private cheerT = 0;
  private dancing: DancingState | null = null;
  private levitating: number | null = null;
  private leaving: LeavingState | null = null;
  private dead = false;
  walking = false;
  visitPose: VisitPose | null = null;
  private seat: WorkerSeat = null;
  private sitK = 0;
  private speech: { sprite: THREE.Sprite; text: string; visit: string; left: number } | null = null;
  get animating(): boolean {
    if (this.dead) return false;
    return (
      this.walking ||
      this.visitPose !== null ||
      this.speech !== null ||
      this.walkBlend > 0 ||
      this.spawnT < 1 ||
      this.split !== null ||
      !!this.dancing ||
      this.levitating !== null ||
      !!this.leaving ||
      this.cheerT > 0 ||
      this.twirlT >= 0 ||
      Math.abs(this.wantSit() - this.sitK) > 1e-3 ||
      this.status === 'working' ||
      this.status === 'needs_input' ||
      this.acts.size > 1 ||
      (this.bouncing && (!this.held || this.bounceT > 0))
    );
  }
  private nextAction: WorkerAction | undefined;
  private action: WorkerAction | undefined;
  private actionT = 0;
  private acts = new Map<Act, number>();
  private stance = {} as Stance;
  private blend = {} as Stance;
  private waitT = 0;
  private turnY = 0;
  private twirlT = -1;
  private papers: ReturnType<typeof papers>;
  private globe: ReturnType<typeof globe>;
  private spot = new THREE.Vector3(-1, 1.1, 1.3);
  private skin: THREE.MeshToonMaterial;
  private stride = 0;
  private walkBlend = 0;
  private sitPose = { y: 0, z: 0, lean: 0 };
  private life = new WorkerLife();
  private onlooker = { yaw: 0, pitch: 0 };
  /** The owner's eyes, while they stand close enough to be noticed. */
  watcher: THREE.Vector3 | null = null;
  /** Whether a new fidget may start; the scene holds them back while the office rests. */
  restless = false;
  still = false;
  get fidgeting(): WorkerFidgetId | null {
    return this.life.fidgeting;
  }
  fidget(id: WorkerFidgetId) {
    this.life.fidget(id);
  }
  constructor(
    name: string,
    private color: string,
    private nameScale = 1,
  ) {
    const skin = (this.skin = toonUnique(color, 'ceramic'));
    skin.emissive.copy(skin.color).multiplyScalar(0.12);
    this.root.add(this.body);
    const rig = buildProceduralWorkerRig(
      {
        body: this.body,
        chassis: this.chassis,
        rotor: this.rotor,
        head: this.head,
        headShell: this.headShell,
        armL: this.armL,
        armR: this.armR,
        upperArmL: this.upperArmL,
        upperArmR: this.upperArmR,
        forearmL: this.forearmL,
        forearmR: this.forearmR,
        thighL: this.thighL,
        thighR: this.thighR,
        upperLegL: this.upperLegL,
        upperLegR: this.upperLegR,
        shinL: this.shinL,
        shinR: this.shinR,
        lowerLegL: this.lowerLegL,
        lowerLegR: this.lowerLegR,
        footL: this.footL,
        footR: this.footR,
      },
      skin,
      STATUS_BULB.starting,
    );
    void ((this.skinMesh = rig.skinMesh), (this.bulb = rig.bulb), (this.eyeMeshes = rig.eyeMeshes), (this.pupilGroups = rig.pupilGroups), (this.browMeshes = rig.browMeshes), (this.mouthMesh = rig.mouthMesh), (this.papers = papers()));
    void (this.papers.group.position.set(0, 0.94, 0.364), (this.papers.group.rotation.x = 0.54), this.body.add(this.papers.group), (this.globe = globe()));
    for (const prop of [this.papers.group, this.globe.group]) prop.visible = false;
    void (this.root.add(this.globe.group), this.body.add(this.kit.group));
    if (getWorkerModel()) this.fillModel();
    else registerWaitingWorker(this);
    this.setName(name);
  }
  fillModel() {
    fillWorkerModel({
      skin: this.skin,
      skinMesh: this.skinMesh,
      chassis: this.chassis,
      rotor: this.rotor,
      headShell: this.headShell,
      upperArmL: this.upperArmL,
      upperArmR: this.upperArmR,
      forearmL: this.forearmL,
      forearmR: this.forearmR,
      upperLegL: this.upperLegL,
      upperLegR: this.upperLegR,
      lowerLegL: this.lowerLegL,
      lowerLegR: this.lowerLegR,
      footL: this.footL,
      footR: this.footR,
      pupilGroups: this.pupilGroups,
      eyeMeshes: this.eyeMeshes,
      browMeshes: this.browMeshes,
      mouthMesh: this.mouthMesh,
      bulbMesh: this.bulb.mesh,
    });
  }
  setSeat(seat: WorkerSeat) {
    this.seat = seat;
    if (!this.walking && !this.visitPose && !this.dancing && !this.leaving && !this.dead) this.sitK = this.wantSit();
  }
  private wantSit(): number {
    return this.dead || !this.seat || this.seat === 'plinth' ? 0 : this.walking || this.visitPose !== null || this.dancing !== null ? 0 : this.leaving ? (this.leaving.elapsed >= 0.85 ? 0 : 1) : 1;
  }
  setPropSpot(at: THREE.Vector3) {
    this.spot.copy(at);
  }
  setAction(action: WorkerAction | undefined) {
    this.nextAction = action;
  }
  splitFrom(from: THREE.Vector3) {
    void ((this.split = { from: from.clone(), t: 0 }), this.root.position.copy(from));
  }
  celebrate() {
    if (this.dead) return;
    void ((this.twirlT = 0), this.cheer(1.2));
  }
  setName(name: string) {
    this.name = name;
    if (this.nameTag) void (this.root.remove(this.nameTag), disposeSprite(this.nameTag));
    void ((this.nameTag = textSprite(name, { bg: '#0a0a0a', color: '#eeeeee', size: 36, border: this.teamAccent ?? '#2f2f2f' })), this.nameTag.scale.multiplyScalar(this.nameScale), (this.nameTag.position.y = 1.55));
    this.root.add(this.nameTag);
  }
  setTeam(badge: TeamBadge | undefined) {
    void (this.kit.set(badge), this.kit.syncHead(this.head));
    if (badge?.accent === this.teamAccent) return;
    void ((this.teamAccent = badge?.accent), this.setName(this.name));
  }
  get teamRole(): TeamBadge['role'] | undefined {
    return this.kit.role;
  }
  setStatus(status: WorkerStatus, bounce = false) {
    this.status = status;
    if (this.dead) {
      this.bouncing = false;
      return;
    }
    this.bouncing = bounce;
    if (!this.dancing) this.paintBulb();
    this.drawBubble();
  }
  private paintBulb() {
    const c = STATUS_BULB[this.status] ?? '#8c8c8c';
    void (this.bulb.mat.color.set(c), this.bulb.mat.emissive.set(c).multiplyScalar(0.7));
  }
  private bulbOut() {
    void (this.bulb.mat.color.set(STATUS_BULB.exited), this.bulb.mat.emissive.set('#000000'));
  }
  private bulbScale(scale: number) {
    this.bulb.mesh.scale.setScalar(scale);
  }
  cheer(seconds = 3) {
    this.cheerT = seconds;
  }
  levitate(): boolean {
    return this.dead || this.leaving || this.walking || this.visitPose || this.dancing || this.split || this.levitating !== null || isAsleep(this.status) ? false : ((this.levitating = 0), true);
  }
  dance(stage: Stage) {
    if (this.leaving || this.dead || this.split || this.levitating !== null || this.visitPose) return;
    this.paintBulb();
    const d = this.dancing;
    if (!d) void (this.life.stop(), (this.dancing = { stage, t: 0 }), (this.twirlT = -1));
    else if (d.t > DANCE.up + DANCE.moves) d.t = DANCE.up * (1 - (d.t - DANCE.up - DANCE.moves) / DANCE.down);
    else d.t = Math.min(d.t, DANCE.up);
  }
  stopDancing() {
    if (!this.dancing && this.levitating === null && !this.split) return;
    void ((this.dancing = null), (this.levitating = null), this.settle());
  }
  setTask(task: WorkerTask | undefined) {
    void ((this.task = task), this.drawBubble());
  }
  setPr(pr: PrBadge | undefined) {
    void ((this.pr = pr), this.drawBubble());
  }
  setTodos(todos: TodoProgress | undefined) {
    void ((this.todos = todos), this.drawBubble());
  }
  setLost(lost: boolean) {
    void ((this.lost = lost), this.drawBubble());
  }
  private resetLimbs() {
    this.walkBlend = this.stride = 0;
    resetWorkerLimbs(this.limbRig());
  }
  leave(farewell: string) {
    if (this.leaving) return;
    void (this.hush(), (this.visitPose = null), this.stopDancing(), (this.bouncing = false), (this.cheerT = 0), (this.bounceT = 0), (this.twirlT = -1));
    for (const prop of [this.papers.group, this.globe.group]) prop.visible = false;
    void (this.resetLimbs(), this.bulbOut());
    if (this.bubble) void (this.root.remove(this.bubble), disposeSprite(this.bubble), (this.bubble = null));
    void ((this.bubbleKey = 'leaving'), (this.bubbleIsCard = false), (this.bubble = textSprite(farewell, { bg: '#0a0a0a', color: '#eeeeee', border: '#2f2f2f', size: 34 })), this.root.add(this.bubble));
    for (const p of this.pupilGroups) p.position.y -= 0.014;
    void ((this.browMeshes[0].position.y += 0.006), (this.browMeshes[1].position.y += 0.006), (this.browMeshes[0].rotation.z = 0.34), (this.browMeshes[1].rotation.z = -0.34), (this.mouthMesh.rotation.z = Math.PI));
    const box = boxOfStuff();
    void (box.position.set(0, 0.64, 0.29), box.scale.setScalar(0.001), this.body.add(box), (this.leaving = { box, boxT: 0, elapsed: 0, stride: 0 }));
  }
  speak(text: string, chip: string, visit: string, seconds: number) {
    if (this.leaving || this.dead) return;
    this.hush();
    const sprite = cardSprite({ chip: { text: chip, bg: CHIP_BG, color: this.color }, title: '', body: text, bodyLines: 4, maxWidth: 360, bg: '#0a0a0a', border: this.color, color: '#ffffff', muted: '#eeeeee' });
    void (sprite.scale.multiplyScalar(SPEECH_SCALE), this.root.add(sprite), (this.speech = { sprite, text, visit, left: seconds }));
  }
  hush(visit?: string) {
    const s = this.speech;
    if (!s || (visit !== undefined && s.visit !== visit)) return;
    void (this.root.remove(s.sprite), disposeSprite(s.sprite), (this.speech = null));
  }
  get saying(): string | null {
    return this.speech?.text ?? null;
  }
  get lean(): number {
    return this.body.rotation.x;
  }
  say(text: string) {
    if (!this.leaving) return;
    if (this.bubble) void (this.root.remove(this.bubble), disposeSprite(this.bubble));
    void ((this.bubble = textSprite(text, { bg: '#0a0a0a', color: '#eeeeee', border: '#2f2f2f', size: 34 })), this.root.add(this.bubble));
  }
  die(asleep = false) {
    if (this.dead) return;
    void (this.hush(), this.life.stop(), (this.visitPose = null), (this.dead = true), (this.asleep = asleep), (this.sitK = 0), this.stopDancing(), (this.bouncing = false), (this.cheerT = 0), (this.bounceT = 0), (this.twirlT = -1));
    for (const prop of [this.papers.group, this.globe.group]) prop.visible = false;
    void (this.body.position.set(0, 0, 0), this.body.rotation.set(0, 0, 0), this.body.scale.setScalar(1), this.resetLimbs(), this.bulbOut());
    if (this.bubble) void (this.root.remove(this.bubble), disposeSprite(this.bubble), (this.bubble = null));
    this.bubbleKey = 'dead';
    for (const p of this.pupilGroups) p.position.y = PUPIL_LOCAL_L.y - 0.016;
    void ((this.mouthMesh.rotation.z = asleep ? 0 : Math.PI), this.mouthMesh.scale.set(0.65, 0.5, 1));
  }
  private drawBubble() {
    if (this.leaving || this.dead) return;
    const next = buildWorkerBubble({ status: this.status, bounce: this.bouncing, task: this.task, pr: this.pr, lost: this.lost, todos: this.todos }, this.bubbleKey);
    if (!next) return;
    this.bubbleKey = next.key;
    if (this.bubble) void (this.root.remove(this.bubble), disposeSprite(this.bubble), (this.bubble = null));
    void ((this.bubbleIsCard = next.isCard), (this.bubble = next.sprite));
    if (this.bubble) this.root.add(this.bubble);
  }
  seenFrom(d: number) {
    this.labelAlpha = labelFade(d);
  }
  private fadeLabels() {
    const alpha = this.speech ? 0 : this.labelAlpha;
    if (this.bubble) this.bubble.material.opacity = alpha;
    if (this.nameTag) this.nameTag.material.opacity = alpha;
    if (this.speech) this.speech.sprite.material.opacity = Math.max(this.labelAlpha, 0.85);
  }
  private stepSit(dt: number): { y: number; z: number; lean: number } {
    const want = this.wantSit();
    this.sitK += (want - this.sitK) * Math.min(1, dt * 10);
    if (Math.abs(want - this.sitK) < 1e-3) this.sitK = want;
    const out = this.sitPose;
    if (this.seat === 'plinth') void ((out.y = -0.085), (out.z = 0), (out.lean = 0));
    else if (this.seat === 'beanbag') void ((out.y = -0.44 * this.sitK), (out.z = -0.02 * this.sitK), (out.lean = -0.1 * this.sitK));
    else void ((out.y = -0.436 * this.sitK), (out.z = 0.025 * this.sitK), (out.lean = 0));
    return out;
  }
  private limbRig() {
    return {
      armL: this.armL,
      armR: this.armR,
      forearmL: this.forearmL,
      forearmR: this.forearmR,
      thighL: this.thighL,
      thighR: this.thighR,
      shinL: this.shinL,
      shinR: this.shinR,
      footL: this.footL,
      footR: this.footR,
      head: this.head,
      pupilGroups: this.pupilGroups,
      browMeshes: this.browMeshes,
      mouthMesh: this.mouthMesh,
      kit: this.kit,
    };
  }
  private motionRig(): WorkerMotionRig {
    return {
      ...this.limbRig(),
      root: this.root,
      body: this.body,
      rotor: this.rotor,
      bulbMat: this.bulb.mat,
      papersGroup: this.papers.group,
      globeGroup: this.globe.group,
      bubble: this.bubble,
      bubbleIsCard: this.bubbleIsCard,
      nameTag: this.nameTag,
      seat: this.seat,
      walking: this.walking,
      getSitK: () => this.sitK,
      setSitK: (v) => void (this.sitK = v),
      stepSit: (dt) => this.stepSit(dt),
      bulbScale: (scale) => this.bulbScale(scale),
      blink: (dt, lid) => this.blink(dt, lid),
    };
  }
  update(dt: number, t: number) {
    this.fadeLabels();
    if (this.leaving) return stepWorkerCarry(this.motionRig(), this.leaving, dt, t);
    if (this.dancing) {
      if (stepWorkerBoogie(this.motionRig(), this.dancing, dt, t)) void ((this.dancing = null), this.settle(), this.update(0, t));
      return;
    }
    if (this.dead) return this.flatline(dt);
    if (this.split) {
      this.split.t = Math.min(1, this.split.t + dt / 0.65);
      const p = this.split.t;
      void (this.root.position.copy(this.split.from).multiplyScalar(1 - p * p * (3 - 2 * p)), (this.root.position.y += Math.sin(p * Math.PI) * 0.35));
      if (p === 1) void (this.root.position.set(0, 0, 0), (this.split = null));
    }
    if (this.levitating !== null) {
      void ((this.levitating = Math.min(LEVITATE_TIME, this.levitating + dt)), (this.root.position.y = LEVITATE_HEIGHT * Math.sin((Math.PI * this.levitating) / LEVITATE_TIME) ** 2));
      if (this.levitating >= LEVITATE_TIME) void ((this.root.position.y = 0), (this.levitating = null));
    }
    const base = this.stepSit(dt);
    void ((this.cheerT = Math.max(0, this.cheerT - dt)), (this.waitT = this.status === 'needs_input' ? this.waitT + dt : 0));
    const tapping = this.status === 'needs_input' && (this.held || this.waitT % WAIT_CYCLE >= WAIT_HOPS);
    if (!this.visitPose && (this.bouncing || this.cheerT > 0)) {
      const landAt = Math.ceil(this.bounceT / Math.PI) * Math.PI;
      this.bounceT += dt * 7;
      if ((this.held || tapping) && !this.cheerT && this.bounceT >= landAt) this.bounceT = 0;
    } else this.bounceT = 0;
    const hopping = this.bounceT > 0;
    this.spawnT = Math.min(1, this.spawnT + dt * 2.5);
    const pop = this.spawnT < 1 ? 1 + Math.sin(this.spawnT * Math.PI) * 0.35 : 1;
    this.actionT += dt;
    if (this.nextAction !== this.action && this.actionT >= (this.action === 'failing' ? DESPAIR_MIN : ACT_MIN)) void ((this.action = this.nextAction), (this.actionT = 0));
    const sleeping = isAsleep(this.status);
    const act: Act = hopping ? 'up' : (this.visitPose ?? (this.bouncing && this.status === 'done' ? 'up' : this.status === 'needs_input' ? 'waiting' : this.status === 'working' ? (this.action ?? 'type') : 'rest'));
    const s = this.pose(act, dt, t + this.phase);
    this.life.apply(s, dt, { act, seated: this.sitK > 0.5, asleep: sleeping, still: this.still, fidgets: this.restless && !this.speech && !this.walking && this.levitating === null, onlooker: this.watching() });
    void (this.armL.rotation.set(s.armLx, 0, s.armLz), this.armR.rotation.set(s.armRx, 0, s.armRz), this.forearmL.rotation.set(s.forearmLx, 0, s.forearmLz), this.forearmR.rotation.set(s.forearmRx, 0, s.forearmRz));
    this.armL.position.set(WORKER_PIVOTS.armL.x + s.reach * 0.045, WORKER_PIVOTS.armL.y - s.drop, WORKER_PIVOTS.armL.z + s.reach * 0.08);
    this.armR.position.set(WORKER_PIVOTS.armR.x - s.reach * 0.045, WORKER_PIVOTS.armR.y - s.drop + s.reach * 0.02, WORKER_PIVOTS.armR.z + s.reach * 0.09);
    const hopH = hopping ? Math.abs(Math.sin(this.bounceT)) : 0;
    applyWorkerLegs(this, this.seat, this.sitK, s.tap, s.kick, hopH);
    const sleepNod = sleeping ? 0.22 : 0;
    void (this.head.position.copy(WORKER_PIVOTS.neck), this.head.rotation.set(s.headX + sleepNod, s.headY, sleeping ? Math.sin(t * 1.2) * 0.06 : s.headZ));
    if (!this.walking && !hopping) this.head.position.y += 0.004 * Math.sin(t * 2.1 + this.phase);
    void (this.pupilGroups[0].position.set(PUPIL_LOCAL_L.x + s.lookX, PUPIL_LOCAL_L.y + s.look, PUPIL_LOCAL_L.z), this.pupilGroups[1].position.set(PUPIL_LOCAL_R.x + s.lookX, PUPIL_LOCAL_R.y + s.look, PUPIL_LOCAL_R.z));
    void (this.browMeshes[0].position.set(BROW_LOCAL_L.x, BROW_LOCAL_L.y + s.browLift, BROW_LOCAL_L.z), this.browMeshes[1].position.set(BROW_LOCAL_R.x, BROW_LOCAL_R.y + s.browLift, BROW_LOCAL_R.z));
    void ((this.browMeshes[0].rotation.z = -s.browTilt), (this.browMeshes[1].rotation.z = s.browTilt));
    const chattering = this.speech !== null && act !== 'talk';
    const mw = sleeping ? 0.5 : s.mouthW;
    const mh = sleeping ? 0.45 + Math.sin(t * 2) * 0.12 : chattering ? 0.55 + Math.abs(Math.sin(t * 13)) * 0.9 : s.mouthH;
    void (this.mouthMesh.scale.set(mw, mh, 1), (this.mouthMesh.rotation.z = s.frown > 0.5 ? Math.PI : 0), this.kit.syncHead(this.head));
    if (!sleeping) this.rotor.rotation.z -= dt * (this.status === 'working' ? 8.5 : 1.8);
    this.body.rotation.x = base.lean + s.lean;
    let twirl = 0;
    if (this.twirlT >= 0) {
      void ((this.twirlT += dt), (twirl = ease(Math.min(1, this.twirlT / TWIRL_TIME)) * Math.PI * 2));
      if (this.twirlT >= TWIRL_TIME) this.twirlT = -1;
    }
    if (hopping) {
      this.body.position.set(0, base.y + hopH * 0.55, base.z);
      const squash = hopH < 0.15 ? 1 - (0.15 - hopH) * 1.4 : 1;
      void (this.body.scale.set(pop * (2 - squash), pop * squash, pop * (2 - squash)), (this.turnY = Math.sin(this.bounceT * 0.5) * 0.3));
    } else void (this.body.position.set(0, base.y + (this.animating ? s.lift : 0), base.z), this.body.scale.setScalar(pop), (this.turnY += (s.turn - this.turnY) * Math.min(1, dt * 6)));
    void ((this.body.rotation.y = this.turnY + twirl), (this.body.rotation.z = sleeping ? Math.sin(t * 1.5) * 0.05 : s.roll), this.props(t), this.blink(dt, sleeping ? 0.08 : s.lid));
    let bulbPulse = 1;
    if (this.status === 'needs_input') bulbPulse = 1 + Math.abs(Math.sin(t * 8)) * 0.45;
    this.bulbScale(bulbPulse);
    const hopLift = hopping ? hopH * 0.55 : 0;
    if (this.bubble) this.bubble.position.y = (this.bubbleIsCard ? 1.74 : 1.95) + hopLift + Math.sin(t * 3) * 0.03;
    if (this.nameTag) this.nameTag.position.y = 1.55 + hopLift;
    const said = this.speech;
    if (said) {
      void ((said.sprite.position.y = 1.74 + hopLift + Math.sin(t * 3) * 0.03), (said.left -= dt));
      if (said.left <= 0) this.hush();
    }
    this.walkBlend = THREE.MathUtils.clamp(this.walkBlend + dt * (this.walking ? 7 : -5), 0, 1);
    if (this.walkBlend > 0) {
      const weight = ease(this.walkBlend);
      this.stride += dt * 9.5 * (this.walking ? 1 : weight);
      const swing = Math.sin(this.stride) * weight;
      const sway = Math.cos(this.stride) * weight;
      const rise = applyWorkerStride(this, this.stride, weight);
      this.body.position.y = THREE.MathUtils.lerp(this.body.position.y, base.y + rise, weight);
      this.armL.rotation.x -= swing * 0.5;
      this.armR.rotation.x += swing * 0.5;
      this.forearmL.rotation.x -= Math.max(0, swing) * 0.28;
      this.forearmR.rotation.x -= Math.max(0, -swing) * 0.28;
      this.body.rotation.y -= swing * 0.075;
      this.body.rotation.z = this.body.rotation.z * (1 - weight) + sway * 0.045;
      this.head.rotation.z -= sway * 0.035;
      this.head.rotation.y += swing * 0.055;
      this.kit.syncHead(this.head);
    } else this.stride = 0;
  }
  private watching(): { yaw: number; pitch: number } | null {
    if (!this.watcher || this.walking) return null;
    const at = this.root.worldToLocal(eyes.copy(this.watcher));
    this.onlooker.yaw = Math.atan2(at.x, at.z) - this.turnY;
    this.onlooker.pitch = -Math.atan2(at.y - (this.body.position.y + WORKER_PIVOTS.neck.y), Math.hypot(at.x, at.z));
    return this.onlooker;
  }
  private pose(act: Act, dt: number, t: number): Stance {
    const k = Math.min(1, dt * 8);
    if (!this.acts.has(act)) this.acts.set(act, this.acts.size ? 0 : 1);
    const out = this.blend;
    for (const key of STANCE_KEYS) out[key] = 0;
    const seated = this.sitK > 0.5;
    let total = 0;
    for (const [a, w0] of this.acts) {
      const w = w0 + ((a === act ? 1 : 0) - w0) * k;
      if (a !== act && w < 0.01) {
        this.acts.delete(a);
        continue;
      }
      this.acts.set(a, w);
      const s = stanceOf(a, t, seated, this.stance, this.seat === 'beanbag');
      for (const key of STANCE_KEYS) out[key] += s[key] * w;
      total += w;
    }
    for (const key of STANCE_KEYS) out[key] /= total;
    return out;
  }
  private props(t: number) {
    const show = (prop: THREE.Object3D, act: Act) => {
      const w = this.acts.get(act) ?? 0;
      prop.visible = w > 0.02;
      if (prop.visible) prop.scale.setScalar(Math.max(0.001, popIn(w)));
      return prop.visible;
    };
    show(this.papers.group, 'read');
    if (show(this.globe.group, 'web')) void ((this.globe.group.position.copy(this.spot).y += Math.sin(t * 2) * 0.03), (this.globe.ball.rotation.y = t * 2.2), (this.globe.ring.rotation.z = t * 0.6));
  }
  private flatline(dt: number) {
    if (this.asleep) {
      this.setOpticScaleY(0.08);
      return;
    }
    this.blinkAt -= dt;
    if (this.blinkAt < 0) this.blinkAt = 4 + Math.random() * 4;
    const shut = this.blinkAt < 0.4;
    this.setOpticScaleY(shut ? 0.1 : 0.38);
  }
  private settle() {
    void ((this.split = null), (this.sitK = this.wantSit()));
    const base = this.stepSit(0);
    void (this.root.position.set(0, 0, 0), this.root.rotation.set(0, 0, 0), this.body.position.set(0, base.y, base.z), this.body.rotation.set(base.lean, 0, 0), this.body.scale.setScalar(1), this.resetLimbs());
    void (applyWorkerLegs(this, this.seat, this.sitK, 0, 0), this.bulbScale(1), this.paintBulb());
  }
  private setOpticScaleY(sy: number) {
    for (const e of this.eyeMeshes) e.scale.y = sy;
    for (const p of this.pupilGroups) p.scale.y = sy;
  }
  private blink(dt: number, lid = 1) {
    this.blinkAt -= dt;
    if (this.blinkAt < 0) this.blinkAt = 2 + Math.random() * 4;
    const open = Math.min(1, Math.abs(this.blinkAt - 0.11) / (this.blinkAt > 0.11 ? 0.06 : 0.11));
    this.setOpticScaleY(0.08 + (lid - 0.08) * ease(open));
  }
  dispose() {
    void (this.hush(), unregisterWaitingWorker(this), this.kit.dispose());
    if (this.bubble) disposeSprite(this.bubble);
    if (this.nameTag) disposeSprite(this.nameTag);
  }
}
