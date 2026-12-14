import type { GhPull, WorkerInfo } from '../../shared/protocol';
import { store } from '../state';
import { h, openModal } from './dom';
export function workerRepos(w: WorkerInfo, pullsForFloor = (floor: string): readonly GhPull[] => store.building.get(floor)?.pulls ?? []): { floor?: string; name: string; pr?: { number: number; url: string } }[] {
  if (!w.worktree) return [];
  return [
    { name: w.worktree.path.split(/[\\/]/).pop() || 'project', pr: w.pr },
    ...(w.repos ?? []).map((r) => {
      if (r.pr) return { floor: r.floor, name: r.name, pr: r.pr };
      const pulls = pullsForFloor(r.floor);
      const pull = pulls.find((p) => p.headRefName === r.branch && (p.state === 'OPEN' || p.state === 'DRAFT')) ?? pulls.find((p) => p.headRefName === r.branch && p.state === 'MERGED');
      return { floor: r.floor, name: r.name, pr: pull && { number: pull.number, url: pull.url } };
    }),
  ];
}
export type RepoPullsActions = { openPull(number: number, url: string): void; changes(repo?: string): void };
export function openRepoPulls(workerId: string, actions: RepoPullsActions) {
  const title = h('h2');
  const note = h('p.repo-pulls-note');
  const list = h('ul.list.boxed.repo-pulls');
  const close = h('button.btn.ghost', { type: 'button' }, 'Close');
  const el = h('div.modal', { role: 'dialog', 'aria-label': 'Pull requests' }, h('header', {}, title), h('div.body.stack', {}, note, list), h('footer', {}, h('span.grow'), close));
  const render = () => {
    const w = store.workers.get(workerId);
    if (!w?.worktree) return modal.close();
    const repos = workerRepos(w);
    title.textContent = `🔀 ${w.name}'s pull requests`;
    note.replaceChildren(`One change across ${repos.length} repositories, each on `, h('code.wt-branch', { title: w.worktree.branch }, w.worktree.branch), '. Open an existing pull request or see the changes for each repository.');
    list.replaceChildren(
      ...repos.map((r) => {
        const floor = r.floor ? store.floors.find((f) => f.id === r.floor)?.name : store.currentFloor()?.name;
        const pr = r.pr;
        return h(
          'li.list-row',
          {},
          h('span.list-icon', { 'aria-hidden': 'true' }, '📁'),
          h('span.list-main', {}, h('span.list-title', { title: r.name }, r.name), h('span.list-meta', {}, floor ? `${floor} floor${r.floor ? '' : ' · this one'}` : 'no longer in the building')),
          h(
            'span.list-end',
            {},
            pr
              ? h('button.btn.sm', { type: 'button', title: 'Open it', onclick: () => (r.floor ? window.open(pr.url, '_blank', 'noopener') : (modal.close(), actions.openPull(pr.number, pr.url))) }, `#${pr.number}${r.floor ? ' ↗' : ''}`)
              : h('span.pill', {}, 'No PR yet'),
            h('button.btn.sm', { type: 'button', title: `What ${w.name} changed in ${r.name}`, onclick: () => (modal.close(), actions.changes(r.floor)) }, 'Changes'),
          ),
        );
      }),
    );
  };
  const unsubs = [store.on('workers', render), store.on('building', render)];
  const modal = openModal(el, { doing: '🔀 looking over pull requests', onClose: () => unsubs.forEach((unsub) => unsub()) });
  void (close.addEventListener('click', () => modal.close()), render(), setTimeout(() => close.focus(), 30));
}
