# Droid Office verification map

This directory is the maintained source for verifying the user-facing behavior of Droid Office. Read this index before you drive the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Build this checkout with `npm ci` or `npm run build`.
- Launch with `scripts/launch.sh` (clone of the owner's office) or `scripts/launch.sh --fresh` (no installed office on this machine). Add `--companion` for web companion checks such as the Thread. Keep the printed `RUN` and `EVIDENCE`.
- The clone's Droid is signed in with the office's Factory key (`start.sh`), so Droid hires work without setup. Never build your own scratch `HOME` or point a clone at the real one.
- Run `scripts/doctor.sh "$RUN"` and require no `fail` lines.
- Drive only the office this run launched; the helpers refuse :4600.

## Driving conventions

- Start every recipe from the launched state, with no windows open (`window.office.closeAll()`).
- Use `window.office` for the scene and `aria-label`, `role` and `data-*` handles for windows; coordinates and tab order break between runs.
- Run office page drives through `scripts/drive.sh "$RUN" <steps.mjs> <name>`.
- Undo what a recipe makes: send hired workers home, and delete cards or comments the run created. Proof artifacts stay.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes numbered screenshots and the drive's `transcript.txt`.
- Mutation proof includes a second, read-only view, such as the web companion row or a file the worker wrote.
- Record the feature ID and entry point with every artifact (the drive name, `proof.json`).
- Report an unreachable path with the command you tried and the unmet precondition, as skipped: an entry point counts as verified only through its own path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with <harness>` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

| Feature | Surface | Last live proof |
| --- | --- | --- |
| [Worktree setup](./worktree-setup.md) | 3D office, web companion, Android | Owner clones, 2026-12-16: settings search in both clients, warnings, stale edits and hires, blank choices, nested uv and reset at 1440×900 and 1024×700. Web: root uv, copy-only and narrow layouts at 640 and 375px. DroidProxy Haiku 5.5 wrote a local setup after automatic installation and reported exit 7 on a failing floor. Paired DroidSim: warning, hire preview, automatic, edit, reopen and reset. |
| [Local telemetry](./telemetry.md) | 3D office, web companion, Office MCP, CLI | Fresh Linux office, 2026-12-16: both views matched on 14 tabs, 10 shared sections and telemetry search at 1440×900 and 1024×700. Enabled in Companion, disabled in 3D, cancelled and confirmed deletion in Companion, checked both windows after each change. CLI traced a click to a Shell receipt and exit 17. Dashboard click matched the worker ID, error stack and connection close. Truncated anonymous MCP request kept the 401 code without the body. Earlier clones covered listener teardown and minute samples. Factory session joins and paired-browser refusals used integration tests. |
| [Forge boards](./forge.md) | 3D office, web companion | Fresh GitHub clone: 3D board entry; companion at 1440×900, 1024×700, 390×844 and 320×680, Factory setup, issue filter and handoff dialog, PR tabs, Actions jobs and steps, nested Escape and focus return, Home and back, 2026-12-16. 3D title and label filters, PR #660 checks, files, reload, issue preview and Actions details, 2026-12-15. |
| [Magnum](./magnum.md) | 3D office | Owner clone, 1440×900 and 1024×700: all five finishes, persistence, all six tricks, wheel, repeated reload, charge and click interruptions, wand switch, empty and active desks and stopped shell restart, 2026-12-15. Sleeping agent and started Orchestrator priority covered by unit tests. |
| [Worker Thread](./thread.md) | Web companion, Android | Owner clone with Haiku 5.5, `thread.mjs` and paired DroidSim: direct Office hire, assignment, tool activity and removal, context percentage and a 13-second background command through wake and completion, 2026-12-14. Fresh Linux office: turn clock and folds, Preview and Whiteboard, Files edited, all Thread settings, questions, Stop, a failed command, artwork and reduced motion at 1440×900 and 1024×700, 2026-12-07. |
| [Hire a worker](./hire-worker.md) | Office page, web companion | Owner clone: Workbench E/P, effort slider, repository picker, duplicate refusal with a picture and Haiku 5.5 cross-floor resume with saved settings and recall at 1440, 1024 and 640px, 2026-12-16. Shell flow (`hire-shell.mjs`), Mac Mini, fresh office, 2026-11-02. Crew deck: cross-floor shell open, workspace return and departure on a fresh Linux office at 1120px and 375px, 2026-11-30. Cross-floor Crew deck dismissal, clean and dirty worktrees, branch retention, Escape and shell removal on an owner clone at 1440, 1024 and 375px, 2026-12-12. |
| [Whiteboard](./whiteboard.md) | Office page, web companion, Android | `wb-floor-removal` on an owner clone: elevator and companion confirmation at 1440×900 and 1024×700, Escape, Shell and board deletion, neighboring boards retained, 2026-12-12. `wb-preview`, `wb-present`, `wb-card-link` on an owner clone: 1280/640/360 px, keyboard play and overflow, focus, opened vs notice and desktop links at 1440×900 and 1024×700, 2026-12-12. Markdown reader on an owner clone: 3D window, companion at 1440×900 and 1024×700 (black/white gutter pixels), and Android emulator (index after pinch and vertical pan), 2026-12-05. `wb-marks` on an owner clone in Chromium, 3D office at 1440×900 and 1024×700 and `/dashboard` at 1024×700, 2026-11-23. Other browser flows (Markdown, video, SVG, Factory HTML, canvas, search/filters, in-place edit, comment edit and `@mm:ss` seek) verified 2026-11-11. Android JVM unit/lint/R8 verified. |
| [Office MCP tool call](./office-mcp.md) | Office MCP over HTTP | `mcp-finish-hires` on an owner clone with Haiku 5.5: Orchestrator dismissed the plain-Git merge, kept the pending hire until rejection and dismissed the accepted read-only hire, 2026-12-17. `mcp-model-lines` on an owner clone with DroidProxy Haiku 5.5: filtered `team_models` notes and effort choices for two models, 2026-12-16. `mcp-preview` on an owner clone with Haiku 5.5: disposable actions, diagnostics, rebuild, PNG and presentation receipts, 2026-12-12. `mcp-refuse-anon` and `mcp-refuse-shell` (`mcp-shell-refusal.mjs`), Mac Mini, fresh office, 2026-11-02 |
| [Mission Control](./mission-control.md) | Office page, web/Mac companion, Android, Office MCP | Call cost on an owner clone, 2026-12-17: in a real Gemini Live web call, the raw `usageMetadata` matched the ledger tokens and their rate-derived cost, and the dock, end toast and Settings totals and history agreed. A paired DroidSim call through `/ws/voice` showed the Haiku 5.5 reply and the same estimate in the dock, end notice and Android ledger. A separate spoken request through that endpoint returned 24 kHz audio. Signed Mac Quick Send on an owner clone, 2026-12-17: draft hint, Gemini Live connection, sheet, fold button, re-expansion, hang-up and companion destinations. Mac Quick Send text delivery with Haiku 5.5, 2026-12-14. Owner clone: Circuit Core entry points, ready and blocked intro, all four web draft fills, and reduced motion in Chromium; Model fan-out draft on Pixel 9 Pro XL, 2026-11-25. Shared settings and floor continuity verified 2026-11-09; live team proof pending. |
| [Shared view settings](./shared-thread.md) | Guest web companion | Isolated office with local Funnel relay: OLED default despite saved owner preferences, Settings at 1440×900 and 1024×700, and reload persistence for theme and detail, 2026-11-28. Chromium regression covers transcript folds and individual tool rows with a captured turn. |
| [Android Workers list](./android-workers.md) | Android app (DroidSim) | DroidSim (Android 17) through `android-testing` on an owner clone (`launch.sh` + `prepare --port`): loopback pairing without `adb reverse`, `home.worker.status` Ready, Shell hire from the phone with live terminal text, direct dismissal, cancellation and confirmation emptying the office's `workers.json`, 2026-12-13. Earlier, Pixel 9 Pro XL emulator, cloned owner office: Shell from Asks and past a pending Droid snackbar. Direct dismissal, cancellation, clean and dirty worktree defaults, long-press, Git cleanup and cross-floor failure warning, API 36, 2026-12-12. |
| [Live terminal reconnect](./terminal-checkpoint.md) | 3D office, web/Mac companion, Android/iOS Raw TTY | Chromium 3D + dashboard, native Electron and Android emulator: alternate-screen reconnect, split truecolor suffix and normal-screen restoration, 2026-11-29. iOS test build succeeded; live WKWebView drive blocked before test execution by the Xcode 27 simulator lockdown connection. |
| [Website sections](./website.md) | Marketing site | `website-sections.mjs`, Mac Mini, 2026-11-02 |
