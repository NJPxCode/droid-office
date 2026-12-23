import { type DroidPendingGroup, readDroidPending } from '../../../shared/droid-queue';
import type { ClientMsg } from '../../../shared/protocol';
import { type PendingPanelItem, ThreadQueue } from '../../../shared/thread-queue';
import { h } from '../dom';
import { icon } from '../icons';
import { localQueues, type ThreadContext } from './types';
export type QueuePanelDeps = { ctx: ThreadContext; screen: (() => readonly string[] | undefined) | undefined; onEditMessage: (text: string) => void; updateControls: () => void };
export type QueuePanelController = { element: HTMLElement; busy: () => boolean; sequence: () => number; recordSent: (text: string, hasImage: boolean, after: number, group?: DroidPendingGroup) => void; paint: () => void };
export function mountQueuePanel(deps: QueuePanelDeps): QueuePanelController {
  const { ctx, screen } = deps;
  let queueKey = '';
  let queueActionBusy = false;
  const expanded = new Set<string>();
  let savedQueue: unknown;
  try {
    savedQueue = JSON.parse(sessionStorage.getItem(ctx.opts.queueKey) ?? 'null');
  } catch {}
  const queued = localQueues.get(ctx.opts.queueKey) ?? new ThreadQueue(savedQueue);
  const queuedBox = h('div.wt-queued', { hidden: true, role: 'region', 'aria-label': 'Pending messages' });
  const persistLocal = () => {
    if (queued.pending.length) localQueues.set(ctx.opts.queueKey, queued);
    else localQueues.delete(ctx.opts.queueKey);
    try {
      const value = queued.pending.length ? JSON.stringify(queued) : null;
      if (sessionStorage.getItem(ctx.opts.queueKey) === value) return;
      if (value !== null) sessionStorage.setItem(ctx.opts.queueKey, value);
      else sessionStorage.removeItem(ctx.opts.queueKey);
    } catch {}
  };
  const queueAction = async (action: 'promote' | 'delete' | 'clear', item?: { key: string; index: number; group: DroidPendingGroup; text?: string }) => {
    if (queueActionBusy || !ctx.connected() || ctx.cloud) return '';
    void ((queueActionBusy = true), deps.updateControls());
    let why: string | undefined;
    try {
      const worker = ctx.worker();
      const msg = { t: 'worker.queue', id: worker.id, workerId: worker.id, action, ...(item ? { index: item.index, group: item.group, ...(item.text ? { text: item.text } : {}) } : {}) } as unknown as ClientMsg;
      why = await ctx.opts.send(msg);
      if (!why) {
        if (action === 'clear') void (queued.clear(), expanded.clear());
        else if (action === 'delete' && item) queued.removeKey(item.key);
        else if (action === 'promote' && item) queued.promoteKey(item.key);
        persistLocal();
      }
    } finally {
      queueActionBusy = false;
    }
    return ctx.setTold(why ?? ''), (queueKey = ''), paint(), deps.updateControls(), why;
  };
  const clearQueue = () => void queueAction('clear');
  const paint = () => {
    queued.sync(ctx.worker().sessionId, ctx.history.entries);
    const rows = screen?.();
    const pending = rows ? readDroidPending(rows) : undefined;
    const panel = queued.panel(pending);
    persistLocal();
    const steeringTotal = panel.steering.length + panel.moreSteering;
    const queuedTotal = panel.queued.length + panel.moreQueued;
    const total = steeringTotal + queuedTotal;
    const hasBoth = steeringTotal > 0 && queuedTotal > 0;
    const canClear = ctx.connected() && !ctx.cloud && total > 0;
    const liveKeys = new Set([...panel.steering, ...panel.queued].map((m) => m.key));
    for (const k of expanded) if (!liveKeys.has(k)) expanded.delete(k);
    const key = JSON.stringify([panel, canClear, queueActionBusy, [...expanded]]);
    if (key === queueKey) return;
    void ((queueKey = key), (queuedBox.hidden = total === 0));
    if (!total) {
      queuedBox.replaceChildren();
      return;
    }
    const clearButton = () => (canClear ? h('button.wt-queue-clear', { type: 'button', title: 'Clear all pending messages', disabled: queueActionBusy, onclick: clearQueue }, 'Clear all') : null);
    const renderRow = (item: PendingPanelItem) => {
      const { group, index } = item;
      const isExpanded = expanded.has(item.key);
      const isExpandable = item.text.includes('\n') || item.text.length > 96;
      const imageOnly = (item.hasImage && !item.text) || (!item.key.startsWith('sent:') && /^Image 1: (?:\/|[A-Za-z]:[\\/]).+/.test(item.text));
      const target = { key: item.key, index, group, ...(!item.preview && item.text ? { text: item.text } : {}) };
      const meta: string[] = [];
      if (item.hasImage && item.text) meta.push('Image');
      if (item.more > 0) meta.push(`+${item.more} line${item.more === 1 ? '' : 's'}`);
      else if (item.preview) meta.push('Shortened');
      const iconBtn = (label: string, glyph: 'pencil' | 'x', cls: string, onclick: () => void) => h(`button.wt-queue-action${cls}`, { type: 'button', 'aria-label': label, title: label, disabled: queueActionBusy, onclick }, icon(glyph, 12));
      const promoteBtn =
        group === 'queued' && !imageOnly
          ? h(
              'button.wt-queue-action.wt-queue-promote',
              { type: 'button', 'aria-label': 'Steer now', title: 'Promote to steering (send at next step)', disabled: queueActionBusy, onclick: () => void queueAction('promote', target) },
              icon('arrowUp', 12),
              h('span.wt-queue-action-label', {}, 'Steer'),
            )
          : null;
      const actions =
        ctx.cloud || imageOnly
          ? null
          : h(
              'div.wt-queue-actions',
              {},
              promoteBtn,
              !item.preview && !item.hasImage
                ? iconBtn(
                    'Edit message',
                    'pencil',
                    '',
                    () =>
                      void void queueAction('delete', target).then((why) => {
                        if (why) return;
                        deps.onEditMessage(item.text);
                      }),
                  )
                : null,
              iconBtn(group === 'steering' ? 'Remove steering message' : 'Remove queued message', 'x', '.wt-queue-remove', () => void queueAction('delete', target)),
            );
      const textEl = h(
        'div.wt-queue-text',
        {
          title: item.text || 'Image attached',
          ...(isExpandable
            ? {
                role: 'button',
                tabindex: 0,
                'aria-expanded': String(isExpanded),
                onclick: () => {
                  if (expanded.has(item.key)) expanded.delete(item.key);
                  else expanded.add(item.key);
                  paint();
                },
                onkeydown: (e: Event) => {
                  if (e instanceof KeyboardEvent && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    if (expanded.has(item.key)) expanded.delete(item.key);
                    else expanded.add(item.key);
                    paint();
                  }
                },
              }
            : {}),
        },
        item.text || 'Image attached',
      );
      const marker = group === 'steering' ? h('span.wt-queue-marker.is-steering', { 'aria-hidden': 'true' }) : h('span.wt-queue-marker.is-queued', { 'aria-hidden': 'true' }, String(index));
      return h(
        `div.wt-queued-message.is-${group}${isExpanded ? '.is-expanded' : ''}`,
        { 'data-queued': item.key, 'data-group': group },
        marker,
        h('div.wt-queue-body', {}, textEl, meta.length ? h('div.wt-queue-meta', {}, ...meta.map((tag) => h('span.wt-queue-tag', {}, tag))) : null),
        actions,
      );
    };
    const section = (group: DroidPendingGroup, rowsInGroup: PendingPanelItem[], moreCount: number, showClear: boolean) => {
      const groupTotal = rowsInGroup.length + moreCount;
      if (!groupTotal) return null;
      const isSteering = group === 'steering';
      const title = isSteering ? 'Steering' : 'Queued';
      const timing = isSteering ? 'Next step' : 'After turn';
      return h(
        `section.wt-queue-group.is-${group}`,
        { 'aria-label': isSteering ? 'Steering messages' : 'Queued messages' },
        h(
          'div.wt-queue-heading',
          {},
          h('span.wt-queue-badge', {}, icon(isSteering ? 'bolt' : 'clock', 12), h('span.wt-queue-title', {}, title), h('span.wt-queue-count', {}, String(groupTotal))),
          h('span.wt-queue-timing', {}, timing),
          showClear ? clearButton() : null,
        ),
        h('div.wt-queue-list', {}, ...rowsInGroup.map(renderRow)),
        moreCount > 0 ? h('div.wt-queued-more', {}, `+${moreCount} more ${group}`) : null,
      );
    };
    const summary = hasBoth ? `${steeringTotal} steering · ${queuedTotal} queued` : '';
    queuedBox.replaceChildren(
      ...[
        section('steering', panel.steering, panel.moreSteering, !hasBoth),
        section('queued', panel.queued, panel.moreQueued, !hasBoth),
        hasBoth ? h('div.wt-queued-foot', {}, h('span.wt-queue-summary', {}, summary), clearButton()) : null,
      ].filter((node): node is HTMLElement => !!node),
    );
  };
  return { element: queuedBox, busy: () => queueActionBusy, sequence: () => queued.sequence, recordSent: (text, hasImage, after, group = 'queued') => void (queued.sent(text, hasImage, after, Date.now(), group), persistLocal()), paint };
}
