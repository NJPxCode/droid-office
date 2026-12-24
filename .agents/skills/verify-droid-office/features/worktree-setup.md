# Worktree setup

Git floors without a saved setup show a warning. Review the command and file patterns, confirm a suggestion, customize the floor or hire a worker to set up the repository in its own worktree.

## Sub-features

- `worktree-ui` previews the starting branch and synchronizes settings across clients.
- `stale-hire` blocks a hire if another client changes the plan.
- `setup-hire` installs dependencies before the worker writes its local setup file.
- `setup-recovery` reports setup failures without blocking the worker.

## How to get to it (user POV)

- Click **Set up worktrees** below the project name in 3D, in the web companion header or on the phone's Office screen.
- Open **Settings → Office & floors → Worktree setup**. On mobile, reopen a configured floor from the branch button.

## Driving it with Playwright and DroidSim

Preconditions: An owner clone passes `doctor.sh`. Pick a checked-out Git floor without a saved setup. For [live hires](./hire-worker.md) use an approved cheap model and replace the task before submitting: local test only, no commit, push, PR/MR or external changes.

- **First commit.** Add a disposable local clone on an orphan branch inside `$RUN`. Open **Fix worktree setup** in the office, on the web and in DroidSim. Check for first-commit guidance and a disabled worker button. Commit a tracked file in the disposable clone only, select **Recheck**, then verify the setup hire opens with a task. Cancel without submitting.
- **Warning.** At 1440×900 and 1024×700, `await window.office.teleport(floor)` and select the same floor on `/dashboard`. Click `button.worktree-warning` on each. Compare the branch, copy patterns and command with the starting commit. Test Close and Escape. Check narrow web at 375px. Plain floors and Home have no warning.
- **Edit.** Search Settings for `worktrees` and click `[data-setting="Worktree setup"] .settings-hit`. Expect `#settings-tab-office` selected and `.wt-panel` in `#settings-pane-office`, not Workers. Customize and save both fields. Reopen **Edit setup** and compare values. Repeat with both fields empty. **Reset to defaults** restores both warnings.
- **Confirm.** Keep an edit open in the office and click **Use automatic setup** on the web. Expect a disabled stale draft, no warnings and `automatic: true` in the clone floor's `.droid-office/worktree-setup.json`. Cancel the draft. Without a command, check **Keep copy only** or **No setup needed**.
- **Stale hire.** Open `[data-tel="settings.open"]` on the web and start a setup hire from **Office & floors**. Before submitting the local test task, confirm the plan in 3D. Expect `form[data-tel=hire] [role=alert]` to say the setup changed and `window.office.state().workers` to be unchanged. Cancel and reset.
- **Hire.** Click **Have a worker set it up…**. Check `textarea[aria-label=Prompt]` mentions `.droid-office.json` and isolation. Expect no `#wt-toggle`, cloud or session picker. On a confirmed nested uv project, verify `cli/.venv/pyvenv.cfg` appears before the worker writes its local setup. Check the worker's branch, model and the unchanged checkout.
- **Recover.** On a copy-only floor, customize the command to `echo local-setup-failure >&2 && exit 7`. Have a 3D setup hire report the exit code and output without tools or retries. Check **Worktree setup failed** on both clients and the reply for `7` and `local-setup-failure`. Reset the floor.
- **Phone.** Pair [DroidSim](./android-workers.md). Tap `home.floor/<id>` or `home.floor_more` then `home.floor_more/<id>`. Tap `worktree_setup.warning` and check `worktree_setup.plan`. With the `worktree_setup.` prefix, tap `worker` and check `hire.sheet` has a filled task but no `hire.worktree`, `hire.shell`, `hire.runs_on` or `hire.repos`. Tap `hire.close`, then `automatic`, `close`, `open`, `edit`. Change `command` and `copy`, `save`, reopen, `cancel` and `reset`. Check the warning returns and the override is gone.

## Gotchas

- Root lockfiles can already trigger installation. Nested projects need a matching manifest and confirmation.
- Send each worker home with cleanup and check that its worktree is gone.
