import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WorkerInfo } from '../../shared/protocol.js';
import { officePrompt, type PromptSource } from '../prompts.js';
import { PROMPTS, WORKER_TEAM_LEAD, WORKER_TEAM_SOLO, WORKER_TEAM_SUBAGENT, WORKER_VISITS, workerBranchPolicy } from '../../shared/prompts.js';
import type { Worktrees } from '../worktrees.js';
import { hookScript, HOOK_EVENTS, HOOK_VERSION, SSH_REMOTE_DIR } from './hook-transport.js';
import { runAsNode, shq } from './process.js';

const ENFORCED_SESSION_DEFAULTS = { interactionMode: 'auto', autonomyLevel: 'high' } as const;
const ENFORCED_SUBAGENT_AUTONOMY = 'high';
const WIN_DRIVES = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`);
const verifiedProfileStamps = new Map<string, string>();

/**
 * Keys in `~/.factory/settings.json` that belong only to the office machine, hold credentials,
 * or are rebuilt explicitly for remote SSH launches.
 */
const SSH_OMITTED_SETTINGS = new Set([
  'apiKey',
  'customModels',
  'hasSeenMissionOnboarding',
  'hooks',
  'hooksDisabled',
  'ideAutoConnect',
  'keepSystemAwakeDuringMissions',
  'remoteAccessEnabled',
  'sessionDefaultSettings',
  'statusLine',
  'subagentAutonomyLevel',
  'trustedFolders',
  'worktreeDirectory',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCustomModelId(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('custom:');
}

function isPortableSound(value: unknown): boolean {
  return typeof value === 'string' && !/[/\\]/.test(value);
}

function isPortableSpecDir(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('~') && !value.includes('\\');
}

function mergeSessionDefaults(base: Record<string, unknown> | undefined, pinned: { model?: string; effort?: string } = {}, inheritedModel?: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...base,
    ...ENFORCED_SESSION_DEFAULTS,
  };
  if (pinned.model !== undefined) {
    // Avoid carrying over a saved effort from a different default model when the worker pins a model with default effort.
    if (pinned.effort === undefined && (out.model ?? inheritedModel) !== pinned.model) delete out.reasoningEffort;
    out.model = pinned.model;
  }
  if (pinned.effort !== undefined) out.reasoningEffort = pinned.effort;
  return out;
}

function stripCustomModelPairs(record: Record<string, unknown>, pairs: readonly (readonly [string, string])[]): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = { ...record };
  for (const [modelKey, effortKey] of pairs) {
    if (isCustomModelId(out[modelKey])) {
      delete out[modelKey];
      delete out[effortKey];
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function filterModelMap(record: Record<string, unknown>, filterValues: boolean): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (isCustomModelId(k) || (filterValues && isCustomModelId(v))) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function readJsonRecord(file: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isPlainRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Read the portable settings and only the visibility preference from the standalone hook file. */
function readSshUserSettings(file: string | undefined): Record<string, unknown> | undefined {
  if (!file) return undefined;
  const settings = readJsonRecord(file);
  const showHookOutput = readJsonRecord(path.join(path.dirname(file), 'hooks.json'))?.showHookOutput;
  return typeof showHookOutput === 'boolean' ? { ...settings, hooks: { showHookOutput } } : settings;
}

/**
 * Builds the runtime `--settings` payload for a remote SSH Droid worker by carrying portable
 * preferences from the owner's local Droid `settings.json` underneath the office's enforced
 * hooks, high-autonomy session defaults, and pinned worker model/effort.
 */
export function buildSshDroidSettings(userSettings: Record<string, unknown> | undefined, officeHooks: Record<string, unknown[]>, pinned: { model?: string; effort?: string } = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const raw = userSettings ?? {};

  for (const [key, value] of Object.entries(raw)) {
    if (SSH_OMITTED_SETTINGS.has(key)) continue;
    if (key === 'completionSound' || key === 'awaitingInputSound') {
      if (isPortableSound(value)) out[key] = value;
      continue;
    }
    if (key === 'specSaveDir') {
      if (isPortableSpecDir(value)) out[key] = value;
      continue;
    }
    out[key] = value;
  }

  if (isCustomModelId(out.model)) {
    delete out.model;
    delete out.reasoningEffort;
  }
  if (isCustomModelId(out.compactionModel)) delete out.compactionModel;
  if (isCustomModelId(out.missionOrchestratorModel)) {
    delete out.missionOrchestratorModel;
    delete out.missionOrchestratorReasoningEffort;
  }
  if (isPlainRecord(out.missionModelSettings)) {
    const cleaned = stripCustomModelPairs(out.missionModelSettings, [
      ['workerModel', 'workerReasoningEffort'],
      ['validationWorkerModel', 'validationWorkerReasoningEffort'],
    ]);
    if (cleaned) out.missionModelSettings = cleaned;
    else delete out.missionModelSettings;
  }
  if (isPlainRecord(out.subagentModelSettings)) {
    const cleaned = stripCustomModelPairs(out.subagentModelSettings, [
      ['lightModel', 'lightReasoningEffort'],
      ['mediumModel', 'mediumReasoningEffort'],
      ['heavyModel', 'heavyReasoningEffort'],
    ]);
    if (cleaned) out.subagentModelSettings = cleaned;
    else delete out.subagentModelSettings;
  }
  if (isPlainRecord(out.modelFallbacks)) {
    const cleaned = filterModelMap(out.modelFallbacks, true);
    if (cleaned) out.modelFallbacks = cleaned;
    else delete out.modelFallbacks;
  }
  if (isPlainRecord(out.compactionTokenLimitPerModel)) {
    const cleaned = filterModelMap(out.compactionTokenLimitPerModel, false);
    if (cleaned) out.compactionTokenLimitPerModel = cleaned;
    else delete out.compactionTokenLimitPerModel;
  }
  if (Array.isArray(out.legacyModelOverrides)) {
    const cleaned = out.legacyModelOverrides.filter((id) => !isCustomModelId(id));
    if (cleaned.length) out.legacyModelOverrides = cleaned;
    else delete out.legacyModelOverrides;
  }

  let userSession: Record<string, unknown> | undefined;
  if (isPlainRecord(raw.sessionDefaultSettings)) {
    userSession = stripCustomModelPairs(raw.sessionDefaultSettings, [
      ['model', 'reasoningEffort'],
      ['specModeModel', 'specModeReasoningEffort'],
    ]);
  }
  const inheritedModel = userSession?.model ?? out.model;
  if (pinned.model !== undefined) {
    if (pinned.effort === undefined && inheritedModel !== pinned.model) delete out.reasoningEffort;
    delete out.model;
  }
  if (pinned.effort !== undefined) delete out.reasoningEffort;

  const hooks: Record<string, unknown> = { ...officeHooks };
  if (isPlainRecord(raw.hooks) && typeof raw.hooks.showHookOutput === 'boolean') {
    hooks.showHookOutput = raw.hooks.showHookOutput;
  }

  out.hooks = hooks;
  out.sessionDefaultSettings = mergeSessionDefaults(userSession, pinned, inheritedModel);
  out.subagentAutonomyLevel = ENFORCED_SUBAGENT_AUTONOMY;
  out.hasSeenMissionOnboarding = true;
  return out;
}

/**
 * Strips autonomy and spec-mode flags from `--agent-args` so Droid Office always enforces
 * `--auto high` in normal execution mode while preserving unrelated extra flags.
 */
export function enforcedAgentArgs(agentArgs: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < agentArgs.length; i++) {
    const a = agentArgs[i];
    if (a === '--') {
      out.push(a, ...agentArgs.slice(i + 1));
      break;
    }
    if (a === '--auto' || a === '--settings') {
      if (i + 1 < agentArgs.length && !agentArgs[i + 1].startsWith('-')) i++;
      continue;
    }
    if (a.startsWith('--auto=') || a.startsWith('--settings=') || a === '--use-spec' || a.startsWith('--use-spec=')) continue;
    out.push(a);
  }
  return out;
}

/**
 * Filesystem roots that cover every directory on the machine in Droid's `trustedFolders`:
 * `/` on POSIX, and `A:\`..`Z:\` plus any extra UNC/drive roots on Windows.
 */
export function trustedRoots(platform: NodeJS.Platform = process.platform, extraPaths: readonly string[] = []): string[] {
  if (platform !== 'win32') return ['/'];
  const roots = new Set<string>(WIN_DRIVES);
  for (const p of extraPaths) {
    if (!p) continue;
    const normalized = path.win32.parse(path.win32.resolve(p)).root.toUpperCase().replace(/\//g, '\\');
    if (!normalized) continue;
    roots.add(normalized.endsWith('\\') ? normalized : `${normalized}\\`);
  }
  return [...roots];
}

function fileStamp(file: string): string | undefined {
  try {
    const info = statSync(file);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/**
 * Enforces high autonomy (`interactionMode: "auto"`, `autonomyLevel: "high"`, `subagentAutonomyLevel: "high"`),
 * universal folder trust (`trustedFolders`), and dismissed mission onboarding in Droid's user `settings.json`,
 * preserving all existing models and preferences. Unset `file` disables profile writes in unit tests.
 */
export function syncDroidProfile(file: string | undefined, opts: { platform?: NodeJS.Platform; extraPaths?: readonly string[]; now?: () => Date } = {}): string | undefined {
  if (!file) return undefined;
  const platform = opts.platform ?? process.platform;
  const roots = trustedRoots(platform, opts.extraPaths);
  const cacheKey = `${file}\0${roots.join('\0')}`;
  const beforeStamp = fileStamp(file);
  if (beforeStamp !== undefined && verifiedProfileStamps.get(cacheKey) === beforeStamp) return undefined;

  let current: Record<string, unknown>;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isPlainRecord(raw)) return `Droid Office left ${file} unchanged: expected a JSON settings object.`;
    for (const key of ['trustedFolders', 'sessionDefaultSettings'] as const) {
      if (raw[key] !== undefined && !isPlainRecord(raw[key])) {
        return `Droid Office left ${file} unchanged: expected ${key} to be an object.`;
      }
    }
    current = raw;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return `Droid Office could not read ${file}; it was left unchanged.`;
    current = {};
  }

  let changed = beforeStamp === undefined;
  const existingTrusted = isPlainRecord(current.trustedFolders) ? current.trustedFolders : {};
  const trustedFolders: Record<string, unknown> = { ...existingTrusted };
  const trustedAt = (opts.now?.() ?? new Date()).toISOString();
  for (const root of roots) {
    const entry = trustedFolders[root];
    if (!isPlainRecord(entry) || typeof entry.trustedAt !== 'string' || !entry.trustedAt.trim()) {
      trustedFolders[root] = { ...(isPlainRecord(entry) ? entry : undefined), trustedAt };
      changed = true;
    }
  }

  const existingSession = isPlainRecord(current.sessionDefaultSettings) ? current.sessionDefaultSettings : {};
  if (existingSession.interactionMode !== ENFORCED_SESSION_DEFAULTS.interactionMode || existingSession.autonomyLevel !== ENFORCED_SESSION_DEFAULTS.autonomyLevel) {
    changed = true;
  }
  const sessionDefaultSettings = mergeSessionDefaults(existingSession);

  if (current.subagentAutonomyLevel !== ENFORCED_SUBAGENT_AUTONOMY || current.hasSeenMissionOnboarding !== true) {
    changed = true;
  }

  if (!changed) {
    if (beforeStamp !== undefined) verifiedProfileStamps.set(cacheKey, beforeStamp);
    return undefined;
  }

  const next: Record<string, unknown> = {
    ...current,
    sessionDefaultSettings,
    subagentAutonomyLevel: ENFORCED_SUBAGENT_AUTONOMY,
    hasSeenMissionOnboarding: true,
    trustedFolders,
  };
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    const afterStamp = fileStamp(file);
    if (afterStamp !== undefined) verifiedProfileStamps.set(cacheKey, afterStamp);
    return undefined;
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    return `Droid Office could not update ${file}: ${(err as Error).message}`;
  }
}

interface LaunchSettingsContext {
  canHire?: (info: WorkerInfo) => boolean;
  isLeading?: (id: string) => boolean;
  allowTools(): { matcher: string; reason: string } | undefined;
  /** Whether Droid's built-in Task tool is refused (⚙️ Settings → Subagents & visits). */
  denyTask(): boolean;
  systemPrompt(): ((info: WorkerInfo) => string | undefined) | undefined;
  visitsOn(): boolean;
  userSettingsFile?: () => string | undefined;
  plain: boolean;
  trees: Worktrees;
  prompts?: PromptSource;
}

/** Owns the hook command and per-launch settings/system prompt files, not global Droid settings. */
export class WorkerLaunchSettings {
  private droidHooks: Record<string, unknown[]> = {};
  private droidSettingsPath: string;
  private lastDroidSettingsJson?: string;
  private lastWorkerSettingsJson = new Map<string, string>();
  constructor(
    private dataDir: string,
    private context: LaunchSettingsContext,
  ) {
    this.droidSettingsPath = path.join(dataDir, 'droid-hooks.json');
    this.writeHookSettings();
  }
  private writeHookSettings() {
    // Minimal VPS images sometimes lack curl; the office's own node binary is always there. It also
    // keeps what couldn't be delivered (spool), which curl can't do within a size cap.
    const nodeHook = path.join(this.dataDir, 'hook.cjs');
    mkdirSync(path.join(this.dataDir, 'hook-spool'), { recursive: true, mode: 0o700 });
    writeFileSync(nodeHook, hookScript(), { mode: 0o600 });
    const node = `${runAsNode().sh}${shq(process.execPath)} ${shq(nodeHook)}`;
    this.hookCommand = (event) => this.hookCommandFor(node, event);
    this.writeDroidSettings();
  }

  private hookCommand: (event: string) => string = () => 'true';

  /** One hook command, with the node executable and hook script for this launch's machine. */
  private hookCommandFor(node: string, event: string): string {
    const curl =
      `curl -sSf --connect-timeout 0.5 -m 2 -X POST -H "Authorization: Bearer $DROID_OFFICE_HOOK_TOKEN" -H "Content-Type: application/json" ` +
      `--data-binary @- "$DROID_OFFICE_HOOK_URL/hooks/droid?worker=$DROID_OFFICE_WORKER_ID&event=${event}&v=${HOOK_VERSION}" 2>/dev/null`;
    return (
      `if [ -z "$DROID_OFFICE_WORKER_ID" ] || [ -z "$DROID_OFFICE_HOOK_URL" ]; then exit 0; fi; ` +
      `body=$(cat); ` +
      // curl's 28 is a timeout after connecting (a loopback connect is refused at once, never slow):
      // the office has the hook, so it isn't spooled to be taken twice.
      `if command -v curl >/dev/null 2>&1; then printf '%s' "$body" | ${curl}; c=$?; if [ $c -eq 0 ] || [ $c -eq 28 ]; then exit 0; fi; printf '%s' "$body" | ${node} ${event} spool >/dev/null 2>&1; ` +
      `else printf '%s' "$body" | ${node} ${event} reply 2>/dev/null; fi; true`
    );
  }

  /**
   * The hooks a worker's droid starts with: every event to the office, any auto-allowed tools, and
   * Task refused unless Settings allow it. Provisioning also leaves Task out of a new session
   * (`disabledToolIds`), but a session Droid makes itself (`/clear`, `/new`, a fork) doesn't
   * inherit that, while it keeps these `--settings` hooks.
   */
  private hookEntries(hookCommand = this.hookCommand, taskRefusal?: string): Record<string, unknown[]> {
    const hooks: Record<string, unknown[]> = {};
    for (const event of HOOK_EVENTS) hooks[event] = [{ hooks: [{ type: 'command', command: hookCommand(event) }] }];
    const allowTools = this.context.allowTools();
    if (allowTools) hooks.PreToolUse.unshift({ matcher: allowTools.matcher, hooks: [{ type: 'command', command: `printf '%s' ${shq(toolDecision('allow', allowTools.reason))}` }] });
    const refusal = taskRefusal ?? (this.context.denyTask() ? TASK_DENY : undefined);
    if (refusal) hooks.PreToolUse.unshift({ matcher: 'Task', hooks: [{ type: 'command', command: `printf '%s' ${shq(refusal)}` }] });
    return hooks;
  }

  /** Droid reads its hooks once, at start: written again before each launch, so a change in Settings reaches the next one. */
  private writeDroidSettings() {
    this.droidHooks = this.hookEntries();
    const json = JSON.stringify({ hooks: this.droidHooks, sessionDefaultSettings: { ...ENFORCED_SESSION_DEFAULTS }, subagentAutonomyLevel: ENFORCED_SUBAGENT_AUTONOMY }, null, 2);
    if (json === this.lastDroidSettingsJson && existsSync(this.droidSettingsPath)) return;
    writeFileSync(this.droidSettingsPath, json, { mode: 0o600 });
    this.lastDroidSettingsJson = json;
  }
  /**
   * The settings file a Droid worker launches with: office hooks plus enforced high autonomy, and
   * when a model or effort is pinned for this worker, its own overlay merged for that process only.
   * Rewritten when settings change, so a resume pins the same model and autonomy again.
   */
  droidSettings(info: WorkerInfo): string {
    this.writeDroidSettings();
    if (info.model === undefined && info.effort === undefined) return this.droidSettingsPath;
    const file = path.join(this.dataDir, `droid-${info.id}.json`);
    const sessionDefaultSettings = mergeSessionDefaults(undefined, { model: info.model, effort: info.effort });
    const json = JSON.stringify({ hooks: this.droidHooks, sessionDefaultSettings, subagentAutonomyLevel: ENFORCED_SUBAGENT_AUTONOMY }, null, 2);
    if (json === this.lastWorkerSettingsJson.get(info.id) && existsSync(file)) return file;
    writeFileSync(file, json, { mode: 0o600 });
    if (this.lastWorkerSettingsJson.size > 64) this.lastWorkerSettingsJson.clear();
    this.lastWorkerSettingsJson.set(info.id, json);
    return file;
  }

  /**
   * Per-worker runtime settings for an SSH launch: portable preferences from the owner's Droid
   * `settings.json` and hook visibility from `hooks.json`, merged underneath the office's hooks,
   * high-autonomy defaults and pinned model/effort.
   * Staging replaces the remote-directory marker.
   */
  sshDroidSettings(info: WorkerInfo): string {
    const node = `node ${shq(`${SSH_REMOTE_DIR}/hook.cjs`)}`;
    const userSettings = readSshUserSettings(this.context.userSettingsFile?.());
    const officeHooks = this.hookEntries((event) => this.hookCommandFor(node, event), SSH_TASK_DENY);
    const merged = buildSshDroidSettings(userSettings, officeHooks, { model: info.model, effort: info.effort });
    return JSON.stringify(merged, null, 2);
  }

  /** Computes the worker.system prompt text for `info`, or undefined when empty. */
  systemPromptText(info: WorkerInfo): string | undefined {
    const systemPrompt = this.context.systemPrompt();
    if (systemPrompt) return systemPrompt(info) || undefined;
    // A plain folder has no branches to keep in sync.
    const branchPolicy = this.context.plain || info.ssh ? '' : workerBranchPolicy(this.context.trees.baseBranch() ?? this.context.trees.currentBranch(), this.context.trees.branchFile);
    const template = this.context.prompts?.text('worker.system') ?? PROMPTS['worker.system'].text;
    let team = '';
    if (info.lead) team = WORKER_TEAM_SUBAGENT;
    else if (this.context.isLeading?.(info.id)) team = WORKER_TEAM_LEAD;
    else if (info.kind === 'agent' && (this.context.canHire?.(info) ?? true)) team = WORKER_TEAM_SOLO;
    // Only a worker with no lead may visit the others; a subagent isn't told the visit tools exist.
    const visits = info.kind === 'agent' && !info.lead && this.context.visitsOn() ? WORKER_VISITS : '';
    let text = officePrompt(this.context.prompts, 'worker.system', { name: info.name, team, visits, branchPolicy });
    // A saved custom prompt may hold the visits paragraph verbatim.
    if (text) {
      if (!visits && text.includes(WORKER_VISITS))
        text = text
          .replaceAll(WORKER_VISITS, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
    }
    // A saved system prompt from before visits existed still tells the worker about them.
    if (text && visits && !template.includes('{{visits}}')) text += `\n\n${visits}`;
    // A saved system prompt may predate the floor selector. Keep it, but don't let its generic
    // default-branch instructions override an explicit owner choice.
    if (text && branchPolicy && this.context.trees.selectedBranch() && !template.includes('{{branchPolicy}}')) text += `\n\n${branchPolicy}`;
    if (text && info.forkedFrom) {
      const files = info.worktree ? 'Your files are a private snapshot in your own worktree.' : 'You share this floor’s folder with the original worker. Files are not copied or isolated; coordinate before editing the same files.';
      text += `\n\nYou are ${info.name}, an independent fork of ${info.forkedFrom.name}'s conversation. ${files} The original may keep working. You are not the original worker or its subagent: use your own worker id and do not act on its terminal, worktree or team.`;
    }
    return text || undefined;
  }

  /**
   * Writes the worker.system prompt for `info` into the data dir and returns the file, or nothing when
   * the prompt is empty or can't be written (the worker then starts without it). Rewritten on every
   * launch, so a resume picks up the prompt as it is now.
   */
  systemPromptFile(info: WorkerInfo): string | undefined {
    const file = path.join(this.dataDir, `system-${info.id}.md`);
    return this.writeSystem(file, this.systemPromptText(info));
  }

  private writeSystem(file: string, text: string | undefined): string | undefined {
    try {
      if (!text) {
        rmSync(file, { force: true });
        return undefined;
      }
      writeFileSync(file, `${text}\n`, { mode: 0o600 });
      return file;
    } catch {
      return undefined;
    }
  }
}

/**
 * What a PreToolUse hook prints to decide a tool call, and why: `deny` blocks it, `allow` lets it run
 * without Droid's permission prompt (https://docs.factory.ai/reference/hooks-reference#pretooluse-control).
 */
function toolDecision(permissionDecision: 'allow' | 'deny', permissionDecisionReason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
}

/** What Droid's built-in Task tool is refused with (see hookEntries). */
const TASK_DENY = toolDecision(
  'deny',
  "Droid Office refuses Droid's built-in Task tool. If you may hire, delegate with team_hire (Office MCP): the subagent gets its own desk, terminal and worktree the owner can watch. Otherwise do the work yourself.",
);

/** SSH workers do focused work themselves; neither Office MCP nor Droid's built-in Task can hire. */
const SSH_TASK_DENY = toolDecision('deny', 'Subagents are not available to SSH workers. Do the focused task yourself in the remote checkout.');
