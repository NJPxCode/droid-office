# Issues, pull requests and Actions

The 3D office shows a project's issues, pull requests and workflow runs. The conversation and merge dialog show individual checks, separately from whether the branch can merge.

## Sub-features

- `forge-boards`: filter cards, inspect their labels and preview an issue comment.
- `forge-checks`: inspect the check summary and individual results, then switch between the conversation and diff.
- `forge-jobs`: inspect a run's jobs, steps and log links.

## How to get to it (user POV)

Use the office menu or press E at the Issues, Pull requests or Actions board. Select a card or run. On a pull request, click the Checks summary in the sidebar to jump to the list. Merge opens a confirmation, not needed to inspect the conversation.

## Driving it with office-run.mjs

Preconditions: a checked-out project floor with a signed-in forge CLI, issues, PRs with checks and workflow runs. Use a fresh clone of the checkout when the owner clone only copied the project's state. Compare results with the same repository and PR on the forge.

- `forge-boards`: `await open('issues')`, fill `.col-search input`, clear with `.col-search-clear`, then `await click('.card .ttl')`. Fill `.gh-compose textarea`, click Preview and check `.gh-compose-preview`. Do not post. Escape returns to the board.
- `forge-checks`: `await open('pulls')`, then `await click('.card', '#<number>')`. Select Conversation if Files changed was saved. `await click('.gh-check-jump')` reveals `.gh-check-panel[open]`. Compare `.gh-check-row` names, results, times and hrefs with the rollup. Collapse via `summary`, jump again, switch tabs, reload. For an open PR, inspect `.gh-merge .gh-check-panel` via Merge and cancel.
- `forge-jobs`: `await open('pipelines')`, select a `.pl-run`, then `await click('.pl-job-head[aria-expanded=false]:enabled')`. Check `.pl-step` and `.pl-job-link`, then close with Escape.

## Gotchas

Skipped jobs have no elapsed time. Failures sort before pending checks, then passes and skips. A merged PR can still show failed checks. Never dispatch, re-run, cancel, submit or merge as part of this read-only check.
