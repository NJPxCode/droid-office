# Hire a worker

The owner walks to a free desk and hires a worker there: a Droid with a task and model, or a plain Shell. The worker sits down, its terminal runs live, the web companion lists it, and the owner can send it home to free the desk.

## Sub-features

- `hire-shell` hires a Shell at a free desk with B.
- `hire-run` runs a command in a Shell through its P window (`🐚 Run in <name>`).
- `hire-terminal` opens the worker's live terminal with E and shows the command's output.
- `hire-companion` lists the worker in the web companion at `/dashboard`.
- `crew-deck` opens the same worker from another floor via **All workers**.
- `hire-send-home` sends the worker home with X and frees the desk.
- `hire-droid-dialog` opens the Droid hire window (`✨ Hire a worker at <desk>`, `✨ New task at <desk>`) with E or P at a free desk.
- `hire-resume` finds a local conversation by task and starting folder, then continues it at a new desk.
- `hire-fork` copies a local conversation into a separate session.

## How to get to it (user POV)

- Stand at a free desk and press B (Shell), E (hire a Droid) or P (hire with a task).
- At a Shell's desk, press P to run a command, E to open its terminal, X to send it home.
- For local Droid workers, **Settings → Workers → Guidance** selects Off, Messages or Messages + thoughts and the memory provider.
- In the web companion, the **Shell** and **Hire Droid** buttons in the sidebar, and each worker's row. **Hire Droid** opens the same `form.hire-workbench` (and Library) as the 3D office; a guest gets it without `.hire-resume` or `.hire-recent`.
- On Android, the hire screen (see [Android Workers list](./android-workers.md)).

## Driving it with drive.sh and window.office

Preconditions:

- `doctor.sh "$RUN"` passes.
- The current floor has a free desk. The steps file picks the first desk in `office.list()` with no worker.

- **Full journey.** Run `.agents/skills/verify-droid-office/scripts/drive.sh "$RUN" .agents/skills/verify-droid-office/scripts/steps/hire-shell.mjs hire-shell`. Exit code `0`. The transcript has one `step` line per check below, and `$EVIDENCE/hire-shell/proof.json` records them.
- **Hire a Shell.** `office.goTo(desk)`, then `office.interact('B')`. Within 30 s, `office.state().workers` has an entry at that desk with `kind: "shell"`. `02-shell-hired.png` shows the desk prompt `<name> · READY  E OPEN TERMINAL  C CHANGES  P RUN COMMAND  X SEND HOME`.
- **Run a command.** `office.interact('P')` opens `[role=dialog][aria-label="🐚 Run in <name>"]`. Remove the previous probe file, fill `textarea[aria-label=Prompt]` with `echo <marker> | tee "$VERIFY_OUT/shell-wrote.txt"` (substitute the shell-quoted absolute output path), and click `button[type=submit]` (`Run ▶`). The window closes, and `shell-wrote.txt` holds the current marker within 15 s.
- **Read the terminal.** `office.interact('E')` resolves with `terminal.workerId` equal to the worker's id and a modal labelled `<name> terminal`. `.office-wterm .term-grid` contains the marker. Shot `04-terminal.png`.
- **Second view.** Open `/dashboard` in a second page and click `button.dash-floor-chip[data-floor="<floor id>"]` to select the worker's floor. `button.dash-row-open[data-worker="<id>"]` appears, with an `aria-label` that starts `Open <name>, ready: echo <marker>`. Shot `05-web-companion.png` records the companion view.
- **Crew deck.** From a different floor in `/dashboard`, click `.dash-all-workers` and then `.dash-building-worker[data-worker="<id>"]`. The active floor changes to the shell's floor and `.dash-pane-name` shows its name. Open **All workers** again, then **Workspace**; the pane remains. After the last worker goes home, the deck says **No workers in the building yet**. A shell has no model or generated update.
- **Crew deck dismissal.** Hire a Droid with its own worktree on a checked-out clone floor. From another floor click the sibling `.dash-building-dismiss` beside `.dash-building-worker[data-worker="<id>"]`. Check `form.send-home .note.good` and the delete-both selection, then Escape and verify the card stays. With a new untracked file, reopen and check `.note.warn` and **Keep both**. Remove the test file, reopen, confirm once and check that the card, Git worktree and local branch disappear without changing the active floor. For a shell, expect only the simple confirmation.
- **Send home.** `office.goTo(desk)`, `office.interact('X')` opens `[role=alertdialog][aria-label="Send <name> home?"]`. Click its `Send home` button. The worker leaves `state().workers` within 30 s. Shot `07-desk-free.png`.
- **Droid hire window.** At a free desk, `office.interact('P')` opens `[role=dialog][aria-label="✨ New task at <desk label>"]` with a model picker and a `Hire & start` submit. Close it with `office.closeAll()` unless the owner asked for a real Droid hire.
- **Workbench.** At 1440×900 and 1024×700, check `form.hire-workbench` with E (optional task) and P (required for a new session). Change `#hire-models` and the Effort slider. On a Git floor with other checkouts, open **Add repositories**, search, select a project and click **Done**. Confirm `#wt-toggle` is checked and switching it off clears the selection. Escape closes a nested dialog before the Workbench.
- **Library.** Write a draft, click **Resume a worker**, then click **New task instead**. Verify that the original draft, model and effort remain. Check that Escape and the close button also return to Workbench.
- **Fork.** Hire Haiku 5.5 with a unique word to remember. Wait for its reply and send it home. Check `.hire-recent .list-row` on that floor. Click the row, verify `.lib-detail` and type a follow-up. Press Option+Enter in the search box. Verify a distinct local session ID, the remembered word and an unchanged original reply. Send the copy home.
- **Resume.** On another floor, open **Resume a worker** and verify the conversation is absent from **This floor**. Choose **Everywhere**, search by the remembered word, filter by folder and check the saved model, effort and transcript. Use the arrows to select the original. Ask for the word and current directory without repeating either, then **Resume & send**. Check the original session ID and new reply in the clone's local history, then send the worker home.

