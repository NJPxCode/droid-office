import { GUEST_AUDIT_PAGE_MAX, type GuestAuditEntry, type GuestAuditPage } from '../../../shared/guest-links';
import { h, timeAgo } from '../dom';
import { appendAudit, auditActionText, auditTargetText, refreshAudit } from '../guest-links-model';
import { emptyState } from '../kit';
import { call, type Fail } from './api';
const AUDIT_PAGE = 25;
export type ShareAuditListDeps = { floorId?: string; isDisposed: () => boolean; isStopped: () => boolean; finalFail: (r: Fail) => boolean };
export function createShareAuditList(deps: ShareAuditListDeps) {
  const auditList = h('ol.list.boxed.share-audit', { 'aria-label': 'Guest activity, newest first' });
  const auditMore = h('button.btn.sm.hidden', { type: 'button' }, 'Show older') as HTMLButtonElement;
  const auditNote = h('p.note.bad.hidden', { role: 'status' });
  let audit: GuestAuditEntry[] = [];
  let auditNext: string | undefined;
  let auditLoaded = false;
  const paint = () => {
    auditMore.classList.toggle('hidden', !auditNext);
    if (!audit.length) {
      auditList.replaceChildren(h('li.share-empty', {}, emptyState('🗒', auditLoaded ? 'No guest activity yet' : 'Loading guest activity…', auditLoaded ? 'Every change a guest makes shows up here, with the link it came from.' : undefined)));
      return;
    }
    auditList.replaceChildren(
      ...audit.map((e) => {
        const when = new Date(e.at);
        const until = e.until ? ` to ${new Date(e.until).toLocaleTimeString()}` : '';
        return h(
          'li.list-row.share-entry',
          {},
          h(
            'div.list-main',
            {},
            h('div.list-title.share-entry-title', {}, h('b', {}, auditActionText(e)), h('span.share-entry-target', {}, auditTargetText(e.target))),
            e.detail ? h('div.list-meta.share-entry-detail', { title: e.detail }, e.detail) : null,
            h('div.list-meta', {}, h('span.share-entry-link', { title: e.linkLabel }, e.linkLabel), ' · ', h('time', { datetime: e.at, title: `${when.toLocaleString()}${until}` }, `${timeAgo(e.at)} · ${when.toLocaleString()}`)),
          ),
        );
      }),
    );
  };
  const load = async (mode: 'refresh' | 'older') => {
    if (deps.floorId || deps.isDisposed() || deps.isStopped()) return;
    if (mode === 'older' && !auditNext) return;
    auditMore.disabled = true;
    const q = new URLSearchParams({ limit: String(Math.min(AUDIT_PAGE, GUEST_AUDIT_PAGE_MAX)) });
    if (mode === 'older' && auditNext) q.set('before', auditNext);
    const r = await call<GuestAuditPage>('GET', `/api/guest-links/audit?${q}`);
    auditMore.disabled = false;
    if (deps.isDisposed()) return;
    if (!r.ok) {
      if (!deps.finalFail(r)) void ((auditNote.textContent = `Could not read guest activity: ${r.error}`), auditNote.classList.remove('hidden'));
      return;
    }
    void (auditNote.classList.add('hidden'), (auditLoaded = true));
    if (mode === 'older') void ((audit = appendAudit(audit, r.data.entries)), (auditNext = r.data.next));
    else {
      const { entries, reset } = refreshAudit(audit, r.data.entries);
      audit = entries;
      if (reset) auditNext = r.data.next;
    }
    paint();
  };
  return auditMore.addEventListener('click', () => void load('older')), { auditList, auditMore, auditNote, paint, load };
}
