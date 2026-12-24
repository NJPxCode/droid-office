# External guest sharing

Implemented. The owner can make a secret **share link** that opens the web companion for someone outside
their tailnet. Make one link per teammate; its label is the name everyone sees. A link isn't an account:
anyone who has it can act under that name, within its preset. There are no calls or shared cursors
(see [single-owner.md](single-owner.md)). Code says "guest link"; the UI says "Share" and "share link".

## Presets

Every link has exactly one preset. All five can chat; only write presets can change the office within their scope.

| Preset | Scope | Can change things | Mission Control |
| --- | --- | --- | --- |
| `view-office` View only (entire office) | every open floor | no | watch |
| `view-worker` View only (single worker) | one worker on one floor | no | hidden |
| `view-floor` View only (selected floors) | one or more selected floors | no | hidden |
| `edit-floor` Selected floors (full read & write) | one or more selected floors | yes | hidden |
| `edit-office` Complete access overall | every open floor | yes | watch and drive |

Settings and their actions (connections, prompts, models, setup, limits, upgrades), pairing and devices,
remote MCP, share-link management and the sharing toggle, floor management, the office shell, automation,
decor and the jukebox stay owner-only for every preset, including `edit-office`. The presets and their
words are in `src/shared/guest-links.ts`.

- **Floor chat.** The companion sidebar shows the people on your current floor, who is typing, and their messages. One link in multiple tabs counts as one person on that floor. Single-worker links join their worker’s floor chat while the worker is there; they do not gain access to other workers. Tell teammates which floor you are sharing before posting sensitive content. The owner can set a display name and picture in **Settings → Devices & sharing → Sharing & chat → Chat profile**. Guests in the chat see both. Paste pictures or pick files, up to 10 attachments per message (8 MiB each, 12 MiB combined). Pictures can be previewed before sending and open from the inline gallery in the full-screen viewer. There is no per-worker chat or notification. Each floor keeps its latest 100 messages and up to 100 posted attachments (24 MiB) in memory. Sending over the budget evicts the oldest whole attachment batches. Unsent uploads have a separate budget and don't evict posted attachments. Closing the floor or restarting the office clears the chat.
- **Worker inputs.** The Thread composer and permission controls are separate from chat. The guest audit records accepted worker writes under the guest’s name, never floor chat, typing or chat attachments. Threads do not show a separate input history.
- **Floor links leave out workers touching unshared floors.** A `view-floor` or `edit-floor` link shows
  workers on its selected floors only when every repository the worker works in (its `repos`) is also in
  that link's selected floors. A worker that reaches an unshared floor is left out; share such a worker with
  a single-worker link (view-only; the worker arrives without its entries for other floors) or an office link.
  An HTTP request that names another floor's repository with `?repo=` answers 404 unless the link reaches that
  floor, and a guest's hire can add only repositories on floors the link reaches. Such a worker comes and goes
  without any frame to a floor link, its departure included: the office sends a departure with the floors the
  worker worked in, so only links that could see it hear that it left.
- **Threads, never terminals.** A worker's terminal (its PTY) has one size, the owner's window's, so a
  guest reads every worker through its Thread, which lays out for any screen. The office never streams a
  terminal to a guest (`term.snapshot` and `term.data` are dropped, and a guest's `worker.attach` only
  opens the worker, as a Thread does), refuses a guest's `term.resize` on every preset, and serves none of
  the terminal's HTTP routes. An edit guest's Thread still types its keys (`term.input`), such as Esc to
  stop a turn.
- **No shells.** A plain shell worker is all terminal, so no preset ever sees one: it is left out of every
  roster, frame and route, the Share window offers no shell for a single-worker link, and a guest's hire
  of a shell is refused. The office's own shell stays owner-only too.
