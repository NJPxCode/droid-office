# Vendored `@wterm/dom`

- **Upstream source**: `https://github.com/vercel-labs/wterm` commit `295bee5541295fe7dd1d95987a65682cb4d95a5e` (`main` on 2026-12-19, after `v0.6.1`), directory `packages/@wterm/dom`. Its `package.json` still reports `0.6.1` and it runs on the published `@wterm/core@0.6.1`, whose only later change is its source maps.
- **Unreleased upstream fixes included**: #325 (macOS Ctrl+V reaches the program, the input textarea follows a shrinking buffer, touch keyboards stop doubling words), #326 (`--term-block-bg`, quadrant and box-drawing seams), #327 (copying across unmounted history), #328 (Find keeps its matches across writes, Firefox scroll jitter), #329 (no redundant `scrollTop` writes, focus reports keep the scroll position, SGR wheel reports follow scrolled distance) and #342 (`WTerm.hasSelection()` for pending and native selections).
- **License**: Apache-2.0 (see `LICENSE` in this directory, preserved unmodified from upstream)
- **Generator**: `node tools/vendor-wterm-dom.mjs --upstream=<built @wterm/dom>` (verify with `node tools/vendor-wterm-dom.mjs --check`)

## Rebuilding from upstream source

The upstream build is reproducible: `v0.6.1` built this way matches the published npm `dist/` byte for byte.

```sh
git clone https://github.com/vercel-labs/wterm /tmp/wterm && git -C /tmp/wterm checkout 295bee5541295fe7dd1d95987a65682cb4d95a5e
(cd /tmp/wterm && pnpm install --frozen-lockfile --filter "@wterm/dom..." && pnpm --filter "@wterm/dom..." run build)
node tools/vendor-wterm-dom.mjs --upstream=/tmp/wterm/packages/@wterm/dom
```

## Applied patches

1. **Issue #310 — Velocity-adaptive directional scrollback overscan (`dist/renderer.js`, `dist/renderer.d.ts`, `dist/wterm.js`)**
   - Adds directional overscan (`overscanBefore`, `overscanAfter`, `marginBefore`, `marginAfter`) to `DOMRenderer.syncScrollback`.
   - Tracks passive `scroll` velocity and direction in `WTerm`, expanding mounted scrollback ahead of travel (40-row base runway, up to 120 rows in the active scroll direction) and shrinking back to the bounded base window after 250 ms idle.
   - Keeps stock 10-row overscan during active live-tail streaming (`followOutput`), warming the 40-row bottom runway once output settles for 150 ms so streaming CPU cost is unchanged while initial fast wheel scrolls up from the bottom stay blank-free.
   - Keeps that quiet-tail runway repaint from moving a fractional reader position. The repaint is tagged only when a new render was actually scheduled, so a paused fit cannot suppress the settled tail follow.
   - Leaves native scroll mechanics untouched (`scroll` remains passive; no `wheel` or `pointerdown` interception).
   - Preserves all Droid Office internal hooks (`_pendingResizeScrollTop`, `_shouldScrollToBottom`, `clearDirty`).
2. **GPU text keeps following the tail (`dist/wterm.js`, `dist/renderer.js`)**: with `renderer: 'webgl'`, GPU frames leave DOM scrollback behind until output idles, so the scroll extent lags the buffer.
   - `_setScrollTop` records where a render's programmatic scroll actually landed. After a resize the browser clamps the tail follow to the older, shorter extent; matching its scroll event against the unclamped target read the pane's own scroll as the user leaving the tail and stranded it in history.
   - A direct `_doRender` (the GPU text sync, which shares the runway's 150 ms idle delay, a resize or a prompt jump) drops the runway-only tag of the scheduled render it replaces, so the render that mounts the streamed rows still follows the tail.
   - Each GPU frame stretches the bottom scrollback spacer to the parsed history, so the scroll extent and the tail follow land where DOM text would put them. A frame whose history shrank below the mounted rows paints as DOM text instead.

## Fixed upstream

- **Issue #305 (`_setScrollTop` forced layout on ALT frames)**: upstream #329 skips a frame's `scrollTop` write when it would move less than one pixel, except for explicit restores.
- **Issue #309 (`WTerm.hasSelection()`)**: upstream #342 exposes `hasSelection()` for pending `selectAll()` scans, custom selections and native selections wholly inside the terminal, including programmatic selections before `selectionchange` fires.

## Packaging for fresh `npm ci`

To wire this vendored package into the root build (web, Electron, and Android `tools/android-terminal.mjs`):

1. In root `package.json`, point `"@wterm/dom"` to `"file:vendor/wterm-dom"` (keeping `"@wterm/core": "0.6.1"` unchanged).
2. Refresh `package-lock.json` with `npm install --package-lock-only` (or `npm install`).
3. Verify fresh install and parity with `npm ci && node tools/vendor-wterm-dom.mjs --check && npm run build`.
