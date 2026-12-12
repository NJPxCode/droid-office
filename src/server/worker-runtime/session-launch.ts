import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { WorkerInfo } from '../../shared/protocol.js';
import { prepareSshLaunch } from './remote-ssh.js';
import type { Worktrees } from '../worktrees.js';
import { type PtyHost, SCROLLBACK, type Pty } from '../ptys.js';
import { type ScrollbackStore, terminalTail } from '../history.js';
import type { ServerTerminal } from '../screen.js';
import { interactiveShell } from '../shell-integration.js';
import type { Worker } from './state.js';
import { ensureCardFolder } from '../whiteboard/card-files.js';
import { type WorkerLaunchSettings, enforcedAgentArgs } from './launch-settings.js';
import { childEnv, defaultShell, setupLine, WIN, shellRun, shq } from './process.js';
import type { SessionProvisioner } from '../local-daemon.js';

import type { HookEnv } from './contracts.js';
import { clockWork, RESTORED_NOTE } from './clock-and-banners.js';

interface SessionLaunchDependencies {
  readonly agentArgs: string[];
  readonly agentCmd: string;
  readonly agentPath: () => string | null;
  readonly beforeLaunch: () => void;
  readonly checkLost: (w: Worker, recheck?: boolean) => boolean;
  readonly closing: () => boolean;
  readonly cwd: (info: WorkerInfo) => string;
  readonly denyTask: () => boolean | undefined;
  readonly emitUpdate: (w: Worker) => void;
  readonly follow: (w: Worker, proc: Pty, term: ServerTerminal) => void;
  readonly hook: HookEnv;
  readonly host: PtyHost;
  readonly newTerm: (w: Worker) => ServerTerminal;
  readonly officeMcpOn: () => boolean | undefined;
  readonly persist: (onShutdown?: boolean) => void;
  readonly scrollback: ScrollbackStore;
  readonly sessionProvisioner: () => SessionProvisioner | undefined;
  readonly settings: WorkerLaunchSettings;
  readonly setupScript: string | undefined;
  readonly shellIntegration: () => boolean;
  readonly sshApiKey: () => string | undefined;
  readonly startFailed: (w: Worker, message: string) => void;
  readonly trees: Worktrees;
  readonly workers: Map<string, Worker>;
}

