import type {
  Arrival,
  BundledSkillsState,
  FloorInfo,
  FloorRoster,
  FloorView,
  GhIssue,
  GhPull,
  GhState,
  LeaveOnMergeState,
  FreshMainState,
  ShellIntegrationState,
  MachineState,
  ProjectInfo,
  ProjectsDirState,
  PromptsState,
  RepoChoice,
  Run,
  ScreenPlacement,
  ServerMsg,
  SkyState,
  SubagentsState,
  TelemetryState,
  UpgradeState,
  WorkerInfo,
  ClientMsg,
} from '../shared/protocol';
import { SUBAGENT_DEFAULTS } from '../shared/protocol';
import { WORKER_LABEL_DEFAULTS, type WorkerLabelState } from '../shared/worker-labels';
import { kittyImageSignature } from '../shared/kitty';
import type { ScreenBitmap, ScreenState } from './world/laptop';
import type { Sidearm } from './world/wand';
import { gunSkin, type GunSkin } from './gun-skins';
import { randomLook, sanitizeLook, type Look } from '../shared/avatar';
import type { Decoration } from '../shared/decor';
import { JUKEBOX_TUNES, type JukeboxState } from '../shared/jukebox';
import { forgeWords, type ForgeWords } from '../shared/floors';
import type { JiraBoardState, JiraFloorState } from '../shared/jira';
import { emptyFactoryState, type FactoryState } from '../shared/factory';
import { emptyBenchmarksState, type BenchmarksState } from '../shared/benchmarks';
import { emptyGeminiState, type GeminiConnectionState } from '../shared/gemini-decisions';
import { defaultVoiceSettings, type VoiceSettingsState } from '../shared/voice-settings';
import { emptySetupState, type SetupState } from '../shared/setup';
import { emptySubscriptionsState, type SubscriptionsState } from '../shared/subscriptions';
import { teamOf } from '../shared/team';
import { DEFAULT_LIMIT_AUTO_CONTINUE, type LimitAutoContinueState } from '../shared/limit-auto-continue';
import { missionAgent, type MissionControlState } from '../shared/mission-control';
import type { Visit } from '../shared/visits';
import type { WorktreeSetupState } from '../shared/worktree-setup';
import { NO_PIPELINES, type PipelinesState } from '../shared/pipelines';
import { WhiteboardSync } from './whiteboard-sync';
import { GRAPHICS_DEFAULTS, normalizeGraphics, type GraphicsSettings } from './graphics';
export type Topic =
  | 'workers'
  | 'building'
  | 'issues'
  | 'pulls'
  | 'project'
  | 'screens'
  | 'upgrade'
  | 'decor'
  | 'pipelines'
  | 'machine'
  | 'floors'
  | 'floor'
  | 'projectsDir'
  | 'repos'
  | 'jukebox'
  | 'sky'
  | 'leaveOnMerge'
  | 'freshMain'
  | 'limitAutoContinue'
  | 'shellIntegration'
  | 'telemetry'
  | 'subagents'
  | 'bundledSkills'
  | 'hiddenModels'
  | 'workerLabels'
  | 'prompts'
  | 'jira'
  | 'jiraBoard'
  | 'factory'
  | 'gemini'
  | 'voice'
  | 'benchmarks'
  | 'setup'
  | 'subscriptions'
  | 'worktreeSetup'
  | 'whiteboard'
  | 'visits'
  | 'visitSay'
  | 'missionControl';
