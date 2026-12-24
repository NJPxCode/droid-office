# Local telemetry

The owner can record office activity on the host and investigate an incident with the local CLI, even after the office stops.

## Sub-features

- `telemetry` covers opt-in, listener teardown, click-to-worker correlation, companion errors, sessions and minute samples.
- `telemetry-mcp` covers successful calls, invalid arguments and failed authentication.
- `deletion` covers cancel and confirmed deletion.

## How to get to it (user POV)

- On the host, open **Settings → Office & floors → Updates & diagnostics → Local telemetry** in Companion or the 3D Office. A paired browser shows status only.
- Run the [telemetry CLI](../../../../docs/telemetry.md) against the office folder shown on the card.

## Driving it with drive.sh and the CLI

Preconditions: `doctor.sh "$RUN"` passes. Use a disposable clone without `DROID_OFFICE_TELEMETRY`. Clones start without the owner's logs or preference.

- **Settings.** Run `await open('settings')` in the 3D Office and click `[data-tel="settings.open"]` in a second page at `/dashboard`. Compare the ordered `.settings-destination` buttons. In both windows, enter `telemetry` in `.settings-search` and click `[data-setting="Local telemetry"] .settings-hit`. Check that `#settings-tab-app` is selected and the card shows Off and zero bytes.
- **Toggle.** Click `[data-tel="telemetry.toggle"] + .track` in Companion. Check that both windows show On and a growing size. Turn it off in the 3D Office and verify that Companion updates without reloading. Compare window click, submit, keydown, error and unhandledrejection listener counts in DevTools before, during and after opt-in. Each should gain one and return to baseline. Turn it back on.
- **Trace.** Follow [Hire a worker](./hire-worker.md) to run a Shell command that writes a receipt in `$RUN` and exits with a distinct nonzero code. Click the Run button. Verify the file, then use `trace --aid` to join `worker.send` to `worker.prompt` with the full command. Use `around` with `--worker` to find the exit.
- **Companion.** In `/dashboard`, click `button.dash-row-open[data-worker="<worker id>"]`. Check `ui.click` for `d.el=worker.open` and the matching top-level `worker`, without label, text or a Shell session ID. Throw a named error inside `setTimeout` on that page, wait for a minute sample and close it. Check `ui.error` for the named stack, `perf.sample` for browser and server rows and the matching `ws.session` pair for lifetime. Send the Shell home.
- **Droid.** Send a distinctive prompt to a worker with a Factory session. Check its length and `sessionId` in `ws.action`. Run `trace --session "$sessionId"` as the clone user (`HOME="$RUN/home"`) against the office shown on the card. Verify `transcript` points to the matching JSONL. Search all segments for the prompt and verify it never appears.
- **MCP.** Use [Office MCP](./office-mcp.md) with that worker. Check `team_status`, `team_hire`, invalid `worktree: 42` and a wrong bearer. Verify session ID, duration, outcome and validation path without `body`, `args` or `result`. Check the `401 bad_token` refusal and verify neither credential appears in any segment. Repeat without credentials and with truncated JSON: expect `401 missing_token` without the raw input. For a sessionless caller, compare the recorded arguments and result with the call and reply. Dismiss both workers.
- **Delete.** Click `[data-tel="telemetry.delete"]`, cancel with Escape and check the rows remain. Repeat and click **Delete all**. Verify Off, zero bytes and an empty CLI result.

## Gotchas

- Use the parent of `.droid-office` from the card, which can differ from `$RUN/office`. Allow the client batch and the server queue to flush before reading.
- Disable recording before inspecting retained history if you need an unchanging count. Deletion stops recording and removes that history.
