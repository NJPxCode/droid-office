# Worker Thread

A worker's Thread reads its conversation as messages, and the tool calls and thinking between them. Thread view settings (Settings → Thread: Work between replies, Tool steps, Tool calls, Thinking) change how that work shows, live and once it is done. The web companion, the Mac companion and the office's terminal Thread view render the same rows (`src/client/ui/worker-thread/`), so a Thread check runs in the web companion.

## Sub-features

- `thread-live` shows a running turn as it happens: the turn line ("Working for 12s"), its steps, and one live line under the transcript saying what it is on now ("Running ls notes", "Writing the reply").
- `thread-fold` with "Work between replies" set to "Fold finished work" (the default), folds each settled stretch in place under its turn line ("Worked for 23s ›", "Work details ›"); failures, handoffs and files to preview stay below the shut fold. See [docs/companion-thread.md](../../../../docs/companion-thread.md).
- `thread-steps` with "Show each step", shows each tool row and thought.
- `thread-done` shows the finished turn at 1440×900 and 1024×700. The web companion always runs full screen; the phone is the Android app, not a narrow web view.

## How to get to it (user POV)

- Web companion (`/dashboard`): pick a worker, then **Thread** in its pane header. Settings (gear) → Thread holds the view settings.
- Office: E at a worker's desk, then **Thread** in the terminal window.
- Android: a worker's screen, Thread tab (its own Compose renderer; check it on Android when the change touches `android/`).

## Driving it with thread.mjs

Preconditions:

- Launch with `scripts/launch.sh --companion` (skips the 3D scene). `start.sh` signs the clone's Droid in with the office's Factory key, so hires run as the owner with no extra setup.
- The default hire uses native Factory Haiku 5.5, else DroidProxy Haiku 5.5, else DroidProxy GPT 6 Luna (only models switched on in Settings → Models → Enabled models are offered), and edits no files.

- **Live and finished turn.** `node .agents/skills/verify-droid-office/scripts/thread.mjs "$RUN" --view '{"work":"fold"}'`. Exit code `0`. The transcript prints one line each time the Thread changes (`t=12s working rows=2 folds=[{"label":"Working for 12s","live":true,"open":true}]`, settling to `{"label":"Worked for 23s","live":false,"open":false}`), `$EVIDENCE/thread/live-NN.png` shows each change, `done-1440x900.png` and `done-1024x700.png` the end, `done-WxH-top.png` the top of a transcript taller than the pane, and `samples.jsonl` holds every snapshot. The worker it hired is sent home.
- **Header context.** Run with `--view '{"showContext":true}'`. Compare the header percentage in Thread and TTY with the terminal footer. Check that it stays after the turn and that the live line omits the duplicate percentage. On Android enable `settings.show_context` and check `worker.context_usage` in both views.
- **Opened while running.** Add `--open-live`: the driver opens a settled stretch's fold while the turn still runs (a prompt whose reply comes between two stretches of work); later samples must keep `"open":true` through the turn's end.
- **Each step.** `--view '{"work":"steps"}'` shows the step rows; `folds` holds only the turn line over the first stretch.
- **Every Thread setting on one turn.** Hire with `--keep`, then rerun with `--worker <id> --view '…'` per setting (`{"work":"steps"}`, `{"thinking":"open"}`, `{"thinking":"hidden"}`, `{"tools":"open"}`, `{"steps":"calls"}`, text size, spacing, width and font): each rerun only reads the finished Thread, so it costs no model time.
- **Questions.** `--answer` answers each AskUser question through the pane's question card and **Answer questions** window with its first choice: `ask-NN-card.png`, `ask-NN-dialog-N.png` per question and review, `ask-NN-sent.png`, and `proof.asks`. The turn clock stops while the worker waits.
- **Deliverables.** `--actions` opens the first created file's **Preview** (`action-preview.png`), then **Send to Whiteboard** (`action-whiteboard.png`, the new card open, and `proof.whiteboard.toasts`).
- **Stop.** `--stop-after 10` presses the composer's Stop 10 s in; the turn settles to `Stopped after …` (or `Stopped`).
- **Background wake.** `--interval 0.6 --prompt 'Start sleep 13 with fireAndForget: true. Immediately reply "started". Do not poll or wait. On exit notification reply "finished". No edits or network.'` Check `stream.phase` in `samples.jsonl`: the desk stays working through “Waiting for background work” until the follow-up reply. Check `stream.context` while busy and that the live overlay disappears at rest.
- **Office team.** Give the lead a prompt to use `team_models` and `team_hire` for one local `claude-haiku-5-5` worker (`worktree: false`) with a short read-only job, review its report and `team_dismiss` it. Check `team` in `samples.jsonl` for the name and assignment (not the Office instructions), tool activity, then disappearance. The driver waits for the visible team to clear before sending the lead home; check that the lead dismissed its worker.
- **Paired Android.** With `android-testing` on the same port, open Workers first. During the drive tap the new lead’s `workers.card/<id>` then `worker.view.thread`. Check `worker.thread.team/<id>` and `worker.thread.context` while active. For a background wake, `worker.thread.status` has the description “Waiting for background work”, then changes when the follow-up starts.
- **Appearance and motion.** `--local '{"droid-office.companion-appearance":"{\"theme\":\"neo-tokyo\"}"}'` sets an artwork theme for the run; `--reduced-motion` emulates the OS setting.
- **Another task or worker.** `--prompt "…"` gives the hire a different task; `--worker <id>` samples a worker that already exists (no hire, nothing sent home).

## Gotchas

- Do not drive the 3D office for a Thread check. `/dashboard` renders the same Thread without shader warm-up, and `thread.mjs` already handles floor tabs folded under "+N more", the model picker and sending the worker home.
- Prompts that name tools ("use Execute") can be refused by a Droid that only runs tools through Script. The default prompt names commands, not tools.
- `--view` merges into the owner's saved `droid-office.thread-view` for this run's tab only.
- A worker the driver could not send home is named in the transcript; send it home before `cleanup.sh`.
