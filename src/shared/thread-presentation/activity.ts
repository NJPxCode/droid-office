import { toolLeaf as leaf } from '../thread-diff.js';
import type { ThreadEntry } from '../worker-thread.js';
import { plural, sentence, str, threadList, threadToolName } from './format.js';
import { argumentsOf, mcpParts } from './tool-entry.js';
import type { ActionKind, ActivityState, ThreadAction, ThreadBlock, ThreadModelAction, ThreadSegment } from './types.js';
const counts: Record<ActionKind, [string, string]> = {
  read: ['Read a file', 'Read %d files'],
  list: ['Listed a folder', 'Listed %d folders'],
  search: ['Searched the code', 'Searched %d times'],
  command: ['Ran a command', 'Ran %d commands'],
  edit: ['Edited a file', 'Edited %d files'],
  create: ['Created a file', 'Created %d files'],
  web: ['Read a web page', 'Read %d web pages'],
  webSearch: ['Searched the web', 'Searched the web %d times'],
  delegate: ['Ran a subagent', 'Ran %d subagents'],
  skill: ['Used a skill', 'Used %d skills'],
  ask: ['Asked you a question', 'Asked you %d questions'],
  memory: ['Checked memory', 'Used memory %d times'],
  script: ['Ran a script', 'Ran %d scripts'],
  plan: ['Updated the plan', 'Updated the plan %d times'],
  taskStop: ['Stopped a background task', 'Stopped %d background tasks'],
  loopCreate: ['Scheduled a loop', 'Scheduled %d loops'],
  loopList: ['Checked scheduled loops', 'Checked scheduled loops %d times'],
  loopPause: ['Paused a loop', 'Paused %d loops'],
  loopResume: ['Resumed a loop', 'Resumed %d loops'],
  loopCancel: ['Cancelled a loop', 'Cancelled %d loops'],
  other: ['Used a tool', 'Used %d tools'],
};
const controls: Partial<Record<ActionKind, [string, string, string]>> = {
  taskStop: ['stop background tasks', 'Stopping a background task', 'Background task stop cancelled'],
  loopCreate: ['schedule loops', 'Scheduling a loop', 'Loop scheduling cancelled'],
  loopList: ['check scheduled loops', 'Checking scheduled loops', 'Loop check cancelled'],
  loopPause: ['pause loops', 'Pausing a loop', 'Loop pause cancelled'],
  loopResume: ['resume loops', 'Resuming a loop', 'Loop resume cancelled'],
  loopCancel: ['cancel loops', 'Cancelling a loop', 'Loop cancellation cancelled'],
};
const doing: Record<ActionKind, [string, string]> = {
  read: ['Reading a file', 'Reading %d files'],
  list: ['Listing a folder', 'Listing %d folders'],
  search: ['Searching the code', 'Searching %d times'],
  command: ['Running a command', 'Running %d commands'],
  edit: ['Editing a file', 'Editing %d files'],
  create: ['Creating a file', 'Creating %d files'],
  web: ['Reading a web page', 'Reading %d web pages'],
  webSearch: ['Searching the web', 'Searching the web %d times'],
  delegate: ['Running a subagent', 'Running %d subagents'],
  skill: ['Using a skill', 'Using %d skills'],
  ask: ['Asking you a question', 'Asking you %d questions'],
  memory: ['Checking memory', 'Using memory %d times'],
  script: ['Running a script', 'Running %d scripts'],
  plan: ['Updating the plan', 'Updating the plan %d times'],
  taskStop: ['Stopping a background task', 'Stopping %d background tasks'],
  loopCreate: ['Scheduling a loop', 'Scheduling %d loops'],
  loopList: ['Checking scheduled loops', 'Checking scheduled loops %d times'],
  loopPause: ['Pausing a loop', 'Pausing %d loops'],
  loopResume: ['Resuming a loop', 'Resuming %d loops'],
  loopCancel: ['Cancelling a loop', 'Cancelling %d loops'],
  other: ['Using a tool', 'Using %d tools'],
};
type LabelItem = { units: readonly string[]; category: ActionKind; state: ActivityState; causedBy?: string; title: string };
function summaryLabel(items: readonly LabelItem[], live: boolean): string {
  const counted = items.filter((item) => !item.causedBy && !(item.state === 'failed' && (item.category === 'plan' || item.category === 'skill')));
  if (!counted.length && items.length) return (items.find((item) => !item.causedBy) ?? items[0]).title;
  const kinds = new Map<ActionKind, Set<string>>();
  for (const item of counted) {
    if (!kinds.has(item.category)) kinds.set(item.category, new Set());
    for (const unit of item.units) kinds.get(item.category)?.add(unit);
  }
  const words = live ? doing : counts;
  const entries = [...kinds.entries()];
  const parts = entries.slice(0, 3).map(([kind, units]) => {
    const control = controls[kind];
    const group = counted.filter((item) => item.category === kind);
    if (control && units.size === 1) {
      const first = group[0];
      return first.state === 'cancelled' ? control[2] : (live && first.state !== 'failed') || first.state === 'working' || first.state === 'incomplete' ? control[1] : first.title;
    }
    if (control && group.some((item) => item.state === 'failed' || item.state === 'cancelled' || (!live && item.state !== 'complete'))) return `${units.size} attempts to ${control[0]}`;
    return units.size === 1 ? words[kind][0] : words[kind][1].replace('%d', String(units.size));
  });
  const folded = new Set(entries.slice(3).map(([kind]) => kind));
  const more = counted.filter((item) => folded.has(item.category)).length;
  if (more) parts.push(`${more} more`);
  return parts.join(' · ') || (live ? 'Thinking' : 'Thought');
}
const countsFiles = (category: ActionKind) => category === 'edit' || category === 'create';
export const activityLabel = (actions: ThreadAction[]): string =>
  summaryLabel(
    actions.map((action) => ({ ...action, units: countsFiles(action.category) ? (action.paths.length ? action.paths : [action.title]) : [action.entry.id] })),
    false,
  );
