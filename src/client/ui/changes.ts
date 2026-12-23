import { openTerminalRenderer } from './terminal-renderer';
import type { WTermAdapter } from '../term-engine/wterm';
import { TerminalMirror } from '../term-mirror';
import { createWebTerminal } from '../term-engine/web-terminal';
import { changedImageType, type ChangedFile, type ChangesState, type ServerMsg } from '../../shared/protocol';
import { loadFonts, TERM_FONT } from '../fonts';
import type { Net } from '../net';
import { store, words } from '../state';
import { withToken } from '../token';
import { onTermTheme, termTheme } from '../term-theme';
import { h, openModal, toast, type Modal } from './dom';
import { colorDot, emptyState } from './kit';
import { onTermFontSize, termFontSize } from './term-font';
import { followTerminalPrefs, terminalOptions } from './terminal-prefs';
let current: { workerId: string; repo(): string | undefined; show(repo?: string): void; modal: Modal } | null = null;
let diffSequence = 0;
const listeners = new Set<(msg: ServerMsg) => void>();
export const routeChangesMessage = (msg: ServerMsg) => void listeners.forEach((fn) => fn(msg));
export const openChangesFor = (): { workerId: string; repo?: string } | null => (current ? { workerId: current.workerId, repo: current.repo() } : null);
const STATUS_WORD: Record<ChangedFile['status'], string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', T: 'type changed', '?': 'new file' };
const plusMinus = (a: number, d: number, binary = false): HTMLElement => (binary ? h('span.pm', {}, h('span.bin', {}, 'binary')) : h('span.pm', {}, h('span.add', {}, `+${a}`), ' ', h('span.del', {}, `−${d}`)));
function statusLetter(f: ChangedFile, title?: string): HTMLElement {
  const letter = f.status === '?' ? 'A' : f.status;
  return h('span.st', { class: letter, title }, letter);
}
function pathLabel(p: string): HTMLElement {
  const i = p.lastIndexOf('/');
  return h('span.path.list-title', { title: p }, i >= 0 ? h('span.dir', {}, p.slice(0, i + 1)) : null, h('span.name', {}, p.slice(i + 1)));
}
function renderDiff(text: string, truncated: boolean): HTMLElement {
  const out = h('div.diff-lines');
  let oldN = 0;
  let newN = 0;
  let inHunk = false;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const raw of lines) {
    let cls = 'ctx';
    let o = '';
    let n = '';
    let code = raw;
    if (raw.startsWith('@@')) {
      void ((inHunk = true), (cls = 'hunk'));
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) void ((oldN = Number(m[1])), (newN = Number(m[2])));
    } else if (!inHunk || raw.startsWith('diff --git')) {
      inHunk = false;
      if (/^(diff --git|index |--- |\+\+\+ |similarity index)/.test(raw)) continue;
      cls = 'meta';
    } else if (raw.startsWith('+')) void ((cls = 'add'), (n = String(newN++)), (code = raw.slice(1)));
    else if (raw.startsWith('-')) void ((cls = 'del'), (o = String(oldN++)), (code = raw.slice(1)));
    else if (raw.startsWith('\\')) cls = 'meta';
    else void ((o = String(oldN++)), (n = String(newN++)), (code = raw.slice(1)));
    out.append(h('div.dl', { class: cls }, h('span.ln', {}, o), h('span.ln', {}, n), h('span.code', {}, code)));
  }
  if (truncated) out.append(h('div.dl.meta', {}, h('span.ln'), h('span.ln'), h('span.code', {}, '… the rest of this diff is too long to show here')));
  return out;
}
function imageUrl(workerId: string, repo: string | undefined, f: ChangedFile, side: 'old' | 'new'): string {
  const q = new URLSearchParams({ floor: store.floor ?? '', worker: workerId, path: f.path, side, v: f.sig, ...(repo ? { repo } : {}) });
  return withToken(`/api/changes/file?${q}`);
}
function renderPreview(workerId: string, repo: string | undefined, f: ChangedFile): HTMLElement {
  const sides: ('old' | 'new')[] = f.status === '?' || f.status === 'A' ? ['new'] : f.status === 'D' ? ['old'] : ['old', 'new'];
  return h(
    'div.img-preview',
    {},
    ...sides.map((side) => {
      const label = side === 'old' ? 'Before' : 'After';
      const size = h('span.size');
      const frame = h('div.img-frame');
      const img = h('img', { src: imageUrl(workerId, repo, f, side), alt: `${side === 'old' ? (f.from ?? f.path) : f.path} (${label.toLowerCase()})` });
      img.addEventListener('load', () => (size.textContent = `${img.naturalWidth} × ${img.naturalHeight}`));
      void (img.addEventListener('error', () => frame.replaceChildren(h('p', {}, `Couldn't load the picture ${side === 'old' ? 'from before' : 'as it is now'}.`))), frame.append(img));
      return h('figure', {}, h('figcaption', {}, h('b', {}, label), size), frame);
    }),
  );
}
export function openChanges(net: Net, workerId: string, onTerminal?: () => void, repo?: string, opts: { log?: boolean } = {}) {
  const withLog = opts.log !== false;
  if (current?.workerId === workerId) return current.show(repo);
  const info = store.workers.get(workerId);
  if (!info) return;
  const previous = current;
  let state: ChangesState | null = null;
  let displayed: ChangesState | null = null;
  let selected: string | null = null;
  let shownSig: string | null = null;
  let pending: { request: string; sig: string | null; reply?: Extract<ServerMsg, { t: 'changes.diff' }> } | undefined;
  const title = h('h2', {}, `${info.name} · changes`);
  const branch = h('p.sub.reserved-subtitle');
  const diffViewBtn = h('button.btn.on', { type: 'button', 'aria-pressed': 'true', title: 'The changed files and their diff (T)' }, 'Diff');
  const logViewBtn = h('button.btn', { type: 'button', 'aria-pressed': 'false', title: "The worker's terminal, to watch it (T)" }, 'Log', h('span.key', {}, 'T'));
  const viewSeg = h('span.seg', { role: 'group', 'aria-label': 'Show' }, diffViewBtn, logViewBtn);
  const terminalBtn = h('button.btn', { type: 'button', title: 'Leave Changes for the terminal, to type to the worker' }, 'Terminal');
  const closeBtn = h('button.btn.icon.close', { 'aria-label': 'Close' }, '✕');
  const filesHead = h('div.eyebrow.changes-files-head', {}, 'Changed files');
  const list = h('ul.list', { role: 'listbox', 'aria-label': 'Changed files' });
  const files = h('aside.changes-files', {}, filesHead, list);
  const diffHead = h('div.dh');
  const diffBody = h('div.diff-scroll');
  const diff = h('section.changes-diff', {}, diffHead, diffBody);
  const changesBody = h('div.changes-body', {}, files, diff);
  const logHost = h('div.changes-log.hidden', { tabindex: '0', 'aria-label': `${info.name}'s terminal` });
  const summary = h('span.grow');
  const prSlot = h('span.pr-slot');
  const tabs = h('nav.tabs.changes-tabs', { role: 'tablist', 'aria-label': 'Repositories' });
  const el = h(
    'div.modal.full.desk-changes',
    { role: 'dialog', 'aria-label': `${info.name}'s changes`, tabindex: -1 },
    h('header', {}, colorDot(info.color), h('div.titles', {}, title, branch), h('div.actions', {}, withLog ? viewSeg : null, onTerminal ? terminalBtn : null), closeBtn),
    tabs,
    changesBody,
    logHost,
    h('footer', {}, summary, prSlot),
  );
  let term: WTermAdapter | null = null;
  let logMirror: TerminalMirror | undefined;
  let restoreLog: ReturnType<WTermAdapter['saveReader']>;
  let unfollow = () => {};
  let view: 'diff' | 'log' = 'diff';
  const openLog = () => {
    if (term) return void logMirror?.setVisible(true);
    const fixed = { cursorBlink: false };
    const { term: t } = createWebTerminal({ ...terminalOptions(), ...fixed, fontFamily: TERM_FONT, fontSize: termFontSize(), theme: termTheme(), disableStdin: true, scrollback: 5000 });
    const offPrefs = followTerminalPrefs(t, { fixed });
    const offFont = onTermFontSize((px) => (t.options.fontSize = px));
    const offTheme = onTermTheme(() => (t.options.theme = termTheme()));
    void ((unfollow = () => void (offPrefs(), offFont(), offTheme())), t.beginSnapshot(), t.useWindowKeyboard(), (term = t));
    void loadFonts()
      .then(async () => {
        if (current?.modal !== modal || term !== t) return;
        await openTerminalRenderer(t, logHost, () => current?.modal === modal && term === t);
        if (current?.modal !== modal || term !== t) return;
        const w = store.workers.get(workerId);
        if (w) t.resize(w.cols, w.rows);
        const attach = () => net.workerView(workerId, t, true);
        logMirror = new TerminalMirror(
          t,
          () => {
            const restore = restoreLog;
            if (!restore) t.scrollToBottom();
            t.endSnapshot(
              restore &&
                (() => {
                  if (restore === restoreLog) void ((restoreLog = undefined), restore());
                }),
            );
          },
          attach,
          undefined,
          () => toast('Could not restore the terminal log. Reopen it to try again.', 'error'),
        );
        if (view === 'log') attach();
        else logMirror.setVisible(false);
      })
      .catch((error: unknown) => {
        if (term === t) void (toast(`Could not open terminal log: ${error}`, 'error'), modal.close());
      });
  };
  const setView = (next: 'diff' | 'log') => {
    if (next === view || (next === 'log' && !withLog)) return;
    if (next === 'diff' && term && logMirror) {
      if (logMirror.ready) restoreLog = term.saveReader({ pending: restoreLog });
      void (logMirror.setVisible(false), net.workerView(workerId, term, null));
    }
    view = next;
    for (const [btn, on] of [
      [diffViewBtn, next === 'diff'],
      [logViewBtn, next === 'log'],
    ] as const)
      void (btn.classList.toggle('on', on), btn.setAttribute('aria-pressed', String(on)));
    void (changesBody.classList.toggle('hidden', next === 'log'), logHost.classList.toggle('hidden', next !== 'log'), term?.setRenderingPaused(next !== 'log'));
    if (next === 'log') openLog();
    else {
      if (state && displayed !== state) renderFiles(state);
      if (pending?.reply) onMsg(pending.reply);
    }
    el.focus();
  };
  void (diffViewBtn.addEventListener('click', () => setView('diff')), logViewBtn.addEventListener('click', () => setView('log')));
  const where = () => (state?.dir ? state.dir : 'the project folder');
  const requestDiff = () => {
    const f = state?.files.find((x) => x.path === selected);
    if (!selected || !f || shownSig === f.sig) return;
    const type = changedImageType(f.path);
    if (type && type !== 'image/svg+xml') {
      void ((shownSig = f.sig), diffBody.replaceChildren(renderPreview(workerId, repo, f)));
      return;
    }
    // Only one Git scan at a time. Its reply starts the latest selection, skipping intermediate rows.
    if (pending) return;
    const request = String(++diffSequence);
    if (net.send({ t: 'changes.diff', workerId, path: selected, repo, request })) pending = { request, sig: f.sig };
  };
  const select = (index: number) => {
    const file = state?.files[index];
    if (!file || file.path === selected) return;
    if (pending) pending.sig = null;
    const previous = list.querySelector('li.on');
    const row = list.children[index];
    void (previous?.classList.remove('on'), previous?.setAttribute('aria-selected', 'false'));
    void (row.classList.add('on'), row.setAttribute('aria-selected', 'true'), row.scrollIntoView({ block: 'nearest' }));
    void ((selected = file.path), (shownSig = null), renderDiffHead(), diffBody.replaceChildren(), requestDiff());
  };
  const renderEmpty = () => {
    diffHead.replaceChildren();
    if (!state) return diffBody.replaceChildren(h('div.empty-state', {}, h('span.spinner')));
    if (state.error) return diffBody.replaceChildren(emptyState('🚧', `Couldn't read ${where()}`, state.error));
    diffBody.replaceChildren(
      emptyState(
        '🌱',
        state.base === 'HEAD' ? `Nothing uncommitted in ${where()}` : `${info.name} hasn't changed anything since ${state.base} yet`,
        'This window follows the checkout as the worker works, so changes show up here as they are made.',
      ),
    );
  };
  const renderList = () => {
    const s = state;
    list.replaceChildren();
    if (!s) return;
    const n = s.files.length;
    filesHead.textContent = n ? `${n}${s.more ? '+' : ''} changed file${n > 1 || s.more ? 's' : ''}` : 'Changed files';
    for (const [index, f] of s.files.entries()) {
      const li = h(
        'li.list-row',
        { class: f.path === selected ? 'on' : '', role: 'option', 'aria-selected': f.path === selected ? 'true' : 'false', tabindex: -1, onclick: () => select(index) },
        h('span.list-icon', {}, statusLetter(f, STATUS_WORD[f.status])),
        h('span.list-main', {}, pathLabel(f.path)),
        h('span.list-end', {}, h('span.dirty', f.uncommitted ? { class: 'on', title: 'Not committed yet' } : {}), plusMinus(f.additions, f.deletions, f.binary)),
      );
      list.append(li);
    }
    if (s.more) list.append(h('li.list-row.more', {}, `…and ${s.more} more`));
    list.querySelector('li.on')?.scrollIntoView({ block: 'nearest' });
  };
  const renderDiffHead = () => {
    const f = state?.files.find((x) => x.path === selected);
    if (!f) return diffHead.replaceChildren();
    diffHead.replaceChildren(
      statusLetter(f),
      f.from ? h('span.path', { title: `${f.from} → ${f.path}` }, `${f.from} → ${f.path}`) : pathLabel(f.path),
      h('span.word', {}, f.uncommitted ? `${STATUS_WORD[f.status]} · not committed` : STATUS_WORD[f.status]),
      plusMinus(f.additions, f.deletions, f.binary),
    );
  };
  const renderFooter = () => {
    const s = state;
    const busy = !!s?.busy;
    const uncommitted = s?.files.filter((f) => f.uncommitted).length ?? 0;
    const adds = s?.files.reduce((n, f) => n + f.additions, 0) ?? 0;
    const dels = s?.files.reduce((n, f) => n + f.deletions, 0) ?? 0;
    summary.replaceChildren();
    if (busy) summary.append(h('span.spinner'), h('span', {}, s!.busy!));
    else if (s && !s.error) {
      const bits: (string | HTMLElement)[] = [];
      if (s.files.length) bits.push(plusMinus(adds, dels));
      bits.push(uncommitted ? `${uncommitted} uncommitted` : s.files.length ? 'all committed' : '');
      if (s.ahead) bits.push(`${s.ahead} commit${s.ahead > 1 ? 's' : ''} ahead of ${s.base}`);
      if (!s.dir) bits.push(h('span', { title: "This worker works in the project folder itself, so this is everything uncommitted there — everyone's edits, not just its own." }, 'shared project folder'));
      else bits.push(h('span.where', { title: `Its own worktree at ${s.dir}` }, s.dir));
      summary.append(...bits.filter(Boolean).map((b) => (typeof b === 'string' ? h('span', {}, b) : b)));
    }
    prSlot.replaceChildren();
    if (s?.pr) prSlot.append(h('a.btn.primary', { href: s.pr.url, target: '_blank', rel: 'noopener', title: `Open on ${words().site}` }, `${words().pr} ${words().ref(s.pr.number)} ↗`));
  };
  const renderHeader = () => {
    const w = store.workers.get(workerId);
    if (w) title.textContent = `${w.name} · changes`;
    const s = state;
    if (!s || s.error) branch.textContent = '';
    else branch.textContent = s.base === 'HEAD' ? `🌿 ${s.branch} · uncommitted changes` : `🌿 ${s.branch} · vs ${s.base}`;
    branch.title = branch.textContent;
  };
  const renderFiles = (s: ChangesState) => {
    const old = displayed;
    displayed = s;
    const unchanged =
      old &&
      old.more === s.more &&
      old.files.length === s.files.length &&
      s.files.every((f, i) => {
        const last = old.files[i];
        return last.path === f.path && last.status === f.status && last.binary === f.binary && last.uncommitted === f.uncommitted && last.additions === f.additions && last.deletions === f.deletions;
      });
    if (!unchanged) renderList();
    const f = selected ? s.files.find((x) => x.path === selected) : undefined;
    if (!f) {
      void ((selected = null), (shownSig = null));
      if (s.files.length) select(0);
      else renderEmpty();
      return;
    }
    renderDiffHead();
    if (shownSig !== f.sig) requestDiff();
  };
  const onMsg = (msg: ServerMsg) => {
    if (msg.t === 'term.data' && msg.workerId === workerId) logMirror?.data(msg.data);
    else if (msg.t === 'term.snapshot' && msg.workerId === workerId && logMirror) {
      if (msg.additional && logMirror.ready) return;
      if (logMirror.ready) restoreLog = term?.saveReader({ pending: restoreLog });
      logMirror.snapshot(msg);
    } else if (msg.t === 'term.geometry' && msg.workerId === workerId) logMirror?.geometry(msg.cols, msg.rows);
    else if (msg.t === 'changes' && msg.state.workerId === workerId && msg.state.repo === repo) {
      void ((state = msg.state), renderHeader(), renderFooter());
      if (view === 'diff') renderFiles(state);
    } else if (msg.t === 'changes.diff' && msg.workerId === workerId && msg.repo === repo && pending && msg.request === pending.request) {
      if (view === 'log') return void (pending.reply = msg);
      const { sig } = pending;
      pending = undefined;
      const f = state?.files.find((x) => x.path === selected);
      if (!f) return;
      if (sig !== f.sig) return requestDiff();
      shownSig = sig;
      if (msg.path !== selected) return diffBody.replaceChildren(h('div.empty-state', {}, 'Could not load the diff for this path.'));
      const text = msg.error ? h('div.empty-state', {}, h('p', {}, msg.error)) : renderDiff(msg.diff, msg.truncated);
      if (changedImageType(f.path) === 'image/svg+xml') diffBody.replaceChildren(renderPreview(workerId, repo, f), text);
      else diffBody.replaceChildren(text);
    }
  };
  const move = (delta: number) => {
    if (!state?.files.length) return;
    const i = state.files.findIndex((f) => f.path === selected);
    select(Math.max(0, Math.min(state.files.length - 1, i + delta)));
  };
  el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 't' || e.key === 'T') setView(view === 'diff' ? 'log' : 'diff');
    else if (view === 'log') return;
    else if (e.key === 'ArrowDown' || e.key === 'j') move(1);
    else if (e.key === 'ArrowUp' || e.key === 'k') move(-1);
    else return;
    e.preventDefault();
  });
  terminalBtn.addEventListener('click', () => void (onTerminal?.(), modal.close()));
  const renderTabs = () => {
    const w = store.workers.get(workerId) ?? info;
    const repos = w.repos ?? [];
    tabs.classList.toggle('hidden', !repos.length);
    if (!repos.length) return tabs.replaceChildren();
    const own = w.worktree?.path.split(/[\\/]/).pop() ?? 'this project';
    tabs.replaceChildren(
      ...[{ id: undefined as string | undefined, name: own, pr: w.pr }, ...repos.map((r) => ({ id: r.floor as string | undefined, name: r.name, pr: r.pr }))].map((t) =>
        h(
          'button.tab',
          {
            type: 'button',
            role: 'tab',
            class: t.id === repo ? 'on' : '',
            'aria-selected': t.id === repo ? 'true' : 'false',
            title: t.id ? `Its worktree of ${t.name}` : `Its worktree of this floor's project, ${t.name}`,
            onclick: () => show(t.id),
          },
          t.name,
          t.pr ? h('small', {}, `#${t.pr.number}`) : null,
        ),
      ),
    );
  };
  const show = (next?: string) => {
    if (next === repo || (next && !store.workers.get(workerId)?.repos?.some((r) => r.floor === next))) return;
    net.send({ t: 'changes.unwatch', workerId, repo });
    repo = next;
    state = displayed = null;
    selected = shownSig = null;
    pending = undefined;
    void (renderTabs(), renderHeader(), renderList(), renderFooter(), renderEmpty());
    net.send({ t: 'changes.watch', workerId, repo });
  };
  listeners.add(onMsg);
  const offStatus = net.onStatus((up) => {
    if (!up) pending = undefined;
  });
  const unsub = store.on('workers', () => {
    const w = store.workers.get(workerId);
    if (!w) return modal.close();
    void (renderHeader(), renderTabs(), renderFooter());
    if (term && logMirror?.ready && (w.cols !== term.cols || w.rows !== term.rows)) term.resize(w.cols, w.rows);
  });
  const modal = openModal(el, {
    doing: `🌿 looking over ${info.name}'s changes`,
    onClose: () => {
      void (listeners.delete(onMsg), offStatus(), unsub(), net.send({ t: 'changes.unwatch', workerId, repo }));
      if (term) net.workerView(workerId, term, null);
      void (logMirror?.disconnect(), unfollow(), term?.dispose(), (term = null));
      if (current?.modal === modal) current = null;
    },
  });
  void ((current = { workerId, repo: () => repo, show, modal }), previous?.modal.close(), closeBtn.addEventListener('click', () => modal.close()));
  if (repo && !info.repos?.some((r) => r.floor === repo)) repo = undefined;
  void (renderTabs(), renderHeader(), renderFooter(), renderEmpty(), net.send({ t: 'changes.watch', workerId, repo }), setTimeout(() => el.focus(), 30));
}
