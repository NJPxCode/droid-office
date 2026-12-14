import { isDocPath, isEditablePath, resolveDocLink, type DocFile, type DocText } from '../../../shared/docs';
import { withToken } from '../../token';
import { h, openModal, timeAgo, toast } from '../dom';
import type { CodeEditor, CodeEditorCursor } from '../editor';
import { fileIcon, iconSvg } from '../file-icons';
import { GIT_LABEL } from '../file-tree';
import { emptyState, windowHeader } from '../kit';
import { markdownFile } from '../markdown';
import { SaveConflictError, anchorHeadings, getJson, jumpTo, nameOf, parseLineHash, putFileJson, rememberRead, size, type DocViewMode } from './helpers';
export type FileEditorHost = {
  floor: string;
  blob?: { url: string; site: string };
  blobUrl: (path: string, hash?: string) => string;
  q: (params: Record<string, string>) => string;
  modKey: string;
  onTurn: () => void;
  getAllFiles: () => DocFile[];
  isConnected: () => boolean;
  onRevealInSidebar: (path: string) => void;
  onScopeToAll: () => void;
  onTreeCurrent: (path: string | null, dirty: boolean) => void;
  onDoingChange: (doing: string) => void;
  onReloadFiles: () => void;
  onRenderSidebar: () => void;
};
export type FileEditor = {
  el: HTMLElement;
  page: HTMLElement;
  getCurrent: () => string | null;
  isDirty: () => boolean;
  getViewMode: () => DocViewMode;
  confirmUnsaved: (actionLabel: string, onProceed: () => void) => void;
  openDoc: (path: string, hash?: string) => Promise<void>;
  requestOpenDoc: (path: string, hash?: string) => void;
  setViewMode: (mode: DocViewMode, focusEditor?: boolean) => Promise<void>;
  saveCurrentFile: (forceOverwrite: boolean) => Promise<boolean>;
  updateCrumbs: () => void;
  showEmpty: (icon: string, title: string, detail: string) => void;
  closeSearch: () => boolean;
  dispose: () => void;
};
export function createFileEditor(host: FileEditorHost): FileEditor {
  const { floor, blob, blobUrl, q, modKey } = host;
  const editorModulePromise = import('../editor');
  const crumbs = h('div.bs-crumbs');
  const modePreviewBtn = h('button.btn.sm.on', { type: 'button', role: 'radio', 'aria-checked': 'true', 'data-mode': 'preview', title: 'Rendered Markdown preview' }, 'Preview') as HTMLButtonElement;
  const modeEditBtn = h('button.btn.sm', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-mode': 'edit', title: `Edit file (${modKey}E)` }, 'Edit') as HTMLButtonElement;
  const modeSplitBtn = h('button.btn.sm', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-mode': 'split', title: 'Side-by-side editor and live preview' }, 'Split') as HTMLButtonElement;
  const modeGroup = h('div.seg.bs-mode', { role: 'radiogroup', 'aria-label': 'View mode', hidden: true }, modePreviewBtn, modeEditBtn, modeSplitBtn);
  const findBtn = h('button.btn.sm.ghost.bs-find-btn', { type: 'button', title: `Find & replace in file (${modKey}F)`, hidden: true }, 'Find') as HTMLButtonElement;
  const discardBtn = h('button.btn.sm.ghost.bs-discard-btn', { type: 'button', title: 'Revert unsaved changes', hidden: true }, 'Discard') as HTMLButtonElement;
  const saveBtn = h('button.btn.sm.accent.bs-save-btn', { type: 'button', title: `Save to disk (${modKey}S)`, disabled: true, hidden: true }, 'Save ', h('span.key', {}, `${modKey}S`)) as HTMLButtonElement;
  const meta = h('div.bs-meta');
  const toc = h('select.select.sm.bs-toc', { 'aria-label': 'Jump to a heading', title: 'Jump to a heading', hidden: true }) as HTMLSelectElement;
  const conflictReloadBtn = h('button.btn.sm', { type: 'button' }, 'Reload from disk') as HTMLButtonElement;
  const conflictForceBtn = h('button.btn.sm.accent', { type: 'button' }, 'Overwrite disk') as HTMLButtonElement;
  const conflictMsg = h('span.bs-conflict-text', {}, 'This file changed on disk since you opened it.');
  const conflictBar = h('div.note.warn.bs-conflict', { hidden: true }, conflictMsg, h('div.bs-conflict-actions', {}, conflictReloadBtn, conflictForceBtn));
  const editorPane = h('div.bs-editor-pane', { hidden: true });
  const page = h('div.bs-page', { tabindex: -1 });
  const work = h('div.bs-work', {}, editorPane, page);
  const statusLang = h('span.pill.bs-lang', {}, 'Markdown');
  const statusInfo = h('span.bs-status-info');
  const statusForge = h('span.bs-status-forge');
  const statusCursor = h('span.bs-status-cursor', {}, 'Ln 1, Col 1');
  const statusBar = h('div.bs-status', { hidden: true }, h('div.bs-status-left', {}, statusLang, statusInfo, statusForge), h('div.bs-status-right', {}, statusCursor));
  const el = h('article.bs-reader.flush', {}, h('div.bs-bar', {}, crumbs, modeGroup, findBtn, discardBtn, saveBtn, meta, toc), conflictBar, work, statusBar);
  page.append(h('div.bs-loading', {}, h('span.spinner')));
  let current: string | null = null;
  let currentMtime: number | undefined;
  let loadedText = '';
  let dirty = false;
  let saving = false;
  let viewMode: DocViewMode = 'preview';
  let preferredMdMode: DocViewMode = 'preview';
  let editor: CodeEditor | null = null;
  let splitPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  let opening = 0;
  let turnedAt = 0;
  const confirmUnsaved = (actionLabel: string, onProceed: () => void) => {
    if (!dirty || !current) return onProceed();
    const fileLabel = nameOf(current);
    const keepBtn = h('button.btn.ghost', { type: 'button' }, 'Keep editing');
    const dropBtn = h('button.btn.danger', { type: 'button' }, 'Discard changes');
    const saveAndGoBtn = h('button.btn.accent', { type: 'button' }, `Save & ${actionLabel}`);
    const dialogEl = h(
      'div.modal.sm',
      { role: 'alertdialog', 'aria-label': `Unsaved changes in ${fileLabel}` },
      windowHeader('Unsaved changes', current),
      h('div.body.stack', {}, h('p', {}, `You have unsaved edits in ${fileLabel}. Save them to disk before leaving?`)),
      h('footer', {}, dropBtn, h('span.grow'), keepBtn, saveAndGoBtn),
    );
    const subModal = openModal(dialogEl);
    void (keepBtn.addEventListener('click', () => void (subModal.close(), editor?.focus())), dropBtn.addEventListener('click', () => void (subModal.close(), editor?.discard(), setDirtyState(false), onProceed())));
    void (saveAndGoBtn.addEventListener(
      'click',
      () =>
        void ((saveAndGoBtn.disabled = true),
        void saveCurrentFile(false).then((ok) => {
          subModal.close();
          if (ok) onProceed();
        })),
    ),
    setTimeout(() => saveAndGoBtn.focus(), 20));
  };
  const updateDoing = () => {
    if (!current) {
      host.onDoingChange('📚 at the bookshelf');
      return;
    }
    const info = host.getAllFiles().find((f) => f.path === current);
    const label = info?.title ?? nameOf(current);
    host.onDoingChange(viewMode === 'preview' ? `📚 reading ${label}` : `✏️ editing ${nameOf(current)}`);
  };
  const updateCrumbs = () => {
    if (!current) {
      void (crumbs.replaceChildren(), (crumbs.title = ''));
      return;
    }
    const segs = current.split('/');
    const name = segs.pop()!;
    const parts: (string | Node)[] = [];
    segs.forEach((seg, i) => {
      const dirPath = segs.slice(0, i + 1).join('/');
      const b = h('button.bs-crumb', { type: 'button', title: `Show ${dirPath}/ in the tree` }, seg);
      void (b.addEventListener('click', () => host.onRevealInSidebar(dirPath)), parts.push(b, h('span.bs-crumb-sep', { 'aria-hidden': 'true' }, '›')));
    });
    const git = host.getAllFiles().find((f) => f.path === current)?.git;
    crumbs.replaceChildren(
      ...parts,
      iconSvg(fileIcon(current)),
      h('span.bs-crumb-name', { class: git ? `git-${git}` : '' }, name),
      git ? h('span.bs-git-pill', { class: `git-${git}`, title: `${GIT_LABEL[git]} in git` }, GIT_LABEL[git]) : '',
      dirty ? h('span.bs-dirty-pill', { title: 'Unsaved changes in editor' }, '● Modified') : '',
    );
    crumbs.title = current;
  };
  const updateStatusAndMeta = () => {
    if (!current) return;
    const info = host.getAllFiles().find((f) => f.path === current);
    const activeText = editor ? editor.getText() : loadedText;
    const byteLen = new TextEncoder().encode(activeText).length;
    const words = activeText.split(/\s+/).filter(Boolean).length;
    meta.replaceChildren(
      [isDocPath(current) ? `${Math.max(1, Math.round(words / 220))} min read` : '', size(info && !dirty ? info.size : byteLen), info ? `updated ${timeAgo(info.mtime)}` : ''].filter(Boolean).join(' · '),
      blob ? h('a', { href: blobUrl(current), target: '_blank', rel: 'noopener noreferrer', title: `Open it on ${blob.site}` }, `${blob.site} ↗`) : '',
    );
    if (editor) statusLang.textContent = editor.languageName();
    void ((statusInfo.textContent = [size(byteLen), saving ? 'Saving…' : dirty ? '● Unsaved changes' : info ? `Saved · updated ${timeAgo(info.mtime)}` : 'Saved'].join(' · ')), statusInfo.classList.toggle('dirty', dirty));
    statusForge.replaceChildren(blob ? h('a', { href: blobUrl(current), target: '_blank', rel: 'noopener noreferrer', title: `Open it on ${blob.site}` }, `${blob.site} ↗`) : '');
  };
  const updateToolbar = () => {
    const hasFile = Boolean(current);
    const isMd = Boolean(current && isDocPath(current));
    void ((modeGroup.hidden = !hasFile), (modePreviewBtn.hidden = !isMd), (modeSplitBtn.hidden = !isMd));
    for (const [m, btn] of [
      ['preview', modePreviewBtn],
      ['edit', modeEditBtn],
      ['split', modeSplitBtn],
    ] as const) {
      const on = viewMode === m;
      void (btn.classList.toggle('on', on), btn.setAttribute('aria-checked', String(on)));
    }
    const inEditor = hasFile && (viewMode === 'edit' || viewMode === 'split');
    void ((findBtn.hidden = !inEditor), (discardBtn.hidden = !dirty), (saveBtn.hidden = !inEditor && !dirty), (saveBtn.disabled = !dirty || saving));
    void (saveBtn.replaceChildren(saving ? 'Saving…' : 'Save ', saving ? '' : h('span.key', {}, `${modKey}S`)), (meta.hidden = inEditor), (statusBar.hidden = !inEditor));
    if (!isMd || viewMode === 'edit') toc.hidden = true;
    void (updateCrumbs(), updateStatusAndMeta(), updateDoing());
  };
  const setDirtyState = (nextDirty: boolean) => {
    const changed = dirty !== nextDirty;
    void ((dirty = nextDirty), updateToolbar());
    if (changed) host.onTreeCurrent(current, dirty);
  };
  function wire(body: HTMLElement, path: string) {
    anchorHeadings(body, toc);
    for (const a of body.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const to = resolveDocLink(path, a.getAttribute('href') ?? '');
      if (!to) continue;
      if (to.path === path || isDocPath(to.path) || isEditablePath(to.path)) void (a.removeAttribute('target'), (a.dataset.doc = to.path), (a.dataset.hash = to.hash));
      else if (blob) a.href = blobUrl(to.path, to.hash);
      else void (a.removeAttribute('href'), (a.title = to.path));
    }
    for (const img of body.querySelectorAll<HTMLImageElement>('img[src]')) {
      const to = resolveDocLink(path, img.getAttribute('src') ?? '');
      if (to) img.src = withToken(`/api/docs/picture?${q({ path: to.path })}`);
    }
  }
  const renderMarkdownIntoPage = (text: string, path: string, preserveScroll = false) => {
    const prevTop = page.scrollTop;
    const body = text.trim() ? markdownFile(text) : h('div.md', {}, h('p.none', {}, 'This file is empty.'));
    wire(body, path);
    if (viewMode === 'edit' || !isDocPath(path)) toc.hidden = true;
    page.replaceChildren(body);
    if (preserveScroll) page.scrollTop = prevTop;
  };
  const ensureEditor = async (path: string, text: string): Promise<CodeEditor> => {
    if (editor) return editor;
    const mod = await editorModulePromise;
    if (editor) return editor;
    editor = mod.createCodeEditor({
      parent: editorPane,
      path,
      text,
      onChange: (newText, isNowDirty) => {
        setDirtyState(isNowDirty);
        if (viewMode === 'split' && current && isDocPath(current)) {
          if (splitPreviewTimer) clearTimeout(splitPreviewTimer);
          splitPreviewTimer = setTimeout(() => {
            if (current && isDocPath(current)) renderMarkdownIntoPage(newText, current, true);
          }, 90);
        }
      },
      onSave: () => void void saveCurrentFile(false),
      onCursor: (c: CodeEditorCursor) => {
        const selPart = c.selected > 0 ? ` (${c.selected} selected)` : '';
        statusCursor.textContent = `Ln ${c.line}, Col ${c.col}${selPart} · ${c.lines} line${c.lines === 1 ? '' : 's'}`;
      },
      onScroll: () => {
        const scroller = editor?.view.scrollDOM;
        if (!scroller) return;
        if (Math.abs(scroller.scrollTop - turnedAt) < scroller.clientHeight * 0.8) return;
        void ((turnedAt = scroller.scrollTop), host.onTurn());
      },
    });
    return editor;
  };
  const setViewMode = async (mode: DocViewMode, focusEditor = true) => {
    if (!current) return;
    const isMd = isDocPath(current);
    const targetMode: DocViewMode = isMd ? mode : 'edit';
    if (isMd) preferredMdMode = targetMode;
    void ((viewMode = targetMode), (editorPane.hidden = targetMode === 'preview'), (page.hidden = targetMode === 'edit'), work.classList.toggle('is-split', targetMode === 'split'));
    if (targetMode === 'preview') {
      const textToRender = editor ? editor.getText() : loadedText;
      void (renderMarkdownIntoPage(textToRender, current, true), updateToolbar());
      return;
    }
    const ed = await ensureEditor(current, loadedText);
    if (!host.isConnected() || !current) return;
    if (targetMode === 'split' && isMd) renderMarkdownIntoPage(ed.getText(), current, true);
    updateToolbar();
    if (focusEditor) ed.focus();
  };
  const saveCurrentFile = async (forceOverwrite: boolean): Promise<boolean> => {
    if (!current || !editor || saving) return false;
    if (!dirty && !forceOverwrite) return true;
    const savingPath = current;
    const textToSave = editor.getText();
    void ((saving = true), (conflictBar.hidden = true), updateToolbar());
    try {
      const res = await putFileJson(`/api/docs/file?${q({})}`, { path: savingPath, text: textToSave, ...(forceOverwrite || currentMtime === undefined ? {} : { baseMtime: currentMtime }) });
      if (!host.isConnected()) return false;
      void ((loadedText = textToSave), (currentMtime = res.mtime));
      const existing = host.getAllFiles().find((f) => f.path === savingPath);
      if (existing) {
        void ((existing.size = res.size), (existing.mtime = res.mtime));
        if (res.title !== undefined) existing.title = res.title;
        else delete existing.title;
      }
      if (current === savingPath) {
        editor.setSavedText(textToSave);
        if (isDocPath(savingPath) && viewMode !== 'edit') renderMarkdownIntoPage(textToSave, savingPath, true);
      }
      return (saving = false), setDirtyState(false), host.onReloadFiles(), toast(`Saved ${nameOf(savingPath)}`, 'info'), host.onTurn(), true;
    } catch (err) {
      if (!host.isConnected()) return false;
      saving = false;
      if (err instanceof SaveConflictError) void ((conflictMsg.textContent = `${nameOf(savingPath)} changed on disk since you opened it.`), (conflictBar.hidden = false));
      else toast(`Couldn't save ${nameOf(savingPath)}: ${(err as Error).message}`, 'error');
      return updateToolbar(), false;
    }
  };
  const jump = (hash: string) => {
    const lineNum = parseLineHash(hash);
    if (lineNum !== undefined) {
      void setViewMode(isDocPath(current ?? '') && viewMode === 'split' ? 'split' : 'edit').then(() => void editor?.goToLine(lineNum));
      return;
    }
    jumpTo(page, hash);
  };
  const openDoc = async (path: string, hash = '') => {
    if (path === current) {
      jump(hash);
      return;
    }
    const mine = ++opening;
    let doc: DocText;
    try {
      doc = await getJson<DocText>(`/api/docs/file?${q({ path })}`);
    } catch (err) {
      if (mine !== opening) return;
      toast(`Couldn't open ${nameOf(path)}: ${(err as Error).message}`, 'warn');
      if (!current) page.replaceChildren(emptyState('📕', `Couldn't open ${nameOf(path)}`, (err as Error).message));
      return;
    }
    if (mine !== opening || !host.isConnected()) return;
    if (!isDocPath(path)) host.onScopeToAll();
    void ((current = path), (currentMtime = doc.mtime), (loadedText = doc.text), (dirty = false), (saving = false), (conflictBar.hidden = true), rememberRead(floor, path));
    const isMd = isDocPath(path);
    const lineNum = parseLineHash(hash);
    const nextMode: DocViewMode = !isMd ? 'edit' : lineNum !== undefined ? (preferredMdMode === 'split' ? 'split' : 'edit') : preferredMdMode;
    void ((viewMode = nextMode), (editorPane.hidden = nextMode === 'preview'), (page.hidden = nextMode === 'edit'), work.classList.toggle('is-split', nextMode === 'split'));
    if (editor) editor.loadFile(path, doc.text);
    else if (nextMode !== 'preview') await ensureEditor(path, doc.text);
    if (isMd && nextMode !== 'edit') renderMarkdownIntoPage(doc.text, path, false);
    void ((turnedAt = 0), updateToolbar(), host.onTreeCurrent(path, false), host.onRenderSidebar());
    if (lineNum !== undefined) editor?.goToLine(lineNum);
    else if (nextMode !== 'edit') jumpTo(page, hash);
    else editor?.focus();
    host.onTurn();
  };
  const requestOpenDoc = (path: string, hash = '') => {
    if (path === current) {
      jump(hash);
      return;
    }
    confirmUnsaved('open file', () => void void openDoc(path, hash));
  };
  conflictReloadBtn.addEventListener('click', () => {
    if (!current) return;
    void ((conflictBar.hidden = true), setDirtyState(false));
    const reloadPath = current;
    void ((current = null), void openDoc(reloadPath));
  });
  void (conflictForceBtn.addEventListener('click', () => void saveCurrentFile(true)), modePreviewBtn.addEventListener('click', () => void setViewMode('preview')));
  void (modeEditBtn.addEventListener('click', () => void setViewMode('edit')), modeSplitBtn.addEventListener('click', () => void setViewMode('split')), findBtn.addEventListener('click', () => editor?.openSearch()));
  discardBtn.addEventListener('click', () => {
    if (!editor || !current) return;
    void ((conflictBar.hidden = true), editor.discard());
    if (isDocPath(current) && viewMode !== 'edit') renderMarkdownIntoPage(loadedText, current, true);
    void (setDirtyState(false), toast(`Reverted changes in ${nameOf(current)}`, 'info'));
  });
  saveBtn.addEventListener('click', () => void saveCurrentFile(false));
  page.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[data-doc]') : null;
    if (!a) return;
    void (e.preventDefault(), requestOpenDoc(a.dataset.doc!, a.dataset.hash ?? ''));
  });
  page.addEventListener('scroll', () => {
    if (Math.abs(page.scrollTop - turnedAt) < page.clientHeight * 0.8) return;
    void ((turnedAt = page.scrollTop), host.onTurn());
  });
  toc.addEventListener('change', () => void (jumpTo(page, toc.value), (toc.value = '')));
  return {
    el,
    page,
    getCurrent: () => current,
    isDirty: () => dirty,
    getViewMode: () => viewMode,
    confirmUnsaved,
    openDoc,
    requestOpenDoc,
    setViewMode,
    saveCurrentFile,
    updateCrumbs,
    showEmpty: (icon, title, detail) => page.replaceChildren(emptyState(icon, title, detail)),
    closeSearch: () => (editor ? editor.closeSearch() : false),
    dispose: () => {
      if (splitPreviewTimer) clearTimeout(splitPreviewTimer);
      void (editor?.destroy(), (editor = null));
    },
  };
}
