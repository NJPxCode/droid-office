# Mission Control

The Orchestrator and external Tailscale bots are building agents, visible in Mission Control on every floor without occupying desks. The Orchestrator plans and delegates code changes through the building-wide MCP surface; its session, settings and team stay the same when the owner changes floors.

## Sub-features

- `mission-entry` opens the Orchestrator from its room, the menu and the M shortcut.
- `mission-quick-send` sends a building-wide message from the native Mac Dock shortcut without opening the office window.
- `mission-quick-call` calls the Orchestrator from the same shortcut without sending its draft.
- `mission-call-cost` shows a Gemini Live call's estimated cost beside the call clock, in the end summary (web, Android and Quick Send), and as today, 7-day and month totals with per-call history in Settings → Voice calls.
- `mission-companion` opens the pinned Orchestrator row in the web/Mac companion.
- `mission-intro` shows the dispatch schematic and suggested prompts in an empty conversation on web and Android. Choosing a prompt only fills the draft.
- `mission-shared` carries the same agent across floors and broadcasts on/off changes to both pages.
- `mission-bots` shows real external bots at the table and in the companion, with status and team rather than a nonexistent terminal.
- `mission-turn` sends a prompt, shows live work, answers a question and interrupts a turn.
- `mission-team` hires onto a named floor and delivers the report back to the resting Orchestrator.
- `mission-android` shows Home, the conversation, Asks and notification navigation on Android.

## How to get to it (user POV)

- Walk into Mission Control, under the boss office. E at the Orchestrator opens its prompt; O opens its terminal; X stops its turn.
- Press M anywhere, choose Orchestrator in the menu or find it in the palette.
- Mac: choose **Office → Quick Send to Orchestrator…** and keep the Rotor icon in the Dock. Click it, type and press Return.
- Mac voice: choose **Call Orchestrator** beside the field. Esc folds the sheet; click the status to reopen it.
- In the web/Mac companion, pick the pinned Orchestrator row or press ⌘O.
- Settings → Orchestrator controls on/off, model, effort, the brief and Restart.
- Android Home → Mission Control opens the Orchestrator or a bot. Me → Orchestrator opens its settings.
- Settings → Phone & web → Tailscale MCP manages external bots.

## Driving it with window.office, Playwright and android-testing

Preconditions:

- The baseline launch and doctor checks pass. Use a clone of the owner's office.
- Live prompts require the owner's credit approval. The clone is signed in already (office-clone's `start.sh`). Use short, local-only tasks and native Factory Haiku 5.5 (`claude-haiku-5-5`, 0.04x) or DroidProxy Luna 6 / Haiku 5.5 (never legacy Haiku 4.5 at 0.4x).
- Bots must be real provisioned identities. Record a missing bot path as skipped rather than inserting fake state.

