---
name: babysit-pr
description: Watch a GitHub pull request through CI and review bots and fix real findings. Use when asked to babysit, watch, or monitor a PR until green or ready.
---

# Babysit PR

## Waiting

Never write your own polling or `sleep` loop. Use one watcher per PR:
`scripts/pr-wait` beside this `SKILL.md` (when bundled by Droid Office,
`~/.factory/skills/babysit-pr/scripts/pr-wait`), run in the background via
`Execute` with `fireAndForget: true`; its exit wakes the session. Only the
session that owns the PR watches it. Review delegates (`review-loop`,
`council`) never watch PRs. Before handing off, asking the user, or stopping
early, stop a still-running `pr-wait` (`TaskStop` or `kill <pid>`). If a
wake needs no action, end your turn silently (never post "still waiting");
Droid Office subagents instead call `team_report(progress: true)` naming the
PR and head SHA before ending the turn while `pr-wait` runs.

```bash
pr-wait <pr> [--repo owner/name] [--until ready|green|any-change]
```

Exit 0 = ready/merged, 1 = needs action, 2 = bad input or lock held. Restart
after pushing. If watching fails on GitHub rate limits, check
`gh api rate_limit --jq .resources.graphql` and use REST endpoints
(`gh api repos/<owner>/<repo>/pulls/<n>` and
`.../commits/<sha>/check-runs`) when GraphQL is low.

## Reviews and CI

- Act only on checks and comments newer than the latest push. Verify every bot
  finding against the code before changing anything, and separate real breaks
  from CI flakes.
- Read `.macroscope/check-run-agents/*.md` if present before replying to
  Macroscope findings.
- CodeRabbit is advisory: fix real bugs it catches, but never wait for it or
  hold a merge on it.
- Dismiss false positives or low-value asks with a written reason and resolve
  the thread ([leaving-pr-comments](../leaving-pr-comments/SKILL.md), via
  `--body-file`).
- Keep the PR small: prove each fix, keep a permanent test only if it clears
  the repo's testing bar, and prefer deleting or narrowing code. If review
  fixes start growing the PR meaningfully, stop immediately and check with the
  user.

## Base branch and merge

- Run `git fetch` and check the base before calling the PR ready or merging
  (rebase if `BEHIND`, `DIRTY`, or new base commits touch this PR's files).
- If another PR makes this one obsolete, stop watching, report it, and ask
  before closing unless closure was authorized.
- Merge only if explicitly requested; re-verify the head and pass
  `--match-head-commit <sha>` so you never merge an unverified head. Once
  merged, follow the floor branch policy: return a switched shared floor
  checkout with `git fetch origin && git switch <floor>` (and
  `git merge --ff-only origin/<floor>` when `origin` has it), or stay on your
  task branch inside a dedicated worktree so optional auto-cleanup
  (`leaveOnMerge`) can run safely once you finish.
