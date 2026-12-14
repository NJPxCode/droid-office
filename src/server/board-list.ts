import type { GhIssue, GhLabel, GhPull, GhState } from '../shared/protocol.js';
import { type BoardListener, Relabels } from './forge.js';
const LABELS_MS = 60_000;
const REFRESH_MS = 90_000;
const CLOSE_AGAIN_MS = 3_000;
export type BoardSource = { listIssues(): Promise<GhIssue[]>; listPulls(): Promise<GhPull[]>; listLabels(): Promise<GhLabel[]>; applyLabels(kind: 'issue' | 'pull', n: number, add: string[], remove: string[]): Promise<GhLabel[]> };
export function priorityRank(labels: { name: string }[]): number {
  let best = 4;
  for (const { name } of labels) {
    const n = name.toLowerCase().trim();
    const p = /^p([0-3])$/.exec(n) ?? /^priority\W*p?([0-3])$/.exec(n);
    let rank = p ? Number(p[1]) : 4;
    if (!p && (n.includes('priority') || /^(critical|urgent|blocker)$/.test(n)))
      if (/critical|urgent|blocker|highest/.test(n)) rank = 0;
      else if (/high/.test(n)) rank = 1;
      else if (/medium|\bmed\b|normal|moderate/.test(n)) rank = 2;
      else if (/low|minor/.test(n)) rank = 3;
    best = Math.min(best, rank);
  }
  return best;
}
export class BoardList {
  issues: GhState<GhIssue> = { items: [], fetchedAt: 0, loading: false };
  pulls: GhState<GhPull> = { items: [], fetchedAt: 0, loading: false };
  private timer?: NodeJS.Timeout;
  private labelList?: { at: number; list: Promise<GhLabel[]> };
  private relabeled = new Relabels();
  constructor(
    private source: BoardSource,
    private onIssues: BoardListener<GhIssue>,
    private onPulls: BoardListener<GhPull>,
  ) {}
  start() {
    void (void this.refresh(), (this.timer = setInterval(() => void this.refresh(), REFRESH_MS)));
  }
  stop() {
    clearInterval(this.timer);
  }
  async refresh() {
    await Promise.all([this.refreshIssues(), this.refreshPulls()]);
  }
  refreshOne(kind: 'issue' | 'pull'): Promise<void> {
    return kind === 'issue' ? this.refreshIssues() : this.refreshPulls();
  }
  repoLabels(): Promise<GhLabel[]> {
    if (!this.labelList || Date.now() - this.labelList.at > LABELS_MS) {
      const list = this.source.listLabels();
      void ((this.labelList = { at: Date.now(), list }), list.catch(() => this.labelList?.list === list && (this.labelList = undefined)));
    }
    return this.labelList.list;
  }
  async setLabels(kind: 'issue' | 'pull', n: number, add: string[], remove: string[]): Promise<{ labels?: GhLabel[]; error?: string }> {
    let now: GhLabel[];
    try {
      now = await this.source.applyLabels(kind, n, add, remove);
    } catch (err) {
      return void this.refreshOne(kind), { error: (err as Error).message };
    }
    const at = Date.now();
    this.relabeled.set(kind, n, now, at);
    if (kind === 'issue') {
      void ((this.issues = { ...this.issues, items: this.relabeled.apply('issue', this.issues.items, at).sort((a, b) => priorityRank(a.labels) - priorityRank(b.labels)) }), this.onIssues(this.issues));
      void this.refreshIssues();
    } else void ((this.pulls = { ...this.pulls, items: this.relabeled.apply('pull', this.pulls.items, at) }), this.onPulls(this.pulls), void this.refreshPulls());
    return { labels: now };
  }
  closed(kind: 'issue' | 'pull', n: number): void {
    const refresh = () => this.refreshOne(kind);
    void refresh().then(() => {
      if ((kind === 'issue' ? this.issues : this.pulls).items.some((i) => i.number === n && i.state === 'OPEN')) setTimeout(() => void refresh(), CLOSE_AGAIN_MS);
    });
  }
  private async refreshIssues() {
    if (this.issues.loading) return;
    void ((this.issues = { ...this.issues, loading: true }), this.onIssues(this.issues));
    const asked = Date.now();
    try {
      const items = this.relabeled.apply('issue', await this.source.listIssues(), asked);
      void (items.sort((a, b) => priorityRank(a.labels) - priorityRank(b.labels)), (this.issues = { items, fetchedAt: Date.now(), loading: false }));
    } catch (err) {
      this.issues = { ...this.issues, loading: false, error: (err as Error).message, fetchedAt: Date.now() };
    }
    this.onIssues(this.issues);
  }
  private async refreshPulls() {
    if (this.pulls.loading) return;
    void ((this.pulls = { ...this.pulls, loading: true }), this.onPulls(this.pulls));
    const asked = Date.now();
    try {
      const items = this.relabeled.apply('pull', await this.source.listPulls(), asked);
      this.pulls = { items, fetchedAt: Date.now(), loading: false };
    } catch (err) {
      this.pulls = { ...this.pulls, loading: false, error: (err as Error).message, fetchedAt: Date.now() };
    }
    this.onPulls(this.pulls);
  }
}
