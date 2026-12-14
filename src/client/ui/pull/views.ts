import type { GhIssue, GhLabel, GhPull, GhPullDetail, GhReviewComment } from '../../../shared/protocol';
import type { Net } from '../../net';
import { store, words, workerForPull } from '../../state';
import { deskChip } from '../boards';
import { h, openModal } from '../dom';
import { repoUrlOf } from '../markdown';
import { buildTree, looksGenerated, renderFileDiff, renderThread, repliesOf, Reviewed, STATUS_WORD, treeOrder, type DiffFile, type TreeDir } from '../pulldiff';
import { FILES_KEY, getJson, labelWaiters, pref, savePref } from './api';
import { NOTE_TONE, conflicted, mergeStatus, openMerge } from './merge-status';
import { REVIEW_BADGE, checksList, commentCard, depthOf, errorBox, labelChip, nodes, setNote, sideSection, spinnerRow } from './ui-helpers';
export function openLabels(kind: 'issue' | 'pull', it: GhIssue | GhPull, net: Net, onSaved?: (labels: GhLabel[]) => void) {
  const key = `${kind}:${it.number}`;
  const had = new Set(it.labels.map((l) => l.name));
  const on = new Set(had);
  const w = words();
  const name = kind === 'pull' ? `${w.pr} ${w.ref(it.number)}` : `issue #${it.number}`;
  const manage = w.cli === 'glab' ? `${repoUrlOf(it.url)}/-/labels` : `${repoUrlOf(it.url)}/labels`;
  let repo: GhLabel[] | null = null;
  let error = '';
  let busy = false;
  let timer = 0;
  const rows = new Map<HTMLElement, string>();
  const filter = h('input.input', { type: 'text', placeholder: 'Filter labels…', 'aria-label': 'Filter labels' }) as HTMLInputElement;
  const list = h('ul.list.boxed.gh-labels');
  const none = h('p.gh-quiet.hidden');
  const result = h('div.note.hidden');
  const summary = h('span.grow');
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const save = h('button.btn.primary', { type: 'button' }, 'Save labels');
  const el = h(
    'div.modal.gh-merge.gh-labeler',
    { role: 'dialog', 'aria-label': `Labels on ${name}` },
    h('header', {}, h('div.titles', {}, h('h2', {}, `Labels on ${name}`), h('p.sub', { title: it.title }, it.title))),
    h('div.body.stack.tight', {}, filter, list, none, result),
    h('footer', {}, summary, cancel, save),
  );
  const changes = () => ({ add: [...on].filter((n) => !had.has(n)), remove: [...had].filter((n) => !on.has(n)) });
  const sync = () => {
    const { add, remove } = changes();
    void ((save.disabled = busy || (!add.length && !remove.length)), (save.textContent = busy ? 'Saving…' : 'Save labels'));
    summary.textContent = add.length || remove.length ? [...add.map((l) => `+${l}`), ...remove.map((l) => `−${l}`)].join('  ') : `${on.size} label${on.size === 1 ? '' : 's'} on it`;
    for (const box of list.querySelectorAll('input')) box.disabled = busy;
  };
  const applyFilter = () => {
    const q = filter.value.trim().toLowerCase();
    let shown = 0;
    for (const [row, text] of rows) {
      const hit = !q || text.includes(q);
      row.classList.toggle('hidden', !hit);
      if (hit) shown++;
    }
    const empty = !!repo && !shown;
    none.classList.toggle('hidden', !empty);
    if (empty) none.replaceChildren(q ? `No labels match “${filter.value.trim()}”. ` : 'This repository has no labels yet. ', h('a', { href: manage, target: '_blank', rel: 'noopener noreferrer' }, `Make one on ${w.site} ↗`));
  };
  const row = (l: GhLabel) => {
    const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
    void ((box.checked = on.has(l.name)),
    box.addEventListener('change', () => {
      if (box.checked) on.add(l.name);
      else on.delete(l.name);
      sync();
    }));
    const li = h('li', {}, h('label.list-row.gh-label-row', {}, h('span.list-icon', {}, box), h('span.list-main', {}, h('span.list-title', {}, labelChip(l)), l.description ? h('span.list-meta', {}, l.description) : null)));
    return rows.set(li, `${l.name}\n${l.description ?? ''}`.toLowerCase()), li;
  };
  const render = () => {
    rows.clear();
    const byName = (a: GhLabel, b: GhLabel) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    const known = new Map((repo ?? []).map((l) => [l.name, l]));
    const mine = it.labels.map((l) => known.get(l.name) ?? l).sort(byName);
    const rest = (repo ?? []).filter((l) => !had.has(l.name)).sort(byName);
    list.replaceChildren(...[...mine, ...rest].map(row));
    if (error) list.append(h('li', {}, errorBox(error, load)));
    else if (!repo) list.append(h('li', {}, spinnerRow("Loading the repo's labels…")));
    void (applyFilter(), sync());
  };
  const load = () =>
    void ((error = ''),
    (repo = null),
    render(),
    getJson<GhLabel[]>('/api/gh/labels')
      .then((l) => (repo = l))
      .catch((err) => (error = (err as Error).message))
      .finally(render));
  const settle = () => void (labelWaiters.delete(key), clearTimeout(timer), (busy = false));
  const fail = (text: string) => void (setNote(result, 'bad', text), sync());
  const submit = () => {
    const { add, remove } = changes();
    if (busy || (!add.length && !remove.length)) return;
    void ((busy = true), setNote(result, 'info', h('span.spinner'), `Saving the labels on ${w.site}…`), sync());
    labelWaiters.set(key, (msg) => {
      settle();
      if (!msg.labels) return fail(msg.error ?? `${w.site} did not take the labels`);
      void (modal.close(), onSaved?.(msg.labels));
    });
    timer = window.setTimeout(() => void (settle(), fail('No answer from the office. Look at the board to see whether the labels changed before saving again.')), 45_000);
    net.send({ t: 'gh.labels', kind, number: it.number, add, remove });
  };
  filter.addEventListener('input', applyFilter);
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.metaKey || e.ctrlKey) submit();
    // Enter in the filter ticks (or unticks) the first label it shows.
    else if (e.target === filter)
      [...rows.keys()]
        .find((r) => !r.classList.contains('hidden'))
        ?.querySelector('input')
        ?.click();
    else return;
    e.preventDefault();
  });
  const modal = openModal(el, { onClose: settle });
  void (cancel.addEventListener('click', () => modal.close()), save.addEventListener('click', submit), load(), setTimeout(() => filter.focus(), 30));
}
export function labelButton(kind: 'issue' | 'pull', it: () => GhIssue | GhPull, net: Net, onSaved: (labels: GhLabel[]) => void) {
  const has = it().labels.length > 0;
  return h('button.btn.sm.gh-label-edit', { type: 'button', title: 'Change the labels', 'aria-label': 'Change the labels', onclick: () => openLabels(kind, it(), net, onSaved) }, has ? 'Edit' : 'Add labels');
}
export function renderPullAside(aside: HTMLElement, it: GhPull, detail: GhPullDetail | null, net: Net, onLabelsSaved: (labels: GhLabel[]) => void) {
  const desk = workerForPull(store.workers.values(), it);
  const failing = detail?.checks.filter((c) => c.state === 'fail').length ?? 0;
  const pendingChecks = detail?.checks.filter((c) => c.state === 'pending').length ?? 0;
  const passed = detail?.checks.filter((c) => c.state === 'pass').length ?? 0;
  aside.replaceChildren(
    ...nodes(
      sideSection(
        'Review',
        it.reviewDecision
          ? h('span.gh-badge', { class: REVIEW_BADGE[it.reviewDecision]?.[1] ?? '' }, it.reviewDecision === 'REVIEW_REQUIRED' ? 'review required' : (REVIEW_BADGE[it.reviewDecision]?.[0] ?? it.reviewDecision.toLowerCase()))
          : h('span.gh-side-none', {}, 'No review yet'),
      ),
      sideSection(
        'Checks',
        !detail
          ? h('span.gh-side-none', {}, 'Loading…')
          : !detail.checks.length
            ? h('span.gh-side-none', {}, 'None')
            : h(
                'div.gh-side-checks',
                {},
                failing ? h('span', { class: 'bad' }, `${failing} failing`) : null,
                pendingChecks ? h('span', { class: 'warn' }, `${pendingChecks} running`) : null,
                passed ? h('span', { class: 'ok' }, `${passed} passed`) : null,
              ),
      ),
      sideSection(
        'Labels',
        h(
          'div.chips',
          {},
          ...it.labels.map(labelChip),
          labelButton('pull', () => it, net, onLabelsSaved),
        ),
      ),
      desk ? sideSection('Desk', deskChip(desk)) : null,
      sideSection('Branch', h('div.gh-side-branch', {}, h('code', { title: it.headRefName }, it.headRefName), h('small', {}, `into ${it.baseRefName}`))),
    ),
  );
}
export type PullConvArgs = { thread: HTMLElement; it: GhPull; itemUrl: string; detail: GhPullDetail | null; detailError: string; net: Net; loadAll: () => void; handToWorker: () => void; showInDiff: (c: GhReviewComment) => void };
export function renderPullConversation({ thread, it, itemUrl, detail, detailError, net, loadAll, handToWorker, showInDiff }: PullConvArgs) {
  thread.replaceChildren(commentCard({ id: 'body', author: it.author, body: detail?.body ?? it.body, createdAt: it.createdAt, url: it.url }, itemUrl, 'opened this'));
  if (detailError) return thread.append(errorBox(detailError, loadAll));
  if (!detail) return thread.append(spinnerRow('Loading the conversation…'));
  const d = detail;
  const replies = repliesOf(d.reviewComments);
  const items: { at: string; node: HTMLElement }[] = [
    ...d.comments.map((c) => ({ at: c.createdAt, node: commentCard(c, itemUrl, 'commented') })),
    ...d.reviews.map((r) => ({ at: r.createdAt, node: commentCard(r, itemUrl, '', REVIEW_BADGE[r.state ?? ''] ?? [r.state?.toLowerCase() ?? 'reviewed', '']) })),
    ...d.reviewComments
      .filter((c) => !c.replyTo)
      .map((c) => ({
        at: c.createdAt,
        node: h(
          'article.gh-card.gh-thread',
          {},
          h(
            'header',
            {},
            h('code', { title: c.path }, `${c.path}${c.line ? `:${c.line}` : ''}`),
            c.line == null ? h('span.gh-badge.muted', {}, 'outdated') : null,
            h('span.grow'),
            c.line != null ? h('button.btn.sm', { type: 'button', onclick: () => showInDiff(c) }, 'Show in diff') : null,
          ),
          renderThread(c, replies, itemUrl),
        ),
      })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  thread.append(...items.map((x) => x.node));
  if (!items.length) thread.append(h('p.gh-quiet', {}, 'No comments or reviews yet.'));
  const st = mergeStatus(d);
  const box = h('section.gh-mergebox', { class: st.cls }, h('div.note', { class: NOTE_TONE[st.cls] }, st.text), d.checks.length ? checksList(d.checks) : null);
  if (it.state === 'OPEN' && st.can) box.append(h('div.gh-mergebox-go', {}, h('button.btn.primary', { type: 'button', onclick: () => openMerge(it, d, net, handToWorker, loadAll) }, 'Merge…')));
  if (conflicted(d)) box.append(h('div.gh-mergebox-go', {}, h('button.btn.primary', { type: 'button', onclick: handToWorker }, 'New worker: fix conflicts & merge')));
  else if (it.state === 'OPEN' && !st.can && !d.isDraft) box.append(h('div.gh-mergebox-go', {}, h('button.btn', { type: 'button', onclick: handToWorker }, 'Have a worker fix it & merge')));
  thread.append(box);
}
export type PullFilesPaneHost = { itemUrl: string; getFiles: () => DiffFile[] | null; getDetail: () => GhPullDetail | null; getDiffError: () => string; reload: () => void; onReviewedChange: () => void };
export type PullFilesPane = { el: HTMLElement; reviewedCount: () => number; setup: () => void; revealLine: (p: string, side: 'LEFT' | 'RIGHT', line: number | null) => void; focusMain: () => void; handleKeydown: (e: KeyboardEvent) => void };
export function createPullFilesPane(host: PullFilesPaneHost): PullFilesPane {
  const reviewed = new Reviewed(host.itemUrl);
  let mode: 'tree' | 'list' = pref<string>(FILES_KEY, '') === 'list' ? 'list' : 'tree';
  let filter = '';
  let current = '';
  const collapsedDirs = new Set<string>();
  const open = new Map<string, boolean>();
  const sections = new Map<string, { sec: HTMLElement; body: HTMLElement; box: HTMLInputElement; built: boolean; big: boolean }>();
  const filesPane = h('div.pd');
  let order: DiffFile[] = [];
  const shown = () => {
    const files = host.getFiles();
    if (!files) return [];
    const q = filter.trim().toLowerCase();
    const list = mode === 'tree' ? treeOrder(buildTree(files)) : files;
    return q ? list.filter((f) => f.path.toLowerCase().includes(q)) : list;
  };
  const isOpenFile = (f: DiffFile) => open.get(f.path) ?? reviewed.mark(f) !== 'reviewed';
  const buildBody = (f: DiffFile) => {
    const s = sections.get(f.path)!;
    void (s.body.replaceChildren(), (s.built = true), s.body.append(renderFileDiff(f, host.getDetail()?.reviewComments ?? [], host.itemUrl)));
  };
  let budget = 0;
  const syncSection = (f: DiffFile) => {
    const s = sections.get(f.path)!;
    const mark = reviewed.mark(f);
    const isOpen = isOpenFile(f);
    void (s.sec.classList.toggle('closed', !isOpen), s.sec.classList.toggle('reviewed', mark === 'reviewed'), (s.box.checked = mark === 'reviewed'));
    s.sec.querySelector('.pd-stale')?.classList.toggle('hidden', mark !== 'stale');
    if (!isOpen || s.built) return;
    if (s.big && !open.get(f.path)) {
      s.body.replaceChildren(
        h(
          'div.pd-big',
          {},
          looksGenerated(f.path) ? 'Generated or lock file — not shown by default.' : `Large diff (${f.lines.length} lines) — not shown by default.`,
          h('button.btn.sm', { type: 'button', onclick: () => (open.set(f.path, true), buildBody(f)) }, 'Show diff'),
        ),
      );
      return;
    }
    buildBody(f);
  };
  const setReviewed = (f: DiffFile, on: boolean, advance = false) => {
    void (reviewed.set(f, on), open.delete(f.path));
    const s = sections.get(f.path);
    const pane = filesPane.querySelector<HTMLElement>('.pd-main');
    syncSection(f);
    if (on && s && pane && s.sec.offsetTop < pane.scrollTop) pane.scrollTop = s.sec.offsetTop;
    if (on && advance) {
      const next = order.slice(order.indexOf(f) + 1).find((x) => reviewed.mark(x) !== 'reviewed');
      if (next) scrollToFile(next.path);
    }
    void (renderSide(), host.onReviewedChange());
  };
  const scrollToFile = (p: string, reveal = false) => {
    const s = sections.get(p);
    const pane = filesPane.querySelector<HTMLElement>('.pd-main');
    const f = host.getFiles()?.find((x) => x.path === p);
    if (!s || !pane || !f) return;
    if (reveal && !isOpenFile(f)) void (open.set(p, true), syncSection(f));
    void ((pane.scrollTop = s.sec.offsetTop), setCurrent(p));
  };
  const revealLine = (p: string, side: 'LEFT' | 'RIGHT', line: number | null) => {
    const f = host.getFiles()?.find((x) => x.path === p);
    const s = sections.get(p);
    if (!f || !s) return;
    void (open.set(p, true), syncSection(f));
    if (!s.built) buildBody(f);
    const row = s.body.querySelector<HTMLElement>(side === 'LEFT' ? `.pd-l[data-old="${line}"]:not(.add)` : `.pd-l[data-new="${line}"]`);
    const pane = filesPane.querySelector<HTMLElement>('.pd-main')!;
    if (!row) return scrollToFile(p);
    void ((pane.scrollTop = row.offsetTop - pane.clientHeight / 3), row.classList.add('flash'), setTimeout(() => row.classList.remove('flash'), 1600), setCurrent(p));
  };
  const side = h('aside.pd-side');
  const fileList = h('ul.pd-files', { role: 'tree' });
  const filterInput = h('input.input.sm', { type: 'text', placeholder: 'Filter files…', 'aria-label': 'Filter files' }) as HTMLInputElement;
  filterInput.addEventListener('input', () => void ((filter = filterInput.value), renderFiles()));
  const setCurrent = (p: string) => {
    if (current === p) return;
    current = p;
    for (const li of fileList.querySelectorAll<HTMLElement>('li[data-path]')) {
      const on = li.dataset.path === p;
      li.classList.toggle('on', on);
      if (on) li.scrollIntoView({ block: 'nearest' });
    }
  };
  const checkBtn = (f: DiffFile) => {
    const mark = reviewed.mark(f);
    return h(
      'button.pd-tick',
      {
        type: 'button',
        class: mark,
        title: mark === 'reviewed' ? 'Reviewed — click to unmark' : mark === 'stale' ? 'Changed since you reviewed it' : 'Mark as reviewed',
        'aria-pressed': String(mark === 'reviewed'),
        onclick: ((e: Event) => void (e.stopPropagation(), setReviewed(f, mark !== 'reviewed'))) as EventListener,
      },
      mark === 'reviewed' ? '✓' : mark === 'stale' ? '!' : '',
    );
  };
  const countComments = (p: string) => host.getDetail()?.reviewComments.filter((c) => c.path === p && !c.replyTo).length ?? 0;
  const fileRow = (f: DiffFile, depth: number) => {
    const slash = f.path.lastIndexOf('/');
    const n = countComments(f.path);
    return depthOf(
      depth,
      h(
        'li.pd-row',
        { 'data-path': f.path, class: `${current === f.path ? 'on' : ''} ${reviewed.mark(f)}`, role: 'treeitem', title: f.path, onclick: () => scrollToFile(f.path, true) },
        checkBtn(f),
        h('span.pd-st', { class: f.status, title: STATUS_WORD[f.status] }, f.status),
        h('span.pd-path', {}, f.path.slice(slash + 1), mode === 'list' && slash >= 0 ? h('span.dir', {}, ` ${f.path.slice(0, slash)}`) : null),
        n ? h('span.pd-c', { title: `${n} comment${n > 1 ? 's' : ''}` }, `💬${n}`) : null,
        h('span.gh-pm', {}, f.binary ? h('span.bin', {}, 'bin') : h('span', {}, h('span.add', {}, `+${f.additions}`), ' ', h('span.del', {}, `−${f.deletions}`))),
      ),
    );
  };
  const dirRows = (d: TreeDir, depth: number, visible: Set<DiffFile>, out: HTMLElement[]) => {
    for (const sub of d.dirs) {
      const inside = treeOrder(sub).filter((f) => visible.has(f));
      if (!inside.length) continue;
      const shut = collapsedDirs.has(sub.path) && !filter;
      const all = inside.every((f) => reviewed.mark(f) === 'reviewed');
      out.push(
        depthOf(
          depth,
          h(
            'li.pd-dir',
            {
              role: 'treeitem',
              'aria-expanded': String(!shut),
              title: sub.path,
              onclick: () => {
                if (collapsedDirs.has(sub.path)) collapsedDirs.delete(sub.path);
                else collapsedDirs.add(sub.path);
                renderSide();
              },
            },
            h('span.pd-caret', {}, shut ? '▸' : '▾'),
            h('span.pd-path', {}, sub.name),
            all ? h('span.pd-done', { title: 'Everything in here is reviewed' }, '✓') : null,
          ),
        ),
      );
      if (!shut) dirRows(sub, depth + 1, visible, out);
    }
    for (const f of d.files) if (visible.has(f)) out.push(fileRow(f, depth));
  };
  const renderSide = () => {
    const files = host.getFiles();
    if (!files) return;
    const rows: HTMLElement[] = [];
    if (mode === 'tree') dirRows(buildTree(files), 0, new Set(order), rows);
    else rows.push(...order.map((f) => fileRow(f, 0)));
    if (!rows.length) rows.push(h('li.pd-none', {}, filter ? 'No files match.' : 'No files changed.'));
    fileList.replaceChildren(...rows);
    const done = files.filter((f) => reviewed.mark(f) === 'reviewed').length;
    const bar = side.querySelector<HTMLElement>('.pd-bar i');
    if (bar) bar.style.width = `${files.length ? (100 * done) / files.length : 0}%`;
    const txt = side.querySelector<HTMLElement>('.pd-done-txt');
    if (txt) txt.textContent = `${done} of ${files.length} file${files.length === 1 ? '' : 's'} reviewed`;
  };
  const renderFiles = () => {
    const files = host.getFiles();
    void ((order = shown()), renderSide());
    const main = filesPane.querySelector<HTMLElement>('.pd-main');
    if (!main || !files) return;
    main.replaceChildren(...order.map((f) => sections.get(f.path)!.sec));
    if (!order.length) main.append(h('div.pd-note', {}, 'No files match the filter.'));
  };
  let spy = 0;
  const setup = () => {
    const files = host.getFiles();
    const diffError = host.getDiffError();
    const was = filesPane.querySelector<HTMLElement>('.pd-main')?.scrollTop ?? 0;
    void (filesPane.replaceChildren(), sections.clear());
    if (diffError) return filesPane.append(errorBox(diffError, host.reload));
    if (!files) return filesPane.append(spinnerRow('Loading the diff…'));
    const modeBtn = (m: 'tree' | 'list', label: string) =>
      h(
        'button.btn',
        {
          type: 'button',
          class: mode === m ? 'on' : '',
          onclick: () => {
            void ((mode = m), savePref(FILES_KEY, m));
            for (const b of side.querySelectorAll('.pd-mode .btn')) b.classList.toggle('on', b.textContent === label);
            renderFiles();
          },
        },
        label,
      );
    side.replaceChildren(
      h('div.pd-side-head', {}, h('div.seg.pd-mode', { role: 'radiogroup', 'aria-label': 'Show files as' }, modeBtn('tree', 'Tree'), modeBtn('list', 'List')), h('div.pd-bar', {}, h('i')), h('div.pd-done-txt')),
      filterInput,
      fileList,
      h('div.pd-keys', {}, h('span', {}, h('span.key', {}, 'J'), h('span.key', {}, 'K'), 'next / previous'), h('span', {}, h('span.key', {}, 'V'), 'reviewed')),
    );
    const main = h('div.pd-main', { tabindex: -1 });
    budget = 0;
    for (const f of files) {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
      box.addEventListener('change', () => setReviewed(f, box.checked));
      const body = h('div.pd-fbody');
      const n = countComments(f.path);
      const big = looksGenerated(f.path) || f.lines.length > 800 || budget > 6000;
      if (!big) budget += f.lines.length;
      const sec = h(
        'section.pd-file',
        { 'data-path': f.path },
        h(
          'header.pd-fh',
          {},
          h('button.pd-fold', { type: 'button', 'aria-label': 'Show or hide this file', onclick: () => (open.set(f.path, !isOpenFile(f)), syncSection(f)) }),
          h('span.pd-st', { class: f.status, title: STATUS_WORD[f.status] }, f.status),
          h('span.pd-fpath', { title: f.path }, f.status === 'R' && f.oldPath ? `${f.oldPath} → ${f.path}` : f.path),
          h('span.gh-pm', {}, f.binary ? h('span.bin', {}, 'binary') : h('span', {}, h('span.add', {}, `+${f.additions}`), ' ', h('span.del', {}, `−${f.deletions}`))),
          n ? h('span.pd-c', {}, `💬 ${n}`) : null,
          h('span.pd-stale.hidden', { title: 'The file changed after you marked it reviewed' }, 'changed since review'),
          h('label.pd-viewed', { title: 'Mark as reviewed (V)' }, box, 'Reviewed'),
        ),
        body,
      );
      void (sections.set(f.path, { sec, body, box, built: false, big }), syncSection(f));
    }
    main.addEventListener('scroll', () => {
      if (spy) return;
      spy = requestAnimationFrame(() => {
        spy = 0;
        const top = main.scrollTop + 12;
        let at = '';
        for (const f of order) {
          const s = sections.get(f.path)!;
          if (s.sec.offsetTop > top) break;
          at = f.path;
        }
        if (at) setCurrent(at);
      });
    });
    void (filesPane.append(side, main), renderFiles(), (main.scrollTop = was));
    if (!current && order[0]) setCurrent(order[0].path);
  };
  const step = (dir: 1 | -1) => {
    const i = order.findIndex((f) => f.path === current);
    const next = order[Math.max(0, Math.min(order.length - 1, i + dir))];
    if (next) scrollToFile(next.path, true);
  };
  const handleKeydown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t.closest('input[type=text], textarea')) return;
    if (e.key === 'j' || e.key === 'n') step(1);
    else if (e.key === 'k' || e.key === 'p') step(-1);
    else if (e.key === 'v') {
      const f = host.getFiles()?.find((x) => x.path === current);
      if (f) setReviewed(f, reviewed.mark(f) !== 'reviewed', true);
    } else return;
    e.preventDefault();
  };
  return {
    el: filesPane,
    reviewedCount: () => (host.getFiles() ?? []).filter((f) => reviewed.mark(f) === 'reviewed').length,
    setup,
    revealLine,
    focusMain: () => filesPane.querySelector<HTMLElement>('.pd-main')?.focus({ preventScroll: true }),
    handleKeydown,
  };
}
