import { canEditLinkedMarkdown, cardsNewestFirst, cardFormat, findCard, type Board, type Card } from '../../../shared/whiteboard';
import type { Net } from '../../net';
import { store } from '../../state';
import { guestTokenOn, withToken } from '../../token';
import { copy } from '../clipboard';
import { h, timeAgo, toast } from '../dom';
import { colorDot } from '../kit';
import { confirmDelete, openAddCard, openBuildLog, openEditLinkedMarkdown, openEditMarkdown, openPing } from '../whiteboard-dialogs';
import { authorColor, authorName, buildLabel, cardFormatBadge, changedCount, copyForAgent, newId, selectedOnBoard } from '../whiteboard-view';
import type { createBoardGrid } from './grid';
import type { ApplyBoardOps } from './types';

interface ChromeOptions {
  net: Net;
  floor: string;
  inline: boolean;
  readOnly: boolean;
  queueOffline?: boolean;
  el: HTMLElement;
  bars: HTMLElement;
  titleEl: HTMLElement;
  sub: HTMLElement;
  actions: HTMLElement;
  back: HTMLElement;
  navSlot: HTMLElement;
  board(): Board | null;
  cardId(): string | null;
  go(id: string | null, explicit?: boolean): void;
  getGrid(): ReturnType<typeof createBoardGrid>;
  alive(): boolean;
  apply: ApplyBoardOps;
}

function buildBadge(card: Card) {
  const build = card.link?.app?.build;
  if (!build || build.state === 'ok') return null;
  const label = buildLabel(card);
  if (build.state === 'failed') return h('button.pill.needs_input.wb-build-pill', { type: 'button', title: 'See the build log', 'aria-haspopup': 'dialog', onclick: () => openBuildLog(card) }, label);
  if (build.state === 'off') return h('span.pill', { title: 'Settings → Subagents & visits → Build app cards automatically is off' }, label);
  return h('span.pill.working', { title: `Since ${timeAgo(build.at)}` }, label);
}

