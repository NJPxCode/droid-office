# Whiteboard

The Whiteboard is the floor's shared board of cards that agents and the owner make: Markdown, video, image (PNG/JPEG/WebP/GIF/SVG), custom HTML, links and canvases, with comments, stickies and pictures on them. The owner opens it from the ☰ menu, the 3D east wall or the web companion. Android shows it in the Board tab.

## Sub-features

- `wb-open` opens the Whiteboard window from the ☰ menu (`await open('whiteboard')`).
- `wb-cards` shows every card on the floor newest first with format badges (`MD`, `VIDEO`, `IMG`, `HTML`, `CANVAS`), search (`input.wb-search`, `/` shortcut, `Escape` clears) and filter chips (`.wb-filters button.chip`).
- `wb-add-edit` creates Markdown, video/image, pasted Factory HTML, file/folder or dropped cards (`.modal.wb-add[aria-label="Add card"]` or drop onto `.wb-grid-wrap`), edits unlinked Markdown in place (`.modal.wb-add[aria-label="Edit Markdown"]`), edits owner comments inline (`button.wb-msg-act`), seeks live videos from `@mm:ss` timestamps (`button.wb-timecode`), and switches adjacent cards (`[` / `]` or `.wb-nav`).
- `wb-marks` starts with the Marks side panel hidden in each new Whiteboard window. The Marks button toggles it, and opening or posting a comment reveals it.
- `wb-ping` asks a worker to read new feedback on the open card. Ping from the grid to ask about the whole board.
- `wb-companion` opens the same board from the web companion's **Whiteboard** button (`/dashboard`).
- `wb-floor-removal` permanently clears a removed floor’s board and workers without deleting its project.
- `wb-preview` tests a built app with disposable state, runtime diagnostics and pane-width controls.
- `wb-present` requests a companion pane without taking focus and reports where the card went.
- `wb-card-link` opens the specified floor and card from a desktop card link.
- `wb-android` lists and filters the same cards in the Android Board tab (`board.grid`, `board.search`, `board.filter/<id>`, `board.card/<id>`, `board.card.format`).

## How to get to it (user POV)

- ☰ menu → Whiteboard in the office, or walk up to the 3D east-wall Whiteboard (`window.office.goTo('whiteboard')`).
- **Whiteboard** in the web companion's top bar (`/dashboard`).
- **Remove** beside a project in the elevator or the web companion’s **Reorder floors** window.
- A local worker's private app preview, a card presented beside the owner, or **Open web companion** on `/open/card/<id>?floor=<floor>`.
- The **Board** tab in the Android app.

## Driving it with drive.sh and window.office

Preconditions:

- `doctor.sh "$RUN"` passes.
- In a clone, the floor's Whiteboard is the owner's copy. A fresh office starts with an empty board. A card link opens the card (`.modal.wb.wb-on-card`); click `.modal.wb header button.wb-back` (`← Grid`) to return to `.wb-grid`. Don't infer the open card from the wall selection.

