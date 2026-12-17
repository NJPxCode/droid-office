import { readFileSync, writeFileSync } from 'node:fs';
import { restoreStoredImages } from '../office-images.js';
import { noteAreas } from './formatting.js';
import { isPlainObject, restoreWorkerResult, str } from './results.js';
import { LOG_MAX, OPTION_MAX, OPTIONS_MAX, TASK_MAX, WEIGHT, type FinishCheck, type SubagentRecord, type TeamEvent, type TeamEventKind, type TeamNote, type TeamWorkers } from './types.js';
export type TeamPersistedState = {
  log: TeamEvent[];
  seq: number;
  nudged: Map<string, number>;
  idleSince: Map<string, number>;
  statusCursors: Map<string, number>;
  notes: Map<string, TeamNote>;
  subagents: Map<string, SubagentRecord>;
  watched: Map<string, Set<string>>;
  pullStates: Map<string, 'open' | 'merged' | 'closed'>;
  finishChecks: Map<string, FinishCheck>;
};
export function restoreTeamState(state: TeamPersistedState, filePath: string, workers: TeamWorkers, now: () => number): void {
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as {
      events?: unknown;
      nudged?: unknown;
      seq?: unknown;
      idleSince?: unknown;
      statusCursors?: unknown;
      notes?: unknown;
      former?: unknown;
      watched?: unknown;
      pullStates?: unknown;
      finishChecks?: unknown;
    };
    if (Array.isArray(raw.former))
      for (const entry of raw.former) {
        if (!isPlainObject(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' || typeof entry.lead !== 'string') continue;
        const wt =
          isPlainObject(entry.worktree) && typeof entry.worktree.path === 'string' && typeof entry.worktree.branch === 'string'
            ? { path: entry.worktree.path, branch: entry.worktree.branch, ...(typeof entry.worktree.base === 'string' ? { base: entry.worktree.base } : {}), ...(typeof entry.worktree.from === 'string' ? { from: entry.worktree.from } : {}) }
            : undefined;
        const pr = isPlainObject(entry.pr) && typeof entry.pr.number === 'number' && typeof entry.pr.url === 'string' ? { number: entry.pr.number, url: entry.pr.url } : undefined;
        state.subagents.set(entry.id, {
          id: entry.id,
          name: entry.name,
          lead: entry.lead,
          ...(typeof entry.deskId === 'string' ? { deskId: entry.deskId } : {}),
          ...(typeof entry.model === 'string' ? { model: entry.model } : {}),
          ...(typeof entry.effort === 'string' ? { effort: entry.effort } : {}),
          ...(typeof entry.task === 'string' ? { task: entry.task } : {}),
          ...(wt ? { worktree: wt } : {}),
          ...(pr ? { pr } : {}),
        });
      }
    if (raw.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes))
      for (const [id, value] of Object.entries(raw.notes)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const note = value as Record<string, unknown>;
        if (workers.get(id) && typeof note.text === 'string' && typeof note.at === 'number') state.notes.set(id, { text: str(note.text, 1000).trim(), areas: noteAreas(note.areas), at: note.at });
      }
    if (raw.watched && typeof raw.watched === 'object' && !Array.isArray(raw.watched))
      for (const [leadId, ids] of Object.entries(raw.watched)) {
        if (!Array.isArray(ids) || (!workers.get(leadId) && !workers.buildingAgent?.(leadId))) continue;
        const valid = ids.filter((id): id is string => typeof id === 'string' && id !== leadId && !!workers.get(id));
        if (valid.length) state.watched.set(leadId, new Set(valid));
      }
    if (raw.pullStates && typeof raw.pullStates === 'object' && !Array.isArray(raw.pullStates))
      for (const [key, pullState] of Object.entries(raw.pullStates)) {
        const workerId = key.split(':')[0];
        if ((pullState === 'open' || pullState === 'merged' || pullState === 'closed') && workerId && workers.get(workerId)) state.pullStates.set(key, pullState);
      }
    if (isPlainObject(raw.finishChecks))
      for (const [id, value] of Object.entries(raw.finishChecks)) {
        if (!isPlainObject(value) || !workers.get(id)?.lead) continue;
        const entry: FinishCheck = {
          ...(Number.isSafeInteger(value.ready) ? { ready: value.ready as number } : {}),
          ...(value.wait === 'question' || value.wait === 'report' ? { wait: value.wait } : {}),
          ...(Number.isSafeInteger(value.checked) ? { checked: value.checked as number } : {}),
        };
        if (Object.keys(entry).length) state.finishChecks.set(id, entry);
      }
    if (Number.isSafeInteger(raw.seq)) state.seq = raw.seq as number;
    if (raw.idleSince && typeof raw.idleSince === 'object')
      for (const [id, at] of Object.entries(raw.idleSince)) {
        const status = workers.get(id)?.status;
        if ((status === 'idle' || status === 'done' || status === 'offline') && typeof at === 'number' && Number.isFinite(at) && at <= now()) state.idleSince.set(id, at);
      }
    const kinds = new Set<string>(Object.keys(WEIGHT));
    for (const e of Array.isArray(raw.events) ? raw.events : []) {
      if (!e || typeof e !== 'object') continue;
      const x = e as Record<string, unknown>;
      if (typeof x.lead !== 'string' || typeof x.worker !== 'string' || typeof x.name !== 'string' || !kinds.has(String(x.kind)) || typeof x.seq !== 'number' || typeof x.at !== 'number') continue;
      const restoredImages = restoreStoredImages(x.images);
      const restoredResult = restoreWorkerResult(x.result);
      state.log.push({
        seq: x.seq,
        lead: x.lead,
        worker: x.worker,
        name: x.name,
        kind: x.kind as TeamEventKind,
        at: x.at,
        ...(typeof x.text === 'string' ? { text: x.text.slice(0, TASK_MAX) } : {}),
        ...(Array.isArray(x.options)
          ? {
              options: x.options
                .filter((o): o is string => typeof o === 'string')
                .map((o) => o.slice(0, OPTION_MAX))
                .slice(0, OPTIONS_MAX),
            }
          : {}),
        ...(x.seen === true ? { seen: true } : {}),
        ...(x.answered === true ? { answered: true } : {}),
        ...(typeof x.pushedSha === 'string' && /^[0-9a-f]{40,64}$/.test(x.pushedSha) ? { pushedSha: x.pushedSha } : {}),
        ...(typeof x.prUrl === 'string' ? { prUrl: x.prUrl.slice(0, 2000) } : {}),
        ...(x.progress === true ? { progress: true as const } : {}),
        ...(x.watched === true ? { watched: true as const } : {}),
        ...(x.gate === 'silent' ? { gate: 'silent' as const } : {}),
        ...(restoredImages ? { images: restoredImages } : {}),
        ...(restoredResult ? { result: restoredResult } : {}),
      });
    }
    state.log = state.log.slice(-LOG_MAX);
    if (raw.nudged && typeof raw.nudged === 'object') for (const [k, v] of Object.entries(raw.nudged)) if (typeof v === 'number') state.nudged.set(k, v);
    if (raw.statusCursors && typeof raw.statusCursors === 'object') for (const [id, seq] of Object.entries(raw.statusCursors)) if (Number.isSafeInteger(seq) && (seq as number) >= 0) state.statusCursors.set(id, seq as number);
  } catch {
    // nothing kept yet
  }
  state.log = state.log.filter((e) => !!workers.get(e.lead) || workers.buildingAgent?.(e.lead));
  for (const [subId, rec] of state.subagents) if (!workers.get(rec.lead) && !workers.buildingAgent?.(rec.lead)) state.subagents.delete(subId);
  state.seq = state.log.reduce((m, e) => Math.max(m, e.seq), Math.max(state.seq, ...state.statusCursors.values()));
}
export function persistTeamState(state: TeamPersistedState, filePath: string): void {
  try {
    const watched = Object.fromEntries([...state.watched].filter(([, ids]) => ids.size > 0).map(([leadId, ids]) => [leadId, [...ids]]));
    writeFileSync(
      filePath,
      JSON.stringify({
        seq: state.seq,
        events: state.log,
        nudged: Object.fromEntries(state.nudged),
        idleSince: Object.fromEntries(state.idleSince),
        statusCursors: Object.fromEntries(state.statusCursors),
        notes: Object.fromEntries(state.notes),
        former: [...state.subagents.values()].slice(-LOG_MAX),
        ...(Object.keys(watched).length ? { watched } : {}),
        ...(state.pullStates.size ? { pullStates: Object.fromEntries(state.pullStates) } : {}),
        ...(state.finishChecks.size ? { finishChecks: Object.fromEntries(state.finishChecks) } : {}),
      }),
      { mode: 0o600 },
    );
  } catch {
    // disk issues shouldn't take the office down
  }
}
