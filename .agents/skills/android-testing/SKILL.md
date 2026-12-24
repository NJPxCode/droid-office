---
name: android-testing
description: Run the debug Android companion in DroidSim (default) or an Android emulator, pair it with an isolated Droid Office clone, drive Compose screens and themes by Tags.kt name, capture screenshots, and tear down cleanly. Use when verifying Android UI, artwork themes, pairing, or mobile-host flows.
---

# Android testing against an isolated office

Pairs `ai.factory.droidoffice.debug` with an isolated [`office-clone`](../office-clone/SKILL.md), then drives Compose screens by their [`Tags.kt`](../../../android/core/src/commonMain/kotlin/ai/factory/droidoffice/core/Tags.kt) names.

**DroidSim is the default target.** The Android CLI's `android apksim` (aka DroidSim, enabled by `ANDROID_CLI_APKSIM=1`) runs the APK as one native process on Android 17 (API 37): no VM, no boot, about 0.5 GB of memory, on screen within a couple of seconds. The app shares this machine's network, so `127.0.0.1:$PORT` is the clone itself and no `adb reverse` is needed. It runs on Apple silicon Macs and Linux x86_64.

**Use `--emulator` only for what DroidSim lacks:** the notification shade and system UI, other apps (camera/QR scanner, browser, document picker, APK installer and self-update), `uiautomator`-only checks, a non-UTC time zone, or a specific device image. Name the reason in the evidence.

Never targets `:4600`, physical owner phones, or the release package `ai.factory.droidoffice`.

## 1. Prepare

```bash
.agents/skills/android-testing/scripts/session.sh prepare [--profile phone|tablet|foldable|...] [--window] [--fresh] [--build-server] [--skip-apk] [--keep-app]
.agents/skills/android-testing/scripts/session.sh prepare --emulator [--avd NAME | --serial ID] [--window] [--fresh] [--build-server]
```

DroidSim: runs `android update` and `android apksim -- version` (keeping the CLI and its apksim pack current; the first run downloads about 280 MB), builds the debug APK, wipes this run's instance (`--keep-app` keeps it), and writes `SIM_CMD`. A missing CLI fails with its install command. `--window` shows a Mac window instead of running headless.

Emulator: resolves `adb` and `emulator` (from `$ANDROID_HOME`, `android/local.properties`, or `~/Library/Android/sdk`) and selects a running `emulator-*` or an AVD (`Pixel_9_Pro_XL`, then `asks35`, then the first listed).

Both build `dist/` if absent, run `clone-office.sh`, and write a state file (`STATE=/tmp/android-test-XXXXXX`).

Done when `prepare` exits `0` and prints `STATE`, `BACKEND`, `PORT`, `CLONE_DIR`, `START_CMD`, and `SIM_CMD` (DroidSim) or `EMULATOR_CMD` (emulator, empty when one is already running).

## 2. Launch daemons (`fireAndForget`)

Start each printed command as its own **`fireAndForget: true`** shell call so Droid does not reap it when the shell exits:

```bash
/tmp/office-clone-XXXX/start.sh              # START_CMD
/tmp/android-test-XXXXXX.sim.sh > /tmp/android-test-XXXXXX.sim.log 2>&1   # SIM_CMD: runs until the app quits; the file is the app's log (crashes, ANRs)
~/Library/Android/sdk/emulator/emulator -avd Pixel_9_Pro_XL -no-snapshot-load -no-audio -no-boot-anim -no-window   # EMULATOR_CMD
```

Send `SIM_CMD` output to a file as shown: DroidSim logs heavily and dies with `Fatal signal 13 (SIGPIPE)` when a captured output pipe closes. After that signal, relaunch it and run `connect "$STATE" --no-pair`; it is not an app crash.

## 3. Connect and pair

```bash
.agents/skills/android-testing/scripts/session.sh connect "$STATE" [--no-pair] [--skip-apk] [--keep-app]
```

Waits for clone `/api/health` and the app's first screen (DroidSim) or `sys.boot_completed=1` (emulator, which also installs the APK, sets `adb reverse`, clears app data unless `--keep-app`, and grants notifications). Then opens `droidoffice://pair?...` on loopback, taps `pair.open`, and waits for the paired office (`tab.office` / `screen.home`).

Done when `connect` exits `0` and prints `READY BACKEND=...`.

After editing Kotlin code:

```bash
.agents/skills/android-testing/scripts/session.sh reinstall "$STATE"
```

The emulator reinstalls in place. DroidSim rebuilds the APK and quits the app; relaunch `SIM_CMD` with `fireAndForget` and run `connect "$STATE" --no-pair` (the pairing and app data survive).

## 4. Drive UI and capture proof (`ui.mjs`)

Pass `--state "$STATE"` so every command targets this run's instance or emulator (`--instance NAME` or `--serial ID` work without a state file):

```bash
UI="node .agents/skills/android-testing/scripts/ui.mjs --state $STATE"

$UI dump [--filter worker.] [--raw]              # tagged nodes with centers, text, desc and checked/selected
$UI wait tab.office --timeout 20                 # wait for a tag (exact or prefix match)
$UI tap home.worker/ --scroll                    # tap by exact tag, prefix, --text, or --desc
$UI type composer.input "Hello world" [--clear]  # focus an input and type
$UI theme orbital-foundry                        # switch theme (or: default / original)
$UI open "droidoffice://open/worker/<id>"        # fire a deep link into the debug app
$UI shot /tmp/proof.png                          # validated PNG
$UI back | $UI key 4 | $UI swipe 540 1600 540 600
```

- **Tags:** every name in `Tags.kt` (summarized in `android/README.md`). DroidSim reads them from `android apksim -- ctl <instance> dump-views`, the emulator from `uiautomator dump`; `ui.mjs` gives both the same output. `worker.terminal`'s `text` holds the visible terminal, so a dump reads output without a screenshot.
- **Prefix taps:** a prefix matches the first tag that starts with it (`worker.input` hits `worker.input.direct`); use full tags for controls with long-named siblings.
- **Profiles:** `--profile tablet` (2560×1600) exercises the side-by-side layouts; `android apksim -- profiles` lists the rest. Each prepared run has its own instance, so runs can go in parallel.
- **Hiring test workers:** follow [`office-clone`](../office-clone/SKILL.md) section 4 (cheap models like `claude-haiku-5-5`, or a Shell worker when no LLM turn is needed).
- **Secrets:** never commit or log pairing links or device tokens.

## 5. Clean up

```bash
.agents/skills/android-testing/scripts/session.sh down "$STATE" [--stop-emulator]
```

Quits and deletes the DroidSim instance (or removes `adb reverse`, stopping the emulator when `--stop-emulator` is passed or `connect` booted it), stops the clone server and socket-matched PTY hosts under `$CLONE_DIR`, deletes `$CLONE_DIR`, and removes `$STATE`.

Cleanup is complete when `down` exits `0`, the clone port is free, `$CLONE_DIR` is removed, and `android apksim -- instances` no longer lists the run's instance.