- **Entry and shared settings.** Run `scripts/drive.sh "$RUN" .agents/skills/verify-droid-office/scripts/steps/mission-control.mjs mission-control`. It captures the room, the E window, the M/menu entry, Settings, the companion and a floor change. It turns the Orchestrator off and on through Settings, checks that both pages agree, and restores the original setting. The drive never sends an agent prompt.
- **Empty intro.** On a signed-in clone with no Orchestrator conversation, open the pinned row. In the web companion check that `.wt-scroll` opens at scrollTop 0 and `.orc-intro` shows all four example buttons. Click each and compare the `Message to Orchestrator` textbox to the card text without sending. Emulate `prefers-reduced-motion: reduce` and check that the mark and bus stop. On a signed-out clone, verify the reason is visible, all four buttons are disabled, and the mark and bus are static. On Android, open Home → Mission Control → Orchestrator, then tap Model fan-out and check the draft without sending.
- **Mac runtime.** Run `scripts/drive.sh "$RUN" .agents/skills/verify-droid-office/scripts/steps/mission-control-native.mjs mission-control-native --native`. It exercises the same scene, entry points, settings and floor change in the isolated Electron app. The companion check stays in the browser drive because Electron cannot create a tab through `Target.createTarget`; these page screenshots are not native-display or performance proof.
- **Live turn.** In the companion, send “Ask me one two-choice question; hire nobody.” Observe starting/working, answer the real question from the pane, and require its reply in Thread. Send a follow-up while working and Stop a separate turn. Capture the action and result, not just the final transcript.
- **Team.** Ask it to hire one cheap worker on a named cloned floor for a read-only count, with no pushes or forge writes. Require the worker in the floor list and the building agent's team, live room dashes, a report and the Orchestrator's follow-up. Send the helper home afterwards.
- **Bots.** Go to the bot by id with `office.goTo(id)`, then E. Require its card to say it runs externally, and check the same identity/team in the companion. `office.state().workers` must not contain it.
- **Android.** In an [`android-testing`](../../android-testing/SKILL.md) session (DroidSim by default), use the handles in `android/core/src/commonMain/kotlin/ai/factory/droidoffice/core/Tags.kt` for Home, the Orchestrator, Asks and the settings sheet. The completion notification needs `prepare --emulator`, since DroidSim has no notification shade: answer a real question, background the app for the notification, then tap it and require the same thread.
- **Evidence.** Keep numbered shots and `proof.json`; list entry points that were not exercised. The scripted drive writes its assertions and skipped bot path there.
- **Mac Quick Send.** Launch the signed package with a fresh `--user-data-dir` whose `settings.json` names the clone port. Use the Office menu to launch its isolated helper. Click the helper's Dock tile and check the flight frame by frame in a screen recording: the tile's Rotor fades to a faint ghost, the Rotor spins up from it and the field expands rightward. Check immediate focus, empty send guard and draft retention with the Orchestrator off. Enable it and send a short local-only prompt. Confirm one message in Mission Control, a green Sent check, no reply in the helper and a reverse flight that lands on the tile before it is restored. Do not launch a pinned production helper against a clone.
- **Call cost (web).** With approval for a short paid Gemini Live call, grant the microphone and replace `getUserMedia` in an init script with a decoded WAV of a short spoken question played through `createMediaStreamDestination()`. Wrap `window.WebSocket` in the same init script to record incoming `usageMetadata`. Gemini sends Blob frames, so decode with `await event.data.text()`. Open `/dashboard`, press **Call the Orchestrator**, and wait until `.voice-cost` is nonzero and `.voice-line.you` appears. End with `.voice-end`, wait 500 ms for the toast animation, and screenshot `Call ended · m:ss · ≈ $x`. Open Settings → Connections, scroll to `.gemini-voice-totals` and open `details.gemini-voice-history`. Then require `GET /api/voice/calls` `calls[0]` tokens to equal the raw reports mapped by modality, with cost equal to the official per-token rates. The dock and toast must show `formatCost` of that cost.
- **Call cost (Android).** In DroidSim there is no microphone, so the dock reads **Mic off · type to talk**. Tap `mission.orchestrator.call`, type a one-word request into `call.input` and tap `call.send`. Require `call.hero` and **Reading the reply**, then wait for a nonzero `call.cost`. Screenshot it, tap `call.end` and capture the `app.snackbar` end notice. Require the ledger's newest record to show `via: "android"`, `endedAt`, positive `tokens.outAudio` and a cost that matches the dock. Typed text runs a real Orchestrator turn.
- **Mac Quick Call.** Use the isolated helper above. Confirm its profile's `quick-send.json` matches the signed parent PID and clone port. Type a draft and check **↵ Send** appears beside **Call Orchestrator**. With approval for a short paid Gemini Live session, press Call. Capture the opening animation, 380×344 sheet, Esc fold to 214×36, re-expansion and hang-up. The window includes an additional 24 pt transparent margin per side. Check that the clock continues across the fold, mute works in both sizes, and **Call ended** gives way to the original draft. Without a key, check the local companion opens Settings → Voice calls instead.

## Gotchas

- The signed-out state (no Factory key in the office) is a valid blocked state, not proof of a working session. `start.sh` prints it at launch.
- A floor worker and a building agent have different MCP permissions. `office_move` and visit tools are absent from the building surface; hires explicitly name a floor/repository.
- The Orchestrator's PTY host lives under the office's `orchestrator/.droid-office/` directory. Stop it during cleanup as well as floor hosts.
- Restart kills its session, spawns a fresh one (no `--resume`) and preserves its team. Turning it off stops only its own session.
- Wait for finite pane entrance animations before a companion screenshot; a visible DOM node can still be at zero opacity.
- Android hides every call button while the Orchestrator is blocked (for example by the owner's Factory 5-hour limit), but the web companion still offers the call. To reach the Android dock, pick an ungated model, such as a DroidProxy one, for the clone's Orchestrator in Settings → Orchestrator.
- Each clone starts with an empty `voice-calls.json`, so its totals count only that run's calls.
