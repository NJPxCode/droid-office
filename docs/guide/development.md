# Development

Developers can clone, run and modify the source on their own machines. Source checkouts and custom deployments are not supported production installs; the production distribution is the [Mac app release](getting-started.md#the-mac-app).

```bash
git clone https://github.com/nikships/droid-office.git
cd droid-office
npm ci               # also builds, and installs the pre-commit hook
npm run dev          # Vite on :5173, server on :4600
npm run build        # vite (client) + tsc (server and desktop app) + the native Metal presenter (macOS only)
npm run lint         # Oxlint + Biome policy and formatting checks, fails on any warning
npm run format       # Biome: rewrite the files in the house format
npm run typecheck    # npm-locked Bun: all five TypeScript projects
npm test             # parallel Node test suite
npm run test:coverage  # parallel Node test suite with coverage floors (runs in CI; needs Node 22.8+)
node bin/droid-office.js /path/to/project
npm run desktop      # builds, then runs the Mac app from the checkout (it doesn't update itself)
npm run package:mac  # builds release/Droid Office.app, a dmg and a zip; signs with your Developer ID if the keychain has it
```

`npm run package:mac` notarizes the app too when `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` are set; `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac -- -c.mac.identity=null` builds it unsigned. electron-builder's settings are in [`electron-builder.yml`](../../electron-builder.yml), and the icon and entitlements in [`build/`](../../build).

A worktree the office cuts of this repository sets itself up from [`.droid-office.json`](../../.droid-office.json): it copies `android/local.properties` from the checkout when there is one and runs `npm ci`.

**Amp orbs.** [`.agents/setup`](../../.agents/setup) uses the orb's Node.js and npm, installs the locked dependencies for the office and website, builds the office, and caches the pinned Chromium used by the Whiteboard renderer. Amp can reuse an exact snapshot without running setup. When updating an older snapshot, setup reuses its npm dependencies if the lockfile, package manifests, Node.js and npm are unchanged, but rebuilds the current checkout. Waking a paused orb does not reinstall anything. Android SDK and Gradle setup is separate (see [Android development](../../android/AGENTS.md)); Mac packaging still needs macOS.

**Lint and format.** [Oxlint](https://oxc.rs/docs/guide/usage/linter.html) runs the correctness rules in [`.oxlintrc.json`](../../.oxlintrc.json). Its categories do not map one-to-one to Biome's recommended preset, so [Biome](https://biomejs.dev) deliberately remains a compatibility check for the existing recommended lint policy, including suspicious, complexity and style rules. This is not yet an Oxlint-only lint gate. Both CI and pre-commit run both linters; CI also checks formatting. [`biome.jsonc`](../../biome.jsonc) keeps two-space indents, single quotes, semicolons, trailing commas and 240-column lines. `npm run format` fixes the formatting.

**Typechecking.** [`bun check`](https://bun.com/docs/runtime/check) reads the same tsconfigs and reports TypeScript 7 diagnostics without emitting files. Bun embeds TypeScript 7.0.2, matching the locked `typescript` package. Builds still use `tsc` to emit JavaScript. npm supplies Bun from `package-lock.json` on developer machines and all CI runners; a global Bun installation is not required. A scripts-disabled install leaves Bun's executable as a stub, so run `npm rebuild bun` after `npm ci --ignore-scripts` before typechecking, as website-only CI does.

**Pre-commit hook.** `npm ci` or `npm install` in a clone points git at [`.husky/`](../../.husky) (through the `prepare` script), and every commit then runs [lint-staged](https://github.com/lint-staged/lint-staged) and `npm run typecheck`. lint-staged runs `oxlint --deny-warnings` and `biome check --write --error-on-warnings` on the staged files, so formatting is fixed and added to the commit, and a lint finding stops it. The hook is a convenience; CI runs the same `npm run lint` and `npm run typecheck`. `git commit --no-verify` skips it, and `HUSKY=0` skips installing it. It isn't installed in CI (`CI=true`) or where dev dependencies aren't.

**Test suite and coverage.** `npm test` runs all files in `tests/*.test.ts` in parallel, and `npm run test:coverage` enforces the line and function coverage thresholds in `package.json`. GitHub Actions runs `npm run test:coverage` on PRs, `main` pushes, and manual releases, alongside checkout startup, sandboxed Chromium rendering, and signed-app startup checks. For interactive UI, 3D rendering, or live workflow changes, also verify against a running clone (`office-clone` / `verify-droid-office`).

**Voice relay eval.** `npm run eval:voice` places scripted calls with the real Gemini Live model over the office's locked voice setup, both typed and spoken (Gemini TTS), with a scripted Orchestrator behind the real relay, and scores each call with hard checks and an LLM judge. `npm run eval:voice-hint` has a real Droid Orchestrator answer spoken requests with and without its voice notices (`VOICE_CALL_CONTEXT` and `voiceSourceContext`) and judges how well each reply works read aloud. Both need `GEMINI_API_KEY` (and `FACTORY_API_KEY` for the hint eval), spend real credits, and stay out of `npm test`. Run them after changing the relay brief, its tool descriptions or those notices; see [tools/voice-eval/README.md](../../tools/voice-eval/README.md).

**An intermittent failure.** Keep the failing assertion, commit, and environment. Repeat just that file in fresh processes on the same revision and record every outcome; a green rerun doesn't erase the first failure. Verify the fix also rejects a deliberately broken outcome. If you can't reproduce the failure, say so rather than labelling it a flake.

`npm run dev` runs Vite with hot reload on :5173 and proxies to the server on :4600. Server edits restart the server, not the workers.

### Source hot reload with the normal local launch

For a local checkout started with **`npm run build && npm run start`**, open **⚙️ Settings → Office & floors → Source hot reload** and enable it. The choice is saved in the office’s `.droid-office/hot-reload.json`. Enabling it builds once immediately; after that, saving client source, shared code, styles, HTML, public assets or the Vite/TypeScript build configuration triggers another build. It watches the checkout the office itself runs from, not whichever project floor is open. No separate dev server is needed.

The office checks for changes every second and waits briefly for saves to settle. It typechecks and builds the client in child processes into a private staging folder, then switches to the complete bundle and refreshes the browser. It does **not** replace individual live three.js modules: a full page refresh avoids stale scene objects, event listeners and incompatible module state after arbitrary game changes. The server, workers and PTYs keep running. Your saved browser settings, floor and position return, but open windows, unsent drafts and browser-only game state may need reopening.

A failed typecheck or build leaves the last successfully built office running and shows the error. Fixing the source retries automatically; **Build & reload** retries manually. A small recovery script is served independently of the game bundle and kept unchanged for the server’s lifetime, so even a game startup error can show **Retry build** and **Disable hot reload** and recover on the next successful build without a reload loop. Earlier hashed chunks stay available for tabs still running an older build. Temporary builds are removed on graceful shutdown; a force-killed server may leave its own `hot-reload-*` staging folder behind.

**Boundary:** this reloads browser game logic, visuals and UI, not running server modules or terminal lifecycles. Server changes, shared/server-side logic, protocol changes and dependency changes show a **server restart required** warning; run the normal build/start workflow to apply those consistently. A compilable client change can still contain a runtime bug or be incompatible with the old server—reload cannot guarantee arbitrary code is correct. Newly added dependencies must be installed normally. Source hot reload is unavailable in packaged installs without source or development dependencies. Vite’s :5173 dev page continues using Vite’s own reload instead.

### Automation API (`window.office`)

Every office tab has `window.office`, so an agent or a browser test can check a client change without steering by hand: no WASD, no lining up with a desk, no pressing E. Each command returns a promise. It resolves with a `state()` snapshot once the action has finished (you've arrived, the window is open, the ride is over). It rejects with an `Error` that says why: no such desk, stuck on the way, riding the elevator.

| Command | What it does |
| --- | --- |
| `office.list()` | Everything `goTo` takes from here, each with `id`, `kind` (`desk`, `board`, `place`, `floor`), `label` and, for a desk, its `worker` |
| `office.goTo(target, { walk?, timeout? })` | Puts you at a desk (behind the worker), a board or a place, facing it. `target` is a `list()` id (`desk-3`, `issues`, `jukebox`, `elevator`, `orchestrator`, or a Mission Control bot's worker id), a worker's id or name, a desk's label, a floor's id or name, or `roof`. `{ walk: true }` walks there along the office's paths instead |
| `office.interact(key = 'E')` | Presses E, P, R, X, B, C or O at what you went to, or else at the nearest thing in reach, as if you faced it. E at a worker opens its terminal; at a board, it opens the board. On a ladder, E gets you off it as the key does, at the floor or dropping from where you are; it is refused while you go through the hatch. Other keys, `goTo` and riding wait until you're off |
| `office.open(id)` | Runs a ☰ menu command: `issues`, `pulls`, `pipelines`, `whiteboard`, `search`, `elevator`, `roof`, `decor`, `settings`, `phone`, `help`, `upgrade`, `waiting` |
| `office.commands()` | Those commands, with whether each is offered here and why one is blocked |
| `await office.readTerminal()` | Page-local, read-only snapshots of visible terminal panes: `[{ workerId?, text }]`. Text includes retained scrollback, with soft wraps joined. A write, resize, close or competing read can abort a capture; retry once output settles. Not exposed by the HTTP automation relay or WebMCP. |
| `office.closeAll()` | Closes every open window |
| `office.ride(floor)` | Takes the elevator to a floor (id or name) or `roof`, and resolves once the doors open there |
| `office.teleport(floor)` | Instantly switches to a numbered floor (id or name), preserving position and view, like Command+number. Does not target the roof |
| `office.camera(preset)` | A fixed camera so screenshots compare between runs: `first`, looking straight ahead, level |
| `office.height(scale)` | Smoothly sets eye height to 1–3 times the default, resolving when it settles; `state().player.eyeHeight` reports it in meters |
| `office.frameStats({ reset? })` | Frame pacing since the last `{ reset: true }`, or over the last minute: `frames`, `fps`, `frameTime` (p50, p95, p99, max ms), `missed`, `repeated`, `cpu` and `gpu` per pass, `refreshHz`, `fpsCap`, `renderer`, `backend`, `pace`, `output` and `rawMouse` |
| `office.presenterStats({ reset?, samples? })` | The Mac app's native presenter numbers since the last `{ reset: true }`: `presented`, `dropped` (frames replaced before a refresh could show them), `ticks`, `ticksWithFrame`, `maxInFlight`, `fps`, and `interval`, `latency` (paint reaching the presenter to the display showing it), `wait` (time in the mailbox) and `gpu` as p50, p95, p99 and max ms, plus `late` and `early` frames against `plannedMs`; `samples: true` adds every presented frame (id, paint arrival, display link tick, target time, presented time in seconds on the app's monotonic clock, GPU ms). `null` in a browser |
| `office.state()` | JSON for assertions: floor, position, facing and view, seat, what E would use (`using`), open windows (`modals`, by their labels), the open terminal, workers with desk and status, floors, and Mission Control's building agents (`agents`: the Orchestrator while it's on, then the bots, each with `remote`, `status` and `waiting`) |
| `office.visits()` | The floor's visits as the server sent them, and per worker its part in one: `step` (`getting up`, `walking`, `at spot`, `walking back`, `sitting down`, `seated`), `pose` (`stand`, `peer` while reading, `talk`), position, `facing`, `lean`, and `says` (its speech card) |

With [agent-browser](https://github.com/vercel-labs/agent-browser) (`agent-browser eval --stdin`) or Playwright (`page.evaluate`):

```js
const o = window.office;
await o.goTo('Ada');                       // a worker's name, or 'desk-3'
await o.interact();                        // E: its terminal opens
await o.goTo('issues');
const s = await o.interact();              // E: the Issues board opens
s.modals;                                  // [{ label: 'Issues board', doing: '📋 at the issues board' }]
```

Wait for `window.office && office.state().floor` before the first command; a new browser profile shows the character picker first. A headless browser runs the office on the GPU when started with `--use-angle=metal` on a Mac; without it WebGL falls back to software and runs at a few frames a second. `.agents/skills/office-clone/scripts/office-run.mjs` drives a copy of an office this way from a script, in Playwright's headless shell.

Without a browser driver, the server runs the same commands in the office tab opened last (not a phone), and answers with what the command resolved to or why it failed:

```bash
curl -s localhost:4600/api/automation -H 'content-type: application/json' -d '{"cmd": "goTo", "args": ["desk-3"]}'
# {"ok": true, "value": {…the state…}}  · 422 {"ok": false, "error": "…"} · 409 no tab open · 504 no answer in time
```

`args` is the command's arguments as a JSON array, and `timeout` (milliseconds, default 90 000) is how long to wait for the tab.

Rules for changing the code are in [`AGENTS.md`](../../AGENTS.md). A directory with its own rules has an `AGENTS.md` beside the code; the root file lists them.

## Releases

Every change to the app that lands on `main` is published as a GitHub release by [`.github/workflows/release.yml`](../../.github/workflows/release.yml). The Mac app is the only supported production installation; there is no standalone server tarball or npm publication, and `package.json` marks the package private.

The checked-in workflow runs the Node job (`release`) on the owner's Mac Mini for pull requests from branches in this repository, except those opened by Dependabot. Fork and Dependabot pull requests run that job on GitHub-hosted `macos-26`. All pull requests use GitHub-hosted `macos-26` for native Mac presenter and shared-core iOS checks and `ubuntu-latest` for change detection, website and Android checks. Pushes to `main` and manual runs use the Mac Mini. See [CI on the Mac Mini](#ci-on-the-mac-mini) for its toolchain and repair instructions.

Same-repository PRs from any author except Dependabot, including other GitHub Apps and bots, run their install scripts and checks under the login that signs releases when the workflow runs. The checkout startup check uses a temporary home directory so bundled skills do not land in the signing login's home. The publishing steps stay off, but the processes are not isolated from that login or from `main` jobs on the Mini's three shared runner instances.

On each instance, checkout removes untracked and ignored files and resets tracked files. It can reuse the repository's `.git` directory, including its config and hooks. A PR can therefore leave a hook that runs during a later `main` job's checkout on that instance. The `publish` job does not check out the repository or run workspace code.

A fork can change the workflow, including its runner labels. The repository's fork pull-request approval setting (**Settings → Actions → General**) controls which runs need approval. Review workflow changes before approving a run: an approved or exempt run can target the Mac Mini.

Pull requests run only the checks affected by their paths: the office build, lint, typecheck and checkout startup smoke test; the website build and checks; Mac source and native presenter compilation; Android app and core JVM tests and lint; and the shared Kotlin library build for iPhone with its common tests on an iOS simulator. The iOS check needs Xcode and an installed iOS simulator runtime (`xcodebuild -downloadPlatform iOS` on the Mac Mini). They never set release versions, download Electron, package an unsigned Mac app, build a release APK or upload release artifacts. Website lint and typecheck run only once when the repository-wide Node checks also run. Only the change-detection job fetches git history to compare the complete change and count commits for release versions. New pushes to a PR cancel its older run.

The Node job caches the pinned Chromium headless shell with GitHub Actions on hosted runners. Mac Mini PRs install it in the runner's temporary folder so different PR revisions cannot replace or prune the browser used by another job. Main and manual runs reuse the Mini's persistent browser folder. On both types of runner, the job launches Chromium with the sandbox enabled and renders a page. A failed render or a smoke check that exceeds one minute fails the job.

On `main`, the affected platforms also build release artifacts. The Mac job signs the app with the Developer ID from the repository's secrets (`MAC_CERTS`, `CERT_PASSWORD`), notarizes the app and its disk image with Apple (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`), starts the office on the app's own Electron, and checks that the native presenter (`presenter.node`, built for arm64 and macOS 14) is bundled and signed under the hardened runtime with the app's Developer ID. The app's startup check loads the presenter, runs its Metal probe, and tests its macOS 14 and Apple silicon gates (`--startup-check`). The release's `latest-mac.yml` carries `minimumSystemVersion: 23.0.0`, so Macs on macOS 13 or earlier are not offered it. The Android job builds the signed companion APK.

Only once all affected checks and builds pass does the release go up, marked Latest, with the dmg, zip, update metadata and companion APK. Unchanged platforms retain their existing signed assets and versions, so both installed apps can keep reading Latest. Test/docs-only changes publish nothing. A manual workflow run checks every platform, but builds and publishes release artifacts only when run on `main`. A release is named after `package.json`'s major.minor and the number of commits on `main` (`v0.1.68`), so every release is a new version the app updates to; bump `package.json` to start a new minor version.

### CI on the Mac Mini

The runner is the repository's own, registered in **Settings → Actions → Runners** as `mac-mini-droid-office`, `mac-mini-droid-office-2` and `mac-mini-droid-office-3`, all with the labels `self-hosted, macOS, ARM64, droid-office`, and started by launchd agents at login (`~/Library/LaunchAgents/actions.runner.nikships-droid-office.*.plist`). Their files are in `~/actions-runner-droid-office`, `-2` and `-3` on the internal disk. Three instances mean three jobs at a time, where one meant the Mac build, the Node checks, Android and the website ran one after another.

Three rather than two because GitHub decides which idle runner a queued job lands on. `release`, `website`, `mac` and `android` all become ready together, so four jobs can want three runners, and the third makes the 6-minute Mac build wait far less often than it did with two. It doesn't guarantee it never waits: a fourth runner would. All three share the machine's 10 cores and 16 GB, and the Mac build finishing sooner is usually worth more than running a fourth heavy job.

Because the jobs share one machine, the workflow is written so they can run side by side:

- An office the workflow starts listens on a free port picked at run time (`.github/scripts/free-port.mjs`), not on 4700.
- Gradle's build cache in `~/.gradle` carries over between runs. Its daemon doesn't: the runner kills what it spawned when a job ends.
- The `publish` job runs from the runner's temp folder. The built app and APK go from the platform jobs to `publish` through `~/ci-artifacts/run-<run id>` on the machine's disk, instead of being uploaded to and downloaded from GitHub's artifact service. The last published set is kept in `~/ci-artifacts/latest-release`, so a release that rebuilt only one platform reuses the other's assets instead of downloading 400 MB. `publish` clears the run's folder in a final `always()` step, and the `changes` job sweeps folders older than two days.

The machine, not the workflow, provides the toolchain. A job that needs another tool adds it here rather than to the workflow:

| Tool | Where |
| --- | --- |
| Node 22 or later | `/opt/homebrew/bin/node`, on the runner's `PATH` (26 today; a newer major passes the check, an older one fails it) |
| Xcode and the macOS SDK | `/Volumes/NVMe/Xcode.app`, through `DEVELOPER_DIR` in the launch agent. The Node job compiles the native presenter during `npm ci`; the Mac job also uses Xcode to build the app. |
| JDK 21 | `/opt/homebrew/opt/openjdk@21`, through `JAVA_HOME` |
| Android SDK | `~/Library/Android/sdk`, through `ANDROID_HOME` and `ANDROID_SDK_ROOT` |
| GitHub CLI | `/opt/homebrew/bin/gh`, which `publish` makes the release with |
| Chromium for the Whiteboard tests | `~/Library/Caches/droid-office/ci-browsers`, downloaded by `droid-office browser install` |

Jobs that check out code run `.github/scripts/runner-toolchain.sh` to check only the tools they use (for example, `runner-toolchain.sh node java android`). `publish` checks `gh --version` directly. A missing tool fails the job that needs it.

Because the jobs run as the owner, in their session, on their Mac:

- The signing keychain is temporary. The Mac job imports the Developer ID into a keychain under the runner's temp folder, and a final step marked `always()` puts the previous default keychain and search list back and deletes it, even when the run failed or was cancelled. A run killed outright can leave that temp keychain as the default, so the next Mac job puts the login keychain back before it builds.
- The runner empties its temp folder between jobs. Builds keep reusable artifacts outside both that folder and the checkout, like the persistent Chromium folder above.
- Signing, notarizing and the app's startup check run against the real Mac, so they run exactly as they do for the owner.

The machine is reachable only over the owner's tailnet, and the runner makes an outbound connection to GitHub, so nothing is exposed to the internet.