export type Profile = { name: string; color: string; look: Look };
const PROFILE_KEY = 'droid-office.profile';
export const AVATAR_COLORS = ['#ff8a5b', '#4f86f7', '#06d6a0', '#ef476f', '#ffd166', '#9d4edd', '#00b4d8', '#f77f00'];
export function loadProfile(): (Omit<Profile, 'look'> & { look?: Look }) | null {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null');
    if (p && typeof p.name === 'string' && typeof p.color === 'string') return { name: p.name, color: p.color, look: p.look ? sanitizeLook(p.look, randomLook()) : undefined };
  } catch {
    // storage blocked
  }
  return null;
}
export function saveProfile(p: Profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    // storage blocked
  }
}
export type HudPanel = 'workers' | 'floor';
export const HUD_DEFAULTS: Record<HudPanel, boolean> = { workers: true, floor: false };
export type Settings = {
  volume: number;
  muted: boolean;
  music: number;
  musicMuted: boolean;
  notify: boolean;
  alertsMuted: boolean;
  hud: Record<HudPanel, boolean>;
  pins: string[];
  sidearm: Sidearm;
  gunSkin: GunSkin;
  graphics: GraphicsSettings;
};
export type { Sidearm };
export const SETTINGS_KEY = 'droid-office.settings';
const FLOOR_KEY = 'droid-office.floor';
export function lastFloor(): string | null {
  try {
    return localStorage.getItem(FLOOR_KEY);
  } catch {
    return null;
  }
}
function rememberFloor(id: string | null) {
  try {
    if (id) localStorage.setItem(FLOOR_KEY, id);
  } catch {
    // storage blocked
  }
}
const SPOT_KEY = 'droid-office.spot';
export type Spot = { floor: string; name: string; x: number; y: number; z: number; facing: number };
export function lastSpot(): Spot | null {
  try {
    const s = JSON.parse(localStorage.getItem(SPOT_KEY) ?? 'null');
    const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    if (s && typeof s.floor === 'string' && s.floor && finite(s.x) && finite(s.y) && finite(s.z) && finite(s.facing)) return { floor: s.floor, name: typeof s.name === 'string' ? s.name : '', x: s.x, y: s.y, z: s.z, facing: s.facing };
  } catch {
    // storage blocked
  }
  return null;
}
export function rememberSpot(s: Spot) {
  try {
    localStorage.setItem(SPOT_KEY, JSON.stringify(s));
  } catch {
    // storage blocked
  }
}
export const spotParams = (floor: string | null, at: Spot | null): { x: string; y: string; z: string; rotY: string } | null =>
  !floor || at?.floor !== floor ? null : { x: at.x.toFixed(2), y: at.y.toFixed(2), z: at.z.toFixed(2), rotY: at.facing.toFixed(3) };
