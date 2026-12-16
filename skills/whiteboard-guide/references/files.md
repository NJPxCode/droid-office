# Linked files

Pass `source: { path }` to `whiteboard_card` with `action: "create"`. Relative paths start in your working folder. The office uses the Markdown H1 or file name if you omit `title`.

## Markdown (.md, .markdown)

Use `##` headings for numbered sections and the index. Sections and table rows get comment anchors. Use task lists (`- [ ]`) for persisted checkboxes in `state.fields`, GitHub callouts (`> [!NOTE]`, `> [!WARNING]`) for highlights and relative images for zoomable proofs.

Dark pages are transparent by default. Set `background: solid` in frontmatter for opaque dark, or `theme: light` for a light page. Put buttons in a `wb-actions` JSON fence. Example:

````markdown
---
theme: light
---
# Rollout plan

## Preflight
- [ ] Check rollback instructions

```wb-actions
[{ "action": "approve", "label": "Approve", "ping": "Plan approved. Read the checklist.", "primary": true }]
```
````

`init` with `template: "markdown"` already includes an approval button. Adapt or remove it. Omit `ping` for a recorded choice only. See [actions and re-arming](state.md).

## Media

Add `caption` and `theme: "light"` inside `source` as needed. Both viewers support full-screen inspection and download.

- **Images** (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`): transparent stage, dark/light/grid backdrops, dimensions and `data-wb-id="image"`.
- **Video** (`.mp4`, `.m4v`, `.webm`, `.mov`, `.ogv`): scrub, step frames (`,` / `.`), change speed, loop or pin a timestamp for comments. Pass `poster` in `source` or put `demo.poster.jpg` beside `demo.mp4` for a still in the PNG render.

## HTML (.html, .htm) and packages

Prefer `whiteboard_card { action: "init", title }` (`template: "app"`) over hand-authored HTML: standalone `.html`/`.htm` files are refused for local workers while app builds are enabled. When app builds are off, an HTML file collects relative markup and CSS assets inside its directory; for runtime imports or `fetch`, link a dedicated folder with `source: { path, entry: "index.html" }` (the entry must stay inside the folder; keep unrelated files out). For SSH, use `source: { html }` with inline styles or `source: { markdown }`, not local paths or `init`.

## Recover an editable copy

For a missing link, broken source or another worker's file, `whiteboard_card { action: "checkout", card: id }` exports and links the stored copy. Coordinate before using `takeover: true` on an active worker's link: future button pings follow the new link. An app export is the built page, not the project. Canvas has no file.