- **Changes are for edit presets.** Listing and reading a worker's changes (`changes.watch`,
  `changes.unwatch`, `changes.diff`) needs an edit preset and is not audited; only edit links receive the
  `changes` and `changes.diff` frames. View presets keep only the changed-picture route
  (`GET /api/changes/file`).
- **Connections stay the owner's.** Connecting, refreshing or changing
  the Jira and Factory connections is owner-only, and their state never reaches a guest. A cloud
  hire from an edit preset still runs on the owner's Factory computers.
- **Mission Control without its settings.** Office presets get Mission Control with the Orchestrator's
  saved settings reduced to whether it is on (no model or effort), and without external bots. When the
  Orchestrator cannot start (Droid signed out, its model's subscription missing), office links see **Not
  available right now** in place of the owner's reason and no Settings pane, and a guest's prompt is
  refused with the same line.
- **News follows the workers a link sees.** A notice (toast) that names workers reaches a link only when
  the link sees every worker it names, including a worker that has since left. Visits and what visitors
  say reach a link only when it sees both the visitor and the host, on a floor whose content it sees. A
  floor link shows a visit only while both workers are still in the office and in its scope, so a visit
  whose host or visitor was sent home mid-visit reaches only office links. A single-worker link gets no
  visits.
- **Actions on several workers stay in scope.** Rebuilding every lost worktree from a share link rebuilds
  only the workers the link sees, and a guest's press of a Whiteboard button reaches the card's last
  editor only when the link sees that worker.
- **A floor's own news reaches its guests.** Notices about a floor that name no worker reach every link
  that sees that floor's content (never a single-worker link). They include the floor's Jira
  notices (such as an epic key) and picture notices. A share link is for a teammate the owner trusts
  with the floor. The Jira board, its setup and its actions stay owner-only.

## Transport: a Funnel-only guest backend

Guests are outside the tailnet, so the office publishes a third loopback listener, the **guest backend**
(`src/server/guest-funnel.ts`), through [Tailscale Funnel](https://tailscale.com/kb/1223/funnel). It is
separate from the main listener and from the tailnet Serve backend (`tailnet-https.ts`), which still
refuses Funnel traffic.

- **Only while sharing is on.** The global toggle is off for a new or upgraded office. Turning it on starts
  the guest backend and runs `tailscale funnel --bg --yes --https=<port> http://127.0.0.1:<backend>`
  ([CLI reference](https://tailscale.com/kb/1311/tailscale-funnel)). Turning it off closes every guest
  socket at once (close code 4411), closes the listener and runs `tailscale funnel --yes --https=<port> off`.
  Once that succeeds, nothing public remains. Until it does, the office keeps retrying and the Share window
  says so (see [Known risks](#known-risks)).
- **Ports.** Funnel allows only 443, 8443 and 10000. The office tries 443, then 8443, then 10000, since
  firewalls that block 8443 and 10000 (corporate VPNs among them) still pass 443. It never takes a port
  another mapping uses: Serve and Funnel cannot share a port, so the tailnet HTTPS gateway keeps its own.
  The chosen ports are saved so the guest URL stays the same across restarts. The one exception is 10000:
  a guest URL saved there moves to 443 or 8443 once one is free (removing the office's own leftover
  mapping on 10000 first), which ends links made for the old URL.
- **Requirements.** Funnel needs Tailscale v1.38.3 or later, MagicDNS, HTTPS certificates and the `funnel`
  node attribute in the tailnet policy. When Tailscale is not running, or Funnel needs approval, the Share
  list shows the reason and the admin link, and the office retries in the background.
- **Every request is a guest.** The backend accepts only loopback connections whose `Host` and `Origin`
  match its public origin, and marks each one as a guest in-process (`lan.ts` `markGuest`). It accepts
  requests with or without `Tailscale-Funnel-Request: ?1`: an owner or tailnet device that opens the guest
  URL is a guest too. Loopback trust, the LAN token (`?t=`) and device tokens are refused there, and guest
  tokens are refused on the main and tailnet listeners. `x-forwarded-host` is dropped so it can never make a
  forwarded host count as same-origin.

### Mapping lifetime

`tailscale funnel --bg` is kept by tailscaled, not by the office process. The office records the mapping it
owns in `guest-funnel.json` (backend port, Funnel port, `published`, and the office's data folder) before it
runs the CLI. It removes a mapping only while that mapping still points at its own backend.

- **Clean shutdown** removes the mapping (unlike Tailscale HTTPS, which keeps its private mapping). Ctrl+C
  (SIGINT), SIGTERM and closing the terminal the office was started from (SIGHUP) all shut down cleanly,
  and the shutdown finishes even when that terminal is gone. SIGHUP keeps the workers running, like SIGTERM.
- **Crash or kill while sharing is on.** The mapping stays published and points at a loopback port that
  nothing owns until the office starts again. Funnel answers with a gateway error meanwhile. If another local
  program binds that port in the meantime, Funnel exposes it. At the next start the office takes the
  mapping back: with sharing on it rebinds the saved backend port (or re-points the same Funnel port at a
  new one), and with sharing off it removes the mapping.
- **Another office's mapping is never touched.** A `guest-funnel.json` whose recorded data folder is not
  this office's (a clone, a test run) is ignored: the office neither reuses, replaces nor removes that
  mapping, and picks a free Funnel port if it publishes at all.
- **Locked offices never run the CLI.** `DROID_OFFICE_GUEST_SHARING=off` locks sharing: the toggle answers
  403 and the office never runs `tailscale funnel`, not even to clean up. If it finds its own leftover
  mapping, it prints the command that removes it.

### Testing without the real daemon

`DROID_OFFICE_TAILSCALE_BIN` (or `--tailscale-bin`) pins every `tailscale` call to one absolute path, with
no PATH lookup and no fallback to an installed CLI. A missing file stops the office from starting. Tests
leave `cfg.guestSharing` unset, which locks sharing. The office-clone skill's `start.sh` exports
`DROID_OFFICE_GUEST_SHARING=off` unless the run sets it. It refuses to unlock sharing without
`DROID_OFFICE_TAILSCALE_BIN`, and the clone copier leaves out `guest-funnel.json`. A copied
`guest-links.json` with sharing on therefore never publishes a clone.

## Links and tokens

- **Token.** 32 random bytes, base64url. The office stores only its SHA-256, in `guest-links.json`
  (mode 0600, atomic writes), and checks a token against every link in constant time.
- **URL.** `<guest origin>/dashboard#g=<token>`. The fragment keeps the token out of request lines, logs and
  `Referer`. It is shown once, when the link is created. The page removes it from the address bar and sends
  it as `Authorization: Bearer <token>` on requests, as `?g=<token>` on embedded read-only GETs (pictures),
  and as the WebSocket subprotocol pair `droid-office-guest, <token>` (the server answers with
  `droid-office-guest` and never echoes the token).
- **Limits.** At most 32 active links. Labels are cleaned like device names and capped at 64 characters.
- **Expiry and revocation.** A link lasts 1 hour, 24 hours, 7 days or until revoked. Expiry is checked on
  every request, and a timer closes a link's sockets when it expires (close code 4410, reason `expired`).
  Revoking is permanent and closes the link's sockets at once (4410, `revoked`). Ended links stay in the
  Share list for 7 days.
- **Refusals.** A missing or unknown token answers 401 `unavailable`; expired or revoked 410; sharing off
  403 `disabled`. Refusals carry only the reason and a fixed sentence, never paths, hostnames or tokens.
- **Failed attempts.** A valid token always passes. Wrong tokens are counted per source: past 20 in a
  minute, a wrong token gets 429 with `Retry-After`. Requests without a token are not counted (the page
  shell and card assets carry none). The source is `X-Forwarded-For`, which tailscaled's Funnel proxy
  replaces with the client address the Funnel ingress reports
  ([`addProxyForwardedHeaders`](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go)), so
  a client cannot choose it. Only a process on this machine can send another value.

## Enforcement

Everything is checked on the server and denied by default.

- **HTTP** (`src/server/server-runtime/guest-http.ts`). The guest backend serves an explicit allowlist:
  the companion's static files and `/dashboard` without a token, then `GET /api/guest/hello` and the routes
  below with one. Everything else answers 404 whether or not it exists on another listener.

  | Route | Presets | Scope check |
  | --- | --- | --- |
  | `POST`/`GET /api/chat/attachment` | all, including view-only | visible open chat floor; downloads use only a posted attachment ID, never a path |
  | `GET /api/thread/image` (pictures by id), `GET /api/changes/file` (changed pictures) | all | worker in scope |
  | `GET /api/whiteboard/file`, `/render`, `/render/status`, `GET /api/gh/pull`, `/issue`, `/pull/diff` | office and floor presets | floor in scope |
  | `GET /api/thread/file`, `GET /api/thread/files` | write presets | worker in scope; `/api/thread/files` without a worker (the Hire dialog's `@` list): floor in scope, never for a single-worker link |
  | `POST`/`DELETE /api/prompt/image`, `POST /api/whiteboard/blob`, `GET /api/gh/labels` | write presets | worker or floor in scope |
  | `GET /api/agents/droid/models`, `GET /api/agents/droid/commands` | write presets | commands: worker or floor in scope |

  Routes that read a file by a path the guest chooses are write-only: a floor's folder can be the owner's
  whole home folder, and a write guest already prompts the worker. The terminal's routes (`/api/term/*`)
  answer 404, since guests have no terminal. `/api/changes/file` serves only
  pictures in the worker's own list of changes: the new side must resolve inside the checkout (real path,
  no `..` or symlinks out), and the old side is a blob at the diff's base commit. Whiteboard card frames
  (`/whiteboard/c/<capability>/…`) cannot carry a token. Without one they resolve by capability only on
  floors an active `view-office`, `edit-office`, or matching `view-floor`/`edit-floor` link shows. With one,
  they are held to that link's scope.
- **WebSocket.** A guest socket authenticates only on the guest backend, with the token as the second
  `Sec-WebSocket-Protocol` entry; the office answers with `droid-office-guest`. The connection carries its
  grant on `Client`.
  - *Inbound.* Every message passes one gate before the message switch. `GUEST_INBOUND` in
    `src/shared/guest-policy.ts` classifies every `ClientMsg` type as read, write, floor chat or owner-only, typed so a
    new message type fails typecheck until it is classified. Unclassified and owner-only messages are
    refused, write messages need a write preset, and every target must be in scope
    (`src/server/server-runtime/guest-gate.ts`). A refused message gets the same generic refusal whatever
    the reason.
  - *Outbound.* Every send path (direct sends, broadcasts, floor sends, terminal data, off-floor screens
    and the welcome) passes one filter, `GUEST_OUTBOUND`, which drops or redacts every `ServerMsg` type for
    the guest's scope. Out-of-scope floors, workers and Mission Control are never sent, rather than sent
    and hidden. A toast passes only when the guest sees every worker the server names for it (the worker it
    is about and any others its text names), when it is a direct reply to that guest, or when it is a
    floor's own news without a worker and the guest sees that floor's content. Visit lists keep only visits
    between two workers the guest sees, and a visitor's line (`visit_say`) passes only for such a visit;
    for a floor link both workers must also still be on the roster. A worker's departure (`worker.remove`,
    `building.remove`) carries the floors it worked in, since it no longer lists them once it has left,
    and passes only to guests that saw it with those floors counted.
  - *Writes.* No guest resizes a terminal. Write presets may hire desk and cloud workers on floors in scope,
    never a shell. A guest's Whiteboard edits keep the owner as the board's
    author, and the audit names the link. Accepted writes are audited once the office has acted on them.
  - *Writes that reach other workers.* A message names one worker, and the gate checks that one. Where
    the office then acts on more workers, it checks each against the link (`sees` in `guest-gate.ts`): a
    bulk rebuild (`worker.rebuild` with `all`) adds only lost workers the link sees, and a Whiteboard
    button press (`deliverPress` in `src/server/whiteboard-buttons.ts`) whose target is out of scope is
    refused with the generic refusal and the press is taken back.
  - *No owner side effects.* A guest never counts as the owner looking: opening or acknowledging a worker,
    last-visited floors, board polling, wake-ups, and Jira refreshes ignore guests. A guest is not
    one of the owner's browsers: the web companion switch does not close guest sockets, and the Mac menu
    bar's device counts leave guests out.
  - *Closed floors.* When one floor of a multi-floor link closes, guests on it move to another open floor on
    that link. A floor or single-worker guest whose shared floors are all closed waits in a lobby and returns
    when one reopens, without a new link or connection.
  - *Live floor edits.* Editing an active `view-floor` or `edit-floor` link's floors (`PATCH /api/guest-links/<id>`,
    `full` owner pages only) updates its grant immediately and pushes a fresh `welcome` to connected guests
    without dropping their socket. A guest whose current floor was removed moves to another open floor on the
    link (or the lobby if none are open) and loses access to removed floors at once.
  - *Close codes.* 4410 when the link expired or was revoked (the close reason says which), 4411 when the
    owner turned sharing off. They do not collide with 4401 (device unpaired) or 4403 (web companion off).

## What a guest sees

A share link opens the web companion (`/dashboard`) with only what its preset covers.
`src/client/dashboard-guest.ts` derives what the page shows and offers from the link's session. The office
enforces every boundary itself; the page only avoids offering what the office would refuse.

- **Shared-view badge.** The top bar shows **Shared view**, then **Can edit** or **View only**, then
  **Until <time>** when the link expires. Its tooltip names the scope (one worker, one floor or the
  office), whether the guest can work there, and when the link ends.
- **Token per tab.** The page reads the token from `#g=`, removes it from the address bar and keeps it in
  this tab's `sessionStorage` (`droid-office.guest-link`), never in `localStorage`. A refresh reopens the
  link; another tab opened without the link does not. `src/client/token.ts` (`setGuestAuth`) replaces every
  owner credential with the token, and `guestFetch` sends it as `Authorization: Bearer` to same-origin
  `/api/` paths only.

| Preset | Shows | Leaves out |
| --- | --- | --- |
| `view-office` | floor tabs for every open floor, All workers and the building pulse, each floor's workers and Whiteboard, Mission Control (watch only) | all work |
| `view-floor` | selected floors' workers and Whiteboards; when 2+ floors are selected, floor tabs, All workers and the building pulse (scoped to those floors) | Mission Control, all work; floor tabs, All workers and building pulse when only 1 floor is selected |
| `view-worker` | one worker alone in one pane | the worker sidebar, layouts, floor tabs, All workers, Whiteboard, Mission Control, all work |
| `edit-floor` | what `view-floor` shows, plus work on those floors | Mission Control; floor tabs, All workers and building pulse when only 1 floor is selected |
| `edit-office` | what `view-office` shows, plus work on every open floor and Mission Control's composer, Stop and Restart | nothing beyond the owner-only list |

- **Every guest.** The **Shell** button is hidden. Office settings, usage, Orchestrator settings, pairing, setup,
  update prompts and adding, reordering or removing floors never appear. A Quick Send link
  (`#quick=gemini`, `#quick=answer`) warns that only the office owner can open it; worker and Whiteboard card
  links do nothing.
- **Thread only.** Every pane opens its worker's Thread, even one this browser last showed in TTY. There is
  no Thread/TTY switch, no **Open Raw TTY** fallback, and the Changes window has no Log view.
  `CompanionAbilities.tty` is false for every preset. A slash command that opens one of Droid's dialogs
  (`/model`, `/settings` and the like) is refused in the composer, since only the terminal shows it, and
  a question only the terminal can answer says the owner answers it there.
- **Shared view settings.** The Settings gear opens a browser-local modal for view and edit links.
  Its **Appearance** controls include the same themes, wallpaper, glass and motion as the owner's
  web companion. Guests start with OLED black and can save their own theme and wallpaper without
  inheriting or changing the owner's choices. **Thread detail** applies to all shared Threads in this browser.
  **Compact** folds completed replies into one-line previews and completed work into summaries.
  **Balanced** (the default) shows full replies with completed work folded. **Detailed** puts every
  tool call on its own row without opening its output or diffs. Open any folded row to read more.
  The browser remembers this choice separately from the owner's Thread settings.
- **Notices and visits.** A floor link shows a notice only when it sees every worker the notice names, and
  shows visits only between two workers it sees. A single-worker link shows no visits. A floor's own news
  that names no worker, its Jira notices included, appears on links that see that floor.
- **Orchestrator unavailable.** When the Orchestrator cannot start, office links show **Not available right
  now** with no link to Settings, and a prompt from an `edit-office` link is refused with the same line.
- **Edit presets only.** Work means prompts, the keys a Thread types, answering questions and
  permission prompts, hiring, interrupting, sending home, forking, resuming, rewinding, the queue, model
  and effort, git and pull requests, and Whiteboard edits. The Changes window opens only on edit presets
  (and not for cloud workers).
- **View-only pages.** There is no Hire button, no worker composer, no terminal input and no answers to questions
  or permission prompts. The worker menu offers only opening and copying. The Whiteboard is read-only:
  cards, marks and comments stay live, and nothing on the board can change. File links in Threads are
  inert, and the page never requests the routes the guest backend opens only to write
  presets (`GUEST_WRITE_ONLY_PATHS`).

### Status screens

No status screen names the office's address, paths or anything else about it.

| When | Title |
| --- | --- |
| The page is checking the link | **Opening the shared view…** |
| The token is missing or unknown | **This link isn’t available** |
| The link expired | **This link has expired** |
| The owner revoked the link | **This link was turned off** |
| The owner turned sharing off | **Sharing is turned off** (with **Try again**) |
| The office does not answer, or too many wrong tokens came from this address | **The office is offline or restarting** (with **Try again**) |
| A floor or single-worker link's floor is closed | **This floor isn’t open right now** |
| A single-worker link's worker left before the page showed it | **This worker has left** |

- **Opened without a link.** A page on the guest address with no token (opened directly, or refreshed
  after its link ended) asks `GET /api/guest/hello` without one and shows the matching refusal screen,
  never pairing. A tab mark (`droid-office.guest-origin` in `sessionStorage`) sends a refresh there first.
- **Ending.** A refusal other than **Sharing is turned off** makes the tab forget its token. Close codes
  4410 and 4411 show the screen at once; any other close asks hello again and reconnects. A wrong-token
  limit (429) waits 5 to 60 seconds before asking again, and other failures keep retrying.
- **While connected.** A dropped connection keeps the page with the banner "The office is offline or
  restarting. What you see may be out of date. Reconnecting…". A single-worker link whose worker leaves
  keeps the last of its work on screen under "<name> has left. This is the last of its work this link
  showed."

## Owner management

In the web companion, **Floor chat → Invites** lets the owner turn sharing on, create and copy a named link, invite another person, or manage and revoke the office’s links without leaving the sidebar. Opening an empty chat alone starts on Invites; an existing conversation opens on Messages. Invites default to view and chat on the current floor for 24 hours. **Link access** changes permission, target and expiry. Switching back to Messages clears the one-time URL and preserves the message draft. A paired browser has the same limited management rights here as in Settings; a guest sees only chat.

The **🔗 Share** window opens from **Settings → Devices & sharing → Sharing & chat → Share links** on every Settings surface: the
3D office, the Mac app's companion and the web companion in a browser. In a browser, Phone & web holds only
Share links. Android has no Share UI: guests use the web companion only.

- **What it holds.** The **External sharing** switch with the Funnel state and guest address, a form to
  create a link (label, preset, a multi-select floor dropdown for floor presets or floor/worker selectors for
  single-worker links, expiry), the links with their scope, expiry countdown, inline **Floors** editor for
  active floor links, and live guest count, and what guests changed.
- **The link is shown once.** After creation the window shows the full URL with **Copy link** and "Copy it
  now: this link won’t be shown again." The page keeps it in the window only while it shows it, never in
  storage or logs.
- **Limited pages.** A `limited` page hides the create form and shows "Create share links and turn sharing
  on from the office on its own computer. Here you can watch, revoke links and turn sharing off." It can
  watch links and activity, revoke links and turn sharing off.
- **Turning off.** Turning sharing off asks first, then disconnects every guest at once. Links that have
  not expired or been revoked work again when sharing is turned back on.

The API is documented at the top of `src/shared/guest-links.ts`. `GuestLinksState.manage` says what the
requester may do:

- `full`: the office's own page on its own machine (the `/api/mobile/pairing` gate). It can do everything.
- `limited`: any other authenticated owner request (a paired device token, or this start's LAN token through
  the main or tailnet listener). It can list links and the audit log, revoke links and turn sharing off.
  Creating a link and turning sharing on answer 403, so a paired device cannot mint a credential that
  outlives its own pairing. Guests get nothing.

Every owner WebSocket connection receives `guestLinks.changed` (no data, `audit: true` when the audit log
grew), debounced to 250 ms. Owner pages then re-read the API, so open-guest counts update without a refresh.

## Audit

Every guest change the office carries out is appended to `guest-audit.jsonl` (mode 0600; rotated to
`guest-audit.1.jsonl` at 2 MB). Each entry has the link id and label (copied, so it survives revocation),
the preset, the time, the target (floor, worker or Mission Control, with ids and names), an action and
detail text of up to 200 characters. Terminal input is grouped into one entry per worker burst (ended by
5 seconds of quiet, or after 60 seconds) with a short preview. The preview is what the guest typed, so it
can contain secrets they typed; the file is readable only by the owner (mode 0600). The owner pages through
the log newest first.

An entry is written once the office knows the write happened, never before:

- **Forge and pipeline writes** (merge, comment, close, labels, rerun, cancel, run) when the forge answers
  that the change was made.
- **Whiteboard changes** when the batch is committed. A retried batch the board already holds is not
  recorded again.
- **Whiteboard pings** when the line is delivered to the worker.
- **Worktree rebuilds** only when at least one worktree was rebuilt.
- **Uploads** (pictures for a prompt, pictures onto the Whiteboard) when the upload succeeds.
- **Other writes** when their handler finishes without refusing them.

Refused attempts, and writes the forge or the office turned down, are not logged.

## Known risks

- **A mapping that cannot be removed yet.** Turning sharing off disconnects every guest and closes the
  guest backend at once, then removes the Funnel mapping. When Tailscale does not answer, or the removal
  fails, the mapping stays published and points at a loopback port nothing owns: Funnel answers with a
  gateway error, and a local program that binds that port would be exposed. The Share window stays **Off**
  and says "The public address could not be removed yet. Retrying…" with the command that removes it
  (`tailscale funnel --https=<port> off`). The office retries every 30 seconds while it stays open, until the
  mapping is gone or no longer points at its backend. Turning sharing back on stops the retry. If the office
  quits first, its next start removes the mapping, or prints that command when sharing is locked (see
  [Mapping lifetime](#mapping-lifetime)).
- **A process ended without a shutdown.** SIGINT, SIGTERM and SIGHUP remove the mapping. SIGKILL, a crash or
  a power loss leave it published until the next start (see [Mapping lifetime](#mapping-lifetime)).
- **The guest port is the office's alone.** Turning sharing off runs `tailscale funnel --yes --https=<port> off`,
  which removes every handler on that port. Do not mount anything else on the guest port.

## State and configuration

| File (office `.droid-office/`) | Holds |
| --- | --- |
| `guest-links.json` | the sharing toggle and every link (hashes only), mode 0600 |
| `guest-audit.jsonl`, `guest-audit.1.jsonl` | the audit log, mode 0600 |
| `guest-funnel.json` | the Funnel mapping this office owns and whether it is published, mode 0600 |

| Variable | Effect |
| --- | --- |
| `DROID_OFFICE_GUEST_SHARING=off` | Locks external sharing: the toggle is refused and the office never runs `tailscale funnel`. |
| `DROID_OFFICE_TAILSCALE_BIN=<absolute path>` | Runs only that `tailscale` executable, with no fallback. |

## Regression checks

- `tests/guest-links.test.ts`: tokens, hashes, expiry, revocation, the failed-token limit, token
  presentation and the audit log.
- `tests/guest-funnel.test.ts`: Funnel port planning, ownership, the kill switch and its retried removal,
  leftover mappings after an unclean exit, copied state from another office, the lock, and the Tailscale
  binary pin.
- `tests/guest-http.test.ts`: the guest allowlist, scope per preset, cross-repository workers and
  `?repo=`, card frames, the `full` and `limited` owner API, credential isolation between listeners, the
  menu bar counts, the Hire dialog's floor file list, no terminal routes and no shells.
- `tests/office-clone.test.ts`: clones leave out `guest-funnel.json` and keep sharing locked.
- `tests/guest-ws.test.ts`: named floor chat, typing, file delivery and isolation across floors, raw
  worker inputs, and attribution of accepted prompts and permission approvals. Only write presets can
  control workers. A blocked Orchestrator shows guests the fixed line and refuses their prompt with it, a floor
  guest's bulk rebuild on a floor of mixed scope rebuilds only the workers its link sees, a
  cross-repository worker comes and goes without a frame to a floor link, and a guest gets no terminal
  frames, cannot resize or hire a shell, and never sees a shell or a single-worker link to one.
- `tests/guest-policy.test.ts`: the inbound and outbound policy, identical refusals, worker and floor
  targets, write-only changes, cross-repository workers and their departure,
  scoped welcome, roster and Mission Control, the Orchestrator's fixed line without a Settings pane,
  toasts that name workers (departed ones included), floor news, visits (one whose host was sent home
  mid-visit included) and visitors' lines, removal news, audit wording, no terminal frames, and shells
  (departed ones included) left out of everything.
- `tests/whiteboard-buttons.test.ts`: a share link guest's press reaches the page's last editor only when
  its link sees that worker.
- `tests/guest-audit-outcome.test.ts`: forge and pipeline writes settle their audit only after the forge
  answers, and only as a success when the change happened.
- `tests/guest-links-model.test.ts`: the Share window's states, the `limited` page, the lock, expiry
  countdowns, the create form and audit paging.
- `tests/settings-nav.test.ts`: Sharing & chat holds Share links and Chat profile on every settings surface.
- `tests/dashboard-guest.test.ts`: what each preset shows, hello and close outcomes, status screens, the
  per-tab token, the guest-origin screen, the badge, credential isolation and write-only routes.
- `tests/dashboard-guest-pane.test.ts`: a view-only pane offers no work and a write link keeps it, and
  both open the Thread with no TTY switch even when TTY was remembered (runs when Chromium is installed).
- `tests/no-media.test.ts`: floor chat adds no media capture, calls, 3D presence or persisted chat.
