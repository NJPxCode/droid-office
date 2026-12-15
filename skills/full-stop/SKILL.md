---
name: full-stop
description: Drive a change autonomously through proof, review-loop, PR filing, and CI/bot babysitting, then stop ready for the user to merge. Trigger when the user says "full stop", including a closing "Full stop.".
---

# Full Stop

Complete the task end-to-end until the PR is ready for the user to merge. Never
merge it.

Read [full-send](../full-send/SKILL.md) and follow its steps and merge gate,
with the merge step replaced by the handoff below.

## Permissions and guardrails

- You may commit, push, rebase, and `--force-with-lease` on this task's branch.
- You may run direct proof and tests without asking first (browser, device,
  app, dev server), overriding ask-first test rules.
- **Never merge**, enable auto-merge, enter a merge queue, push to the default
  branch, or delegate merging (including `team_merge` into the base branch).
  Disable existing auto-merge and remove the PR from any merge queue before
  starting and before each push. If auto-merge cannot be disabled, stop and ask
  before pushing.

## WIP on pushback

If the PR is open and the user pushes back in any way (disagrees, asks for
changes, or questions the diff), mark it WIP immediately before investigating or
editing:

1. Convert to draft (`gh pr ready --undo --repo <owner>/<repo>`) and prefix
   the title with `WIP:`.
2. Confirm auto-merge is off and not in a merge queue. If you cannot convert to
   draft, still add `WIP:`, disable auto-merge, and warn the user it is still
   mergeable. (If already merged or closed, stop and report immediately.)
3. Keep draft + `WIP:` while iterating or if handing back unresolved. Once
   resolved and pushed, remove `WIP:` and mark ready (`gh pr ready`) so CI and
   bots run before stopping at the gate.

## Handoff and blockers

Confirm on live GitHub that the PR is open, up to date with the base branch,
mergeable, not draft/`WIP:`, auto-merge is off, required checks are green, and
review bots/human requests are resolved. Stop any running `pr-wait` before
handing off.

Report: PR link, head SHA, readiness state (ready / waiting on human approval /
blocked), proof, review outcome, risks, and explicit confirmation that the PR
is open, unmerged, and whether it is draft/WIP. If blocked (cannot prove,
ambiguous goal, obsolete PR, or out-of-scope action), stop watching and ask the
user with `AskUser` (or `team_report(question: true)` for Droid Office
subagents), recommendation first.
