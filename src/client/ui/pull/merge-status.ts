import type { GhCloseReason, GhIssue, GhMergeMethod, GhPull, GhPullDetail } from '../../../shared/protocol';
import type { Net } from '../../net';
import { store, words, workerForPull } from '../../state';
import { h, openModal } from '../dom';
import { field, toggle } from '../kit';
import { MERGE_KEY, closeWaiters, mergeWaiters, pref, savePref } from './api';
import type { IconName } from '../icons';
import { checksList } from './checks';
import { setNote } from './ui-helpers';
type MergePref = { method?: GhMergeMethod; deleteBranch?: boolean };
const METHOD_LABEL: Record<GhMergeMethod, string> = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' };
const GITLAB_METHOD_LABEL: Record<GhMergeMethod, string> = { squash: 'Squash and merge', merge: 'Merge', rebase: 'Rebase and merge' };
export const methodLabel = (m: GhMergeMethod): string => (store.project?.forge === 'gitlab' ? GITLAB_METHOD_LABEL : METHOD_LABEL)[m];
export function mergePref(methods: GhMergeMethod[]): { method: GhMergeMethod; deleteBranch: boolean } {
  const p = pref<MergePref>(MERGE_KEY, {});
  return { method: p.method && methods.includes(p.method) ? p.method : methods[0], deleteBranch: p.deleteBranch ?? true };
}
export type MergeStatus = { icon: IconName; text: string; cls: 'ok' | 'warn' | 'bad' | 'muted'; can: boolean; auto: boolean };
export const NOTE_TONE: Record<MergeStatus['cls'], 'good' | 'warn' | 'bad' | 'info'> = { ok: 'good', warn: 'warn', bad: 'bad', muted: 'info' };
export const conflicted = (d: GhPullDetail) => d.state === 'OPEN' && !d.isDraft && (d.mergeable === 'CONFLICTING' || d.mergeStateStatus === 'DIRTY');
export function mergeStatus(d: GhPullDetail): MergeStatus {
  const failing = d.checks.filter((c) => c.state === 'fail').length;
  const pending = d.checks.filter((c) => c.state === 'pending').length;
  if (d.state === 'MERGED') return { icon: 'fork', text: 'Merged.', cls: 'ok', can: false, auto: false };
  if (d.state === 'CLOSED') return { icon: 'x', text: 'Closed without merging.', cls: 'muted', can: false, auto: false };
  if (d.isDraft) return { icon: 'pencil', text: `This is still a draft. Mark it ready for review on ${words().site} before merging.`, cls: 'muted', can: false, auto: false };
  if (conflicted(d)) return { icon: 'alert', text: `This branch has conflicts with ${d.baseRefName} that must be resolved first.`, cls: 'bad', can: false, auto: false };
  if (d.mergeStateStatus === 'BEHIND') return { icon: 'branch', text: `The branch is behind ${d.baseRefName}, and this repo wants it up to date before merging.`, cls: 'warn', can: true, auto: true };
  if (d.mergeStateStatus === 'BLOCKED') {
    const why =
      d.reviewDecision === 'CHANGES_REQUESTED'
        ? 'changes were requested'
        : d.reviewDecision === 'REVIEW_REQUIRED'
          ? 'it needs an approving review'
          : d.blocked
            ? d.blocked
            : failing
              ? `${failing} check${failing > 1 ? 's are' : ' is'} failing`
              : pending
                ? 'required checks are still running'
                : 'a branch rule is not met yet';
    return { icon: 'alert', text: `Merging is blocked: ${why}.`, cls: 'bad', can: true, auto: true };
  }
  if (failing) return { icon: 'alert', text: `${failing} check${failing > 1 ? 's' : ''} failing. It can still be merged.`, cls: 'warn', can: true, auto: false };
  if (pending || d.mergeStateStatus === 'UNSTABLE') return { icon: 'clock', text: 'Checks are still running. It can be merged now, or once they pass.', cls: 'warn', can: true, auto: true };
  if (d.mergeStateStatus === 'UNKNOWN' || d.mergeable === 'UNKNOWN') return { icon: 'clock', text: `${words().site} is still working out whether this can merge. Refresh in a moment.`, cls: 'muted', can: true, auto: false };
  return { icon: 'check', text: `Ready to merge: no conflicts with ${d.baseRefName}.`, cls: 'ok', can: true, auto: false };
}
export function openMerge(it: GhPull, d: GhPullDetail, net: Net, handToWorker: () => void, onMerged: () => void) {
  const st = mergeStatus(d);
  const methods = d.repo.methods;
  let { method, deleteBranch } = mergePref(methods);
  let busy = false;
  const methodPick = h('select.select', { id: 'merge-method' }, ...methods.map((m) => h('option', { value: m }, methodLabel(m)))) as HTMLSelectElement;
  methodPick.value = method;
  const go = h('button.btn.primary', { type: 'button' });
  const autoToggle = toggle({ label: 'Merge automatically once the requirements pass', id: 'merge-auto', checked: st.auto && st.cls !== 'ok', onChange: () => renderMethods() });
  autoToggle.title = words().cli === 'glab' ? 'GitLab auto-merge: it merges once its pipeline and merge checks pass' : 'gh pr merge --auto (the repo must allow auto-merge)';
  const auto = autoToggle.input;
  const renderMethods = () => void (go.textContent = auto.checked ? 'Merge when ready' : methodLabel(method));
  methodPick.addEventListener('change', () => void ((method = methodPick.value as GhMergeMethod), savePref(MERGE_KEY, { method, deleteBranch }), renderMethods()));
  const delToggle = toggle({ label: `Delete ${it.headRefName} after merging`, id: 'merge-del', checked: deleteBranch, onChange: (on) => void ((deleteBranch = on), savePref(MERGE_KEY, { method, deleteBranch })) });
  const result = h('div.note.hidden');
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const worker = conflicted(d)
    ? h('button.btn.primary', { type: 'button', title: 'A new worker merges the base in, resolves the conflicts, then merges it the way picked above' }, 'New worker: fix conflicts & merge')
    : h('button.btn', { type: 'button', title: 'A worker fixes whatever is in the way, then merges' }, 'Hand to a worker');
  const el = h(
    'div.modal.gh-merge',
    { role: 'dialog', 'aria-label': `Merge ${words().pr} ${words().ref(it.number)}` },
    h('header', {}, h('div.titles', {}, h('h2', {}, `Merge ${words().ref(it.number)}`), h('p.sub', { title: it.title }, it.title))),
    h(
      'div.body.stack',
      {},
      h('p.gh-branches', {}, h('code', { title: it.headRefName }, it.headRefName), h('span', { 'aria-hidden': 'true' }, '→'), h('code', { title: it.baseRefName }, it.baseRefName)),
      h('div.note', { class: NOTE_TONE[st.cls] }, st.text),
      d.checks.length
        ? checksList(
            d.checks,
            d.checks.some((c) => c.state === 'fail' || c.state === 'pending'),
          )
        : null,
      field('Merge method', methodPick),
      h('div.stack.tight', {}, delToggle, st.auto ? autoToggle : null),
      result,
    ),
    h('footer', {}, h('span.grow', {}, st.can || conflicted(d) ? null : worker), cancel, conflicted(d) ? worker : go),
  );
  renderMethods();
  if (!st.can) go.disabled = true;
  const modal = openModal(el, { onClose: () => mergeWaiters.delete(it.number) });
  void (cancel.addEventListener('click', () => modal.close()), worker.addEventListener('click', () => void (modal.close(), handToWorker())));
  go.addEventListener('click', () => {
    if (busy) return;
    void ((busy = true), (go.disabled = true), setNote(result, 'info', h('span.spinner'), auto.checked && st.auto ? `Asking ${words().site} to merge it when ready…` : 'Merging…'));
    mergeWaiters.set(it.number, (msg) => {
      void (mergeWaiters.delete(it.number), (busy = false));
      if (msg.error) {
        void ((go.disabled = false), setNote(result, 'bad', msg.error));
        return;
      }
      void (modal.close(), onMerged());
    });
    net.send({ t: 'gh.merge', number: it.number, method, deleteBranch, auto: auto.checked && st.auto });
  });
  setTimeout(() => (st.can ? go : cancel).focus(), 30);
}
const REASON_LABEL: Record<GhCloseReason, string> = { completed: 'Completed', 'not planned': 'Not planned' };
export function openClose(kind: 'issue' | 'pull', it: GhIssue | GhPull, net: Net, onClosed: () => void) {
  const key = `${kind}:${it.number}`;
  const pull = kind === 'pull' ? (it as GhPull) : null;
  let reason: GhCloseReason = 'completed';
  let busy = false;
  const go = h('button.btn.danger', { type: 'button' });
  const reasons = h('div.seg', { role: 'radiogroup', 'aria-label': 'Why' });
  const renderReasons = () => {
    reasons.replaceChildren(
      ...(Object.keys(REASON_LABEL) as GhCloseReason[]).map((r) =>
        h('button.btn', { type: 'button', role: 'radio', 'aria-checked': String(r === reason), class: r === reason ? 'on' : '', onclick: () => ((reason = r), renderReasons()) }, REASON_LABEL[r]),
      ),
    );
    go.textContent = pull ? `Close ${words().pull}` : `Close as ${reason}`;
  };
  const comment = h('textarea.input', { rows: 4, placeholder: 'Why it is being closed, for the record', 'aria-label': 'Closing comment' }) as HTMLTextAreaElement;
  const delToggle = pull ? toggle({ label: `Delete ${pull.headRefName} too`, id: 'close-del' }) : null;
  const w = pull && workerForPull(store.workers.values(), pull);
  const result = h('div.note.hidden');
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const noun = pull ? words().pull : 'issue';
  const ref = pull ? words().ref(it.number) : `#${it.number}`;
  const askWhy = !pull && words().cli === 'gh';
  const el = h(
    'div.modal.sm.gh-merge',
    { role: 'dialog', 'aria-label': `Close ${noun} ${ref}` },
    h('header', {}, h('div.titles', {}, h('h2', {}, `Close ${pull ? words().pr : 'issue'} ${ref}`), h('p.sub', { title: it.title }, it.title))),
    h(
      'div.body.stack',
      {},
      pull ? h('p.gh-branches', {}, h('code', { title: pull.headRefName }, pull.headRefName), h('span', { 'aria-hidden': 'true' }, '→'), h('code', { title: pull.baseRefName }, pull.baseRefName)) : null,
      pull ? h('div.note.info', {}, `It won't be merged, and can be reopened on ${words().site} later.${w ? ` ${w.name} is still at a desk working on its branch.` : ''}`) : null,
      delToggle ?? (askWhy ? h('div.field', {}, h('label', {}, 'Reason'), reasons) : null),
      field('Comment (optional)', comment),
      result,
    ),
    h('footer', {}, h('span.grow'), cancel, go),
  );
  renderReasons();
  if (!pull && !askWhy) go.textContent = 'Close issue';
  const modal = openModal(el, { onClose: () => closeWaiters.delete(key) });
  cancel.addEventListener('click', () => modal.close());
  go.addEventListener('click', () => {
    if (busy) return;
    void ((busy = true), (go.disabled = true), setNote(result, 'info', h('span.spinner'), `Closing the ${noun}…`));
    closeWaiters.set(key, (msg) => {
      void (closeWaiters.delete(key), (busy = false));
      if (msg.error) {
        void ((go.disabled = false), setNote(result, 'bad', msg.error));
        return;
      }
      void (modal.close(), onClosed());
    });
    net.send({ t: 'gh.close', kind, number: it.number, comment: comment.value.trim() || undefined, reason: pull ? undefined : reason, deleteBranch: !!delToggle?.input.checked });
  });
  setTimeout(() => comment.focus(), 30);
}
