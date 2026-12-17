# Office MCP tool call

Every local Droid worker gets the `droid-office` MCP server, which has tools for its team, its visits and the Whiteboard. The server is Streamable HTTP at `/office/mcp` on the office's loopback hook port. Each request needs `Authorization: Bearer <hook token>` and `x-droid-office-worker-id: <worker id>`. The tools a caller sees depend on who it is.

## Sub-features

- `mcp-refuse-anon` refuses a request with no credentials, before protocol initialization.
- `mcp-refuse-shell` refuses a Shell worker's credentials (only local agents may call).
- `mcp-whoami` answers `office_whoami` for a Droid worker.
- `mcp-filtered-list` lists only the tools the caller may use (`tools/list`).
- `mcp-model-lines` keeps the model id and name with its owner note when a lead filters `team_models` by line.
- `mcp-finish-hires` checks dismissal after a merge, a rejection and an accepted read-only report.
- `mcp-preview` tests a built app through the worker's own private preview and reads diagnostics without touching live state.

## How to get to it (user POV)

- A Droid worker calls the tools from its session. The owner sees the effect: a hired subagent, a visit, a Whiteboard card.
- ⚙️ Settings → **Office MCP** turns it on or off.

## Driving it with curl and a worker shell

Preconditions:

- `doctor.sh "$RUN"` passes. Its Office MCP line names the hook port.
- For `mcp-whoami`, a Droid worker. A clone's Droid is signed in with the office's Factory key; hiring one spends credits, so it needs the owner's go-ahead.

- **Anonymous refusal.** `doctor.sh` posts `tools/list` with no credentials to `http://127.0.0.1:<hook port>/office/mcp`. The answer is `401`.
- **Shell refusal.** Run `.agents/skills/verify-droid-office/scripts/drive.sh "$RUN" .agents/skills/verify-droid-office/scripts/steps/mcp-shell-refusal.mjs mcp-shell`. It hires a Shell and runs, through its P window, a `curl` that posts `tools/list` to `$DROID_OFFICE_HOOK_URL/office/mcp` with the Shell's own `$DROID_OFFICE_HOOK_TOKEN` and `$DROID_OFFICE_WORKER_ID`. Exit code `0`. `mcp-shell-status.txt` holds `401`, and `01-shell-mcp-call.png` shows the command with the variables unexpanded. The Shell is then sent home.
- **Tool call.** In a signed-in Droid worker, ask it to call `office_whoami`. Its terminal shows the tool call, and the answer names the worker and its floor.
- **Model notes (`mcp-model-lines`).** Pick two available models, one with an effort note and one without. Ask a local Droid to call `team_models` with `only: "available"`, keep only lines matching `/owner/i` or the unnoted model's id, and choose an effort for each using those lines alone. Verify the filtered note includes its model's id and name and the worker applies it only there. Send the worker home.
- **Finish hires (`mcp-finish-hires`).** Exercises the [finishing rule](../../../../docs/office-mcp.md). In a cloned Git floor, create a disposable target with `git worktree add -b proof/target "$RUN/accept-target" HEAD`. Use E at the Orchestrator with Haiku 5.5. Ask it to hire two Haiku 5.5 workers on separate worktrees, commit one distinct file each, read both reports, fast-forward the first into the target with plain Git and keep the second for review. Forbid pushes and external writes. Verify both reports were read, only the unmerged hire stays, and `git rev-list --count proof/target..<second branch>` returns `1`. Reject that change and ask for a read-only hire with `worktree: false` to report the README heading. Accept it. Check both desks are free and `git worktree list` still shows both branches.
- **App preview (`mcp-preview`).** Ask a local Droid for `whiteboard_card { action: "init", template: "app", title }`. Wait for `whiteboard_read { cards: [id], peek: true }` to show a good build. Request `whiteboard_card { action: "preview", card: id }`. [Exercise the browser preview](whiteboard.md#driving-it-with-drivesh-and-windowoffice), then repeat the read. Expect `preview.connected`, the same `contentRev` as the preview, and unchanged card state. Rebuild after an edit: expect `preview.stale`. A fresh preview should invalidate the first URL (HTTP 404). Remove the test card and send the worker home.

## Gotchas

- `mcp-whoami` and `mcp-filtered-list` are not yet driven: they need a live Droid worker.
- The MCP is on the hook port, not the office port. The office port answers `/office/mcp` with `404`, which proves nothing about the MCP.
- Keep the token in `$DROID_OFFICE_HOOK_TOKEN`. Never echo it, write it to evidence, or paste it into a PR.
- Keep `previewUrl` out of transcripts, screenshots and PRs. Use a private handoff inside `$RUN` and capture only the page contents.
- A request whose `Host` is not a loopback name is refused. Use `127.0.0.1` or `localhost`.