### Memory reminders

These are manual checks, separate from the `hire-shell.mjs` drive.

- **Prepare the runtime.** Check `lsof ~/.factory/memcheck/.office.lock` first. If another office holds it, skip inference rather than stopping that office. Otherwise link the installed `~/.factory/memcheck/decider.py` and `.venv` individually into `$RUN/home/.factory/memcheck/`. Keep the clone's own HOME and hook settings.
- **Memory settings.** At 1440×900 and 1024×700 use `office.open('settings')`, `#settings-tab-workers` and the `Memory reminders` and `Memory provider` radiogroups. Check that `memoryChecks` and `memoryProvider` persist independently in the clone's `subagents.json`. `lsof` should show the same lock holder across enabled local modes and none on Off, Gemini or shutdown. Select Messages and Laya before checking steering.
- **Memory steering.** Hire Haiku 5.5 to report a fictional local demo backend in place of QA, run `sleep 7`, then report a missing login token. Verify the Raw TTY notice arrives during the command. If Gemini is connected and remote checks are authorized, select Gemini Decisions 2. In a separate hire use “That needs you to sign in.” as the fictional final reply with no tool calls. Check the clone transcripts for exactly one reminder per hire, even if the worker reports another blocker. Send each worker home.

The office keeps one offline Laya model warm across floors until Off, Gemini or shutdown. The runtime uses `.venv/bin/python` and `decider.py` (`ROOT`, `exclusive()`, `load()`) under `~/.factory/memcheck/`. A separate `.office.lock` prevents duplicate resident models. Gemini uses the shared Gemini API key without starting Python. An unavailable provider skips the check without falling back to another provider.

The selected provider receives the full rendered `⛬` reply or enabled visible `Thinking:` block without clipping or redaction. Only text still in the terminal buffer is available. Checks do not read tool calls or session files. `bin/memory-checks.py` scans overlapping token windows serially with `predict_long`. The office combines provider scores with cues about access, configuration and operational handoffs.

Checks run serially and may be skipped under load. A positive check sends a fixed steering prompt without interrupting the worker: a running command may finish before Droid acts on it, and a resting worker starts a follow-up. Drafts, menus and stale results are skipped. Replies to reminders are still checked, but only one reminder can be sent until new input.

**Last live proof (2026-12-18):** On an owner clone, all modes and both providers saved at both sizes. One warm process stayed across enabled local modes and none stayed on Off or Gemini. DroidProxy Haiku 5.5 received a Laya reminder during a running command for a backend mismatch and a Gemini reminder after a separate final sign-in request, without a reminder loop.

## Gotchas

- A Droid hire in a clone runs `droid` signed in with the office's Factory key (a fresh office has none, and its workers stay signed out). Open the window freely. Finish a Droid hire only when the owner asks or the task needs one, use native Factory Haiku 5.5 (`claude-haiku-5-5`, 0.04x) or DroidProxy Luna 6 / Haiku 5.5 (never legacy Haiku 4.5 at 0.4x), and send it home afterwards.
- A worker with a worktree gets the send-home sheet with cleanup choices, not the `Send <name> home?` confirm. A Shell never has a worktree.
- The office refuses a hire at its worker limit with a toast. The steps file then times out waiting for the worker. Read `02-shell-hired.png`.
- Names are random (`Pixel 🐚`). Always look the worker up by desk or id, never by a fixed name.
- The first seconds after a load show `COMPILING SHADERS`. It does not block input, but it is in early shots.
- Without `local-storage.json`, the office opens on the character picker and `office-run.mjs` times out. `launch.sh --fresh` writes a test profile. A clone gets the owner's.
