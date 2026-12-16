---
name: whiteboard-guide
description: Create, style, preview and present Droid Office Whiteboard cards. Use before authoring Markdown, media, custom HTML, canvas or app cards, using Factory marks, or batching Whiteboard operations.
---

# Droid Office Whiteboard

## 1. Default to an app card

Keep short answers in the terminal. For reviewable work, use `whiteboard_card`:

- **Visual, interactive or structured work (default):** call `{ action: "init", title }` (`template` defaults to `"app"`). Use an app card for dashboards, visual plans, comparisons, forms, diagrams, prototypes, review UIs, tools and games. The office scaffolds a Vite, React and TypeScript project with Factory tokens and typed `src/whiteboard.ts` hooks, rebuilds on every save and reflows it in companion split panes. Read the returned folder's `AGENTS.md` first. Only `init` builds apps.
- **Plain editable prose:** use `{ action: "init", template: "markdown", title }` (or link a `.md` file via `create`) only for text-first documents, RFCs or checklists the owner may want to edit in place as Markdown. For themes, actions and media options see [file cards](references/files.md).
- **Raw media or blank board:** give `create` the original image or video for native zoom, frame stepping and timestamp comments. For a blank surface to mark up, use `{ action: "create", title, source: { canvas: true } }`.
- **Static HTML (fallback only):** standalone `.html` files are refused for local workers while app builds are enabled. Only use raw HTML for SSH workers (inline `html`) or when app builds are turned off in Settings (copy [index.html](starter/index.html) and [factory.css](starter/factory.css) into a card subfolder and link the copy).

For file cards, write inside **Card folder** from `office_whoami` (git-ignored), then call `whiteboard_card { action: "create", title, source: { path } }`. SSH workers use inline HTML or Markdown instead. See [file cards](references/files.md) for folder packages, broken links and `checkout`.

Before revising, read `whiteboard_read { cards: [id] }` for feedback (`onlyChanged: true` for unread changes, `peek: true` to leave read points alone). Edit the linked source in place: saves refresh open views and preserve the card. `update` changes the title.

## 2. Build and verify

- For custom visuals and official SVGs, follow [Factory design](references/design.md) and [tokens](references/tokens.json). Give comment targets stable, unique `data-wb-id` values. Keep secrets out: the sandbox has network access.
- For forms, shared JSON state and buttons, follow [the card SDK](references/state.md). A plain action records a press; add `data-wb-ping` to ask the worker to act. Use [atomic operations](references/ops.md) only for changes that must succeed together.
- **Inspect the result:** `whiteboard_read { cards: [id], png: true, peek: true }` returns snapshots with marks. Check freshness, legibility and clipping. A 1280px PNG verifies the render, not a live split pane or interaction.

### Playtest local apps

1. Edit `src/` and let the office rebuild. Run `npm run check` in the app folder. Confirm the latest save shows `App build: ok` in `whiteboard_read { cards: [id], peek: true }`. On failure read the log there, fix and save again. The previous build can still be visible.
2. Call `whiteboard_card { action: "preview", card: id }`. Open the private local `previewUrl` in a browser instead of starting a dev server or looking through blobs. It expires in 10 minutes. A new preview replaces yours for this card. Reload resets isolated state. No real Whiteboard actions or pings are sent, but the app's own network calls still run.
3. Use **Fit, 1280, 640 and 360**. Wrap controls, stack panels and scale canvases so nothing clips. Click inside to focus before testing keyboard controls. Exercise the main flow, repeat and reset at each width.
4. Read again with `peek: true`. Check the preview bridge status, stale-build flag and runtime errors (up to 12). Fix failures and preview the latest `contentRev` again before handoff.

## 3. Hand off

Name the **title and card ID** in the terminal, include the returned `deepLink` when available (never the preview URL), and say what you tested or couldn't verify. For keyboard controls, tell the owner where to click first.

- **3D wall:** `whiteboard_card { action: "show", card: id }` selects the card (`show: true` on create/update). It doesn't present to the companion.
- **Owner's web companion:** when ready for attention now, use `whiteboard_card { action: "present", card: id }`. `present: true` on create/init requests this early; app init returns `pending` until the first good build. Prefer presenting the tested app, not the starter. Report the actual outcome: `sent` is not `opened`. A notice or deferred request is possible. Even an open pane doesn't prove the owner saw it. Routine edits need no new presentation.