export function activityLiveLabel(blocks: readonly ThreadBlock[]): string {
  const actions = blocks.flatMap((block) => (block.kind === 'tools' ? block.actions : []));
  return summaryLabel(
    actions.map((action) => ({ ...action, units: countsFiles(action.category) ? (action.changes?.length ? action.changes.map((change) => change.path) : [action.title]) : [action.id] })),
    true,
  );
}
const EXPLORE = new Set(['read', 'grep', 'glob', 'ls', 'websearch']);
const EXECUTE_PERIOD = 8;
const TASK_GROUP_MIN = 5;
function exploreLabel(actions: readonly ThreadAction[], thoughts: number, live: boolean): { action: string; details: string; providers?: string[] } {
  const searches = actions.filter((a) => EXPLORE.has(leaf(a.entry.name)));
  const skills = actions.filter((a) => leaf(a.entry.name) === 'skill').length;
  const apps = actions.filter((a) => mcpParts(a.entry.name));
  const thought = live ? 'thinking' : `thought ${plural(thoughts, 'time')}`;
  if (apps.length) {
    const providers = [...new Set(apps.map((a) => threadToolName(mcpParts(a.entry.name)?.server ?? '')))];
    const extras = [searches.length ? plural(searches.length, 'search', 'searches') : '', skills ? `${live ? 'loading' : 'loaded'} ${plural(skills, 'skill')}` : '', thoughts ? thought : ''].filter(Boolean);
    const lead = providers.length > 2 ? plural(providers.length, 'app') : threadList(providers);
    return { action: `${live ? 'Performing' : 'Performed'} ${plural(apps.length, 'action')} in`, details: threadList([lead, ...extras]), providers };
  }
  const extras = [searches.length && skills ? `${live ? 'loading' : 'loaded'} ${plural(skills, 'skill')}` : '', thoughts ? thought : ''].filter(Boolean);
  if (!searches.length) {
    const lead = plural(skills, 'skill');
    return { action: live ? 'Loading' : 'Loaded', details: threadList([lead, ...extras]) };
  }
  const files = !thoughts && searches.every((a) => leaf(a.entry.name) === 'read');
  return { action: live ? 'Exploring' : 'Explored', details: threadList([files ? plural(searches.length, 'file') : plural(searches.length, 'search', 'searches'), ...extras]) };
}
function repeatPeriod(summaries: readonly string[], at: number): number {
  for (let period = 1; period <= EXECUTE_PERIOD && at + period * 2 <= summaries.length; period++) {
    let same = true;
    for (let i = at + period; i < at + period * 2; i++) if (summaries[i] !== summaries[i - period]) same = false;
    if (same) return period;
  }
  return 0;
}
export function activitySegments(blocks: readonly ThreadBlock[], actionsOf: ReadonlyMap<string, ThreadAction[]>, live: boolean): ThreadSegment[] {
  type Item = { block: ThreadBlock; action?: ThreadAction; model?: ThreadModelAction };
  const segments: ThreadSegment[] = [];
  let run: Item[] = [];
  const flushRun = () => {
    const items = run;
    run = [];
    const calls = items.filter((item) => item.action);
    if (!calls.length) {
      for (const item of items) segments.push({ kind: 'thought', blockId: item.block.id });
      return;
    }
    const thoughts = items.length - calls.length;
    const first = items[0];
    segments.push({
      kind: 'explore',
      id: `explore:${first.model?.id ?? first.block.id}`,
      blockIds: [...new Set(items.map((item) => item.block.id))],
      actionIds: calls.map((item) => item.model?.id ?? ''),
      ...exploreLabel(
        calls.map((item) => item.action as ThreadAction),
        thoughts,
        false,
      ),
      live: false,
      open: false,
    });
  };
  for (const block of blocks) {
    if (block.kind === 'thought') {
      run.push({ block });
      continue;
    }
    const raw = actionsOf.get(block.id) ?? [];
    for (const [index, model] of block.actions.entries()) {
      const action = raw[index];
      const name = leaf(action?.entry.name);
      if (action && (EXPLORE.has(name) || name === 'skill' || (mcpParts(action.entry.name) && !model.card))) {
        run.push({ block, action, model });
        continue;
      }
      void (flushRun(), segments.push({ kind: 'tool', blockId: block.id, actionId: model.id }));
    }
  }
  flushRun();
  const models = new Map(blocks.flatMap((block) => (block.kind === 'tools' ? block.actions.map((model) => [model.id, model] as const) : [])));
  const raws = new Map([...actionsOf.values()].flat().map((action) => [action.entry.id, action] as const));
  const folded = foldTools(segments, models, raws, live);
  const tail = folded.at(-1);
  if (live && tail && (tail.kind === 'explore' || tail.kind === 'repeat' || tail.kind === 'tasks')) {
    void ((tail.live = true), (tail.open = true));
    if (tail.kind === 'explore') {
      const calls = tail.actionIds.map((id) => raws.get(id)).filter((action): action is ThreadAction => !!action);
      const thoughts = tail.blockIds.filter((id) => blocks.find((block) => block.id === id)?.kind === 'thought').length;
      Object.assign(tail, exploreLabel(calls, thoughts, true));
    }
  }
  return folded;
}
export function activityStepSegments(blocks: readonly ThreadBlock[], actionsOf: ReadonlyMap<string, ThreadAction[]>, live: boolean): ThreadSegment[] | undefined {
  const raws = new Map([...actionsOf.values()].flat().map((action) => [action.entry.id, action] as const));
  const stepOf = (action: ThreadAction | undefined): { id: string; text: string } | undefined => {
    if (!action) return undefined;
    if (action.entry.stepId && action.entry.stepText) return { id: action.entry.stepId, text: action.entry.stepText };
    if (action.causedBy) {
      const cause = raws.get(action.causedBy);
      if (cause?.entry.stepId && cause.entry.stepText) return { id: cause.entry.stepId, text: cause.entry.stepText };
    }
    return undefined;
  };
  if (![...raws.values()].some((action) => stepOf(action))) return undefined;
  const segments: ThreadSegment[] = [];
  const seenStepIds = new Set<string>();
  let plainBlocks: ThreadBlock[] = [];
  let plainActions = new Map<string, ThreadAction[]>();
  let run: { stepId: string; label: string; items: { action: ThreadAction; model: ThreadModelAction }[] }[] = [];
  const flushPlain = () => {
    if (!plainBlocks.length) return;
    void (segments.push(...activitySegments(plainBlocks, plainActions, false)), (plainBlocks = []), (plainActions = new Map()));
  };
  const flushStep = () => {
    for (const { stepId, label, items } of run) {
      const baseId = `step:${stepId}`;
      const id = seenStepIds.has(baseId) ? `${baseId}:${items[0].model.id}` : baseId;
      seenStepIds.add(id);
      const real = items.filter((item) => !item.model.causedBy);
      const working = live && items.some((item) => item.model.state === 'working');
      segments.push({ kind: 'step', id, actionIds: items.map((item) => item.model.id), label, count: real.length || items.length, failed: real.filter((item) => item.model.state === 'failed').length, live: working, open: false });
    }
    run = [];
  };
  for (const block of blocks) {
    if (block.kind === 'thought') {
      void (flushStep(), plainBlocks.push(block));
      continue;
    }
    const raw = actionsOf.get(block.id) ?? [];
    let pendingModels: ThreadModelAction[] = [];
    let pendingRaw: ThreadAction[] = [];
    const flushPendingPlain = () => {
      if (!pendingModels.length) return;
      void (plainBlocks.push({ ...block, actions: pendingModels }), plainActions.set(block.id, pendingRaw), (pendingModels = []), (pendingRaw = []));
    };
    for (const [index, model] of block.actions.entries()) {
      const action = raw[index];
      const step = stepOf(action);
      if (!step || !action) {
        void (flushStep(), pendingModels.push(model));
        if (action) pendingRaw.push(action);
        continue;
      }
      void (flushPendingPlain(), flushPlain());
      let current = run.find((open) => open.stepId === step.id);
      if (!current) void ((current = { stepId: step.id, label: step.text, items: [] }), run.push(current));
      current.items.push({ action, model });
    }
    flushPendingPlain();
  }
  void (flushStep(), flushPlain());
  const tail = segments.at(-1);
  if (live && tail && (tail.kind === 'explore' || tail.kind === 'repeat' || tail.kind === 'tasks')) {
    void ((tail.live = true), (tail.open = true));
    if (tail.kind === 'explore') {
      const calls = tail.actionIds.map((id) => raws.get(id)).filter((action): action is ThreadAction => !!action);
      const thoughts = tail.blockIds.filter((id) => blocks.find((block) => block.id === id)?.kind === 'thought').length;
      Object.assign(tail, exploreLabel(calls, thoughts, true));
    }
  }
  return segments;
}
function foldTools(segments: ThreadSegment[], models: ReadonlyMap<string, ThreadModelAction>, raws: ReadonlyMap<string, ThreadAction>, live: boolean): ThreadSegment[] {
  const out: ThreadSegment[] = [];
  const nameOf = (segment: ThreadSegment) => (segment.kind === 'tool' ? leaf(raws.get(segment.actionId)?.entry.name) : '');
  const summaryOf = (segment: ThreadSegment) => (segment.kind === 'tool' ? str(argumentsOf(raws.get(segment.actionId)?.entry ?? ({} as ThreadEntry)).summary) : '');
  for (let at = 0; at < segments.length; ) {
    const segment = segments[at];
    if (nameOf(segment) === 'execute' && summaryOf(segment)) {
      let end = at;
      while (end < segments.length && nameOf(segments[end]) === 'execute' && summaryOf(segments[end])) end++;
      const run = segments.slice(at, end);
      const summaries = run.map(summaryOf);
      for (let i = 0; i < run.length; ) {
        const period = repeatPeriod(summaries, i);
        if (!period) {
          void (out.push(run[i]), i++);
          continue;
        }
        let stop = i + period * 2;
        while (stop < summaries.length && summaries[stop] === summaries[stop - period]) stop++;
        const ids = run.slice(i, stop).map((item) => (item.kind === 'tool' ? item.actionId : ''));
        void (out.push({ kind: 'repeat', id: `repeat:${ids[0]}`, actionIds: ids, summaries: summaries.slice(i, i + period).map(sentence), times: Math.ceil(ids.length / period), live: false, open: false }), (i = stop));
      }
      at = end;
      continue;
    }
    if (nameOf(segment) === 'task') {
      let end = at;
      while (end < segments.length && nameOf(segments[end]) === 'task') end++;
      if (end - at >= TASK_GROUP_MIN) {
        const ids = segments.slice(at, end).map((item) => (item.kind === 'tool' ? item.actionId : ''));
        const tasks = ids.map((id) => models.get(id));
        const types = [...new Set(ids.map((id) => str(argumentsOf(raws.get(id)?.entry ?? ({} as ThreadEntry)).subagent_type)).filter(Boolean))];
        const settled = tasks.filter((task) => task && task.state !== 'working' && task.state !== 'incomplete').length;
        const running = live && settled < ids.length;
        const label = `${running ? 'Running' : 'Ran'} ${types.length === 1 ? `${plural(ids.length, `${types[0]} subagent`)}` : plural(ids.length, 'subagent')}`;
        void (out.push({ kind: 'tasks', id: `tasks:${ids[0]}`, actionIds: ids, label, settled, failed: tasks.filter((task) => task?.state === 'failed').length, live: running, open: true }), (at = end));
        continue;
      }
    }
    void (out.push(segment), at++);
  }
  return out;
}
export function activityState(actions: readonly Pick<ThreadModelAction, 'state' | 'causedBy'>[], live = false): ActivityState {
  const has = (state: ActivityState) => actions.some((action) => action.state === state && !action.causedBy);
  return has('failed') ? 'failed' : live ? 'working' : has('incomplete') ? 'incomplete' : has('cancelled') ? 'cancelled' : 'complete';
}
