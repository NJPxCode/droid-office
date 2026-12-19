import { threadToolName } from './thread-presentation/format.js';
export type ThreadLiveStatus = 'idle' | 'pondering' | 'responding' | 'waiting' | 'compacting';
export type ThreadLiveWorking = 'idle' | 'working' | 'thinking' | 'streaming_assistant_message' | 'waiting_for_tool_confirmation' | 'executing_tool' | 'compacting_conversation' | 'awaiting_background_work';
export type ThreadLiveTool = { id?: string; name: string; startedAt: number; phase: 'running' | 'waiting_permission'; session?: string; output?: string; more?: number };
export type ThreadSessionSettings = { model?: string; modelName?: string; reasoningEffort?: string; interactionMode?: string; autonomyLevel?: string; autonomyMode?: string };
export type ThreadLiveStream = { kind: 'thinking' | 'text'; text: string; since: number };
export type ThreadLiveSide = { text: string };
export type ThreadLive = {
  rev: number;
  at: number;
  status: ThreadLiveStatus;
  working: ThreadLiveWorking;
  label?: string;
  context?: ThreadContextUsage;
  contextPercent?: number;
  turnStartedAt?: number;
  phaseSince?: number;
  after?: string;
  stream?: ThreadLiveStream;
  tools: ThreadLiveTool[];
  waiting?: { kind: 'permission' | 'question' | 'spec' | 'other'; toolId?: string };
  settings?: ThreadSessionSettings;
  rewind?: { entryId: string; since: number };
  side?: ThreadLiveSide;
};
export type ThreadContextUsage = { used: number; limit: number };
export function threadContextUsage(used: unknown, limit: unknown): ThreadContextUsage | undefined {
  if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0 || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0) return undefined;
  return { used, limit };
}
export function contextLabel(context?: ThreadContextUsage, percent?: number): string | undefined {
  if (context) return `Context: ~${context.used} / ${context.limit} tokens`;
  return percent !== undefined && Number.isInteger(percent) && percent >= 0 && percent <= 100 ? `Context: ${percent}%` : undefined;
}
export function liveStatus(working: ThreadLiveWorking, waiting = false): ThreadLiveStatus {
  if (waiting || working === 'waiting_for_tool_confirmation') return 'waiting';
  if (working === 'streaming_assistant_message') return 'responding';
  return working === 'compacting_conversation' ? 'compacting' : working === 'idle' ? 'idle' : 'pondering';
}
export const BACKGROUND_LABEL = 'Waiting for background work';
export function workingLabel(working: ThreadLiveWorking, toolName?: string): string | undefined {
  switch (working) {
    case 'working':
      return 'Working…';
    case 'thinking':
      return 'Thinking…';
    case 'streaming_assistant_message':
      return 'Responding…';
    case 'executing_tool':
      return toolName ? `Executing ${toolName}…` : 'Executing…';
    case 'waiting_for_tool_confirmation':
      return 'Waiting for input';
    case 'compacting_conversation':
      return 'Compacting conversation…';
    case 'awaiting_background_work':
      return BACKGROUND_LABEL;
    case 'idle':
      return undefined;
  }
}
const SPINNER = /^\s*[\u2800-\u28ff]\s+(.+?)\s*\(Press ESC to stop\)\s*$/;
const BOX_TOP = /^\s*╭─+(?: [^─]+ ─+)?╮\s*$/;
const SPEC_BOX = /^\s*╭─+ Spec ─+╮\s*$/;
const SIDE_TOP = /^\s*── Side chat ─+.*Esc close ──\s*$/;
const SIDE_INPUT = /^\s*› /;
const INPUT_ROW = /^\s*│\s?[>›]/;
const MODEL_NAME = /^[\w.\-[\]: ]+(?: \([A-Za-z ]+\))?$/;
const PLAN = /^Plan · \d+\/\d+/;
const QUEUE_HEADING = /^\s*(?:Queued|Steering) messages:\s*$/;
const MESSAGE = /^⛬\s*/;
const THOUGHT = /^ {0,3}Thinking:\s*$/;
const STEP_HEADER = /^ {0,3}╭ /;
const RESULT = /^ {4}↳ ?/;
const MORE = /^ {4}\.\.\. (\d+) more, Ctrl\+O to view/;
const CONTINUED_ARGS = /^ {5,}&& /;
const RAIL_RESULT = /^ {0,3}│ {2}↳ ?/;
const RAIL_MORE = /^ {0,3}│ {2}\.\.\. (\d+) more, Ctrl\+O to view/;
const RAIL_CONTINUED_ARGS = /^ {0,3}│ {4,}/;
const CHROME_REACH = 60;
export type LiveScreen = { label?: string; working?: ThreadLiveWorking; contextPercent?: number; model?: string; spec?: boolean; side?: ThreadLiveSide; transcript: string[] };
export function spinnerWorking(label: string): ThreadLiveWorking {
  if (/compact/i.test(label)) return 'compacting_conversation';
  return /^Streaming/i.test(label) ? 'streaming_assistant_message' : /^(Executing|Invoking tools|Running)/i.test(label) ? 'executing_tool' : /^Thinking/i.test(label) ? 'thinking' : 'working';
}
export type ThreadLivePhaseInput = { working: string; label?: string; waiting?: { kind: string }; stream?: { kind: string; text: string }; tools: readonly { id?: string; name: string; session?: string }[] };
export type ThreadLivePhaseKind = 'blocked' | 'operation' | 'reply' | 'tool' | 'thinking' | 'working';
export type ThreadLivePhase = { kind: ThreadLivePhaseKind; label: string; more: number; line: boolean };
const BLOCKED: Record<string, string> = { permission: 'Needs approval', question: 'Waiting for your answer', spec: 'Awaiting review' };
export function threadLivePhase(live: ThreadLivePhaseInput, running?: { label: string; more: number }): ThreadLivePhase | undefined {
  const blocked = live.waiting?.kind ?? (live.working === 'waiting_for_tool_confirmation' ? 'permission' : undefined);
  if (blocked) return { kind: 'blocked', label: BLOCKED[blocked] ?? 'Needs your input', more: 0, line: false };
  if (live.working === 'idle') return undefined;
  const operation = (label: string, line = true): ThreadLivePhase => ({ kind: 'operation', label, more: 0, line });
  if (live.working === 'compacting_conversation') return operation('Compacting conversation');
  if (live.label && /retry|error|fail/i.test(live.label)) return operation(live.label);
  if (live.working === 'awaiting_background_work') return operation(BACKGROUND_LABEL);
  if (live.stream?.kind === 'text' && live.stream.text.trim()) return { kind: 'reply', label: 'Writing reply', more: 0, line: false };
  const unfiled = live.tools.filter((tool) => !tool.id && !tool.session);
  if (running) return { kind: 'tool', label: running.label, more: running.more + unfiled.length, line: true };
  const newest = unfiled.at(-1);
  if (newest) return { kind: 'tool', label: `Running ${threadToolName(newest.name)}`, more: unfiled.length - 1, line: true };
  const thought = live.stream?.kind === 'thinking' && !!live.stream.text.trim();
  return thought || live.working === 'thinking' ? { kind: 'thinking', label: 'Thinking', more: 0, line: !thought } : { kind: 'working', label: 'Working', more: 0, line: true };
}
export function readSideChat(lines: readonly string[]): ThreadLiveSide | undefined {
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (SIDE_TOP.test(lines[i])) {
      top = i;
      break;
    }
  if (top < 0) return undefined;
  const input = lines.findIndex((line, at) => at > top && SIDE_INPUT.test(line));
  if (input < 0) return undefined;
  const indent = new RegExp(`^ {0,${(/^ */.exec(lines[top])?.[0].length ?? 0) + 2}}`);
  const body = lines.slice(top + 1, input).map((line) => line.replace(indent, '').trimEnd());
  return {
    text: body
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  };
}
export function readLiveScreen(lines: readonly string[]): LiveScreen {
  const side = readSideChat(lines);
  let box = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (BOX_TOP.test(lines[i])) {
      box = i;
      break;
    }
  if (box < 0) return { transcript: [...lines], ...(side ? { side } : {}) };
  let label: string | undefined;
  let chrome = box;
  const input = INPUT_ROW.test(lines[box + 1] ?? '');
  const bottom = input ? lines.findIndex((line, i) => i > box && /^\s*╰─+╯\s*$/.test(line)) : -1;
  const footer = bottom < 0 ? undefined : /^\s*\[[^\]]*\bcontext: (\d{1,3})%\]\s+\? for help\b/.exec(lines[bottom + 1] ?? '');
  let model: string | undefined;
  for (let i = box - 1; i >= Math.max(0, box - 2); i--) {
    const line = lines[i];
    if (!line.trim()) break;
    const parts = line.trim().split(/\s{2,}/);
    const last = parts.at(-1) ?? '';
    if (parts.length > 1 && MODEL_NAME.test(last)) model ??= last;
    else if (i === box - 1 && /\([A-Za-z ]+\)$/.test(line.trim()) && !/·/.test(line)) model ??= line.trim();
    else if (!/·/.test(line)) break;
    chrome = i;
  }
  for (let i = chrome - 1; i >= Math.max(0, box - CHROME_REACH); i--) {
    const line = lines[i];
    const spin = SPINNER.exec(line);
    if (spin && label === undefined) void ((label = spin[1].trim()), (chrome = i));
    else if (PLAN.test(line) || QUEUE_HEADING.test(line)) chrome = i;
  }
  while (chrome > 0 && !lines[chrome - 1].trim()) chrome--;
  return {
    transcript: lines.slice(0, chrome),
    ...(footer && Number(footer[1]) <= 100 ? { contextPercent: Number(footer[1]) } : {}),
    ...(label !== undefined ? { label, working: spinnerWorking(label) } : {}),
    ...(input && model ? { model } : {}),
    ...(input ? { spec: SPEC_BOX.test(lines[box]) } : {}),
    ...(side ? { side } : {}),
  };
}
export function modelOnScreen(shown: string): { name: string; effort?: string } {
  const m = /^(.*?)\s*\(([^()]+)\)$/.exec(shown.trim());
  return m ? { name: m[1], effort: m[2] } : { name: shown.trim() };
}
const EFFORT_LABEL: Record<string, string> = { off: 'Off', none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
export const effortName = (effort: string): string => EFFORT_LABEL[effort.toLowerCase()] ?? effort;
export function effortId(label: string): string | undefined {
  const wanted = label.trim().toLowerCase();
  return Object.keys(EFFORT_LABEL).find((id) => id !== 'off' && id !== 'none' && EFFORT_LABEL[id].toLowerCase() === wanted);
}
const TOOL_HEADER_VARIANTS = [
  { head: /^ {3}[A-Z][\w.:-]*(?: |$)/, result: RESULT, continued: CONTINUED_ARGS, lookahead: 8 },
  { head: /^ {0,3}│ [A-Z][\w.:-]*(?: |$)/, result: RAIL_RESULT, continued: RAIL_CONTINUED_ARGS, lookahead: 16 },
] as const;
function toolHeader(lines: readonly string[], i: number): boolean {
  for (const variant of TOOL_HEADER_VARIANTS) {
    if (!variant.head.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length && j <= i + variant.lookahead; j++) {
      if (variant.result.test(lines[j])) return true;
      if (!variant.continued.test(lines[j])) return false;
    }
    return false;
  }
  return false;
}
const dedent = (line: string) => line.replace(/^ {1,3}/, '');
const paragraphs = (lines: readonly string[]): string =>
  lines
    .map((line) => dedent(line).trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
function screenBlock(transcript: readonly string[], row: number, thought: boolean, isolate = false) {
  const body = thought ? [] : [transcript[row].replace(isolate ? /^⛬ {0,2}/ : MESSAGE, '')];
  let end = row + 1;
  for (; end < transcript.length; end++) {
    const line = transcript[end];
    if (STEP_HEADER.test(line) || toolHeader(transcript, end) || MESSAGE.test(line) || THOUGHT.test(line)) break;
    if (isolate && /^ {0,3}(?:[>›] |Hooks (?:PreToolUse|PostToolUse|UserPromptSubmit|Stop)\b)/.test(line)) break;
    body.push(isolate ? dedent(line) : line);
  }
  if (isolate && !body.at(-1)) body.pop();
  return { text: isolate ? body.join('\n') : paragraphs(body), end };
}
export function screenMessages(transcript: readonly string[]) {
  const blocks: { row: number; kind: 'thinking' | 'text'; text: string; closed: boolean }[] = [];
  for (let i = 0; i < transcript.length; i++) {
    const thought = THOUGHT.test(transcript[i]);
    if (!thought && !MESSAGE.test(transcript[i])) continue;
    const { text, end } = screenBlock(transcript, i, thought, true);
    blocks.push({ row: i, kind: thought ? 'thinking' : 'text', text, closed: end < transcript.length });
    i = end - 1;
  }
  return blocks;
}
export function readScreenStream(transcript: readonly string[]): { kind: 'thinking' | 'text'; text: string } | undefined {
  let message = -1;
  let thought = -1;
  for (let i = transcript.length - 1; i >= 0 && (message < 0 || thought < 0); i--) {
    if (message < 0 && MESSAGE.test(transcript[i])) message = i;
    if (thought < 0 && THOUGHT.test(transcript[i])) thought = i;
  }
  const start = Math.max(message, thought);
  if (start < 0) return undefined;
  const { text } = screenBlock(transcript, start, start === thought);
  return !text ? undefined : { kind: start === thought ? 'thinking' : 'text', text };
}
export function readScreenToolOutput(transcript: readonly string[], name: string, matches: (args: string) => boolean = () => true): { output: string; more?: number } | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const head = new RegExp(`^( {3}| {0,3}│ )${escaped}(?: (.*))?$`);
  for (let i = transcript.length - 1; i >= 0; i--) {
    const m = head.exec(transcript[i]);
    if (!m) continue;
    const railed = m[1].includes('│');
    let j = i + 1;
    const args = [m[2] ?? ''];
    const argCont = railed ? RAIL_CONTINUED_ARGS : CONTINUED_ARGS;
    const resPat = railed ? RAIL_RESULT : RESULT;
    const morePat = railed ? RAIL_MORE : MORE;
    const outCont = railed ? /^ {0,3}│ {4}/ : /^ {6}/;
    for (; j < transcript.length && argCont.test(transcript[j]); j++) args.push(transcript[j].replace(/^ {0,3}│/, '').trim());
    if (!matches(args.join(' '))) continue;
    const out: string[] = [];
    let more: number | undefined;
    for (; j < transcript.length; j++) {
      const line = transcript[j];
      const hidden = morePat.exec(line);
      if (hidden) {
        more = Number(hidden[1]);
        break;
      }
      if (resPat.test(line)) out.push(line.replace(resPat, ''));
      else if (out.length && outCont.test(line)) out.push(line.replace(outCont, ''));
      else break;
    }
    return !out.length ? undefined : { output: out.join('\n'), ...(more !== undefined ? { more } : {}) };
  }
  return undefined;
}
export const textSignature = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
export function sameCommand(shown: string, command: string): boolean {
  const a = shown.replace(/\.\.\.$/, '').replace(/\s+/g, '');
  const b = command.replace(/\s+/g, '');
  return !a ? false : b.startsWith(a.slice(0, 60)) || a.startsWith(b.slice(0, 60));
}