export function loadSettings(): Settings {
  const s: Settings = {
    volume: 0.7,
    muted: false,
    music: 0.5,
    musicMuted: false,
    notify: true,
    alertsMuted: false,
    hud: { ...HUD_DEFAULTS },
    pins: [],
    sidearm: 'wand',
    gunSkin: gunSkin().id,
    graphics: { ...GRAPHICS_DEFAULTS },
  };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
    if (typeof saved?.volume === 'number' && Number.isFinite(saved.volume)) s.volume = Math.max(0, Math.min(1, saved.volume));
    if (typeof saved?.muted === 'boolean') s.muted = saved.muted;
    if (typeof saved?.music === 'number' && Number.isFinite(saved.music)) s.music = Math.max(0, Math.min(1, saved.music));
    if (typeof saved?.musicMuted === 'boolean') s.musicMuted = saved.musicMuted;
    if (typeof saved?.notify === 'boolean') s.notify = saved.notify;
    if (typeof saved?.alertsMuted === 'boolean') s.alertsMuted = saved.alertsMuted;
    if (saved?.sidearm === 'wand' || saved?.sidearm === 'magnum') s.sidearm = saved.sidearm;
    s.gunSkin = gunSkin(saved?.gunSkin).id;
    s.graphics = normalizeGraphics(saved?.graphics);
    for (const k of Object.keys(s.hud) as HudPanel[]) if (typeof saved?.hud?.[k] === 'boolean') s.hud[k] = saved.hud[k];
    if (Array.isArray(saved?.pins)) s.pins = saved.pins.filter((p: unknown): p is string => typeof p === 'string' && p !== 'people' && p !== 'chat').slice(0, 30);
  } catch {
    // storage blocked
  }
  return s;
}
// Desk hires in either window can change this while the 3D scene holds its own settings in memory.
export function rememberDeskModels(): boolean {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null')?.rememberDeskModels !== false;
  } catch {
    return true;
  }
}
export function saveSettings(s: Settings, remember = rememberDeskModels()) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...s, rememberDeskModels: remember }));
  } catch {
    // storage blocked
  }
}
export function workerForPull(workers: Iterable<WorkerInfo>, pr: { number: number; headRefName: string }): WorkerInfo | undefined {
  for (const w of workers) if (w.pr?.number === pr.number || (w.worktree && w.worktree.branch === pr.headRefName)) return w;
  return undefined;
}
let whiteboardSend: (msg: ClientMsg) => boolean = () => false;
export const connectWhiteboard = (send: (msg: ClientMsg) => boolean) => void (whiteboardSend = send);
const EMPTY_RUNS: Run[] = [];
export class Store {
  connection = '';
  localOwner = false;
  arrival: Arrival | null = null;
  profile: Profile = { name: 'Guest', color: '#161616', look: randomLook() };
  workers = new Map<string, WorkerInfo>();
  screens = new Map<string, ScreenState>();
  project: ProjectInfo | null = null;
  floors: FloorInfo[] = [];
  building = new Map<string, FloorRoster>();
  floor: string | null = null;
  projectsDir: ProjectsDirState = { dir: '', custom: false };
  repos: { list: RepoChoice[]; error?: string; loading: boolean; at: number } = { list: [], loading: false, at: 0 };
  issues: GhState<GhIssue> = { items: [], fetchedAt: 0, loading: true };
  pulls: GhState<GhPull> = { items: [], fetchedAt: 0, loading: true };
  upgrade: UpgradeState = { available: false, phase: 'idle' };
  decor: Decoration[] = [];
  jukebox: JukeboxState & { since: number } = { on: false, track: JUKEBOX_TUNES[0].id, startedAt: 0, elapsed: 0, since: 0 };
  private clock?: { offset: number; rtt: number };
  pipelines: PipelinesState = NO_PIPELINES;
  jira: JiraFloorState = {};
  jiraBoard: JiraBoardState | null = null;
  machine: MachineState = { cpu: 0, cores: 0, memUsed: 0, memTotal: 0, history: [], workers: 0 };
  sky: SkyState | null = null;
  leaveOnMerge: LeaveOnMergeState = { on: false };
  freshMain: FreshMainState = { on: true };
  limitAutoContinue: LimitAutoContinueState = { ...DEFAULT_LIMIT_AUTO_CONTINUE };
  shellIntegration: ShellIntegrationState = { on: true };
  telemetry?: TelemetryState;
  subagents: SubagentsState = { ...SUBAGENT_DEFAULTS };
  bundledSkills: BundledSkillsState = { on: true, disabled: [], skills: [] };
  hiddenModels: string[] = [];
  hideNativeModels = false;
  workerLabels: WorkerLabelState = { settings: { ...WORKER_LABEL_DEFAULTS }, running: 0, queued: 0 };
  workerAnswerMultiSelect = false;
  readonly whiteboard = new WhiteboardSync((msg) => whiteboardSend(msg));
  prompts: PromptsState = { custom: {} };
  factory: FactoryState = emptyFactoryState();
  gemini: GeminiConnectionState = emptyGeminiState();
  voice: VoiceSettingsState = defaultVoiceSettings();
  benchmarks: BenchmarksState = emptyBenchmarksState();
  setup: SetupState = emptySetupState();
  subscriptions: SubscriptionsState = emptySubscriptionsState();
  worktreeSetup: WorktreeSetupState | null = null;
  visits: Visit[] = [];
  missionControl: MissionControlState | undefined;
  lastSay: { visit: string; worker: string; text: string } | null = null;
  private subs = new Map<Topic, Set<(workerId?: string) => void>>();
  decodeBitmaps = true;
  on(topic: Topic, fn: (workerId?: string) => void) {
    let set = this.subs.get(topic);
    if (!set) this.subs.set(topic, (set = new Set()));
    return set.add(fn), () => set!.delete(fn);
  }
  emit(topic: Topic, workerId?: string) {
    this.subs.get(topic)?.forEach((fn) => fn(workerId));
  }
  currentFloor(): FloorInfo | undefined {
    return this.floors.find((f) => f.id === this.floor);
  }
  officeNow(): number {
    return this.clock ? performance.now() + this.clock.offset : Date.now();
  }
  worker(id: string): WorkerInfo | undefined {
    return this.workers.get(id) ?? missionAgent(this.missionControl, id)?.worker;
  }
  workerAtDesk(deskId: string): WorkerInfo | undefined {
    for (const w of this.workers.values()) if (w.deskId === deskId) return w;
    return undefined;
  }
  teamOf(leadId: string): WorkerInfo[] {
    return teamOf(this.workers.values(), leadId);
  }
  private enter(v: FloorView) {
    void ((this.floor = v.floor), rememberFloor(v.floor), (this.project = v.project), (this.workers = new Map(v.workers.map((w) => [w.id, w]))));
    if (v.floor) this.building.set(v.floor, { floor: v.floor, workers: [...v.workers], pulls: [...v.pulls.items] });
    for (const prev of this.screens.values()) this.closeScreenBitmaps(prev);
    void (this.screens.clear(), this.pendingImageSigs.clear(), (this.issues = v.issues), (this.pulls = v.pulls), (this.pipelines = v.pipelines ?? NO_PIPELINES), (this.jira = v.jira ?? {}), (this.jiraBoard = v.jiraBoard ?? null));
    void ((this.decor = v.decor), (this.worktreeSetup = null), (this.visits = []));
    for (const t of ['floor', 'project', 'workers', 'issues', 'pulls', 'pipelines', 'decor', 'jira', 'jiraBoard', 'worktreeSetup', 'visits'] as Topic[]) this.emit(t);
  }
  private setJukebox(j: JukeboxState) {
    this.jukebox = { ...j, since: this.clock ? j.startedAt - this.clock.offset : performance.now() - j.elapsed };
  }
  private pendingImageSigs = new Map<string, string>();
  private closeScreenBitmaps(s: ScreenState, workerId?: string) {
    if (workerId) {
      const prefix = `${workerId}:`;
      for (const k of this.pendingImageSigs.keys()) if (k.startsWith(prefix)) this.pendingImageSigs.delete(k);
    }
    if (!s.bitmaps) return;
    for (const b of s.bitmaps.values()) if (b.source && 'close' in b.source && typeof b.source.close === 'function') b.source.close();
    s.bitmaps.clear();
  }
  constructor() {
    this.whiteboard.subscribe((floor) => {
      if (floor === this.floor) this.emit('whiteboard');
    });
  }
  apply(msg: ServerMsg) {
    this.whiteboard.handle(msg);
    switch (msg.t) {
      case 'welcome':
        this.connection = msg.connection;
        this.localOwner = msg.localOwner;
        this.arrival = msg.arrival;
        this.floors = msg.floors;
        this.projectsDir = msg.projectsDir ?? { dir: '', custom: false };
        this.upgrade = msg.upgrade ?? { available: false, phase: 'idle' };
        this.machine = msg.machine ?? { cpu: 0, cores: 0, memUsed: 0, memTotal: 0, history: [], workers: 0 };
        this.clock = undefined;
        this.sky = msg.sky ?? null;
        if (msg.jukebox) this.setJukebox(msg.jukebox);
        this.leaveOnMerge = msg.leaveOnMerge ?? { on: false };
        this.freshMain = msg.freshMain ?? { on: true };
        this.limitAutoContinue = msg.limitAutoContinue ?? { ...DEFAULT_LIMIT_AUTO_CONTINUE };
        this.shellIntegration = msg.shellIntegration ?? { on: true };
        this.subagents = msg.subagents ?? { ...SUBAGENT_DEFAULTS };
        this.bundledSkills = msg.bundledSkills ?? { on: true, disabled: [], skills: [] };
        this.hiddenModels = msg.hiddenModels ?? [];
        this.hideNativeModels = msg.hideNativeModels === true;
        this.workerLabels = msg.workerLabels ?? { settings: { ...WORKER_LABEL_DEFAULTS }, running: 0, queued: 0 };
        this.emit('workerLabels');
        this.workerAnswerMultiSelect = msg.workerAnswerMultiSelect === true;
        this.emit('hiddenModels');
        this.prompts = msg.prompts ?? { custom: {} };
        this.factory = msg.factory ?? emptyFactoryState();
        this.gemini = msg.gemini ?? emptyGeminiState();
        this.voice = msg.voice ?? defaultVoiceSettings();
        this.benchmarks = msg.benchmarks ?? emptyBenchmarksState();
        this.setup = msg.setup ?? emptySetupState();
        this.subscriptions = msg.subscriptions ?? emptySubscriptionsState();
        this.missionControl = msg.missionControl;
        this.building = new Map((msg.building ?? []).map((r) => [r.floor, { floor: r.floor, workers: [...r.workers], pulls: [...r.pulls] }]));
        this.enter(msg);
        for (const t of [
          'upgrade',
          'machine',
          'floors',
          'building',
          'projectsDir',
          'sky',
          'jukebox',
          'leaveOnMerge',
          'freshMain',
          'limitAutoContinue',
          'shellIntegration',
          'subagents',
          'bundledSkills',
          'prompts',
          'factory',
          'gemini',
          'voice',
          'benchmarks',
          'setup',
          'subscriptions',
          'missionControl',
        ] as Topic[])
          this.emit(t);
        break;
      case 'floor.enter':
        this.arrival = msg.arrival;
        this.enter(msg);
        this.emit('building');
        break;
      case 'floors':
        this.floors = msg.floors;
        for (const id of this.building.keys()) if (!msg.floors.some((f) => f.id === id)) this.building.delete(id);
        for (const f of msg.floors) if (!this.building.has(f.id)) this.building.set(f.id, { floor: f.id, workers: [], pulls: [] });
        if (this.project) {
          const floor = this.currentFloor();
          if (floor) this.project.branch = floor.branch;
        }
        this.emit('floors');
        this.emit('building');
        break;
      case 'building.worker': {
        let r = this.building.get(msg.floor);
        if (!r) this.building.set(msg.floor, (r = { floor: msg.floor, workers: [], pulls: [] }));
        const idx = r.workers.findIndex((w) => w.id === msg.worker.id);
        if (idx >= 0) r.workers[idx] = msg.worker;
        else r.workers.push(msg.worker);
        this.emit('building');
        break;
      }
      case 'building.remove': {
        const r = this.building.get(msg.floor);
        if (r) r.workers = r.workers.filter((w) => w.id !== msg.workerId);
        if (msg.floor !== this.floor) {
          const old = this.screens.get(msg.workerId);
          if (old) this.closeScreenBitmaps(old, msg.workerId);
          if (this.screens.delete(msg.workerId)) this.emit('screens');
        }
        this.emit('building');
        break;
      }
      case 'building.pulls': {
        const r = this.building.get(msg.floor);
        if (r) r.pulls = msg.pulls;
        else this.building.set(msg.floor, { floor: msg.floor, workers: [], pulls: msg.pulls });
        this.emit('building');
        break;
      }
      case 'projectsDir':
        this.projectsDir = msg.state;
        this.emit('projectsDir');
        break;
      case 'floor.repos':
        this.repos = { list: msg.repos, error: msg.error, loading: false, at: Date.now() };
        this.emit('repos');
        break;
      case 'worker.update':
        this.workers.set(msg.worker.id, msg.worker);
        this.emit('workers');
        break;
      case 'worker.remove': {
        this.workers.delete(msg.workerId);
        const old = this.screens.get(msg.workerId);
        if (old) this.closeScreenBitmaps(old, msg.workerId);
        if (this.screens.delete(msg.workerId)) this.emit('screens');
        this.emit('workers');
        break;
      }
      case 'screen': {
        let s = this.screens.get(msg.workerId);
        let changed = false;
        let fresh = false;
        if (!s || s.cols !== msg.cols || s.rows !== msg.rows) {
          s = { cols: msg.cols, rows: msg.rows, lines: Array.from({ length: msg.rows }, () => EMPTY_RUNS), placements: msg.full ? msg.placements : s?.placements, bitmaps: s?.bitmaps, cursor: msg.cursor, version: s?.version ?? 0 };
          void (this.screens.set(msg.workerId, s), (changed = true), (fresh = true));
        } else if (msg.full) {
          for (let y = 0; y < msg.rows; y++) {
            const next = msg.lines[y] ?? EMPTY_RUNS;
            if (!sameRuns(s.lines[y], next)) void ((s.lines[y] = next), (changed = true));
          }
          if (s.lines.length > msg.rows) void ((s.lines.length = msg.rows), (changed = true));
          if (!samePlacements(s.placements, msg.placements)) void ((s.placements = msg.placements), (changed = true));
        }
        if (!msg.full || fresh)
          for (const [k, v] of Object.entries(msg.lines)) {
            const y = Number(k);
            if (!sameRuns(s.lines[y], v)) void ((s.lines[y] = v), (changed = true));
          }
        if (msg.above !== undefined && !sameAbove(s.above, msg.above)) void ((s.above = msg.above), (changed = true));
        if (!msg.full && msg.placements !== undefined && !samePlacements(s.placements, msg.placements)) void ((s.placements = msg.placements), (changed = true));
        if (msg.images && this.decodeBitmaps) {
          const bitmaps = s.bitmaps ?? (s.bitmaps = new Map<number, ScreenBitmap>());
          for (const [rawId, img] of Object.entries(msg.images)) {
            const id = Number(rawId);
            const sig = kittyImageSignature(img);
            if (bitmaps.get(id)?.sig === sig) continue;
            const wid = msg.workerId;
            const pendingKey = `${wid}:${id}`;
            this.pendingImageSigs.set(pendingKey, sig);
            import('./term-kitty-overlay')
              .then(({ decodeScreenBitmap }) => decodeScreenBitmap(img))
              .then((bmp) => {
                if (!bmp) return;
                const cur = this.screens.get(wid);
                if (!cur || this.pendingImageSigs.get(pendingKey) !== sig) {
                  bmp.close?.();
                  return;
                }
                this.pendingImageSigs.delete(pendingKey);
                const map = cur.bitmaps ?? (cur.bitmaps = new Map<number, ScreenBitmap>());
                const prev = map.get(id);
                if (prev?.source && 'close' in prev.source && typeof prev.source.close === 'function') prev.source.close();
                void (map.set(id, { source: bmp, width: bmp.width, height: bmp.height, sig }), cur.version++, this.emit('screens', wid));
              })
              .catch(() => undefined);
          }
        }
        s.cursor = msg.cursor;
        if (changed) void (s.version++, this.emit('screens', msg.workerId));
        break;
      }
      case 'gh.issues':
        this.issues = msg.state;
        this.emit('issues');
        break;
      case 'gh.pulls':
        this.pulls = msg.state;
        this.emit('pulls');
        break;
      case 'upgrade':
        this.upgrade = msg.state;
        this.emit('upgrade');
        break;
      case 'decor':
        this.decor = msg.items;
        this.emit('decor');
        break;
      case 'jukebox':
        this.setJukebox(msg.state);
        this.emit('jukebox');
        break;
      case 'pong': {
        const rtt = performance.now() - msg.at;
        if (this.clock && rtt >= this.clock.rtt) break;
        this.clock = { offset: msg.now - (msg.at + rtt / 2), rtt };
        const was = this.jukebox.since;
        this.setJukebox(this.jukebox);
        if (Math.abs(this.jukebox.since - was) > 20) this.emit('jukebox');
        break;
      }
      case 'pipelines':
        this.pipelines = msg.state;
        this.emit('pipelines');
        break;
      case 'jira':
        this.jira = msg.state;
        this.emit('jira');
        break;
      case 'jira.board':
        this.jiraBoard = msg.state;
        this.emit('jiraBoard');
        break;
      case 'machine':
        this.machine = msg.state;
        this.emit('machine');
        break;
      case 'sky':
        this.sky = msg.state;
        this.emit('sky');
        break;
      case 'leaveOnMerge':
        this.leaveOnMerge = msg.state;
        this.emit('leaveOnMerge');
        break;
      case 'freshMain':
        this.freshMain = msg.state;
        this.emit('freshMain');
        break;
      case 'limitAutoContinue':
        this.limitAutoContinue = msg.state;
        this.emit('limitAutoContinue');
        break;
      case 'shellIntegration':
        this.shellIntegration = msg.state;
        this.emit('shellIntegration');
        break;
      case 'telemetry':
        this.telemetry = msg.state;
        this.emit('telemetry');
        break;
      case 'models.hidden':
        this.hiddenModels = msg.ids;
        this.hideNativeModels = msg.hideNative === true;
        this.emit('hiddenModels');
        break;
      case 'workerLabels':
        this.workerLabels = msg.state;
        this.emit('workerLabels');
        break;
      case 'subagents':
        this.subagents = msg.state;
        this.emit('subagents');
        break;
      case 'bundledSkills':
        this.bundledSkills = msg.state;
        this.emit('bundledSkills');
        break;
      case 'prompts':
        this.prompts = msg.state;
        this.emit('prompts');
        break;
      case 'factory':
        this.factory = msg.state;
        this.emit('factory');
        break;
      case 'gemini':
        this.gemini = msg.state;
        this.emit('gemini');
        break;
      case 'voice.settings':
        this.voice = msg.state;
        this.emit('voice');
        break;
      case 'benchmarks':
        this.benchmarks = msg.state;
        this.emit('benchmarks');
        break;
      case 'setup':
        this.setup = msg.state;
        this.emit('setup');
        break;
      case 'subscriptions':
        this.subscriptions = msg.state;
        this.emit('subscriptions');
        break;
      case 'visits':
        this.visits = msg.visits;
        this.emit('visits');
        break;
      case 'visit_say':
        this.lastSay = { visit: msg.visit, worker: msg.worker, text: msg.text };
        this.emit('visitSay');
        break;
      case 'missionControl':
        this.missionControl = msg.state;
        this.emit('missionControl');
        break;
      case 'worktreeSetup':
        if (msg.state.floor !== this.floor) break;
        this.worktreeSetup = msg.state;
        this.emit('worktreeSetup');
        break;
    }
  }
}
export const store = new Store();
function sameRuns(a: Run[] | undefined, b: Run[] | undefined): boolean {
  if (a === b) return true;
  const al = a?.length ?? 0;
  const bl = b?.length ?? 0;
  if (al !== bl) return false;
  for (let i = 0; i < al; i++) {
    const ar = a![i];
    const br = b![i];
    if (ar[0] !== br[0] || ar[1] !== br[1] || ar[2] !== br[2] || ar[3] !== br[3] || ar[4] !== br[4] || ar[5] !== br[5]) return false;
  }
  return true;
}
function sameAbove(a: Run[][] | undefined, b: Run[][] | undefined): boolean {
  if (a === b) return true;
  const al = a?.length ?? 0;
  const bl = b?.length ?? 0;
  if (al !== bl) return false;
  for (let i = 0; i < al; i++) if (!sameRuns(a![i], b![i])) return false;
  return true;
}
function samePlacements(a: ScreenPlacement[] | undefined, b: ScreenPlacement[] | undefined): boolean {
  if (a === b) return true;
  const al = a?.length ?? 0;
  const bl = b?.length ?? 0;
  if (al !== bl) return false;
  for (let i = 0; i < al; i++) {
    const ap = a![i];
    const bp = b![i];
    if (ap.id !== bp.id || ap.x !== bp.x || ap.y !== bp.y || ap.cols !== bp.cols || ap.rows !== bp.rows || ap.srcCol !== bp.srcCol || ap.srcRow !== bp.srcRow || ap.totalCols !== bp.totalCols || ap.totalRows !== bp.totalRows) return false;
  }
  return true;
}
export const words = (): ForgeWords => forgeWords(store.project?.forge);