- **Open.** In a steps file, run `await open('whiteboard')`. `office.state().modals` contains `{ label: 'Whiteboard' }`, and `.modal.wb[aria-label=Whiteboard]` is visible. Shot `wb-open.png`.
- **Cards, search & filters.** Read `.wb-tile` nodes and `.wb-format-badge` labels in `.wb-grid`. Press `/` to focus `input.wb-search`, type a query, press `Escape` to clear without closing the window, and click `.wb-filters button.chip` to filter by format or status.
- **Create, edit & video seek.** Click **Add card** to open `.modal.wb-add[aria-label="Add card"]` (`Markdown`, `Video / Image`, `Paste HTML` → `Load Factory starter`, `HTML file`, `Folder`) or drop a file onto `.wb-grid-wrap`. On an unlinked Markdown card, click **Edit Markdown** (`textarea[aria-label="Markdown source"]` → **Save Markdown**). In **Mark up**, click `.wb-catcher` to pin a comment; in `.wb-panel`, click **Edit** (`button.wb-msg-act`) to edit an owner comment or click `.wb-timecode` (`@0:02`) on a video card to jump `video#wb-video`.
- **Markdown reader.** Open a Markdown card with at least three indexed headings. At Fit, expanding **Document index** must not change the article bounds. Drag the badge and follow a heading; repeat after zooming and opening Marks. Zoom below Fit and toggle the document theme: sample a pixel outside each page edge for black (dark) and white (light).
- **Marks panel.** Open a card from the menu, wall or web companion. Assert the **Marks** button has `aria-pressed="false"` and `.wb-panel` is hidden. Toggle it on and off, post a comment in **Mark up**, then hide the panel and click its `.wb-pin`. Both comment actions reveal the panel. Close the Whiteboard with Escape and reopen the card to check that Marks starts off again.
- **Companion.** Open `/dashboard` in a second page and click the `Whiteboard` button. The same cards, format badges and live card frames render.
- **Remove a floor (disposable clone only).** Check that every registered folder resolves inside `$RUN`. Hire a Shell on a project with cards. At 1440×900 and 1024×700, use `await open('elevator')` or click `[aria-label="Reorder floors"]` in the companion, then `[data-floor-id="<id>"] .floor-off`. Check the permanent deletion warning and Cancel focus. Escape keeps the worker and cards. Confirm **Remove floor** and verify the floor disappears, its `.droid-office/whiteboard` and `workers.json` are gone, and the project and neighboring boards remain.
- **App preview.** Follow [the worker recipe](office-mcp.md#driving-it-with-curl-and-a-worker-shell) and open the private URL in a new page. Wait for **Bridge connected**. In `iframe[title="App preview"]`, click **Increase count**, then **Looks good**. Expect **Recorded** and `output` = `1`. Reload: expect `0`. Choose **1280**, **640**, **360**; compare `#size` with the frame's `innerWidth` and `document.documentElement.scrollWidth`. Click inside before testing keys.
- **Preview limits.** In a 1024 px browser, choose **1280**. Over the starter, `page.mouse.wheel(100, 0)` and Shift + vertical wheel should both increase `main.scrollLeft`. In a separate preview context with `page.clock.install()` before navigation, go offline and advance 601 seconds. Expect **Expired** and no iframe.
- **Presentation.** On the same floor with a visible owner tab and a free pane, focus a worker row. Ask that worker for `whiteboard_card { action: "present", card: id }`. Check `placement: "opened"`, the title in `.wb.inline iframe` and unchanged keyboard focus. With a modal open, present a different card after the 10 s floor cooldown. Expect `notice`, not a replaced modal.
- **Focused grid.** Click **Back to grid** in the Board pane, focus `.wb.inline button.wb-tile` and present a different card after cooldown. Expect `notice` with the tile still focused.
- **Desktop card link.** From another floor, follow `/open/card/<id>?floor=<floor>` → **Open web companion**. Check the floor, `.modal.wb:not(.inline) input.wb-title` and an empty `location.hash`. Close and repeat via `/dashboard#card=<id>&floor=<floor>` in the same tab.
- **Ping a worker.** On a populated board with an idle Droid, pin a comment in **Mark up**. Click **Ping a worker**, then **Ping** in `.wb-ping [data-worker="<id>"]`. Check the notice names the card and previews the comment. The worker's `whiteboard_read` with `cards: [id], feedbackOnly: true` should return the new comment, not the page. Check that only this card's read point moved. Repeat with a second comment: the first shouldn't come back. On Android use `board.ping` and `board.ping/<id>`. In both pickers, going back to the grid should change the scope from this card to the board.
- **Android.** In an [`android-testing`](../../android-testing/SKILL.md) session, tap `tab.board`. `board.grid` lists `board.card/<id>` nodes with `board.card.format` and `board.card.title` matching the office's cards, filtered via `board.search` and `board.filter/<id>`.

## Gotchas

- Card renders need the Chromium that `node bin/droid-office.js browser install` downloads. Without it, the board says why it can't render cards.
- In-place card edits mount a double-buffered `iframe.wb-frame.incoming` until loaded; target `iframe.wb-frame:not(.incoming)` after `incoming` detaches.
- A card made only for a check is real data. Remove it in the same run (`Select` → `.wb-tile` → `Delete` → `.modal[aria-label^="Delete the card"] footer button.btn.danger`, or `whiteboard_card` with `action: "remove"`).
