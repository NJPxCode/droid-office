import type { GhCloseReason, GhComment, GhIssue, GhIssueDetail, GhLabel, GhMergeMethod, GhPullDetail, GhPull, GhRepoInfo, GhState } from '../shared/protocol.js';
import type { Forge } from '../shared/floors.js';
export type PullRef = { number: number; url: string };
export type PullHost = {
  createPull(cwd: string, head: string, base: string | undefined, title: string, body: string): Promise<PullRef>;
  findOpenPull(branch: string, cwd: string): Promise<PullRef | undefined>;
  pullBody?(ref: PullRef, cwd: string): Promise<string>;
  setPullBody?(ref: PullRef, cwd: string, body: string): Promise<void>;
};
export type Board = PullHost & {
  readonly forge: Forge;
  issues: GhState<GhIssue>;
  pulls: GhState<GhPull>;
  stop(): void;
  refresh(): Promise<void>;
  repoInfo(): Promise<GhRepoInfo>;
  viewer(): Promise<string>;
  pullDetail(n: number): Promise<GhPullDetail>;
  pullDiff(n: number): Promise<string>;
  issueDetail(n: number): Promise<GhIssueDetail>;
  comment(kind: 'issue' | 'pull', n: number, body: string): Promise<{ comment?: GhComment; error?: string }>;
  merge(n: number, method: GhMergeMethod, deleteBranch: boolean, auto: boolean): Promise<string | undefined>;
  close(kind: 'issue' | 'pull', n: number, opts: { comment?: string; reason?: GhCloseReason; deleteBranch?: boolean }): Promise<string | undefined>;
  claim(issue: number): Promise<string | undefined>;
  repoLabels(): Promise<GhLabel[]>;
  setLabels(kind: 'issue' | 'pull', n: number, add: string[], remove: string[]): Promise<{ labels?: GhLabel[]; error?: string }>;
};
const NOT_GIT = 'This floor is a plain folder, not a git checkout, so it has no issues or pull requests';
const notGit = () => Promise.reject(new Error(NOT_GIT));
export class NoBoard implements Board {
  readonly forge = 'github' as const;
  issues: GhState<GhIssue> = { items: [], fetchedAt: Date.now(), loading: false };
  pulls: GhState<GhPull> = { items: [], fetchedAt: Date.now(), loading: false };
  stop(): void {
    // nothing runs
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
  repoInfo(): Promise<GhRepoInfo> {
    return notGit();
  }
  viewer(): Promise<string> {
    return Promise.resolve('');
  }
  pullDetail(): Promise<GhPullDetail> {
    return notGit();
  }
  pullDiff(): Promise<string> {
    return notGit();
  }
  issueDetail(): Promise<GhIssueDetail> {
    return notGit();
  }
  comment(): Promise<{ comment?: GhComment; error?: string }> {
    return Promise.resolve({ error: NOT_GIT });
  }
  merge(): Promise<string | undefined> {
    return Promise.resolve(NOT_GIT);
  }
  close(): Promise<string | undefined> {
    return Promise.resolve(NOT_GIT);
  }
  claim(): Promise<string | undefined> {
    return Promise.resolve(NOT_GIT);
  }
  repoLabels(): Promise<GhLabel[]> {
    return Promise.resolve([]);
  }
  setLabels(): Promise<{ labels?: GhLabel[]; error?: string }> {
    return Promise.resolve({ error: NOT_GIT });
  }
  createPull(): Promise<PullRef> {
    return notGit();
  }
  findOpenPull(): Promise<PullRef | undefined> {
    return Promise.resolve(undefined);
  }
}
export type BoardListener<T> = (s: GhState<T>) => void;
export class Relabels {
  private changed = new Map<string, { labels: GhLabel[]; at: number }>();
  set(kind: 'issue' | 'pull', n: number, labels: GhLabel[], at = Date.now()) {
    this.changed.set(`${kind}:${n}`, { labels, at });
  }
  apply<T extends GhIssue | GhPull>(kind: 'issue' | 'pull', items: T[], asked: number): T[] {
    return items.map((it) => {
      const key = `${kind}:${it.number}`;
      const r = this.changed.get(key);
      return !r ? it : r.at < asked ? (this.changed.delete(key), it) : { ...it, labels: r.labels };
    });
  }
}
