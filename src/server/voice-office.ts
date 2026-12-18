import { ORCHESTRATOR_ID, type MissionControlState } from '../shared/mission-control.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { activityWords, isOrchestratorName, VOICE_STATUS_WORDS, workerAskSummary, type VoiceOfficeFloor, type VoiceOfficeSnapshot, type VoiceOfficeWorker, type VoiceStopResult, type VoiceTerminalResult } from '../shared/voice-relay.js';
const DEFAULT_TERMINAL_LINES = 40;
const MAX_TERMINAL_LINES = 200;
const TERMINAL_CHAR_CAP = 4000;
export type VoiceOfficeFloorSource = {
  id: string;
  name: string;
  branch?: string;
  workers: readonly WorkerInfo[];
};
export type VoiceOfficeSource = {
  floors(): VoiceOfficeFloorSource[];
  mission(): MissionControlState | undefined;
  tail(workerId: string, lines: number, floorId?: string): string | undefined;
  /** Cancels the Orchestrator's active turn; false when there was none to cancel. */
  interrupt?(): boolean;
  /** Cancels an agent worker's active turn on a floor; false when there was none to cancel. */
  cancelTurn?(workerId: string, floorId: string): boolean;
  now?(): number;
};
type Found = { floor: VoiceOfficeFloorSource; worker: WorkerInfo };
const active = (status: WorkerInfo['status']) => status === 'working' || status === 'starting';
const resting = (status: WorkerInfo['status']) => status === 'idle' || status === 'done' || status === 'exited' || status === 'offline';
/** Agent workers only: shells have no turn, title card or Droid terminal to speak about. */
const agents = (f: VoiceOfficeFloorSource) => f.workers.filter((w) => w.kind !== 'shell');
const titleOf = (w: WorkerInfo) => w.task?.name?.trim() || w.title?.trim() || undefined;
function toVoiceWorker(w: WorkerInfo): VoiceOfficeWorker {
  const title = titleOf(w);
  const base = { name: w.name, status: VOICE_STATUS_WORDS[w.status] ?? w.status, ...(title ? { title } : {}) };
  if (resting(w.status)) return base;
  const rawSummary = w.task?.summary?.trim() || undefined;
  const summary = rawSummary && rawSummary !== title ? rawSummary : undefined;
  const doing = active(w.status) ? activityWords(w.activity) : undefined;
  const waitingOn = workerAskSummary(w);
  return {
    ...base,
    ...(summary ? { summary } : {}),
    ...(doing ? { doing } : {}),
    ...(waitingOn ? { waitingOn } : {}),
    ...(w.lead === ORCHESTRATOR_ID ? { team: true as const } : {}),
  };
}
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const ORDINALS = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
/** "2", "floor 2", "floor two", "the second floor" → 2. */
function floorNumber(ref: string): number | undefined {
  const words = ref
    .toLowerCase()
    .replace(/\b(the|floor|number|no\.?)\b|#/g, ' ')
    .trim()
    .replace(/(\d+)(st|nd|rd|th)$/, '$1');
  if (/^\d+$/.test(words)) return Number(words);
  const n = NUMBER_WORDS.indexOf(words);
  if (n > 0) return n;
  const o = ORDINALS.indexOf(words);
  return o > 0 ? o : undefined;
}
/**
 * Speech-friendly floor lookup: exact id or name first, then a 1-based floor number in office order, then a
 * case-insensitive substring that only one floor's name contains.
 */
export function matchFloor(floors: readonly VoiceOfficeFloorSource[], ref: string): VoiceOfficeFloorSource[] {
  const want = ref.trim().toLowerCase();
  if (!want) return [];
  const exact = floors.filter((f) => f.id.toLowerCase() === want || f.name.trim().toLowerCase() === want);
  if (exact.length) return exact;
  const n = floorNumber(want);
  if (n !== undefined) return floors[n - 1] ? [floors[n - 1]] : [];
  const bare = want.replace(/\bfloor\b/g, '').trim();
  const partial = bare ? floors.filter((f) => f.name.toLowerCase().includes(bare)) : [];
  return partial.length === 1 ? partial : [];
}
const floorNames = (floors: readonly VoiceOfficeFloorSource[]) => floors.map((f, i) => `${i + 1}. ${f.name}`).join(', ');
function pickFloors(floors: VoiceOfficeFloorSource[], ref: string | undefined): VoiceOfficeFloorSource[] | { error: string } {
  if (!ref?.trim()) return floors;
  const matched = matchFloor(floors, ref);
  if (matched.length) return matched;
  return { error: `No open floor matches ${ref.trim()}.${floors.length ? ` Open floors: ${floorNames(floors)}.` : ' No floors are open.'}` };
}
/** Builds a single read-only snapshot of the Orchestrator and every open floor (or one floor) for `check_office`. */
export function buildVoiceOfficeSnapshot(source: VoiceOfficeSource, floorFilter?: string): VoiceOfficeSnapshot | { error: string } {
  const o = source.mission()?.orchestrator;
  const ow = o?.agent?.worker;
  const now = (source.now ?? Date.now)();
  const selected = pickFloors(source.floors(), floorFilter);
  if ('error' in selected) return selected;
  const waitingOn = workerAskSummary(ow);
  const doing = ow && active(ow.status) ? activityWords(ow.activity) : undefined;
  const orchestrator = !o
    ? { status: 'not connected' }
    : !o.settings.on
      ? { status: 'off' }
      : {
          status: o.blocked ? `can't start: ${o.blocked}` : ow ? VOICE_STATUS_WORDS[ow.status] : 'ready for its first request',
          ...(doing ? { doing } : {}),
          ...(ow?.status === 'working' && ow.workingSince ? { workingForSeconds: Math.max(0, Math.round((now - ow.workingSince) / 1000)) } : {}),
          ...(waitingOn ? { waitingOn } : {}),
        };
  const floors: VoiceOfficeFloor[] = selected.map((f) => ({ name: f.name, ...(f.branch ? { branch: f.branch } : {}), workers: agents(f).map(toVoiceWorker) }));
  return { orchestrator, floors };
}
/** Plain text with whole lines only: leading lines are dropped until it fits the cap; a single overlong line keeps its end. */
export function trimTerminal(raw: string): { terminal: string; lines: number; truncated?: true } {
  const all = raw.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n');
  let start = 0;
  let size = all.join('\n').length;
  while (size > TERMINAL_CHAR_CAP && start < all.length - 1) size -= all[start++].length + 1;
  const kept = all.slice(start);
  const text = kept.join('\n');
  const terminal = text.length > TERMINAL_CHAR_CAP ? `…${text.slice(-(TERMINAL_CHAR_CAP - 1))}` : text;
  if (!terminal) return { terminal: '', lines: 0 };
  return { terminal, lines: kept.length, ...(start > 0 || terminal !== text ? { truncated: true as const } : {}) };
}
/** Exact name or id first, then a case-insensitive substring of the name; agent workers on the given floors only. */
function findWorkers(floors: readonly VoiceOfficeFloorSource[], want: string): Found[] {
  const all = floors.flatMap((floor) => agents(floor).map((worker) => ({ floor, worker })));
  const exact = all.filter(({ worker }) => worker.name.trim().toLowerCase() === want || worker.id.toLowerCase() === want);
  if (exact.length) return exact;
  return all.filter(({ worker }) => worker.name.toLowerCase().includes(want));
}
/** One agent worker by spoken name, or a plain error that lists who is there or asks which floor. */
function resolveWorker(source: VoiceOfficeSource, rawName: string, floorFilter: string | undefined): Found | { error: string } {
  const name = rawName.trim();
  const floors = pickFloors(source.floors(), floorFilter);
  if ('error' in floors) return floors;
  const want = name.toLowerCase();
  const matches = findWorkers(floors, want);
  if (!matches.length) {
    const shell = floors.some((f) => f.workers.some((w) => w.kind === 'shell' && w.name.trim().toLowerCase() === want));
    if (shell) return { error: `${name} is a shell, not an agent worker. Voice tools only reach agent workers.` };
    const available = floors.flatMap((f) => agents(f).map((w) => (floors.length > 1 ? `${w.name} (${f.name})` : w.name)));
    const scope = floorFilter?.trim() ? ` on ${floorFilter.trim()}` : ' in the office';
    return { error: `No worker named ${name}${scope}.${available.length ? ` Workers: ${available.join(', ')}.` : ' No agent workers are open.'}` };
  }
  if (matches.length > 1) {
    const exact = matches.every((m) => m.worker.name.trim().toLowerCase() === matches[0].worker.name.trim().toLowerCase());
    const who = exact ? `More than one worker named ${matches[0].worker.name}` : `More than one worker matches ${name}`;
    return { error: `${who}: ${matches.map((m) => `${m.worker.name} on ${m.floor.name}`).join(', ')}. Ask which one they mean.` };
  }
  return matches[0];
}
const clampLines = (raw: number | undefined) => Math.max(1, Math.min(MAX_TERMINAL_LINES, typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_TERMINAL_LINES));
/** Reads the last N plain-text terminal lines of an agent worker on any open floor (or the Orchestrator) for `read_terminal`. */
export function readVoiceTerminal(source: VoiceOfficeSource, rawName: string, floorFilter?: string, rawLines?: number): VoiceTerminalResult | { error: string } {
  const name = rawName.trim();
  if (!name) return { error: 'Name the worker whose terminal to read.' };
  const lines = clampLines(rawLines);
  if (isOrchestratorName(name)) {
    const ow = source.mission()?.orchestrator.agent?.worker;
    const raw = source.tail(ORCHESTRATOR_ID, lines);
    if (raw === undefined) return { error: `The Orchestrator has no terminal to read yet (${ow ? VOICE_STATUS_WORDS[ow.status] : 'not started'}).` };
    const t = trimTerminal(raw);
    const title = ow && titleOf(ow);
    return { worker: ow?.name ?? 'Orchestrator', status: ow ? VOICE_STATUS_WORDS[ow.status] : 'idle', ...(title ? { title } : {}), ...t, terminal: t.terminal || '(terminal is empty)' };
  }
  const found = resolveWorker(source, name, floorFilter);
  if ('error' in found) return found;
  const { floor, worker } = found;
  const raw = source.tail(worker.id, lines, floor.id);
  if (raw === undefined) {
    const why = worker.cloud ? 'a cloud worker without a local terminal' : VOICE_STATUS_WORDS[worker.status];
    return { error: `${worker.name} on ${floor.name} has no terminal to read (${why}).` };
  }
  const t = trimTerminal(raw);
  const title = titleOf(worker);
  return { worker: worker.name, floor: floor.name, status: VOICE_STATUS_WORDS[worker.status] ?? worker.status, ...(title ? { title } : {}), ...t, terminal: t.terminal || '(terminal is empty)' };
}
/**
 * `stop_work`: cancels the active turn of the Orchestrator (no name) or a named agent worker on any open floor. It
 * goes straight to the office, so it works while the Orchestrator waits on its team or on the owner. It never
 * dismisses a worker or touches a shell.
 */
export function stopVoiceWork(source: VoiceOfficeSource, rawName?: string, floorFilter?: string): VoiceStopResult | { error: string } {
  const name = rawName?.trim();
  if (!name || isOrchestratorName(name)) {
    const ow = source.mission()?.orchestrator.agent?.worker;
    if (ow?.status === 'needs_input') return { error: 'Nothing was stopped. The Orchestrator is waiting on the owner’s answer on screen: answer or dismiss it there with Answer it.' };
    if (ow?.status !== 'working' || !source.interrupt) return { error: 'Nothing was stopped. The Orchestrator isn’t in the middle of a turn.' };
    return source.interrupt() ? { stopped: 'Orchestrator', result: 'I stopped the Orchestrator’s current turn.' } : { error: 'Nothing was stopped. The Orchestrator’s turn couldn’t be cancelled right now.' };
  }
  const found = resolveWorker(source, name, floorFilter);
  if ('error' in found) return { error: `Nothing was stopped. ${found.error}` };
  const { floor, worker } = found;
  if (worker.kind === 'cloud') return { error: `Nothing was stopped. ${worker.name} on ${floor.name} is a cloud worker: stop it from its pane.` };
  if (worker.status === 'needs_input') return { error: `Nothing was stopped. ${worker.name} on ${floor.name} is waiting on an answer on screen, not working.` };
  if (worker.status !== 'working') return { error: `Nothing was stopped. ${worker.name} on ${floor.name} isn’t working (${VOICE_STATUS_WORDS[worker.status] ?? worker.status}).` };
  if (!source.cancelTurn?.(worker.id, floor.id)) return { error: `Nothing was stopped. ${worker.name}’s turn on ${floor.name} couldn’t be cancelled right now.` };
  return { stopped: worker.name, floor: floor.name, result: `I stopped ${worker.name}’s current turn on ${floor.name}. ${worker.name} is still hired.` };
}