export function createBoardChrome({ net, floor, inline, readOnly, queueOffline, el, bars, titleEl, sub, actions, back, navSlot, board, cardId, go, getGrid, alive, apply }: ChromeOptions) {
  const sync = store.whiteboard;
  const appStatus = h('div.wb-app-status', { role: 'status' });
  let shownBuild = '';
  let notice: { by: string; card: string; timer: number } | null = null;
  let dismissedError: unknown = null;
  function paintHeader() {
    const b = board();
    const card = cardId();
    const c = b && card ? findCard(b, card) : undefined;
    if (inline) {
      // Apps own every pixel of the frame. Keep the pane controls and live build status outside it.
      if (!c || cardFormat(c) !== 'app') return appStatus.remove();
      const build = c.link?.app?.build;
      const key = `${c.id}:${build?.at}:${build?.state}:${c.title}`;
      // Don't reannounce the status or drop focus from the log button on every state write.
      if (appStatus.parentElement && key === shownBuild) return;
      shownBuild = key;
      appStatus.replaceChildren(buildBadge(c) ?? h('span.wb-sub-badge', {}, 'APP'));
      if (!appStatus.parentElement) el.prepend(appStatus);
      return;
    }
    const { selecting, selected, paintSelection, startSelecting, stopSelecting, deleteSelected, currentNeighbors } = getGrid();
    back.classList.toggle('hidden', !c);
    if (!c) {
      navSlot.classList.add('hidden');
      navSlot.replaceChildren();
      titleEl.replaceChildren('Whiteboard');
      const n = b ? cardsNewestFirst(b).length : 0;
      if (selecting && b) {
        const ids = selectedOnBoard(b, selected);
        sub.replaceChildren(ids.length ? `${ids.length} of ${n} card${n === 1 ? '' : 's'} selected` : 'Click cards to select them');
        const all = ids.length === n;
        actions.replaceChildren(
          h('button.btn.sm', { type: 'button', onclick: () => (all ? selected.clear() : cardsNewestFirst(b).forEach((x) => selected.add(x.id)), paintSelection()) }, all ? 'Select none' : 'Select all'),
          h('button.btn.sm.ghost', { type: 'button', title: 'Stop selecting (Esc)', onclick: () => stopSelecting() }, 'Cancel'),
          h('button.btn.sm.danger', { type: 'button', disabled: !ids.length, onclick: deleteSelected }, ids.length ? `Delete ${ids.length}` : 'Delete'),
        );
        return;
      }
      const changedN = b ? changedCount(b) : 0;
      sub.replaceChildren(b ? `${n} card${n === 1 ? '' : 's'} on ${store.currentFloor()?.name ?? 'this floor'}${changedN && !readOnly ? `, ${changedN} changed since you looked` : ''}` : 'Loading…');
      if (readOnly) return actions.replaceChildren();
      actions.replaceChildren(
        h('button.btn.sm.accent', { type: 'button', onclick: addCard }, 'Add card'),
        h('button.btn.sm', { type: 'button', onclick: newCanvas }, 'New canvas'),
        h('button.btn.sm', { type: 'button', onclick: () => openPing(net) }, 'Ping a worker'),
        ...(n ? [h('button.btn.sm', { type: 'button', title: 'Select cards to delete several at once', onclick: () => startSelecting() }, 'Select')] : []),
      );
      return;
    }
    const nav = b ? currentNeighbors(b, c.id) : undefined;
    if (nav && nav.total > 1) {
      navSlot.classList.remove('hidden');
      navSlot.replaceChildren(
        h(
          'div.seg.wb-nav',
          { role: 'group', 'aria-label': 'Adjacent cards' },
          h('button.btn.sm.icon', { type: 'button', disabled: !nav.prev, title: 'Newer card ([)', 'aria-label': 'Previous card', onclick: () => nav.prev && go(nav.prev) }, '‹'),
          h('span.wb-nav-pos', { title: `Card ${nav.index} of ${nav.total} ([ / ] to switch)` }, `${nav.index}/${nav.total}`),
          h('button.btn.sm.icon', { type: 'button', disabled: !nav.next, title: 'Older card (])', 'aria-label': 'Next card', onclick: () => nav.next && go(nav.next) }, '›'),
        ),
      );
    } else {
      navSlot.classList.add('hidden');
      navSlot.replaceChildren();
    }

    const input = titleEl.querySelector<HTMLInputElement>('input.wb-title');
    if (readOnly) titleEl.replaceChildren(h('span.wb-title', { title: c.title }, c.title));
    else if (input && document.activeElement === input) {
      // Leave a title being edited alone.
    } else {
      const t = h('input.wb-title', { type: 'text', value: c.title, maxlength: '120', 'aria-label': 'Title', title: 'Rename the card' });
      const commit = () => {
        const v = t.value.trim();
        const id = cardId();
        const now = board() && id ? findCard(board()!, id) : undefined;
        if (!now) return;
        if (!v) t.value = now.title;
        else if (v !== now.title) void apply([{ op: 'card.title', card: now.id, title: v }], 'Renaming the card');
      };
      t.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') t.blur();
        if (e.key === 'Escape') {
          t.value = c.title;
          t.blur();
        }
      });
      t.addEventListener('blur', () => {
        commit();
        if (document.activeElement === document.body) el.focus({ preventScroll: true });
      });
      titleEl.replaceChildren(t);
    }
    const fmt = cardFormat(c);
    const link = c.link ? (c.link.status === 'ok' ? h('span.pill.done', { title: `Follows ${c.link.path}` }, 'Linked') : h('span.pill.needs_input', { title: c.link.reason ?? 'The linked file is gone' }, 'Link broken')) : null;
    const parts: HTMLElement[] = [h('span.wb-sub-badge', {}, cardFormatBadge(fmt)), h('span.wb-who', {}, colorDot(authorColor(c.author)), `by ${authorName(c.author)}`), h('span', {}, `updated ${timeAgo(c.updatedAt)}`)];
    if (link) parts.push(link);
    const build = buildBadge(c);
    if (build) parts.push(build);
    if (c.link?.status === 'broken' && c.link.reason) parts.push(h('span.wb-link-why', { title: c.link.reason }, c.link.reason));
    sub.replaceChildren(...parts);

    // A linked card's file belongs to its worker: only the owner's own window edits it, never a share link's guest.
    const editMdBtn =
      fmt === 'markdown' && (!c.link || (canEditLinkedMarkdown(c) && !guestTokenOn()))
        ? h(
            'button.btn.sm',
            {
              type: 'button',
              title: c.link ? `Edit ${c.link.path}, the file this card follows` : 'Edit this Markdown card in place',
              onclick: () => void editMarkdownCard(c),
            },
            'Edit Markdown',
          )
        : null;
    const copyBtn = h('button.btn.sm', { type: 'button', title: 'Copy a line that names this card, to paste into a prompt' }, 'Copy for agent');
    copyBtn.addEventListener('click', async () => {
      copyBtn.textContent = (await copy(copyForAgent(c))) ? '✓ Copied' : 'Copy failed';
      setTimeout(() => (copyBtn.textContent = 'Copy for agent'), 1600);
    });
    if (readOnly) return actions.replaceChildren(copyBtn);
    actions.replaceChildren(
      ...(editMdBtn ? [editMdBtn] : []),
      copyBtn,
      h('button.btn.sm', { type: 'button', onclick: () => openPing(net, c.author.kind === 'worker' ? c.author.id : undefined) }, 'Ping a worker'),
      h(
        'button.btn.sm.danger',
        {
          type: 'button',
          onclick: () =>
            confirmDelete([c.title], () => {
              // Off the card first, so its going isn't news; the board puts the wall back on the grid itself.
              go(null, false);
              void apply([{ op: 'card.rm', card: c.id }], 'Deleting the card');
            }),
        },
        'Delete',
      ),
    );
  }

  function paintBars() {
    const f = sync.floor(floor);
    const state = sync.state(floor);
    const out: HTMLElement[] = [];
    if (state === 'offline')
      out.push(
        h(
          'p.note.warn',
          {},
          queueOffline === false
            ? `Disconnected. New edits are not sent.${f.pending.length ? ` ${f.pending.length} already waiting ${f.pending.length === 1 ? 'stays' : 'stay'} queued until the office confirms ${f.pending.length === 1 ? 'it' : 'them'}.` : ''}`
            : `The office connection is down. Your edits are kept here and go when it’s back${f.pending.length ? ` (${f.pending.length} waiting)` : ''}.`,
        ),
      );
    else if (state === 'syncing') out.push(h('p.note.info', {}, `Reconnecting to the board…${f.pending.length ? ` ${f.pending.length} edit${f.pending.length === 1 ? '' : 's'} to send` : ''}`));
    for (const d of f.drafts) {
      const kinds = [...new Set(d.ops.map((o) => o.op))].join(', ');
      out.push(
        h(
          'div.note.bad.wb-draft',
          {},
          h('span.grow', {}, `${d.ops.length} edit${d.ops.length === 1 ? '' : 's'} from ${timeAgo(d.at)} couldn’t be confirmed after the office restarted (${kinds}). The board shows what it has now: reapply them on top, or discard them.`),
          h('button.btn.sm', { type: 'button', onclick: () => void sync.reapplyDraft(floor, d.id).then((r) => r && !r.ok && r.reason === 'invalid' && toast(`It doesn't apply any more: ${r.error.reason}`, 'error')) }, 'Reapply'),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => sync.discardDraft(floor, d.id) }, 'Discard'),
        ),
      );
    }
    if (f.lastError && f.lastError !== dismissedError) {
      const err = f.lastError;
      out.push(
        h(
          'div.note.bad.wb-draft',
          {},
          h('span.grow', {}, `The office refused an edit: ${err.message}`),
          h(
            'button.btn.sm.ghost',
            {
              type: 'button',
              onclick: () => {
                dismissedError = err;
                paintBars();
              },
            },
            'Dismiss',
          ),
        ),
      );
    }
    if (notice) {
      const n = notice;
      const c = board() && findCard(board()!, n.card);
      if (c && cardId() !== n.card)
        out.push(
          h(
            'div.note.info.wb-draft',
            {},
            h('span.grow', {}, `${n.by} put `, h('em', {}, c.title), ' on the wall'),
            h(
              'button.btn.sm',
              {
                type: 'button',
                onclick: () => {
                  notice = null;
                  go(n.card, false);
                },
              },
              'Open it',
            ),
            h(
              'button.btn.sm.ghost.icon',
              {
                type: 'button',
                'aria-label': 'Dismiss',
                onclick: () => {
                  notice = null;
                  paintBars();
                },
              },
              '✕',
            ),
          ),
        );
    }
    bars.replaceChildren(...out);
  }
  function newCanvas() {
    const id = newId('c');
    void apply([{ op: 'card.create', card: id, kind: 'canvas', title: 'Untitled canvas' }], 'Making the canvas');
    go(id);
    setTimeout(() => titleEl.querySelector<HTMLInputElement>('input.wb-title')?.select(), 60);
  }

  function addCard() {
    openAddCard(floor, async (ops, id) => {
      const ok = await apply(ops, 'Adding the card');
      if (ok && alive()) go(id);
      return ok;
    });
  }

  async function readMarkdown(c: Card): Promise<{ markdown: string; hash: string } | undefined> {
    const mdRef = c.content?.files['document.md'];
    if (!mdRef) return undefined;
    try {
      const res = await fetch(withToken(`/api/whiteboard/file?${new URLSearchParams({ floor, card: c.id, hash: mdRef.hash })}`));
      return res.ok ? { markdown: await res.text(), hash: mdRef.hash } : undefined;
    } catch {
      return undefined;
    }
  }

  async function editMarkdownCard(c: Card) {
    const read = await readMarkdown(c);
    if (c.link) {
      // document.md holds the file's exact bytes, so its hash is the file's as the card last read it.
      if (!read) return toast("The card's Markdown couldn't be read. Try again once the office is back.", 'warn');
      // The card as it is now: after a relink, its new file, author and hash, read together.
      const latest = async () => {
        const now = board() && findCard(board()!, c.id);
        if (!now?.link) return undefined;
        const read = await readMarkdown(now);
        return read && { ...read, link: now.link };
      };
      return openEditLinkedMarkdown(floor, c, read.markdown, read.hash, latest);
    }
    openEditMarkdown(floor, c, read?.markdown ?? `# ${c.title}\n`, (ops) => apply(ops, 'Updating Markdown'));
  }
  function shown(by: string, id: string) {
    if (cardId() === id) return;
    if (notice) clearTimeout(notice.timer);
    notice = {
      by,
      card: id,
      timer: window.setTimeout(() => {
        notice = null;
        paintBars();
      }, 15_000),
    };
    paintBars();
  }
  return {
    paintHeader,
    paintBars,
    newCanvas,
    addCard,
    shown,
    dispose() {
      if (notice) clearTimeout(notice.timer);
    },
  };
}
