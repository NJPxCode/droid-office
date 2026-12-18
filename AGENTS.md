I am the only user of Droid Office.

# Droid Office

A 3D browser and Mac office where one owner hires Droid workers at desks and works in their live PTYs, backed by a Node server, a Vite/three.js client, and web and Android companions.

## Subsystem and design references

- **Subsystems** (status hooks, PTY host, worktrees, pipelines, floors, `.droid-office/` state files): read and update the matching bullet in [docs/guide/how-it-works.md](docs/guide/how-it-works.md) in the same change.
- **Implemented design specs** (follow and keep current when changing their area):

| Area | Spec |
| --- | --- |
| Single-owner boundary (named guest chat in the web companion only; no accounts, calls or 3D multiplayer) | [docs/single-owner.md](docs/single-owner.md) |
| Factory: API key, computers, sessions, credits, CI, AutoWiki, cloud workers | [docs/factory.md](docs/factory.md) |
| Whiteboard: cards, live iframe bridge, marks and comments, Chromium renders | [docs/whiteboard.md](docs/whiteboard.md) |
| Web, Mac and Android terminals: renderer, lifecycle and measured compatibility | [docs/terminal-engines.md](docs/terminal-engines.md) |
| Companion appearance: artwork themes, immersive treatments and migration checklist | [docs/companion-themes.md](docs/companion-themes.md) |
| Companion Thread turns: prompt bubble, turn clock and fold, one live phase (web and Compose) | [docs/companion-thread.md](docs/companion-thread.md) |
| Setup & Subscriptions: Droid install and sign-in, welcome, DroidProxy, quota, pace and model eligibility, Artificial Analysis benchmarks | [docs/subscriptions.md](docs/subscriptions.md) |
| Office MCP: worker tools for teams, subagents, visits, questions and Whiteboards | [docs/office-mcp.md](docs/office-mcp.md) |
| Local telemetry: investigate an incident, trace a prompt or review a week of usage | [docs/telemetry.md](docs/telemetry.md) |
| Mission Control: Orchestrator, external Tailscale bots, remote MCP | [docs/mission-control.md](docs/mission-control.md) |
| External guest sharing: share links, presets, the Funnel guest backend, enforcement, audit | [docs/guest-sharing.md](docs/guest-sharing.md) |

## Repository map

Each directory with local rules carries its own `AGENTS.md`:

| Path | Role |
| --- | --- |
| `src/server/`, `src/server/office-mcp/` | Node daemon (CLI, workers, PTY host, hooks, boards, pipelines, floors) and Office MCP tools |
| `src/shared/` | Pure ES2022 types and logic shared by server and client (`protocol.ts`, `prompts.ts`, `layout.ts`) |
| `src/client/` | Vite app: `ui/` (DOM modals and panels), `world/` (three.js scene), `/dashboard` (web companion) |
| `src/desktop/`, `native/`, `build/`, `electron-builder.yml` | Mac Electron main process, Objective-C++ Metal presenter, signing and packaging |
| `android/` | Kotlin/Compose phone and tablet companion (independent Gradle build) |
| `ios/` | Xcode host for the Android companion’s Compose screens; [simulator and TestFlight builds](ios/README.md) |
| `website/` | Public React/Vite marketing site workspace (`firebase.json`) |
| `bin/`, `tests/`, `tools/`, `deploy/`, `docs/` | CLI entry, `node:test` suites, asset generators and frame benchmarks, AWS EC2 scripts, user guide and specs |

## Commands

Run from the repository root with npm (`package-lock.json` is the sole lockfile). Android commands live in [android/AGENTS.md](android/AGENTS.md).

- `npm ci`: clean install; `prepare` installs `.husky/pre-commit` and runs `npm run build`.
- `npm run dev`: Vite on `:5173` proxying to the watched server on `:4600`.
- `node bin/droid-office.js <project>`: runs built `dist/` (run `npm run build` after source edits).
- `node --import tsx --test tests/<name>.test.ts`: runs a single test file.
- `.droid-office.json` configures fresh worktree setup (`npm ci` after copying `/android/local.properties` when present); update it whenever a fresh clone needs another step or local file. Verify the [starting branch, floor overrides and setup hires](.agents/skills/verify-droid-office/features/worktree-setup.md) on a clone.

## Conventions