export function createSessionLaunch(ctx: SessionLaunchDependencies) {
  function launch(w: Worker, prompt: string | undefined, resumeSessionId: string | undefined) {
    const { info } = w;
    // Its folder was deleted meanwhile: it waits, marked lost, for someone to rebuild it or send it home.
    if (ctx.checkLost(w)) {
      clockWork(info, 'exited');
      info.status = 'exited';
      ctx.emitUpdate(w);
      return;
    }
    // The new terminal starts with what the last one showed (on a resume), or with what was saved
    // when the office last stopped, so earlier output is still there to scroll back to and search.
    const restarted = !w.term;
    const before = w.term ? terminalTail(w.term, SCROLLBACK) : ctx.scrollback.load(info.id);
    const prelude = before ? `${before}\r\n${restarted ? RESTORED_NOTE : ''}` : undefined;
    const term = ctx.newTerm(w);
    if (prelude) {
      // Ghostty parses synchronously, so this lands before the responder is wired or new output arrives.
      term.write(prelude);
    }

    const shell = defaultShell();
    const isShell = info.kind === 'shell';
    const command = workerCommand(info);
    const commandPath = isShell ? undefined : ctx.agentPath();
    const provisionFresh = !isShell && !info.ssh && !resumeSessionId && !w.pendingFork && !!ctx.sessionProvisioner();
    const args = isShell ? (WIN && !process.env.SHELL ? [] : ['-l']) : enforcedAgentArgs(ctx.agentArgs);
    let system: string | undefined;
    let systemText: string | undefined;
    let settingsPath: string | undefined;
    if (!isShell) {
      try {
        ctx.beforeLaunch();
        if (provisionFresh) {
          settingsPath = ctx.settings.droidSettings(info);
          systemText = ctx.settings.systemPromptText(info);
        } else {
          // Interactive droid takes no --model flag: the model is pinned in its settings overlay.
          system = ctx.settings.systemPromptFile(info);
          if (info.ssh) args.unshift('--auto', 'high');
          else args.unshift('--settings', ctx.settings.droidSettings(info), ...(system ? ['--append-system-prompt-file', system] : []), '--auto', 'high');
        }
      } catch (err) {
        ctx.startFailed(w, (err as Error).message);
        return;
      }
      if (!provisionFresh) {
        if (resumeSessionId) args.push('--resume', resumeSessionId);
        else if (w.pendingFork && !info.ssh) args.push('--cwd', ctx.cwd(info), '--fork', w.pendingFork.sessionId);
      }
    }
    // Typed in at SessionStart rather than passed as `droid -- <prompt>`: droid started with a
    // prompt argument never opens /rewind-conversation for the rest of that run.
    const first = w.pendingFork?.prompt ?? prompt;
    w.launchPrompt = !isShell && first ? { text: first, at: Date.now() } : undefined;
    w.hookToken = randomBytes(16).toString('hex');
    // A new process: whatever subagents and prompts the last one had went with it.
    w.subSessions.clear();
    w.lastTool.clear();
    w.currentTool = undefined;
    w.completedTool = undefined;
    w.activeTool.clear();
    for (const entry of w.inFlight) clearTimeout(entry.timer);
    w.inFlight.clear();
    w.asking = undefined;
    w.hookVersion = 0;
    w.outbox = [];
    w.queued = 0;
    w.sentQueue = [];
    delete info.ask;
    const env = childEnv();
    // Shells keep these for worktree setup reporting; the Office MCP refuses any caller that isn't an agent.
    Object.assign(env, {
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      DROID_OFFICE_WORKER_ID: info.id,
      DROID_OFFICE_HOOK_URL: ctx.hook.url,
      DROID_OFFICE_HOOK_TOKEN: w.hookToken,
    });
    const cwd = ctx.cwd(info);
    // Before the agent can write a card file, so git never sees one. SSH workers' files are remote.
    if (!isShell && !info.ssh) ensureCardFolder(cwd, info.id);
    // A workspace isn't a repository, but it's inside this floor's checkout: git run in it must not
    // find that checkout (and switch its branch, say) instead of saying it's no repository.
    if (info.repos?.length) env.GIT_CEILING_DIRECTORIES = [path.dirname(cwd), env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(path.delimiter);
    // A plain folder can sit inside someone else's checkout: git run in it must not find that one.
    else if (ctx.trees.ceiling) env.GIT_CEILING_DIRECTORIES = [ctx.trees.ceiling, env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(path.delimiter);
    // The host keeps its own copy of the screen for the next office: it starts with the same history.
    if (info.ssh) {
      startSsh(w, args, { cwd, env, prelude }, system);
      return;
    }
    // Only a new worktree's first terminal: a resume finds it ready. Keep w.setupPlan intact until
    // a PTY actually spawns so a failed or canceled daemon provision preserves worktree setup for retry.
    const plan = resumeSessionId ? undefined : w.setupPlan;
    if (resumeSessionId) w.setupPlan = undefined;
    if (provisionFresh) {
      startProvisioned(w, {
        cwd,
        env,
        prelude,
        shell,
        command,
        commandPath,
        settingsPath: settingsPath!,
        systemPrompt: systemText,
        plan,
      });
      return;
    }
    spawnLocalPty(w, term, { cwd, env, prelude, shell, isShell, command, commandPath, args, plan });
  }

  function spawnLocalPty(
    w: Worker,
    term: ServerTerminal,
    opts: { cwd: string; env: Record<string, string>; prelude?: string; shell: string; isShell: boolean; command: string; commandPath: string | null | undefined; args: string[]; plan?: string },
  ) {
    const { info } = w;
    const { cwd, env, prelude, shell, isShell, command, commandPath, args, plan } = opts;
    const where = { cwd, env, cols: info.cols, rows: info.rows, prelude };
    const launch = isShell ? interactiveShell(shell, args, ctx.shellIntegration()) : { file: commandPath ?? command, args };
    let proc: Pty;
    try {
      if (plan && ctx.setupScript) {
        const line = setupLine({ node: process.execPath, script: ctx.setupScript, plan, ...launch, quoteFile: isShell || !!commandPath, cmd: WIN && !process.env.SHELL });
        w.settingUp = true;
        if (!isShell) info.activity = 'Setting up its worktree';
        proc = ctx.host.spawn({ file: shell, args: shellRun(line), ...where });
      } else if (isShell) {
        proc = ctx.host.spawn({ ...launch, ...where });
      } else if (commandPath) {
        proc = ctx.host.spawn({ file: commandPath, args, ...where });
      } else {
        // Not found on PATH: let a login shell find it (nvm, asdf, ~/.local/bin ...).
        const line = ['exec', command, ...args].map((a, i) => (i < 2 ? a : shq(a))).join(' ');
        proc = ctx.host.spawn({ file: shell, args: shellRun(line), ...where });
      }
    } catch (err) {
      ctx.startFailed(w, (err as Error).message);
      return;
    }
    if (plan) w.setupPlan = undefined;
    if (isShell) info.status = 'idle';
    ctx.follow(w, proc, term);
    ctx.emitUpdate(w);
    ctx.persist();
  }

  /**
   * Provisions a fresh local Droid session on the scratch daemon (0-turn `initializeSession` +
   * `closeSession({ preserveEmptyDraft: true })`), then hands it off to the interactive TUI with
   * `droid resume <sessionId> --settings <hooksJson>`.
   */
  function startProvisioned(
    w: Worker,
    opts: { cwd: string; env: Record<string, string>; prelude?: string; shell: string; command: string; commandPath: string | null | undefined; settingsPath: string; systemPrompt?: string; plan?: string },
  ) {
    const { info } = w;
    const provisioner = ctx.sessionProvisioner();
    if (!provisioner || w.provisioning) return;
    const attempt = (w.provisionAttempt ?? 0) + 1;
    w.provisionAttempt = attempt;
    w.provisioning = true;
    ctx.emitUpdate(w);
    ctx.persist();
    void provisioner
      .provisionSession({
        cwd: opts.cwd,
        modelId: info.model,
        reasoningEffort: info.effort,
        title: info.task?.name || info.name,
        workerSystemPrompt: opts.systemPrompt,
        denyTask: ctx.denyTask() ?? true,
      })
      .then(
        (provisioned) => {
          if (w.provisionAttempt !== attempt) return;
          w.provisioning = false;
          if (ctx.workers.get(info.id) !== w || ctx.closing() || !w.term) return;
          info.sessionId = provisioned.sessionId;
          const args = ['resume', provisioned.sessionId, '--settings', opts.settingsPath, ...enforcedAgentArgs(ctx.agentArgs)];
          spawnLocalPty(w, w.term, {
            cwd: opts.cwd,
            env: provisioned.env ? { ...opts.env, ...provisioned.env } : opts.env,
            prelude: opts.prelude,
            shell: opts.shell,
            isShell: false,
            command: opts.command,
            commandPath: opts.commandPath,
            args,
            plan: opts.plan,
          });
        },
        (err: unknown) => {
          if (w.provisionAttempt !== attempt) return;
          w.provisioning = false;
          if (ctx.workers.get(info.id) === w && !ctx.closing()) ctx.startFailed(w, err instanceof Error ? err.message : String(err));
        },
      );
  }

  /** Stages launch settings, then joins the remote Droid CLI to this floor's ordinary PTY and hooks. */
  function startSsh(w: Worker, args: string[], where: { cwd: string; env: Record<string, string>; prelude?: string }, systemFile?: string) {
    const { info } = w;
    const target = info.ssh!;
    if (w.sshPreparing) return;
    w.sshPreparing = true;
    info.activity = `Preparing SSH on ${target.computerName}`;
    ctx.emitUpdate(w);
    let systemText = '';
    if (systemFile) {
      try {
        systemText = readFileSync(systemFile, 'utf8');
      } catch {
        systemText = '';
      }
    }
    const systemPrompt = `${systemText}\n\nYou are running on Factory computer ${target.computerName} through Droid Office's SSH transport. Your working directory and Git credentials are on that computer. Do not use paths from the office machine. You cannot hire subagents or use office-managed worktrees in this mode.`;
    void prepareSshLaunch({
      target,
      workerId: info.id,
      hookUrl: ctx.hook.url,
      hookToken: w.hookToken,
      agentCmd: ctx.agentCmd,
      agentPath: ctx.agentPath(),
      args,
      settings: ctx.settings.sshDroidSettings(info),
      officeMcp: ctx.officeMcpOn() ?? true,
      apiKey: ctx.sshApiKey(),
      systemPrompt,
    }).then(
      (launch) => {
        w.sshPreparing = false;
        if (ctx.workers.get(info.id) !== w || ctx.closing()) return;
        try {
          const proc = ctx.host.spawn({ ...launch, ...where, cols: info.cols, rows: info.rows });
          ctx.follow(w, proc, w.term!);
          ctx.emitUpdate(w);
          ctx.persist();
        } catch (err) {
          ctx.startFailed(w, (err as Error).message);
        }
      },
      (err: unknown) => {
        w.sshPreparing = false;
        if (ctx.workers.get(info.id) === w && !ctx.closing()) ctx.startFailed(w, err instanceof Error ? err.message : String(err));
      },
    );
  }

  /** What a worker's terminal runs: the shell, or the configured Droid command. */
  function workerCommand(info: WorkerInfo): string {
    return info.kind === 'shell' ? defaultShell() : ctx.agentCmd;
  }

  return { launch, command: workerCommand };
}
