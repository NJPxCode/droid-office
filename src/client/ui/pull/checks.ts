import { clock, type RunState } from '../../../shared/pipelines';
import type { GhCheck } from '../../../shared/protocol';
import { h } from '../dom';
import { icon } from '../icons';
import { runIcon } from '../svg/forge';

const order: GhCheck['state'][] = ['fail', 'pending', 'pass', 'skip'];
const labels = { fail: 'failed', pending: 'pending', pass: 'passed', skip: 'skipped' };
const marks: Record<GhCheck['state'], RunState> = { fail: 'failure', pending: 'pending', pass: 'success', skip: 'skipped' };
const results: Record<string, string> = {
  IN_PROGRESS: 'running',
  QUEUED: 'queued',
  WAITING: 'waiting',
  CANCELLED: 'cancelled',
  TIMED_OUT: 'timed out',
  ACTION_REQUIRED: 'action required',
  STARTUP_FAILURE: 'startup failure',
  NEUTRAL: 'neutral',
  STALE: 'stale',
};
function counts(checks: GhCheck[]) {
  return order.map((state) => ({ state, count: checks.filter((c) => c.state === state).length })).filter((x) => x.count);
}
export function checksJump(checks: GhCheck[], reveal: () => void) {
  const groups = counts(checks);
  const bar = h('span.gh-check-bar', { 'aria-hidden': 'true' });
  for (const { state, count } of groups) {
    const part = h('span', { class: state });
    part.style.flexGrow = String(count);
    bar.append(part);
  }
  return h(
    'button.gh-check-jump',
    { type: 'button', onclick: reveal, title: 'Show all checks' },
    bar,
    h('span.gh-check-totals', {}, ...groups.map(({ state, count }) => h('span', {}, runIcon(marks[state], 14), `${count} ${labels[state]}`)), icon('chevron', 14)),
  );
}
function checkRow(c: GhCheck) {
  const mark = c.result === 'IN_PROGRESS' ? 'running' : c.result === 'CANCELLED' ? 'cancelled' : marks[c.state];
  const label = results[c.result ?? ''] ?? labels[c.state];
  const name = h('span.gh-check-name', { title: c.workflow ? `${c.workflow} / ${c.name}` : c.name }, c.workflow ? h('span.gh-workflow', {}, c.workflow, ' / ') : null, c.name);
  const url = c.url && /^https?:\/\//i.test(c.url) ? c.url : undefined;
  return h(
    'li',
    {},
    h(
      url ? 'a.gh-check-row' : 'div.gh-check-row',
      { href: url, target: url ? '_blank' : undefined, rel: url ? 'noopener noreferrer' : undefined },
      runIcon(mark),
      name,
      h('span.gh-check-time', {}, c.durationMs != null ? clock(c.durationMs) : ''),
      h('span.gh-check-result', { class: c.state }, label),
      url ? icon('external', 13) : null,
    ),
  );
}
export function checksList(checks: GhCheck[], expanded = true) {
  const sorted = [...checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const summary = counts(checks)
    .map(({ state, count }) => `${count} ${labels[state]}`)
    .join(' · ');
  return h('details.gh-check-panel', { open: expanded }, h('summary', {}, icon('chevron', 15), h('strong', {}, 'Checks'), h('span', {}, summary)), h('ul.gh-checks', {}, ...sorted.map(checkRow)));
}
