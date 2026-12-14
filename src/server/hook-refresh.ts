export type ToolRefresh = { changes?: true; branch?: true; board?: true; pipelines?: true };
const EDIT_TOOLS = new Set<unknown>(['Create', 'Edit', 'MultiEdit', 'ApplyPatch', 'Write', 'NotebookEdit']);
const SHELL_TOOLS = new Set<unknown>(['Execute', 'Bash']);
const GIT = String.raw`\bgit(?:\s+(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?))*\s+`;
const BRANCH = [new RegExp(`${GIT}(?:switch|checkout|worktree)\\b`), new RegExp(`${GIT}branch\\s+(?:-[mM]|--move)\\b`), /\bgh\s+pr\s+checkout\b/, /\bglab\s+mr\s+checkout\b/];
const PUSH = new RegExp(`${GIT}push\\b`);
const BOARD = [/\bgh\s+pr\s+(?:create|merge|close|ready|reopen|edit)\b/, /\bglab\s+mr\s+(?:create|merge|close|update|reopen|approve)\b/, /\bgh\s+issue\s+(?:create|close|reopen|edit)\b/, /\bglab\s+issue\s+(?:create|close|reopen|update)\b/];
const MERGE = /\b(?:gh\s+pr|glab\s+mr)\s+merge\b/;
export function toolRefresh(tool: unknown, input: unknown): ToolRefresh | undefined {
  if (EDIT_TOOLS.has(tool)) return { changes: true };
  if (!SHELL_TOOLS.has(tool)) return undefined;
  const command = input && typeof input === 'object' ? (input as Record<string, unknown>).command : undefined;
  const refresh: ToolRefresh = { changes: true };
  if (typeof command !== 'string') return refresh;
  if (BRANCH.some((re) => re.test(command))) refresh.branch = true;
  const push = PUSH.test(command);
  if (push || BOARD.some((re) => re.test(command))) refresh.board = true;
  if (push || MERGE.test(command)) refresh.pipelines = true;
  return refresh;
}
export function debounce(fn: () => void, ms: number): { (): void; cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  const call = () => void (clearTimeout(timer), (timer = setTimeout(() => void ((timer = undefined), fn()), ms)), timer.unref?.());
  return (call.cancel = () => void (clearTimeout(timer), (timer = undefined))), call;
}
