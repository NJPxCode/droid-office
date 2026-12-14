# Android Workers list

The Android companion app lists every worker on every floor of the paired office, with status, model, task and branch. The owner opens a worker to read its Thread or Raw TTY and send it prompts.

## Sub-features

- `android-home` lists workers grouped by floor (`screen.home`, `home.worker/<id>`, `home.floor/<id>`).
- `android-status` shows each worker's status as the content-desc of `home.worker.status` (`Needs you`, `Working`, `Ready`, `Done`, `Asleep`).
- `android-open` opens a worker (`screen.worker`), with `worker.view.thread` and `worker.view.tty`.
- `android-dismiss` opens the send-home dialog directly from a building-wide Workers card.
- `android-hire` hires from the phone (`hire.droid`; `hire.shell` opens a shell at once).
- `android-hire-asks` opens a shell's terminal from Asks → Hire → Shell, without switching to Office first.
- `android-hire-snackbar` opens a shell immediately even while a Droid's Open snackbar remains visible.

## How to get to it (user POV)

- Open Droid Office on the phone and choose the Office tab (`tab.office`).
- Tap a worker card to open it.
- Tap Hire on Office, or Hire on an empty Asks tab, then Shell.

## Driving it with android-testing

Preconditions:

- `launch.sh` started this run's office and `doctor.sh "$RUN"` passed, reporting DroidSim ready.
- The debug app (`ai.factory.droidoffice.debug`) is paired with that office through [`android-testing`](../../android-testing/SKILL.md): `session.sh prepare --port "$PORT"`, launch `SIM_CMD` with `fireAndForget`, then `session.sh connect "$STATE"`. DroidSim is the default; nothing here needs `--emulator`.
- A worker is hired there (`hire-shell`), or hire one from the phone below.

Below, `UI="node .agents/skills/android-testing/scripts/ui.mjs --state $STATE"`.

- **Unit tests and lint.** Run `cd android && ./gradlew testDebugUnitTest :core:testAndroidHostTest lintDebug :core:lint`. Exit code `0`. Save the console to `$EVIDENCE/android/gradle.txt`.
- **Pair on loopback.** `connect` opens `droidoffice://pair?v=1&name=Office%20clone&t=loopback-verification&u=http://127.0.0.1:$PORT` and taps `pair.open`. DroidSim shares the Mac's loopback, so the app reaches the office with no `adb reverse`. The placeholder is not a real LAN token: the isolated server trusts loopback connections. Do not use this outside the isolated run.
- **Open the list.** `$UI wait screen.home`, then `$UI dump --filter home.` lists `screen.home` and a `home.worker/<id>` whose id matches the office's worker.
- **Status.** The same dump has `home.worker.status` with desc `Ready` for an idle Shell.
- **Hire from the phone.** `$UI tap home.hire` (or `home.hire_first` on an empty floor), `$UI wait hire.sheet`, `$UI tap hire.shell`: `screen.worker` opens on the new shell, and `$UI dump --filter worker.terminal` shows its prompt in `text`.
- **Dismiss.** On Workers, tap `workers.dismiss/<id>` and check for `send_home.dialog` without the actions sheet. Cancel with `send_home.cancel` and check the card remains. For a clone hire with a clean worktree and no unpushed commits, `send_home.option/all` becomes checked; an untracked file keeps `send_home.option/keep` checked. Confirm with `send_home.confirm` and check the card disappears without a floor switch. To check late failures, lock the test branch ref in the scratch clone before confirming from another floor. Expect a warning after the card disappears and verify the branch remains.
- **Proof.** `$UI shot $EVIDENCE/android/home.png`, and save `$UI dump` to `$EVIDENCE/android/home.txt`.

## Gotchas

- DroidSim runs Android 17 (API 37) with system services faked inside the app: no notification shade, no other apps and a UTC clock. Workers-list checks don't touch any of these.
- The pairing link and the device token are secrets. Do not dump them into evidence.
- A tag prefix taps the first match: `worker.input` hits `worker.input.direct`, so use full tags.
- On an emulator, `uiautomator dump` fails while a terminal is changing. Retry once it settles, or dump from the home screen. DroidSim's dump doesn't wait for idle.
- A debug build cannot install over a release build. Uninstalling the release forgets the owner's paired offices, so do not do it on the owner's phone.
