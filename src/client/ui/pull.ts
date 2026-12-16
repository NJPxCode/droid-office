import type { GhIssue, GhIssueDetail, GhPull, GhPullDetail, GhReviewComment } from '../../shared/protocol';
import type { Net } from '../net';
import { store, words, workerForPull } from '../state';
import { issuePrompt, type BoardActions } from './boards';
import { h, openModal, type Modal } from './dom';
import { icon } from './icons';
import { parseDiff, type DiffFile } from './pulldiff';
import { TAB_KEY, fixAndMergePrompt, fixConflictsPrompt, getJson, getText, issueContext, pref, pullContext, reviewPrompt, routePullMessage, savePref } from './pull/api';
import { conflicted, mergePref, openClose, openMerge, type MergeStatus } from './pull/merge-status';
import { actionGroups, avatar, commentBox, commentCard, errorBox, labelChip, nodes, sideSection, spinnerRow, stateOf } from './pull/ui-helpers';
import { createPullFilesPane, labelButton, openLabels, renderPullAside, renderPullConversation } from './pull/views';
export { labelChip, openLabels, routePullMessage, type MergeStatus };
export function openPull(first: GhPull, net: Net, actions: BoardActions) {
  let it = first;
  const itemUrl = it.url;
  let detail: GhPullDetail | null = null;
  let detailError = '';
  let files: DiffFile[] | null = null;
  let diffError = '';
  let tab: 'conversation' | 'files' = pref<string>(TAB_KEY, '') === 'files' ? 'files' : 'conversation';
  const pill = h('span.pill');
  const title = h('h3.gh-title');
  const reload = h('button.btn', { type: 'button', title: `Reload from ${words().site}` }, icon('refresh', 14), 'Reload');
  const close = h('button.btn.icon.close', { type: 'button', 'aria-label': 'Close', title: 'Close (Esc)' }, icon('x'));
  const meta = h('div.gh-meta');
  const aside = h('aside.gh-side');
  const tabConv = h('button.tab', { type: 'button', role: 'tab' });
  const tabFiles = h('button.tab', { type: 'button', role: 'tab' });
  const conv = h('div.gh-conv');
  const thread = h('div.gh-items');
  const comment = commentBox('pull', it.number, itemUrl, net, (c) => {
    if (!detail) return loadAll();
    void (detail.comments.push(c), renderConv(), renderFrame());
  });
  conv.append(h('div.gh-detail', {}, h('div.gh-col', {}, thread, comment.el), aside));
  const filesPane = createPullFilesPane({ itemUrl, getFiles: () => files, getDetail: () => detail, getDiffError: () => diffError, reload: loadAll, onReviewedChange: () => renderFrame() });
  const footBtns = h('div.gh-actions');
  const el = h(
    'div.modal.full.gh-window',
    { role: 'dialog', 'aria-label': `${words().pull} ${words().ref(it.number)}`, tabindex: -1 },
    h('header', {}, icon('pr', 18), pill, h('div.titles', {}, h('h2', {}, `${words().pull} ${words().ref(it.number)}`)), h('div.actions', {}, reload), close),
    h('div.gh-hero', {}, title, meta),
    h('nav.tabs.gh-strip', { role: 'tablist' }, tabConv, tabFiles),
    h('div.gh-body', {}, conv, filesPane.el),
    h('footer', {}, h('a.grow.gh-open', { href: it.url, target: '_blank', rel: 'noopener noreferrer' }, `Open on ${words().site}`, icon('external', 13)), footBtns),
  );
  const handToWorker = () => {
    const p = mergePref(detail?.repo.methods ?? ['squash', 'merge', 'rebase']);
    const w = words();
    if (detail && conflicted(detail)) actions.assign(fixConflictsPrompt(it, p.method, p.deleteBranch), `Fix conflicts & merge ${w.pr} ${w.ref(it.number)}`);
    else actions.assign(fixAndMergePrompt(it, p.method, p.deleteBranch), `Fix up & merge ${w.pr} ${w.ref(it.number)}`);
  };
  const renderFrame = () => {
    const [word, cls] = stateOf(it);
    void ((pill.className = `pill ${cls}`), (pill.textContent = word), title.replaceChildren(it.title), (title.title = it.title));
    const commits = detail ? `${detail.commits} commit${detail.commits === 1 ? '' : 's'}` : 'its commits';
    meta.replaceChildren(
      ...nodes(
        avatar(it.author),
        h('b', { title: it.author }, it.author),
        h('span.gh-branches', {}, h('code', { title: it.headRefName }, it.headRefName), icon('arrow', 14), h('code', { title: it.baseRefName }, it.baseRefName)),
        detail ? h('span', {}, commits) : null,
        h('span.gh-pm', {}, h('span.add', {}, `+${it.additions}`), ' ', h('span.del', {}, `−${it.deletions}`)),
      ),
    );
    renderPullAside(aside, it, detail, net, (labels) => ((it = { ...it, labels }), renderFrame()));
    const done = filesPane.reviewedCount();
    tabConv.replaceChildren(...nodes(icon('message', 15), 'Conversation', detail ? h('span.n', {}, String(detail.comments.length + detail.reviews.length + detail.reviewComments.filter((c) => !c.replyTo).length)) : null));
    tabFiles.replaceChildren(
      ...nodes(icon('diff', 15), 'Files changed', files ? h('span.n', {}, String(files.length)) : null, files?.length ? h('span.gh-progress', { class: done === files.length ? 'all' : '' }, `${done}/${files.length} reviewed`) : null),
    );
    void (tabConv.classList.toggle('on', tab === 'conversation'), tabFiles.classList.toggle('on', tab === 'files'), tabConv.setAttribute('aria-selected', String(tab === 'conversation')));
    void (tabFiles.setAttribute('aria-selected', String(tab === 'files')), conv.classList.toggle('hidden', tab !== 'conversation'), filesPane.el.classList.toggle('hidden', tab !== 'files'));
    const isOpen = it.state === 'OPEN';
    const conflicts = !!detail && conflicted(detail);
    const fw = words();
    const pr = `${fw.pr} ${fw.ref(it.number)}`;
    const merge = h(conflicts ? 'button.btn' : 'button.btn.primary', { type: 'button', disabled: !detail, title: detail ? `Merge this ${fw.pull}` : 'Loading…' }, 'Merge…');
    merge.addEventListener('click', () => detail && openMerge(it, detail, net, handToWorker, loadAll));
    const w = workerForPull(store.workers.values(), it);
    footBtns.replaceChildren(
      ...actionGroups(
        [h('button.btn', { type: 'button', title: `Send a worker your own prompt about this ${fw.pr}`, onclick: () => actions.ask(pullContext(it), `Ask about ${pr}`) }, 'Ask a worker…')],
        [
          w ? h('button.btn', { type: 'button', onclick: () => actions.goToDesk(w.deskId) }, `Go to ${w.name}'s desk`) : null,
          isOpen ? h('button.btn', { type: 'button', onclick: () => actions.assign(reviewPrompt(it), `Review ${pr}`) }, 'Review') : null,
          conflicts
            ? h('button.btn.primary', { type: 'button', title: 'A new worker merges the base in, resolves the conflicts, gets the checks green, then merges', onclick: handToWorker }, 'Fix conflicts & merge')
            : isOpen
              ? h('button.btn', { type: 'button', title: 'A worker addresses the review comments, gets the checks green, then merges', onclick: handToWorker }, 'Fix comments & merge')
              : null,
        ],
        [isOpen ? h('button.btn.danger', { type: 'button', title: `Close this ${fw.pull} without merging it`, onclick: () => openClose('pull', it, net, loadAll) }, `Close ${fw.pr}…`) : null, isOpen ? merge : null],
      ),
    );
  };
  const showInDiff = (c: GhReviewComment) => void (setTab('files'), requestAnimationFrame(() => filesPane.revealLine(c.path, c.side, c.line)));
  const renderConv = () => renderPullConversation({ thread, it, itemUrl, detail, detailError, net, loadAll, handToWorker, showInDiff });
  el.addEventListener('keydown', (e) => {
    if (tab === 'files') filesPane.handleKeydown(e);
  });
  const setTab = (t: typeof tab) => {
    void ((tab = t), savePref(TAB_KEY, t), renderFrame());
    if (t === 'files') filesPane.focusMain();
  };
  void (tabConv.addEventListener('click', () => setTab('conversation')), tabFiles.addEventListener('click', () => setTab('files')));
  let generation = 0;
  function loadAll() {
    const g = ++generation;
    void ((detailError = ''), (diffError = ''), renderConv());
    getJson<GhPullDetail>(`/api/gh/pull?number=${it.number}`)
      .then((d) => {
        if (g !== generation) return;
        void ((detail = d), comment.setViewer(d.viewer), (it = { ...it, state: d.state, isDraft: d.isDraft, reviewDecision: d.reviewDecision }));
        if (files) filesPane.setup();
      })
      .catch((err) => g === generation && (detailError = (err as Error).message))
      .finally(() => g === generation && (renderFrame(), renderConv()));
    getText(`/api/gh/pull/diff?number=${it.number}`)
      .then((text) => {
        if (g !== generation) return;
        files = parseDiff(text);
      })
      .catch((err) => g === generation && (diffError = (err as Error).message))
      .finally(() => g === generation && (filesPane.setup(), renderFrame()));
    renderFrame();
  }
  reload.addEventListener('click', () => void (net.send({ t: 'gh.refresh' }), loadAll()));
  const unsub = store.on('pulls', () => {
    const fresh = store.pulls.items.find((p) => p.number === it.number);
    if (!fresh) return;
    void ((it = detail ? { ...fresh, state: fresh.state === 'OPEN' ? detail.state : fresh.state } : fresh), renderFrame());
  });
  const modal: Modal = openModal(el, { doing: `reading ${words().pr} ${words().ref(it.number)}`, onClose: () => void (unsub(), comment.dispose()) });
  void (close.addEventListener('click', () => modal.close()), renderFrame(), filesPane.setup(), loadAll(), setTimeout(() => el.focus({ preventScroll: true }), 30));
}
export function openIssue(first: GhIssue, net: Net, actions: BoardActions) {
  let it = first;
  const itemUrl = it.url;
  let detail: GhIssueDetail | null = null;
  let error = '';
  const close = h('button.btn.icon.close', { type: 'button', 'aria-label': 'Close', title: 'Close (Esc)' }, icon('x'));
  const pill = h('span.pill');
  const conv = h('div.gh-conv');
  const thread = h('div.gh-items');
  const comment = commentBox('issue', it.number, itemUrl, net, (c) => {
    if (!detail) return load();
    void (detail.comments.push(c), render());
  });
  const closeIssue = h('button.btn.danger', { type: 'button', title: `Close this issue on ${words().site}`, onclick: () => openClose('issue', it, net, load) }, 'Close issue…');
  const carry = actions.pickUp;
  const pickUp = carry ? h('button.btn', { type: 'button', title: 'Carry its card to an empty desk or a worker, and press E there', onclick: () => carry(it) }, 'Pick it up') : null;
  const info = h('div.gh-side-info');
  conv.append(h('div.gh-detail', {}, h('div.gh-col', {}, thread, comment.el), h('aside.gh-side', {}, info)));
  const title = h('h3.gh-title', { title: it.title }, it.title);
  const el = h(
    'div.modal.xl.gh-window.issue',
    { role: 'dialog', 'aria-label': `Issue #${it.number}` },
    h('header', {}, icon('alert', 18), pill, h('div.titles', {}, h('h2', {}, `Issue #${it.number}`)), close),
    h('div.gh-hero', {}, title),
    h('div.gh-body', {}, conv),
    h(
      'footer',
      {},
      h('a.grow.gh-open', { href: it.url, target: '_blank', rel: 'noopener noreferrer' }, `Open on ${words().site}`, icon('external', 13)),
      h(
        'div.gh-actions',
        {},
        ...actionGroups(
          [h('button.btn', { type: 'button', title: 'Send a worker your own prompt about this issue', onclick: () => actions.ask(issueContext(it), `Ask about issue #${it.number}`) }, 'Ask a worker…')],
          [pickUp],
          [closeIssue, h('button.btn.primary', { type: 'button', onclick: () => actions.assign(issuePrompt(it), `Hand issue #${it.number} to a worker`, it.number) }, 'Hand to a worker')],
        ),
      ),
    ),
  );
  const renderFrame = () => {
    const isOpen = it.state === 'OPEN';
    info.replaceChildren(
      sideSection('Assignees', it.assignees.length ? h('div.gh-side-list', {}, ...it.assignees.map((a) => h('span.gh-person', {}, avatar(a), a))) : h('span.gh-side-none', {}, 'No one')),
      sideSection(
        'Labels',
        h(
          'div.chips',
          {},
          ...it.labels.map(labelChip),
          labelButton(
            'issue',
            () => it,
            net,
            (labels) => ((it = { ...it, labels }), renderFrame()),
          ),
        ),
      ),
    );
    void ((pill.className = `pill ${isOpen ? 'done' : 'offline'}`), (pill.textContent = isOpen ? 'open' : 'closed'), closeIssue.classList.toggle('hidden', !isOpen), pickUp?.classList.toggle('hidden', !isOpen));
  };
  const render = () => {
    thread.replaceChildren(commentCard({ id: 'body', author: it.author, body: detail?.body ?? it.body, createdAt: it.createdAt, url: it.url }, itemUrl, 'opened this'));
    if (error) thread.append(errorBox(error, load));
    else if (!detail) thread.append(spinnerRow('Loading comments…'));
    else if (!detail.comments.length) thread.append(h('p.gh-quiet', {}, 'No comments yet.'));
    else thread.append(...detail.comments.map((c) => commentCard(c, itemUrl, 'commented')));
  };
  let generation = 0;
  function load() {
    const g = ++generation;
    void ((error = ''), render());
    getJson<GhIssueDetail>(`/api/gh/issue?number=${it.number}`)
      .then((d) => {
        if (g !== generation) return;
        void ((detail = d), (it = { ...it, state: d.state }), comment.setViewer(d.viewer));
      })
      .catch((err) => g === generation && (error = (err as Error).message))
      .finally(() => g === generation && (renderFrame(), render()));
  }
  const unsubs = [
    store.on('issues', () => {
      const fresh = store.issues.items.find((i) => i.number === it.number);
      if (!fresh) return;
      void ((it = detail ? { ...fresh, state: fresh.state === 'OPEN' ? detail.state : fresh.state } : fresh), renderFrame());
    }),
  ];
  const modal = openModal(el, { doing: `reading issue #${it.number}`, onClose: () => void (comment.dispose(), unsubs.forEach((u) => u())) });
  void (close.addEventListener('click', () => modal.close()), renderFrame(), load());
}
