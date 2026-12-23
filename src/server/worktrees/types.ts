export type WorktreeRef = { path?: string; branch: string; base?: string; made?: string };
export type SentHome = { error?: string; note?: string };
export type WorktreeStart =
  | 'main'
  /** The latest of the branch the project's checkout is on. */
  | 'checkout'
  /** A commit someone picked (a lead's HEAD, say), and the branch it's on, which its pull request targets. */
  | { commit: string; branch?: string };
export type Freshened = { switchedFrom?: string; kept?: string; branch?: string; main?: string };
export type WorktreeOwnership = { branch: string; existing: string[]; createdAt: number; reflog?: string };
export type ListedWorktree = { path: string; branch?: string; head: string };
