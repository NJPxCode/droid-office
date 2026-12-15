---
name: file-pr
description: Open or update a concise pull request that leads with the problem. Use when asked to file, open, or create a PR.
---

# File PR

Before filing, check whether a PR for this branch already exists. Review the
diff locally against the base branch to make sure its contents match the goal.
When `origin` is a fork, pass `--repo <owner>/<repo>` on every `gh` command.
In Droid Office, use the floor branch from `.droid-office/floor-branch.json`
when set, otherwise `origin/HEAD`.

PR titles usually become commit messages, so follow the repository's title
conventions. Look at recently merged PRs and Git history for examples. Prefer a
concise, human-readable title that explains why the change matters:

BAD

> ❌ perf(server): negotiate permessage-deflate on the websocket

GOOD

> ✅ perf(server): cut websocket frame size by 70%+ with gzipping

Open the description with a simple explanation of the problem based on the
user's original prompt, then briefly explain the solution. Do not lead with an
implementation inventory:

BAD

> ❌ Removed implicit workspace carry-over from every "new thread" entry point (cmd+n / cmd+shift+o, sidebar v1/v2 buttons, command palette). New threads inherit only the project from context; branch, worktree, and env mode always come from the configured defaults. Deleted buildContextualThreadOptions, startNewThreadInProjectFromContext, and the v1 sidebar's seed-context machinery.

GOOD

> ✅ My "new worktree" default was ignored when starting new threads on existing worktrees. Super unintuitive. Now your preferences always apply.

Include a brief Verification section stating how you proved the change (repro
command output, temporary test run before cleanup, scenario run, or
before/after captures). When no permanent test cleared the repo's bar, write
`Tests kept: none` and show the proof instead.

End the description with the model name and Droid surface that made the
changes: `Created with <model> in Droid Office.` inside Droid Office,
`Created with <model> in Factory Droid.` outside it. Include subagent models
that wrote part of the change. Use the human-readable model name reported by
Droid's runtime context or `team_models` rather than a raw slug. Treat models
reported by Droid as public by default; do not omit or replace a known model
name because it is newer than your training cutoff or unfamiliar. Use the Droid
surface name alone only when Droid does not expose a model identity, and never
substitute another model's name.

Before submission, check the title, description, quotes, and attachments for
secrets and private details. Write the body to a temp file and pass
`--body-file`. Open a ready PR so CI and review bots run; if `gh pr create`
fails because the GraphQL rate limit is used up, open it through REST with
`gh api repos/<owner>/<repo>/pulls -f title=... -f head=... -f base=... -F body=@<file>`.
In Droid Office, a subagent opening its own PR includes `prUrl` and
`pushedSha` in its `team_report`; a lead publishing from a subagent's pushed
branch can call `team_pr(worker: "<subagent>", title, body, base?)`.

Do not post a follow-up PR comment unless the user asked for one; when a
comment is needed, use the [leaving-pr-comments](../leaving-pr-comments/SKILL.md)
skill. If the user also asked to babysit it, continue with
[babysit-pr](../babysit-pr/SKILL.md).
