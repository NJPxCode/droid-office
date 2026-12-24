import { contextLabel, textSignature, threadLivePhase } from '../../../shared/thread-live';
import { thinkingSeconds, turnDuration } from '../../../shared/thread-status';
import { showOfficeTeam } from '../../team-thread';
import { h } from '../dom';
import { threadFileImageUrl } from '../file-preview';
import { setDisclosureOpen } from '../thread-diff-view';
import { threadMarkdown } from '../thread-markdown';
import { chevron } from './row-renderer';
import type { ThreadContext } from './types';
export type LiveStreamController = { element: HTMLElement; team: HTMLElement; paint: () => void; hide: () => void };
export function mountLiveStream(ctx: ThreadContext, userToggles: Map<string, boolean>): LiveStreamController {
  const streamNode = h('article.wt-stream', { 'data-entry': 'live:stream', hidden: true });
  const team = h('section.wt-live-team', { 'aria-label': 'Team activity', hidden: true });
  let previousTeam: ThreadContext['activeTeam'] | undefined;
  let thoughts: { since: number; text: string; done?: boolean }[] = [];
  const landed = (text: string) => {
    const mine = textSignature(text).slice(0, 80);
    const entries = ctx.history.entries;
    for (let i = entries.length - 1; i >= 0 && !(entries[i].role === 'user' && entries[i].kind === 'text'); i--) {
      const entry = entries[i];
      if (entry.kind !== 'thinking') continue;
      const theirs = textSignature(entry.text ?? '');
      if (theirs.startsWith(mine) || mine.startsWith(theirs.slice(0, 80))) return true;
    }
    return false;
  };
  const paint = () => {
    const liveView = ctx.liveView();
    const active = ctx.active();
    const connected = ctx.connected();
    const stream = liveView?.stream;
    const current = !!liveView && !ctx.history.historical && (liveView.after === undefined || liveView.after === ctx.history.entries.at(-1)?.id);
    const pendingTools = active && connected && current ? (liveView?.tools.filter((tool) => !tool.id && tool.session) ?? []) : [];
    const rows = ctx.history.rows;
    const tail = rows.at(-1);
    const liveRow = tail?.kind === 'activity' && tail.live ? tail : undefined;
    const phase = active && connected && current && liveView.status !== 'idle' ? threadLivePhase(liveView, liveRow?.running ? { label: liveRow.running, more: liveRow.runningMore ?? 0 } : undefined) : undefined;
    team.hidden = !ctx.activeTeam.length || !showOfficeTeam(active && connected && !ctx.history.historical, ctx.worker().status === 'needs_input' || !ctx.opts.question.hidden, phase);
    if (previousTeam !== ctx.activeTeam) {
      previousTeam = ctx.activeTeam;
      team.replaceChildren();
      if (previousTeam.length) team.append(h('div.wt-team-heading', {}, 'Team activity'));
      for (const member of previousTeam)
        team.append(h('div.wt-live-teammate', { 'data-worker': member.id }, h('span.wt-team-name', { title: member.name }, member.name), h('span.wt-team-activity', { title: member.activity }, member.activity)));
    }
    const showStream = active && connected && current && liveView?.status !== 'idle' && !!stream;
    const headed = rows.some((row) => row.kind === 'activity' && row.turn?.current && row.turn.first);
    const showStatus = team.hidden && !!phase?.line && !(phase.kind === 'working' && headed);
    const statusLabel = showStatus ? phase?.label : undefined;
    const isRetry = phase?.kind === 'operation' && /retry|error|fail/i.test(phase.label);
    const statusMore = phase?.more ?? 0;
    const statusSince = !headed ? liveView?.turnStartedAt : undefined;
    const holding = active && connected && current && liveView.status !== 'idle';
    const inHeader = ctx.opts.contextInHeader && ctx.viewPrefs().showContext && ctx.worker().contextPercent !== undefined;
    const context = holding && phase?.kind !== 'blocked' ? contextLabel(liveView.context, inHeader ? undefined : liveView.contextPercent) : undefined;
    const thinkingNow = holding && showStream && stream?.kind === 'thinking' ? stream : undefined;
    if (!holding) thoughts = [];
    if (thinkingNow) {
      const known = thoughts.find((thought) => thought.since === thinkingNow.since);
      if (known) known.text = thinkingNow.text;
      else thoughts.push({ since: thinkingNow.since, text: thinkingNow.text });
    }
    for (const thought of thoughts) if (thought.since !== thinkingNow?.since) thought.done = true;
    thoughts = thoughts.filter((thought) => !thought.done || (thought.text.trim() && !landed(thought.text)));
    const settled = ctx.viewPrefs().thinking === 'hidden' ? [] : thoughts.filter((thought) => thought.done);
    void ((streamNode.hidden = !showStream && !pendingTools.length && !showStatus && !settled.length && !context), (streamNode.className = streamNode.hidden ? 'wt-stream' : 'wt-entry assistant text wt-stream'));
    if (streamNode.hidden) return;
    const shared = ctx.opts.sharedView;
    const prefs = ctx.viewPrefs();
    const thinkingHidden = prefs.thinking === 'hidden';
    const occurrences = new Map<string, number>();
    const pendingKeys = shared
      ? pendingTools.map((tool) => {
          const identity = JSON.stringify([tool.session, tool.name, tool.startedAt]);
          const occurrence = occurrences.get(identity) ?? 0;
          return occurrences.set(identity, occurrence + 1), `pending:${identity}:${occurrence}`;
        })
      : [];
    const structureKey = JSON.stringify([
      settled.map((thought) => thought.since),
      showStream ? [stream?.kind, stream?.since] : undefined,
      shared ? pendingKeys : pendingTools.map((tool) => [tool.name, tool.output, tool.more]),
      showStatus ? [statusLabel, isRetry, statusSince, statusMore] : undefined,
      context,
      thinkingHidden,
    ]);
    const textKey = showStream && stream ? stream.text : '';
    const renderLiveMarkdown = (textVal: string, msgId: string) => {
      const author = ctx.worker();
      return threadMarkdown(textVal, {
        key: `live:${msgId}`,
        streaming: true,
        onOpenPath: ctx.onOpenPathFor(author),
        ...(ctx.canOpenFiles(author) ? { imageUrl: (path: string) => threadFileImageUrl({ floor: ctx.opts.floor ?? '', workerId: author.id, path }) } : {}),
      });
    };
    if (streamNode.dataset.liveStructure !== structureKey) {
      streamNode.dataset.liveStructure = structureKey;
      const existing = shared ? new Map([...streamNode.children].map((node) => [(node as HTMLElement).dataset.liveKey, node as HTMLElement])) : undefined;
      const children: HTMLElement[] = [];
      const keepLive = (key: string, build: () => HTMLElement) => {
        const reused = existing?.get(key);
        if (reused) existing?.delete(key);
        const node = reused ?? build();
        if (shared) node.dataset.liveKey = key;
        children.push(node);
      };
      for (const thought of settled) {
        const key = `live-thought:${thought.since}`;
        keepLive(key, () => {
          const label = 'Thought';
          const summary = h('summary', { 'aria-label': `Expand ${label}` }, h('span.wt-thought-label', {}, label), chevron());
          const details = h('details.wt-thinking.wt-live-thinking', { 'data-disclosure': key, 'data-settled': '' }, summary, h('div.wt-thinking-text', {}, renderLiveMarkdown(thought.text, `thinking:${thought.since}`)));
          details.addEventListener('toggle', () => summary.setAttribute('aria-label', `${details.open ? 'Collapse' : 'Expand'} ${label}`));
          return setDisclosureOpen(details, userToggles.get(key) ?? (prefs.thinking === 'open' && !shared));
        });
      }
      if (showStream && stream) {
        const time = h('span.wt-live-time.wt-thought-duration', { 'data-since': stream.since }, `for ${thinkingSeconds(Date.now() - (liveView?.skew ?? 0) - stream.since)}`);
        const key = `live-thought:${stream.since}`;
        keepLive(`thinking:${stream.since}:${thinkingHidden}`, () =>
          setDisclosureOpen(
            h(
              'details.wt-thinking.wt-live-thinking',
              { class: thinkingHidden ? 'is-textless' : '', ...(thinkingHidden ? {} : { 'data-disclosure': key }) },
              h('summary', {}, h('span.wt-thought-label.wt-shimmer', {}, 'Thinking'), time, chevron()),
              thinkingHidden ? null : h('div.wt-thinking-text', {}, renderLiveMarkdown(stream.text, `thinking:${stream.since}`)),
            ),
            !thinkingHidden && (userToggles.get(key) ?? !shared),
          ),
        );
      }
      for (const [i, tool] of pendingTools.entries()) {
        const line = [h('span.spinner', { 'aria-hidden': 'true' }), h('span.wt-live-tool-name', {}, tool.name), h('span.wt-live-time', { 'data-since': tool.startedAt }, thinkingSeconds(Date.now() - (liveView?.skew ?? 0) - tool.startedAt))];
        const output = tool.output ? h('pre.wt-live-tool-output', {}, tool.output) : null;
        const more = tool.more ? h('span.wt-live-tool-more', {}, `... ${tool.more} more`) : null;
        if (shared) {
          const key = pendingKeys[i];
          keepLive(key, () =>
            setDisclosureOpen(
              h(
                'details.wt-reply.wt-pending-tool',
                { 'data-disclosure': key },
                h('summary.wt-live-tool', {}, ...line, chevron()),
                h('pre.wt-live-tool-output'),
                h('span.wt-live-tool-more'),
                h('span.wt-live-tool-more.wt-pending-empty', {}, 'Waiting for output…'),
              ),
              userToggles.get(key) ?? false,
            ),
          );
        } else children.push(h('div.wt-live-tool', {}, ...line, output, more));
      }
      if (showStatus && statusLabel) {
        const timeEl = statusSince !== undefined ? h('span.wt-live-time.wt-turn-time', { 'data-since': statusSince, 'aria-hidden': 'true' }, turnDuration(Date.now() - (liveView?.skew ?? 0) - statusSince)) : null;
        const label = phase?.kind === 'working' && timeEl ? [h('span.wt-live-label.wt-shimmer', {}, 'Working for '), timeEl] : [h('span.wt-live-label.wt-shimmer', {}, statusLabel), timeEl];
        keepLive(`status:${statusLabel}:${isRetry}:${statusSince ?? ''}:${statusMore}`, () =>
          h(
            'div.wt-live-status',
            { class: isRetry ? 'is-retry' : '' },
            h('span.wt-live-glyph', { 'aria-hidden': 'true' }, '✳'),
            h('span.wt-live-phase', { role: 'status', 'aria-live': 'polite' }, ...label.slice(0, 1)),
            ...label.slice(1),
            statusMore ? h('span.wt-live-more', {}, `+${statusMore} running`) : null,
          ),
        );
      }
      if (context) keepLive(`context:${context}`, () => h('div.wt-live-context', {}, context));
      if (existing) {
        const focus = document.activeElement;
        for (const node of existing.values()) node.remove();
        let next = streamNode.firstElementChild;
        for (const child of children)
          if (child === next) next = next.nextElementSibling;
          else streamNode.insertBefore(child, next);
        if (focus instanceof HTMLElement && document.activeElement !== focus && streamNode.contains(focus)) focus.focus({ preventScroll: true });
      } else streamNode.replaceChildren(...children);
    }
    if (streamNode.dataset.liveText !== textKey && showStream && stream) {
      streamNode.dataset.liveText = textKey;
      const body = streamNode.querySelector<HTMLElement>('.wt-live-thinking:not([data-settled]) > .wt-thinking-text');
      if (body) body.replaceChildren(renderLiveMarkdown(stream.text, `thinking:${stream.since}`));
    }
    if (shared)
      streamNode.querySelectorAll('.wt-pending-tool').forEach((node, i) => {
        const tool = pendingTools[i];
        const output = node.querySelector<HTMLElement>('.wt-live-tool-output')!;
        const more = node.querySelector<HTMLElement>('.wt-live-tool-more')!;
        const waiting = node.querySelector<HTMLElement>('.wt-pending-empty')!;
        const text = tool.output ?? '';
        const tail = tool.more ? `... ${tool.more} more` : '';
        if (output.textContent !== text) output.textContent = text;
        if (more.textContent !== tail) more.textContent = tail;
        void ((output.hidden = !text), (more.hidden = !tail), (waiting.hidden = Boolean(text || tail)));
      });
    for (const el of streamNode.querySelectorAll<HTMLElement>('.wt-live-time[data-since]')) {
      const since = Number(el.dataset.since);
      const ms = Date.now() - (liveView?.skew ?? 0) - since;
      const text = el.classList.contains('wt-thought-duration') ? `for ${thinkingSeconds(ms)}` : el.classList.contains('wt-turn-time') ? turnDuration(ms) : thinkingSeconds(ms);
      if (el.textContent !== text) el.textContent = text;
    }
  };
  return { element: streamNode, team, paint, hide: () => void ((streamNode.hidden = true), (team.hidden = true)) };
}
