import { applySlash, findSlashQuery, nativeLimits, slashCommands, slashSuggestions, type DroidSlashCommand, type SlashCommand, type SlashQuery } from '../../shared/slash-commands';
import { withToken } from '../token';
import { h } from './dom';
import { icon } from './icons';
import { expandPastes, isLargePaste, livePastes, pastedText, replacePaste, type PastedText } from './thread-compose';
import { applyMention, findMentionQuery, rankWorkspacePaths, type MentionQuery, type WorkspaceMentionItem } from './thread-mention';
const FILES_CACHE_TTL_MS = 10_000;
const SLASH_CACHE_TTL_MS = 60_000;
type WorkspaceFilesCache = { key: string; at: number; files: string[]; dirs: string[]; truncated: boolean };
export type ComposerAssistScope = { floor?: string; workerId?: string; slash: boolean; inlineOnly?: boolean; mentions: boolean; pastes?: boolean };
export type ComposerAssistOptions = { input: HTMLTextAreaElement; scope: () => ComposerAssistScope; onChange?: (expandedDraft: string) => void; factoryConnected?: () => boolean; preloadSlash?: boolean };
export type ComposerAssist = {
  mentionMenu: HTMLElement;
  slashMenu: HTMLElement;
  pasteChips: HTMLElement;
  slashList(): readonly SlashCommand[];
  loadSlash(): void;
  expand(): string;
  onInput(): void;
  paintSlash(): void;
  paintMention(): void;
  closeMention(): void;
  reset(): void;
  dismissMenu(): boolean;
  handleKeydown(event: KeyboardEvent): boolean;
  syncScope(): void;
  dispose(): void;
};
export function attachComposerAssist(opts: ComposerAssistOptions): ComposerAssist {
  const { input } = opts;
  let disposed = false;
  const mentionMenu = h('div.wt-mention', { role: 'listbox', 'aria-label': 'Workspace files', hidden: true });
  let mentionShown: WorkspaceMentionItem[] = [];
  let mentionCursor = 0;
  let activeMention: MentionQuery | null = null;
  let mentionDismissedKey = '';
  let filesCache: WorkspaceFilesCache | undefined;
  let filesAbort: AbortController | undefined;
  let filesQueryKey = '';
  let latestFilteredFiles: { query: string; key: string; files: string[]; dirs: string[] } | undefined;
  const slashMenu = h('div.wt-slash', { role: 'listbox', 'aria-label': 'Slash commands', hidden: true });
  let slashShown: SlashCommand[] = [];
  let slashCursor = 0;
  let activeSlash: SlashQuery | null = null;
  let activeSlashKey = '';
  let slashDismissedKey = '';
  let slashScopeKey = '';
  let slashAsked = 0;
  let slashAbort: AbortController | undefined;
  let slashEntries: SlashCommand[] = opts.scope().slash ? slashCommands() : [];
  const pastes: PastedText[] = [];
  let pasteSeq = 0;
  let pastesKey = '';
  const pasteChips = h('div.wt-pastes', { role: 'list', 'aria-label': 'Pasted text', hidden: true });
  const expand = () => expandPastes(input.value, pastes);
  const syncInputExpandedAria = () => void input.setAttribute('aria-expanded', String(Boolean(slashShown.length || mentionShown.length)));
  const filesScopeKey = (s: ComposerAssistScope): string => (s.workerId ? `${s.floor ?? ''}:${s.workerId}` : s.floor ? `floor:${s.floor}` : '');
  const commandsScopeKey = (s: ComposerAssistScope): string => (s.workerId ? `w:${s.workerId}` : s.floor ? `f:${s.floor}` : '');
  const canMentionFiles = (s: ComposerAssistScope) => s.mentions && !input.disabled && Boolean(s.workerId || s.floor);
  const closeMention = () => void void ((mentionShown = []), (mentionCursor = 0), (activeMention = null), (mentionMenu.hidden = true), mentionMenu.replaceChildren(), syncInputExpandedAria());
  const fetchWorkspaceFiles = (query: string) => {
    const s = opts.scope();
    const scopeKey = filesScopeKey(s);
    if (!scopeKey) return;
    const freshBase = filesCache?.key === scopeKey && Date.now() - filesCache.at < FILES_CACHE_TTL_MS ? filesCache : undefined;
    const reqQuery = freshBase?.truncated ? query : '';
    if (freshBase && !reqQuery) return;
    const fetchKey = `${scopeKey}:${reqQuery}`;
    if (filesQueryKey === fetchKey && filesAbort) return;
    filesAbort?.abort();
    const controller = new AbortController();
    void ((filesAbort = controller), (filesQueryKey = fetchKey));
    const params = new URLSearchParams();
    if (s.floor) params.set('floor', s.floor);
    if (s.workerId) params.set('worker', s.workerId);
    if (reqQuery) params.set('q', reqQuery);
    void fetch(withToken(`/api/thread/files?${params}`), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error('Could not list workspace files');
        return res.json() as Promise<{ files?: unknown; dirs?: unknown; truncated?: unknown }>;
      })
      .then((body) => {
        if (disposed || controller.signal.aborted) return;
        const files = Array.isArray(body?.files) ? body.files.filter((x): x is string => typeof x === 'string') : [];
        const dirs = Array.isArray(body?.dirs) ? body.dirs.filter((x): x is string => typeof x === 'string') : [];
        const truncated = Boolean(body?.truncated);
        if (!reqQuery) {
          filesCache = { key: scopeKey, at: Date.now(), files, dirs, truncated };
          if (truncated && activeMention?.query) void ((filesAbort = undefined), (filesQueryKey = ''), fetchWorkspaceFiles(activeMention.query));
        } else latestFilteredFiles = { query: reqQuery, key: scopeKey, files, dirs };
        if (filesAbort === controller) void ((filesAbort = undefined), (filesQueryKey = ''));
        paintMention();
      })
      .catch(() => {
        if (filesAbort === controller) void ((filesAbort = undefined), (filesQueryKey = ''));
      });
  };
  const paintMention = () => {
    const s = opts.scope();
    if (!canMentionFiles(s)) {
      closeMention();
      return;
    }
    const found = findMentionQuery(input.value, input.selectionStart ?? input.value.length);
    if (!found) {
      void ((mentionDismissedKey = ''), closeMention());
      return;
    }
    const dismissToken = `${found.start}:${found.query}`;
    if (mentionDismissedKey === dismissToken) {
      closeMention();
      return;
    }
    activeMention = found;
    const scopeKey = filesScopeKey(s);
    fetchWorkspaceFiles(found.query);
    const cached = filesCache?.key === scopeKey ? filesCache : undefined;
    const validBase = cached && Date.now() - cached.at < FILES_CACHE_TTL_MS ? cached : undefined;
    const source = found.query && validBase?.truncated && latestFilteredFiles?.key === scopeKey && latestFilteredFiles.query === found.query ? latestFilteredFiles : cached;
    void ((mentionShown = source ? rankWorkspacePaths(source.files, source.dirs, found.query, 12) : []), (mentionCursor = Math.min(mentionCursor, Math.max(0, mentionShown.length - 1))));
    void ((mentionMenu.hidden = !mentionShown.length), syncInputExpandedAria());
    mentionMenu.replaceChildren(
      ...mentionShown.map((item, i) =>
        h(
          'button.wt-mention-item',
          { type: 'button', role: 'option', tabindex: -1, 'aria-selected': String(i === mentionCursor), onmousedown: (event: Event) => event.preventDefault(), onclick: () => pickMention(item) },
          h('span.wt-mention-icon', { 'aria-hidden': 'true' }, icon(item.kind === 'dir' ? 'folder' : 'file', 14)),
          h('span.wt-mention-path', { title: item.path }, item.path),
          h('span.wt-mention-tag', {}, item.kind === 'dir' ? 'Folder' : 'File'),
        ),
      ),
    );
  };
  const loadSlash = () => {
    const s = opts.scope();
    const key = commandsScopeKey(s);
    if (!s.slash || !key) return;
    if (key === slashScopeKey && Date.now() - slashAsked < SLASH_CACHE_TTL_MS) return;
    void ((slashScopeKey = key), (slashAsked = Date.now()), slashAbort?.abort());
    const controller = new AbortController();
    slashAbort = controller;
    const params = new URLSearchParams(s.workerId ? { worker: s.workerId } : { floor: s.floor! });
    void fetch(withToken(`/api/agents/droid/commands?${params}`), { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error('Could not load slash commands');
        return res.json() as Promise<{ commands?: unknown }>;
      })
      .then((body) => {
        if (disposed || controller.signal.aborted || !Array.isArray(body?.commands)) return;
        if (!opts.scope().slash || commandsScopeKey(opts.scope()) !== key) return;
        void ((slashEntries = slashCommands(body.commands as DroidSlashCommand[])), paintSlash());
      })
      .catch(() => {
        if (slashAbort === controller) slashAsked = 0;
      });
  };
  const closeSlash = () => void void ((slashShown = []), (slashCursor = 0), (activeSlash = null), (activeSlashKey = ''), (slashMenu.hidden = true), slashMenu.replaceChildren(), syncInputExpandedAria());
  const paintSlash = () => {
    const s = opts.scope();
    if (!s.slash || input.disabled) {
      void ((slashDismissedKey = ''), closeSlash());
      return;
    }
    const selStart = input.selectionStart ?? input.value.length;
    const selEnd = input.selectionEnd ?? selStart;
    if (selStart !== selEnd) {
      closeSlash();
      return;
    }
    const found = findSlashQuery(input.value, selStart);
    if (!found) {
      void ((slashDismissedKey = ''), closeSlash());
      return;
    }
    const tokenKey = `${found.start}:${found.query}`;
    if (slashDismissedKey === tokenKey) {
      closeSlash();
      return;
    }
    loadSlash();
    if (tokenKey !== activeSlashKey) void ((slashCursor = 0), (slashMenu.scrollTop = 0));
    void ((activeSlash = found), (activeSlashKey = tokenKey));
    const inlineOnly = Boolean(s.inlineOnly);
    void ((slashShown = slashSuggestions(input.value, slashEntries, selStart, inlineOnly)), (slashCursor = Math.min(slashCursor, Math.max(0, slashShown.length - 1))), (slashMenu.hidden = !slashShown.length));
    void (slashMenu.setAttribute('aria-label', found.atStart && !inlineOnly ? 'Slash commands' : 'Skills'), syncInputExpandedAria());
    const connected = opts.factoryConnected?.() ?? false;
    slashMenu.replaceChildren(
      ...slashShown.map((command, i) =>
        h(
          'button.wt-slash-item',
          { type: 'button', role: 'option', tabindex: -1, 'aria-selected': String(i === slashCursor), onmousedown: (event: Event) => event.preventDefault(), onclick: () => pickSlash(command, tokenKey) },
          h('span.wt-slash-name', {}, `/${command.name}`),
          h('span.wt-slash-desc', { title: command.argumentHint ? `${command.description}\n/${command.name} ${command.argumentHint}` : command.description }, command.description),
          command.kind === 'tty' && !nativeLimits(`/${command.name}`, connected) ? h('span.wt-slash-tag', { title: 'Opens one of Droid’s dialogs, in Raw TTY' }, 'Raw TTY') : null,
          command.source ? h('span.wt-slash-tag', { title: command.source === 'skill' ? 'One of this worker’s skills' : 'A custom command' }, command.source === 'skill' ? 'Skill' : 'Command') : null,
        ),
      ),
    );
  };
  const paintPastes = () => {
    const live = livePastes(input.value, pastes);
    if (live.length !== pastes.length) pastes.splice(0, pastes.length, ...live);
    const key = pastes.map((paste) => paste.id).join();
    if (key === pastesKey) return;
    void ((pastesKey = key), (pasteChips.hidden = !pastes.length));
    pasteChips.replaceChildren(
      ...pastes.map((paste) => {
        const size = paste.lines > 1 ? `${paste.lines.toLocaleString('en-US')} lines` : `${paste.text.length.toLocaleString('en-US')} characters`;
        return h(
          'div.wt-paste-chip',
          { role: 'listitem' },
          h(
            'button.wt-paste-open',
            { type: 'button', title: `${paste.text.slice(0, 400)}${paste.text.length > 400 ? '…' : ''}`, 'aria-label': `Pasted text #${paste.id}, ${size}. Expand it into the message`, onclick: () => editPaste(paste, paste.text) },
            icon('file', 14),
            h('span.wt-paste-name', {}, `Pasted text #${paste.id}`),
            h('span.wt-paste-size', {}, size),
          ),
          h('button.wt-paste-x', { type: 'button', title: 'Remove', 'aria-label': `Remove pasted text #${paste.id}`, onclick: () => editPaste(paste, '') }, icon('x', 12)),
        );
      }),
    );
  };
  const onInput = () => void void (paintPastes(), (slashDismissedKey = ''), (slashCursor = 0), (mentionDismissedKey = ''), (mentionCursor = 0), paintSlash(), paintMention(), (slashMenu.scrollTop = 0), (mentionMenu.scrollTop = 0));
  const editPaste = (paste: PastedText, replacement: string) => {
    const next = replacePaste(input.value, paste, replacement);
    if (!next) return;
    void ((input.value = next.value), input.focus(), input.setSelectionRange(next.cursor, next.cursor), onInput(), opts.onChange?.(expand()));
  };
  const pickMention = (item: WorkspaceMentionItem) => {
    const queryNow = findMentionQuery(input.value, input.selectionStart ?? input.value.length) ?? activeMention;
    if (!queryNow) return;
    const next = applyMention(input.value, queryNow.start, queryNow.end, item.path);
    void ((input.value = next.value), paintPastes(), (mentionDismissedKey = ''), (mentionCursor = 0), input.focus(), input.setSelectionRange(next.cursor, next.cursor), paintSlash(), paintMention(), (mentionMenu.scrollTop = 0));
    opts.onChange?.(expand());
  };
  const pickSlash = (command: SlashCommand, expectedTokenKey?: string) => {
    const selStart = input.selectionStart ?? input.value.length;
    const selEnd = input.selectionEnd ?? selStart;
    if (selStart !== selEnd) {
      closeSlash();
      return;
    }
    const queryNow = findSlashQuery(input.value, selStart);
    if (!queryNow) {
      closeSlash();
      return;
    }
    if (expectedTokenKey && `${queryNow.start}:${queryNow.query}` !== expectedTokenKey) {
      paintSlash();
      return;
    }
    const next = applySlash(input.value, queryNow.start, queryNow.end, command.name);
    void ((input.value = next.value), paintPastes(), (slashDismissedKey = ''), (slashCursor = 0), input.focus(), input.setSelectionRange(next.cursor, next.cursor), paintSlash(), paintMention(), (slashMenu.scrollTop = 0));
    opts.onChange?.(expand());
  };
  const onPaste = (event: ClipboardEvent) => {
    if (opts.scope().pastes === false) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (input.disabled || !isLargePaste(text)) return;
    event.preventDefault();
    const paste = pastedText(++pasteSeq, text);
    void (pastes.push(paste), input.setRangeText(paste.token, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end'), onInput(), opts.onChange?.(expand()));
  };
  const onSelection = () => void (paintSlash(), paintMention());
  const onDocSelection = () => {
    if (document.activeElement === input) onSelection();
  };
  const onKeyup = (event: KeyboardEvent) => {
    const moved = event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End';
    const reopen = (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !slashShown.length && !mentionShown.length;
    if (moved || reopen) onSelection();
  };
  void (input.addEventListener('paste', onPaste), input.addEventListener('click', onSelection), input.addEventListener('select', onSelection), input.addEventListener('selectionchange', onSelection));
  void (document.addEventListener('selectionchange', onDocSelection), input.addEventListener('keyup', onKeyup));
  const dismissMenu = (): boolean => {
    if (mentionShown.length) {
      if (activeMention) mentionDismissedKey = `${activeMention.start}:${activeMention.query}`;
      return paintMention(), true;
    }
    if (slashShown.length) {
      if (activeSlash) slashDismissedKey = `${activeSlash.start}:${activeSlash.query}`;
      return paintSlash(), true;
    }
    return false;
  };
  const handleKeydown = (event: KeyboardEvent): boolean => {
    if (event.isComposing) return false;
    if (mentionShown.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        void (event.preventDefault(), (mentionCursor = (mentionCursor + (event.key === 'ArrowDown' ? 1 : mentionShown.length - 1)) % mentionShown.length), paintMention());
        return mentionMenu.children[mentionCursor]?.scrollIntoView?.({ block: 'nearest' }), true;
      }
      if (event.key === 'Escape') return event.preventDefault(), event.stopPropagation(), dismissMenu(), true;
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) return event.preventDefault(), pickMention(mentionShown[mentionCursor]), true;
    }
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    const isSlashKey = event.key === 'Escape' || (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Tab' || event.key === 'Enter'));
    if (!isSlashKey) return false;
    const selStart = input.selectionStart ?? input.value.length;
    const selEnd = input.selectionEnd ?? selStart;
    const liveSlash = selStart === selEnd ? findSlashQuery(input.value, selStart) : null;
    if (!liveSlash) {
      if (slashShown.length) closeSlash();
      return false;
    }
    const liveKey = `${liveSlash.start}:${liveSlash.query}`;
    if (liveKey !== activeSlashKey) paintSlash();
    if (!slashShown.length) return false;
    const typed = liveSlash.query.toLowerCase();
    if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      void (event.preventDefault(), (slashCursor = (slashCursor + (event.key === 'ArrowDown' ? 1 : slashShown.length - 1)) % slashShown.length), paintSlash());
      return slashMenu.children[slashCursor]?.scrollIntoView?.({ block: 'nearest' }), true;
    }
    if (event.key === 'Escape') return event.preventDefault(), event.stopPropagation(), dismissMenu(), true;
    const exactAtEnd = selStart === liveSlash.end && slashShown[slashCursor].name.toLowerCase() === typed;
    return plain && (event.key === 'Tab' || (event.key === 'Enter' && !exactAtEnd)) ? (event.preventDefault(), pickSlash(slashShown[slashCursor], liveKey), true) : false;
  };
  const syncScope = () => {
    const s = opts.scope();
    const nextKey = commandsScopeKey(s);
    if (!s.slash) void (slashAbort?.abort(), (slashAbort = undefined), (slashEntries = []), (slashScopeKey = ''), (slashAsked = 0));
    else if (nextKey !== slashScopeKey || !slashEntries.length) {
      void ((slashEntries = slashCommands()), (slashScopeKey = ''), (slashAsked = 0));
      if (opts.preloadSlash || findSlashQuery(input.value, input.selectionStart ?? input.value.length) || findSlashQuery(input.value, input.value.length)) loadSlash();
    }
    paintSlash();
    if (!canMentionFiles(s)) closeMention();
    else paintMention();
  };
  const hasInitialSlash = Boolean(findSlashQuery(input.value, input.selectionStart ?? input.value.length) || findSlashQuery(input.value, input.value.length));
  if (opts.preloadSlash || hasInitialSlash) loadSlash();
  if (hasInitialSlash) paintSlash();
  return {
    mentionMenu,
    slashMenu,
    pasteChips,
    slashList: () => slashEntries,
    loadSlash,
    expand,
    onInput,
    paintSlash,
    paintMention,
    closeMention,
    reset() {
      void (paintPastes(), (slashDismissedKey = ''), (mentionDismissedKey = ''), closeSlash(), closeMention());
    },
    dismissMenu,
    handleKeydown,
    syncScope,
    dispose() {
      void ((disposed = true), filesAbort?.abort(), (filesAbort = undefined), slashAbort?.abort(), (slashAbort = undefined), input.removeEventListener('paste', onPaste), input.removeEventListener('click', onSelection));
      void (input.removeEventListener('select', onSelection), input.removeEventListener('selectionchange', onSelection), document.removeEventListener('selectionchange', onDocSelection));
      input.removeEventListener('keyup', onKeyup);
    },
  };
}
