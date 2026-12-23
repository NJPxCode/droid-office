import { extractThreadChanges, threadShortPath, toolLeaf as leaf, type ThreadFileChange, type ThreadFileText } from '../thread-diff.js';
import type { ThreadEntry } from '../worker-thread.js';
import { baseName, clip, plural, sentence, str, threadToolName, threadToolPath } from './format.js';
import { argumentsOf, bookkeeping, isMemoryTool, mcpParts, threadArguments } from './tool-entry.js';
import type { ActionKind, ActivityState, ThreadAction, ThreadCardKind, ThreadCommandMeta, ThreadDelegationMeta, ThreadModelAction, ThreadToolIcon } from './types.js';
function extractDelegationMeta(entry: ThreadEntry, args: Record<string, unknown>): ThreadDelegationMeta {
  const taskObj = args.task && typeof args.task === 'object' && !Array.isArray(args.task) ? (args.task as Record<string, unknown>) : {};
  const role = str(args.subagent_type) || undefined;
  const output = entry.output ?? '';
  const hired = /Hired ([^\n(]+?)\s+\(([a-z0-9-]+)\)/.exec(output);
  const workerName = hired?.[1]?.trim() || undefined;
  const workerId = hired?.[2]?.trim() || undefined;
  const branch = str(taskObj.branch) || str(args.branch) || /Worktree: \S+ on (\S+?)[.\s]/.exec(output)?.[1]?.trim() || undefined;
  const summary = str(args.title) || str(args.description) || str(taskObj.title) || clip(str(args.prompt).split('\n')[0]?.trim() ?? '', 120) || 'Subagent task';
  const agent = workerName || role || 'Subagent';
  return { agent, ...(role ? { role } : {}), summary, ...(workerId ? { workerId } : {}), ...(workerName ? { workerName } : {}), ...(branch ? { branch } : {}) };
}
export function threadAction(entry: ThreadEntry, live = false, cancelled = false): ThreadAction {
  const name = leaf(entry.name);
  const args = argumentsOf(entry);
  const path = str(args.file_path ?? args.path ?? args.directory_path ?? args.folder);
  const failed = !!entry.error && !cancelled;
  const action = (category: ActionKind, title: string, detail?: string, paths = path ? [path] : []): ThreadAction => ({
    type: 'action',
    entry,
    category,
    paths,
    title: clip(title, 90),
    ...(detail ? { detail: clip(detail, 70) } : {}),
    state: cancelled ? 'cancelled' : failed ? 'failed' : entry.output !== undefined ? 'complete' : live ? 'working' : 'incomplete',
  });
  const file = path ? baseName(path) : 'a file';
  const detail = path ? threadShortPath(path) : undefined;
  switch (name) {
    case 'read':
      return action('read', `Read ${file}`, detail);
    case 'ls':
      return action('list', `Listed ${path ? baseName(path) : 'a folder'}`, detail);
    case 'glob': {
      const patterns = Array.isArray(args.patterns) ? args.patterns.filter((p) => typeof p === 'string') : [str(args.patterns)].filter(Boolean);
      return action('search', patterns.length ? `Found files matching ${patterns.join(', ')}` : 'Found files', detail);
    }
    case 'grep':
      return action('search', str(args.pattern) ? `Searched for “${clip(str(args.pattern), 48)}”` : 'Searched the code', detail);
    case 'execute': {
      const summary = str(args.summary);
      if (summary) return action('command', sentence(summary));
      const command = str(args.command)
        .split('\n', 1)[0]
        .trim()
        .replace(/[^\s'"]*\/\.droid-office\/worktrees\/[^/\s'"]+\/?/g, '')
        .replace(/\/(?:Users|home)\/[^/\s'"]+\//g, '~/');
      return action('command', 'Ran a command', command);
    }
    case 'edit':
    case 'multiedit':
      return action('edit', `Edited ${file}`, detail);
    case 'create':
    case 'write':
      return action('create', `Created ${file}`, detail);
    case 'applypatch':
    case 'apply_patch': {
      const patch = str(args.input ?? args.patch) || entry.input || '';
      let files = [...patch.replace(/\\n/g, '\n').matchAll(/\*\*\* (?:Update|Add|Delete) File: (\S.*)/g)].map((m) => m[1].trim().replace(/[",]+$/, ''));
      if (!files.length) {
        const extracted = extractThreadChanges(entry, undefined, args);
        if (extracted?.length) files = extracted.map((c) => c.path);
      }
      const names = [...new Set(files.map(baseName))];
      return action('edit', names.length ? `Edited ${names.join(', ')}` : 'Edited files', files.length === 1 ? threadShortPath(files[0]) : undefined, files);
    }
    case 'fetchurl': {
      const host = str(args.url)
        .split('://')
        .at(-1)
        ?.split(/[/?]/)[0]
        .replace(/^www\./, '');
      return action('web', host ? `Read ${host}` : 'Read a web page');
    }
    case 'websearch':
      return action('webSearch', str(args.query) ? `Searched the web for “${clip(str(args.query), 48)}”` : 'Searched the web');
    case 'task':
      return action('delegate', str(args.description) ? sentence(str(args.description)) : 'Ran a subagent', str(args.subagent_type));
    case 'team_hire':
    case 'office_worker_spawn': {
      const meta = extractDelegationMeta(entry, args);
      const hasExplicitTitle = Boolean(str(args.title) || str(args.description) || (args.task && typeof args.task === 'object' && str((args.task as Record<string, unknown>).title)) || str(args.prompt));
      const title = hasExplicitTitle ? sentence(meta.summary) : meta.workerName ? `Hired ${meta.workerName}` : 'Ran a subagent';
      return action('delegate', title, meta.workerName ?? meta.branch);
    }
    case 'skill':
      return action('skill', str(args.skill) ? `${failed ? "Couldn't load" : 'Used'} the ${str(args.skill)} skill` : failed ? "Couldn't load a skill" : 'Used a skill');
    case 'askuser':
      return action('ask', 'Asked you a question');
    case 'script':
      return action('script', 'Ran a script');
    case 'toolsearch':
      return action('plan', failed ? "Couldn't load tools" : 'Loaded tools');
    case 'waitforscript':
      return action('plan', failed ? "Couldn't read script results" : 'Read script results');
    case 'taskoutput':
      return action('plan', failed ? "Couldn't read task output" : 'Read task output');
    case 'taskstop':
      return action('taskStop', failed ? "Couldn't stop the background task" : 'Stopped a background task');
    case 'loop': {
      const verbs: Record<string, [ActionKind, string, string]> = {
        list: ['loopList', 'Checked scheduled loops', "Couldn't read scheduled loops"],
        pause: ['loopPause', 'Paused a loop', "Couldn't pause the loop"],
        resume: ['loopResume', 'Resumed a loop', "Couldn't resume the loop"],
        cancel: ['loopCancel', 'Cancelled a loop', "Couldn't cancel the loop"],
      };
      const [kind, done, error] = verbs[str(args.action)] ?? ['loopCreate', 'Scheduled a loop', "Couldn't schedule the loop"];
      return action(kind, failed ? error : done);
    }
    default:
      if (bookkeeping.has(name)) return action('plan', failed ? "Couldn't update the plan" : 'Updated the plan');
      if (isMemoryTool(entry.name)) return action('memory', /save|update/.test(name) ? 'Saved to memory' : 'Checked memory');
      return action(
        'other',
        `Used ${(entry.name || 'a tool')
          .replace(/_+/g, ' ')
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .toLowerCase()
          .trim()}`,
        str(args.description ?? args.query) || detail,
      );
  }
}
const IMPERATIVE = new Set(
  'add apply audit build bump capture change check clean clone collect commit compare compile confirm configure copy count create delete deploy diff download dump extract fetch find fix format generate grep inspect install launch lint list load locate look make map measure merge move open package prepare print probe publish pull push query read rebuild regenerate remove rename render reproduce rerun resolve restart restore review run save scan search set show split stage start stop survey sync tail test typecheck update upgrade validate verify view wait watch write'.split(
    ' ',
  ),
);
const DOUBLED = new Set(['run', 'rerun', 'set', 'stop', 'get', 'put', 'cut', 'map', 'plan', 'ship', 'grep', 'drop', 'tag', 'log']);
function gerund(verb: string): string {
  const word = verb.toLowerCase();
  const ing = DOUBLED.has(word) ? `${word}${word.at(-1)}ing` : word.endsWith('ie') ? `${word.slice(0, -2)}ying` : word.endsWith('e') && !word.endsWith('ee') ? `${word.slice(0, -1)}ing` : `${word}ing`;
  return ing.charAt(0).toUpperCase() + ing.slice(1);
}
function runningPhrase(summary: string): string {
  const [first, ...rest] = sentence(summary).split(' ');
  if (IMPERATIVE.has(first.toLowerCase())) return [gerund(first), ...rest].join(' ');
  const lowered = /^[A-Z][a-z]/.test(first) ? first.charAt(0).toLowerCase() + first.slice(1) : first;
  return ['Running', lowered, ...rest].join(' ');
}
export function doingLabel(action: ThreadAction, file?: string): string {
  const entry = action.entry;
  const name = leaf(entry.name);
  const args = argumentsOf(entry);
  const path = str(args.file_path ?? args.path ?? args.directory_path ?? args.folder);
  const subject = file ?? (path ? baseName(path) : '');
  const files = file ?? [...new Set(action.paths.map(baseName))].join(', ');
  switch (name) {
    case 'read':
      return subject ? `Reading ${subject}` : 'Reading a file';
    case 'ls':
      return subject ? `Listing ${subject}` : 'Listing a folder';
    case 'glob': {
      const patterns = strings(args.patterns);
      return patterns.length ? `Searching for ${more(patterns, 2)}` : 'Searching for files';
    }
    case 'grep':
      return str(args.pattern) ? `Searching for ${clip(str(args.pattern), 48)}` : 'Searching the code';
    case 'fetchurl': {
      const host = str(args.url)
        .split('://')
        .at(-1)
        ?.split(/[/?]/)[0]
        .replace(/^www\./, '');
      return host ? `Fetching ${host}` : 'Fetching a web page';
    }
    case 'websearch':
      return str(args.query) ? `Searching the web for ${clip(str(args.query), 48)}` : 'Searching the web';
    case 'edit':
    case 'multiedit':
    case 'applypatch':
    case 'apply_patch':
      return files ? `Editing ${files}` : 'Editing a file';
    case 'create':
    case 'write':
      return subject ? `Creating ${subject}` : 'Creating a file';
    case 'delete':
      return subject ? `Deleting ${subject}` : 'Deleting a file';
    case 'execute': {
      const summary = str(args.summary);
      return summary ? runningPhrase(summary) : action.detail ? `Running ${clip(action.detail, 60)}` : 'Running a command';
    }
    case 'task':
      return str(args.subagent_type) ? `Delegating to ${str(args.subagent_type)}` : 'Delegating to a subagent';
    case 'team_hire':
    case 'office_worker_spawn':
      return 'Hiring a teammate';
    case 'skill':
      return str(args.skill) ? `Loading the ${str(args.skill)} skill` : 'Loading a skill';
    case 'askuser':
      return 'Waiting for your answer';
    case 'exitspecmode':
      return 'Awaiting review';
    case 'generateimage':
      return 'Generating an image';
    case 'script':
      return 'Running a script';
    default: {
      if (bookkeeping.has(name)) return 'Updating the plan';
      if (isMemoryTool(entry.name)) return 'Checking memory';
      const mcp = mcpParts(entry.name);
      return mcp ? `Running ${threadToolName(mcp.tool)}` : entry.name ? `Running ${threadToolName(entry.name)}` : 'Running a tool';
    }
  }
}
const STATUS: Record<ActivityState, string> = { complete: '', working: 'Running', failed: '', incomplete: 'No result', cancelled: 'Cancelled' };
export const cardKindFor = (category: ActionKind): ThreadCardKind | undefined => (category === 'edit' || category === 'create' ? 'change' : category === 'command' ? 'command' : category === 'delegate' ? 'delegate' : undefined);
export const detailedThreadAction = (entry: ThreadEntry, live: boolean): ThreadModelAction => modelAction(threadAction(entry, live, false));
export function modelAction(action: ThreadAction, fileText?: ThreadFileText): ThreadModelAction {
  const parsed = argumentsOf(action.entry);
  const args = leaf(action.entry.name) === 'read' && action.entry.images?.length ? undefined : threadArguments(action.entry, parsed);
  const card = cardKindFor(action.category);
  const changes = card === 'change' ? extractThreadChanges(action.entry, fileText, parsed) : undefined;
  let command: ThreadCommandMeta | undefined;
  if (card === 'command') {
    const cmd = str(parsed.command);
    const summary = str(parsed.summary);
    command = { command: cmd, ...(summary ? { summary } : {}) };
  }
  const delegation = card === 'delegate' ? extractDelegationMeta(action.entry, parsed) : undefined;
  const face = toolFace(action, changes, parsed);
  return {
    id: action.entry.id,
    title: action.title,
    ...(action.detail ? { detail: action.detail } : {}),
    category: action.category,
    state: action.state,
    status: STATUS[action.state],
    ...(action.causedBy ? { causedBy: action.causedBy } : {}),
    ...(args ? { arguments: args } : {}),
    result: action.state === 'cancelled' ? 'Cancelled' : action.entry.error ? 'Error' : 'Result',
    open: false,
    ...(card ? { card } : {}),
    ...(changes?.length ? { changes } : {}),
    ...(command ? { command } : {}),
    ...(delegation ? { delegation } : {}),
    ...(face.icon ? { icon: face.icon } : {}),
    verb: face.verb ?? '',
    ...(face.subject ? { subject: face.subject } : {}),
    ...(face.failedLabel ? { failedLabel: face.failedLabel } : {}),
  };
}
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()) : str(value) ? [str(value)] : []);
const more = (items: string[], keep: number) => (items.length > keep ? `${items.slice(0, keep).join(', ')}... (+${items.length - keep} more)` : items.join(', '));
const lines = (count: number, verb: string) => (count > 0 ? `${verb} ${plural(count, 'line')}` : `${verb} file`);
type ToolFace = Pick<ThreadModelAction, 'icon' | 'verb' | 'subject' | 'failedLabel'>;
function toolFace(action: ThreadAction, changes: readonly ThreadFileChange[] | undefined, args: Record<string, unknown>): ToolFace {
  const entry = action.entry;
  const name = leaf(entry.name);
  const path = str(args.file_path ?? args.path ?? args.directory_path ?? args.folder);
  const fallback: ToolFace = { icon: 'tool', verb: action.title, ...(action.detail ? { subject: action.detail } : {}) };
  const changed = (changes ?? []).reduce((total, change) => total + change.additions + change.deletions, 0);
  const files = [...new Set((changes ?? []).map((change) => baseName(change.path)))].join(', ') || (path ? baseName(path) : action.paths.map(baseName).join(', '));
  const fileFace = (kind: 'added' | 'deleted' | 'modified' | 'mixed'): ToolFace => {
    const [icon, verb, failed]: [ThreadToolIcon, string, string] =
      kind === 'added'
        ? ['create', 'Write', 'Error writing file']
        : kind === 'deleted'
          ? ['delete', 'Delete', 'Error deleting file']
          : kind === 'modified'
            ? ['edit', 'Edit', 'Error editing file']
            : ['patch', 'Change', 'Error changing file'];
    return { icon, verb: lines(changed, verb), ...(files ? { subject: files } : {}), failedLabel: failed };
  };
  switch (name) {
    case 'read': {
      const range = [typeof args.offset === 'number' ? `offset: ${args.offset}` : '', typeof args.limit === 'number' ? `limit: ${args.limit}` : ''].filter(Boolean).join(', ');
      return { icon: 'read', verb: 'Read', subject: [path ? threadToolPath(path) : '', range].filter(Boolean).join(', ') };
    }
    case 'glob': {
      const patterns = strings(args.patterns);
      const excluded = strings(args.excludePatterns ?? args.exclude_patterns);
      const head = [patterns.length ? more(patterns, 3) : '', path ? `in ${threadToolPath(path)}` : ''].filter(Boolean).join(' ');
      const subject = [head, excluded.length ? `excluding ${more(excluded, 2)}` : ''].filter(Boolean).join(', ');
      return { icon: 'glob', verb: 'Searched files for', subject };
    }
    case 'grep': {
      const pattern = str(args.pattern);
      const subject = [pattern ? `"${pattern.length > 30 ? `${pattern.slice(0, 30)}...` : pattern}"` : '', path ? `in ${threadToolPath(path)}` : ''].filter(Boolean).join(' ');
      return { icon: 'search', verb: 'Grepped for', subject };
    }
    case 'ls': {
      const ignored = strings(args.ignorePatterns ?? args.ignore_patterns);
      return { icon: 'list', verb: 'Listed content of', subject: [path ? threadToolPath(path) : 'current directory', ignored.length ? `ignoring ${more(ignored, 2)}` : ''].filter(Boolean).join(', ') };
    }
    case 'websearch':
      return { icon: 'web', verb: 'Searched the web for', subject: str(args.query) ? `"${str(args.query)}"` : '' };
    case 'fetchurl':
      return { icon: 'link', verb: 'Fetch Content', subject: str(args.url) };
    case 'execute': {
      const summary = str(args.summary);
      return { icon: 'terminal', verb: '', subject: summary ? sentence(summary) : (action.detail ?? 'Ran a command'), failedLabel: 'Command failed' };
    }
    case 'edit':
      return fileFace('modified');
    case 'multiedit':
      return { ...fileFace('modified'), icon: 'patch' };
    case 'create':
    case 'write':
      return fileFace('added');
    case 'delete':
      return fileFace('deleted');
    case 'applypatch':
    case 'apply_patch': {
      const kinds = new Set((changes ?? []).map((change) => change.kind));
      return fileFace(kinds.size === 1 ? ([...kinds][0] as 'added' | 'deleted' | 'modified') : kinds.size ? 'mixed' : 'modified');
    }
    case 'task':
      return { icon: 'bot', verb: str(args.subagent_type) || 'Task', subject: str(args.description) || clip(str(args.prompt).split('\n')[0] ?? '', 80) };
    case 'team_hire':
    case 'office_worker_spawn': {
      const meta = extractDelegationMeta(entry, args);
      return { icon: 'bot', verb: meta.workerName ? `Hired ${meta.workerName}` : (meta.role ?? 'Subagent'), subject: meta.summary };
    }
    case 'askuser': {
      const count = Array.isArray(args.questions) ? Math.max(1, args.questions.length) : Math.max(1, (str(args.questionnaire).match(/^\s*\d+\.\s*\[question]/gm) ?? []).length);
      const asking = action.state === 'working' || action.state === 'incomplete';
      return { icon: 'ask', verb: `${asking ? 'Asking' : 'Asked'} user ${count === 1 ? 'a question' : `${count} questions`}`, failedLabel: 'AskUser failed' };
    }
    case 'exitspecmode':
      return { icon: 'spec', verb: 'Propose Specification', subject: str(args.title) || 'Untitled specification' };
    case 'generateimage':
      return { icon: 'image', verb: 'Generate Image', subject: clip(str(args.prompt), 80), failedLabel: 'Image generation failed' };
    case 'skill':
      return { icon: 'skill', verb: 'Skill', subject: str(args.skill) };
    case 'script':
      return { icon: 'terminal', verb: action.title };
    default: {
      const mcp = mcpParts(entry.name);
      if (mcp) return { icon: isMemoryTool(entry.name) ? 'memory' : 'tool', verb: threadToolName(mcp.tool), subject: str(args.description ?? args.query ?? args.title ?? args.text), failedLabel: 'Tool call failed' };
      return bookkeeping.has(name) ? { ...fallback, icon: 'plan' } : fallback;
    }
  }
}
