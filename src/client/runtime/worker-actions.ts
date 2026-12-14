import { BEANBAGS, DESK_BY_ID, DESKS, nextFreeSeat, type DeskDef } from '../../shared/layout';
import { repoChoices as otherRepos } from '../../shared/floors';
import { ORCHESTRATOR_ID } from '../../shared/mission-control';
import { missionWorker } from '../mission';
import { orchestratorAwake, orchestratorWaiting } from '../mission-office';
import type { AgentEffort, GhIssue, WorkerInfo } from '../../shared/protocol';
import { isAsleep } from '../../shared/status';
import type { Net } from '../net';
import type { store } from '../state';
import type { PlayerController } from '../player';
import type { buildOffice } from '../world/office';
import { openBot, openOrchestrator } from '../ui/mission-control';
import { askNotifyPermission, notifyPermission } from '../notify';
import { linkStep, parseWorkerLink, type WorkerLink } from '../worker-link';
import { toast } from '../ui/dom';
import { onOpenTeammate, openTerminal, type TerminalFind } from '../ui/terminal';
import { openSearch } from '../ui/search';
import { openChanges } from '../ui/changes';
import { openRepoPulls, workerRepos } from '../ui/repos';
import { openPrompt, confirmDialog, sendHomeDialog, lostWorktreeDialog } from '../ui/prompt';
import { openPull } from '../ui/pull';
import { openAsk } from '../ui/ask';
import { hireCloud, openCloudWindow, runsOnPicker, sendCloudHome } from '../ui/factory-cloud';
import { cloudBadge, sshSendHomeCopy, sshWhere } from '../../shared/factory-cloud';
import type { SettingsPane } from '../ui/settings';
import { officePrompt } from '../ui/prompts';
import { forgeVars } from '../../shared/prompts';
import { INCLUDE_FILE, SETUP_FILE, describeSetup } from '../../shared/worktree-setup';
import { officeFull, pressureNote } from '../world/machine';
import type { Settings } from '../state';
export type WorkerActionsHost = {
  store: typeof store;
  net: Net;
  player: PlayerController;
  settings: Settings;
  office: ReturnType<typeof buildOffice>;
  readonly firstWelcome: boolean;
  readonly trip: boolean;
  switchFloor(floor: string): void;
  anyWorker(id: string): WorkerInfo | undefined;
  plainFloor(): boolean;
  goToDesk(deskId: string): void;
  pickUp(issue: GhIssue): void;
  showSettings(pane?: SettingsPane): void;
};
export function createWorkerActions(host: WorkerActionsHost) {
  const { store, net, player, settings, office, switchFloor, anyWorker, plainFloor, goToDesk, pickUp, showSettings } = host;
  function nearestFreeDesk(): DeskDef | undefined {
    let best: DeskDef | undefined;
    let bestD = Infinity;
    for (const d of [...DESKS, ...BEANBAGS]) {
      if (store.workerAtDesk(d.id)) continue;
      if (d.beanbag && office.interactables.find((it) => it.deskId === d.id)?.off !== false) continue;
      const dist = Math.hypot(d.x - player.pos.x, d.z - player.pos.z);
      if (dist < bestD) void ((best = d), (bestD = dist));
    }
    return best;
  }
  function freeDesk(): string | null {
    let best: string | null = null;
    let bestD = Infinity;
    for (const d of DESKS) {
      if (store.workerAtDesk(d.id)) continue;
      const dist = Math.hypot(d.x - player.pos.x, d.z - player.pos.z);
      if (dist < bestD) void ((bestD = dist), (best = d.id));
    }
    return best ?? nextFreeSeat((id) => !!store.workerAtDesk(id))?.id ?? null;
  }
  let askedToNotify = false;
  function officeIsFull(): boolean {
    const m = store.machine;
    return !officeFull(m) ? false : (toast(`🚫 The office is at its limit of ${m.limit} worker${m.limit === 1 ? '' : 's'} — send one home before hiring another`, 'warn'), true);
  }
  function hire(deskId: string, prompt?: string, worktree = false, model?: string, effort?: AgentEffort, issue?: number, repos?: string[], images?: string[]) {
    const sent = net.send({ t: 'worker.spawn', deskId, prompt, worktree, model, effort, issue, repos: repos?.length ? repos : undefined, images: images?.length ? images : undefined });
    if (settings.notify && notifyPermission() === 'default' && !askedToNotify) void ((askedToNotify = true), void askNotifyPermission());
    return sent;
  }
  function repoChoices(): { id: string; name: string }[] {
    return otherRepos(store.floors, store.floor);
  }
  function openShell(deskId: string) {
    if (officeIsFull()) return;
    net.send({ t: 'worker.spawn', deskId, kind: 'shell' });
  }
  function promptAtDesk(deskId: string) {
    const w = store.workerAtDesk(deskId);
    const desk = DESK_BY_ID.get(deskId)!;
    if (!w) {
      if (officeIsFull()) return;
      openPrompt({
        title: `✨ New task at ${desk.label}`,
        subtitle: 'A fresh worker will sit down and start on this right away. Pick its model below.',
        warning: pressureNote(store.machine),
        submitLabel: 'Hire & start',
        modelOption: true,
        worktreeOption: !store.currentFloor()?.home && !!store.project?.branch,
        floor: store.floor ?? undefined,
        imagesOption: true,
        deskId,
        repoOptions: repoChoices(),
        runsOn: runsOnPicker(),
        onCloud: (text, o) => hireCloud(net, deskId, text, o),
        onSubmit: (text, o) => hire(deskId, text, o.worktree, o.model, o.effort, undefined, o.repos, o.images),
      });
    } else if (w.cloud) openCloudWindow(net, w.id);
    else if (w.lost) fixLostWorktree(w);
    else if (isAsleep(w.status)) toast(`${w.name} is asleep — press R to resume first`, 'warn');
    else if (w.kind === 'shell') openPrompt({ title: `🐚 Run in ${w.name}`, placeholder: 'npm run dev', submitLabel: 'Run ▶', recall: false, onSubmit: (text) => net.send({ t: 'worker.prompt', workerId: w.id, prompt: text }) });
    else {
      openPrompt({
        title: `💬 Prompt ${w.name}`,
        subtitle: w.status === 'working' ? `${w.name} is busy — your message will be queued in their input box.` : undefined,
        floor: store.floor ?? undefined,
        workerId: w.id,
        imagesOption: !w.ssh,
        onSubmit: (text, o) => net.send({ t: 'worker.prompt', workerId: w.id, prompt: text, images: o.images.length ? o.images : undefined }),
      });
    }
  }
  function hireAtDesk(deskId: string) {
    const desk = DESK_BY_ID.get(deskId)!;
    if (officeIsFull()) return;
    openPrompt({
      title: `✨ Hire a worker at ${desk.label}`,
      subtitle: 'Pick its model. You can start with an empty prompt and send work later.',
      warning: pressureNote(store.machine),
      placeholder: 'Optional first task…',
      submitLabel: 'Hire & start',
      allowEmpty: true,
      modelOption: true,
      worktreeOption: !store.currentFloor()?.home && !!store.project?.branch,
      floor: store.floor ?? undefined,
      imagesOption: true,
      deskId,
      repoOptions: repoChoices(),
      runsOn: runsOnPicker(),
      onCloud: (text, o) => hireCloud(net, deskId, text, o),
      onSubmit: (text, o) => hire(deskId, text || undefined, o.worktree, o.model, o.effort, undefined, o.repos, o.images),
    });
  }
  function hireForWorktreeSetup() {
    const desk = nearestFreeDesk();
    if (!desk) return toast('Every desk on this floor is taken — send a worker home first', 'warn');
    if (officeIsFull()) return;
    const now = store.worktreeSetup ? describeSetup(store.worktreeSetup.resolved) : 'runs what the office detects from its lockfiles';
    openPrompt({
      title: `🌿 Set up worktrees at ${desk.label}`,
      subtitle: 'A worker writes this repository’s worktree setup, tests it, and opens a pull request with it. Pick its model, edit the task if you like, then hire.',
      warning: pressureNote(store.machine),
      initial: officePrompt('worktree.setup', { file: SETUP_FILE, include: INCLUDE_FILE, now, ...forgeVars(store.project?.forge) }),
      submitLabel: 'Hire & start',
      modelOption: true,
      worktreeOption: true,
      worktreeChecked: true,
      floor: store.floor ?? undefined,
      imagesOption: true,
      deskId: desk.id,
      onSubmit: (text, o) => hire(desk.id, text, o.worktree, o.model, o.effort, undefined, o.repos, o.images),
    });
  }
  function killWorker(id: string) {
    const w = store.workers.get(id);
    if (!w) return;
    if (w.cloud) return sendCloudHome(net, w);
    if (w.ssh) {
      confirmDialog(`Send ${w.name} home?`, sshSendHomeCopy(w.name, w.ssh), 'Send home', () => net.send({ t: 'worker.kill', workerId: id }));
      return;
    }
    const where = DESK_BY_ID.get(w.deskId)?.label ?? 'the desk';
    const session = w.kind === 'shell' ? 'shared shell' : 'Droid session';
    if (w.worktree) {
      sendHomeDialog({
        workerId: id,
        name: w.name,
        where,
        worktree: w.worktree,
        repos: w.repos?.length ? [w.worktree.path.split(/[\\/]/).pop() ?? 'its own', ...w.repos.map((r) => r.name)] : undefined,
        ask: () => net.send({ t: 'worker.worktree', workerId: id }),
        onConfirm: (cleanup) => net.send({ t: 'worker.kill', workerId: id, cleanup }),
      });
      return;
    }
    const body = `This stops the ${session} at ${where} for everyone and frees the desk.`;
    confirmDialog(`Send ${w.name} home?`, body, 'Send home', () => net.send({ t: 'worker.kill', workerId: id }));
  }
  function resumeWorker(w: WorkerInfo) {
    if (w.lost) return fixLostWorktree(w);
    if (!w.sessionId && w.kind !== 'shell') toast(`${w.name} has no saved Droid session — starting a fresh one`, 'warn');
    net.send({ t: 'worker.resume', workerId: w.id });
  }
  function fixLostWorktree(w: WorkerInfo) {
    if (!w.lost || !w.worktree) return;
    const others = [...store.workers.values()].filter((o) => o.lost && o.id !== w.id);
    lostWorktreeDialog({
      name: w.name,
      worktree: w.worktree,
      lost: w.lost,
      workspace: w.repos?.length ? w.worktree.path.replace(/[\\/][^\\/]*$/, '') : undefined,
      others: others.map((o) => o.name),
      openTerminal: isAsleep(w.status) ? undefined : () => openTerminal(net, w.id, () => openWorkerChanges(w.id)),
      rebuild: (all) => void (toast(all ? `Rebuilding ${others.length + 1} worktrees…` : `Rebuilding ${w.name}'s worktree…`), net.send({ t: 'worker.rebuild', workerId: w.id, all })),
      sendHome: () => killWorker(w.id),
    });
  }
  function pullRequestFor(w: WorkerInfo) {
    if (w.cloud || w.ssh) return;
    if (w.repos?.length) return pullRequestsFor(w);
    const pr = w.pr;
    if (!pr) return;
    const it = store.pulls.items.find((p) => p.number === pr.number);
    if (it) openPull(it, net, boardActions());
    else window.open(pr.url, '_blank', 'noopener');
  }
  function pullRequestsFor(w: WorkerInfo) {
    if (!workerRepos(w).some((r) => r.pr)) return;
    openRepoPulls(w.id, {
      openPull: (number, url) => {
        const it = store.pulls.items.find((p) => p.number === number);
        if (it) openPull(it, net, boardActions());
        else window.open(url, '_blank', 'noopener');
      },
      changes: (repo) => openWorkerChanges(w.id, repo),
    });
  }
  let linkedWorker = takeWorkerLink();
  function takeWorkerLink(): WorkerLink | undefined {
    const link = parseWorkerLink(location.hash);
    if (link) history.replaceState(history.state, '', location.pathname + location.search);
    return link;
  }
  window.addEventListener('hashchange', () => {
    const link = takeWorkerLink();
    if (!link) return;
    void ((linkedWorker = link), followWorkerLink());
  });
  function followWorkerLink() {
    const link = linkedWorker;
    if (!link || host.firstWelcome || host.trip) return;
    const step = linkStep(link, { floor: store.floor, hasWorker: (id) => !!anyWorker(id), hasFloor: (id) => store.floors.some((f) => f.id === id) });
    if (step === 'go' && link.floor) return switchFloor(link.floor);
    linkedWorker = undefined;
    if (step === 'open') openWorkerTerminal(link.worker);
    else toast('👋 That worker is no longer in the office', 'warn');
  }
  function openWorkerTerminal(id: string, find?: TerminalFind) {
    if (id === ORCHESTRATOR_ID) return openOrchestratorTerminal(find);
    if (!store.workers.has(id) && missionWorker(store.missionControl, id)) return showBot(id);
    const w = store.workers.get(id);
    if (!w) return;
    if (w.cloud) return openCloudWindow(net, id);
    if (w.lost) return fixLostWorktree(w);
    if (isAsleep(w.status)) resumeWorker(w);
    openTerminal(net, id, () => openWorkerChanges(id), find);
  }
  onOpenTeammate((id) => openWorkerTerminal(id));
  function openOrchestratorTerminal(find?: TerminalFind) {
    if (!orchestratorAwake(store.missionControl)) return showOrchestrator();
    openTerminal(net, ORCHESTRATOR_ID, undefined, find);
  }
  function showOrchestrator() {
    openOrchestrator(net, { terminal: () => openOrchestratorTerminal(), settings: (pane = 'orchestrator') => showSettings(pane) });
  }
  function orchestratorKey() {
    if (orchestratorWaiting(store.missionControl)) openOrchestratorTerminal();
    else showOrchestrator();
  }
  function showBot(id: string) {
    openBot(id, {
      openMember: (m) => {
        if (m.floor === store.floor) return openWorkerTerminal(m.id);
        void ((linkedWorker = { worker: m.id, floor: m.floor }), followWorkerLink());
      },
    });
  }
  function showSearch() {
    openSearch(openWorkerTerminal);
  }
  function openWorkerChanges(id: string, repo?: string) {
    const w = store.workers.get(id);
    if (!w) return;
    if (w.cloud || w.ssh) return toast(cloudKeyNote(w), 'warn');
    if (w.lost) return fixLostWorktree(w);
    if (plainFloor()) return toast('This floor is a plain folder, not a git checkout, so there are no changes to show', 'warn');
    openChanges(net, id, () => openWorkerTerminal(id), repo);
  }
  function sendToWorker(title: string, text: { context?: string; initial?: string }, issue?: number) {
    const desk = freeDesk();
    const awake = [...store.workers.values()].filter((w) => (w.kind === 'agent' || (w.kind === 'cloud' && !w.cloud?.error)) && !isAsleep(w.status));
    if (!desk && !awake.length) {
      toast('Every desk and bean bag is taken — send a worker home first', 'warn');
      return;
    }
    openAsk({
      title,
      ...text,
      newDesk: desk ? DESK_BY_ID.get(desk)!.label : undefined,
      workers: awake.map((w) => ({ id: w.id, name: w.name, color: w.color, status: w.status, cloud: !!w.cloud, ssh: !!w.ssh })),
      worktreeOption: !store.currentFloor()?.home && !!store.project?.branch,
      modelOption: true,
      repoOptions: repoChoices(),
      floor: store.floor ?? undefined,
      onSubmit: (prompt, to, worktree, model, effort, repos, images) => {
        if (to) net.send({ t: 'worker.prompt', workerId: to, prompt, issue, images: images?.length ? images : undefined });
        else if (desk) hire(desk, prompt, worktree, model, effort, issue, repos, images);
      },
    });
  }
  function boardActions() {
    return { assign: (prompt: string, title: string, issue?: number) => sendToWorker(`🤖 ${title}`, { initial: prompt }, issue), ask: (context: string, title: string) => sendToWorker(`✍️ ${title}`, { context }), goToDesk, pickUp };
  }
  function cloudKeyNote(w: WorkerInfo): string {
    return `${w.name} works on ${w.cloud ? cloudBadge(w.cloud) : w.ssh ? `☁ ${sshWhere(w.ssh)}` : 'a Factory computer'}, not in a checkout here: ask it to commit and open the pull request itself`;
  }
  return {
    nearestFreeDesk,
    officeIsFull,
    hire,
    openShell,
    promptAtDesk,
    hireAtDesk,
    hireForWorktreeSetup,
    killWorker,
    resumeWorker,
    pullRequestFor,
    followWorkerLink,
    clearLinkedWorker: () => void (linkedWorker = undefined),
    openWorkerTerminal,
    openOrchestratorTerminal,
    showOrchestrator,
    orchestratorKey,
    showBot,
    showSearch,
    openWorkerChanges,
    boardActions,
  };
}