- Assume users update to the latest versions. Never add backward compatibility for older clients, servers, or releases.
- The owner runs Droid Office with full permission bypass, so tool permission prompts never appear; only AskUser-style questions wait on the owner. Never claim an action is waiting on a permission prompt.
- Keep `.droid-office/` (runtime config, workers, scrollback, worktrees) and `.env*` files untracked. Update `.env.example` whenever adding, renaming or removing an env var (`tests/env-example.test.ts` enforces parity).
- The signed Mac app release (with the paired Android APK) is the only supported production distribution, and `package.json` stays `"private": true` (no standalone tarballs, installers or npm publishing).
- The Mac app ships unpacked (`asar: false`) and runs the office, PTY host and worker hooks on `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. Route any new `process.execPath` script through `runAsNode` in `src/server/workers.ts` as a file on disk.
- Bump `version` in `package.json` only to start a new minor; CI releases every `main` merge as `v<major>.<minor>.<commit count>`.
- Prefix commit subjects with `feat:`, `fix:`, `docs:` or `chore:`. Fix everything `.husky/pre-commit` (`lint-staged` + `npm run typecheck`) reports rather than bypassing with `--no-verify`.
- `npm run lint` runs Oxlint (`.oxlintrc.json`) and Biome (`biome.jsonc`). Fix findings in source code; linter suppressions and rule-config edits are off the table.
- `npm run typecheck` uses the npm-locked `bun` binary across all five projects. After `npm ci --ignore-scripts`, run `npm rebuild bun` first.

## Companion parity

When a web companion (`/dashboard`) fix or feature applies to mobile, implement and verify the matching Android change in the same work. Centralize shared logic in `src/shared/` where practical; where platform boundaries prevent sharing, keep behavior aligned and tested on both sides.

## Testing the running office

Scale verification to risk: focused unit tests settle bounded logic changes; exercise the running office whenever a change surfaces in UI, rendering, IPC or live workflows.

- **Clone (`office-clone` skill)**: default target for running-office checks, bug repros, and PR screenshots or video. Copies the owner's floors, Factory/Jira connections, decor, Whiteboards and browser settings without touching `:4600`.
- **Android companion (`android-testing` skill)**: default target for Android UI checks, repros and screenshots. Runs the debug APK in DroidSim (the Android CLI's `android apksim`, Android 17) paired with a clone; pass `--emulator` only for the notification shade, other apps or system UI, which DroidSim lacks.
- **Owner's live office (`:4600` and paired adb devices)**: use when verifying web companion or Android changes directly against the owner's active setup.
- **PR end-to-end proof (`verify-droid-office` skill)**: launches an isolated clone (or `--fresh` when no office is installed), drives the feature, and captures screenshots and transcripts.
- **Thread view and transcript changes**: verify in the web companion with `verify-droid-office`'s `scripts/thread.mjs` on a `launch.sh --companion` clone, never the 3D office or a hand-written steps file.
- **Droid sign-in in clones**: a clone's `start.sh` signs Droid in with the office's Factory key and copies the owner's Droid model settings under its scratch `HOME`. Never hand-build a scratch home, export the key yourself, or run a clone under the real `HOME`.

Use real account state. When an item to show does not exist yet, create it through the product or API (with owner approval if it costs money or writes externally) and delete it afterwards; never substitute mocked, seeded or empty `git init` data. Unit-test stubs follow [tests/AGENTS.md](tests/AGENTS.md).

When spawning real Droid CLI workers for repros, verification or live checks, use native Factory Haiku 5.5 (`claude-haiku-5-5`, 0.04x) or DroidProxy Luna 6 / Haiku 5.5 (when available in the office's model list) unless the check specifically requires another model. Never pick legacy Haiku 4.5 (`claude-haiku-4-5-20251001`, 0.4x — 10× the credit multiplier).

Test the Mac app only with a properly signed build (using `--user-data-dir`; see [src/desktop/AGENTS.md](src/desktop/AGENTS.md)) or an isolated browser. Never modify an `.app` bundle or copy, which breaks its signature and triggers macOS "app is damaged" warnings; report when neither option is available.

## Pushing and pull requests

Target `nikships/droid-office` on `origin` for every push and PR, never upstream `AgentSystemLabs/agent-office`:

```bash
gh pr create --repo nikships/droid-office --base main
```

(`nikships/droid-office` is a fork, so bare `gh pr create` defaults to `AgentSystemLabs/agent-office`; never add or push to an `AgentSystemLabs` remote.)

## Validation before a PR

Build from the lockfile (`npm ci`), lint, typecheck, and run `npm run test:coverage` (or `npm test`) locally. Record the commands and results in the PR. `npm run test:coverage` runs in CI on PRs, `main` pushes, and manual releases.

- **Server startup changes**: run the "Start the office from the checkout" smoke step from `.github/workflows/release.yml` locally.
- **Packaging or Mac app startup changes**: package and run the Electron startup smoke check locally before merging (packaging and notarization run only on `main` on the self-hosted Mac Mini runner; see [docs/guide/development.md](docs/guide/development.md#ci-on-the-mac-mini)).
- **New CI checks or platform inputs**: add the step in `.github/workflows/release.yml`, list its paths in both `push.paths` and `pull_request.paths`, and wire job routing in `.github/scripts/release-changes.mjs` (`checksFor`).
