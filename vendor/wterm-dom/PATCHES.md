# Vendored `@wterm/dom`

- **Source**: `https://github.com/vercel-labs/wterm` main at `ca7d75719ee4997240f6257f4cfed43e743ea08d`, directory `packages/@wterm/dom`, plus the GPU branch of `nikships/wterm` at `779ae852016035dea45276b6247f6760964fc6e1` and the two DOM fixes below. Office uses the published `@wterm/core@0.6.1` with its own Ghostty core, so #348's built-in Zig changes do not ship.
- **Unreleased upstream fixes included**: #325 (macOS Ctrl+V, shrinking buffers and touch keyboards), #326 (`--term-block-bg`, quadrant and box-drawing seams), #327 (copying across unmounted history), #328 (Find and Firefox scroll jitter), #329 (scroll writes, focus and SGR wheel distance) and #342 (`hasSelection()` includes pending scans and native ranges).
- **Open upstream pull requests included**: #332 at `22053656d2708983942f35ec4b27ca9514df063b` (unscaled layout metrics), #347 at `067781576d29a559e61b79bf532589675256bb35` (clamp stale input before measuring scroll height) and, via the GPU branch, #346 (WebGL wide-cell UVs, glyph centering and weight, scrollback height kept in sync during GPU frames).
- **WebGL renderer fixes on the fork, each proposed upstream separately**:
  - The default background stays unpainted in GPU frames, so translucent themes and Kitty images below the text show through, and the stale DOM grid under the canvas is hidden.
  - Box-drawing lines (light, heavy and rounded, as DOM rows stroke them) are drawn by the shader instead of font glyphs.
  - Text, underlines and strikethrough sit on the baseline DOM rows use (font metrics rounded to whole CSS pixels, half-leading floored).
  - Double, curly, dotted and dashed underlines and SGR 58 underline colors from the Ghostty core.
  - Dim cells fade the whole pixel like DOM `opacity: 0.5`, color glyph edges keep straight alpha, and a lost WebGL context shows the DOM rows again.
- **License**: Apache-2.0 (see `LICENSE` in this directory, preserved unmodified from upstream)
- **Generator**: `node tools/vendor-wterm-dom.mjs --upstream=<built @wterm/dom>` (verify with `node tools/vendor-wterm-dom.mjs --check`)

## Rebuilding from source

The build is reproducible: upstream `v0.6.1` built this way matches the published npm `dist/` byte for byte.

```sh
git clone https://github.com/vercel-labs/wterm /tmp/wterm && git -C /tmp/wterm checkout ca7d75719ee4997240f6257f4cfed43e743ea08d
git -C /tmp/wterm fetch https://github.com/nikships/wterm 779ae852016035dea45276b6247f6760964fc6e1
git -C /tmp/wterm fetch origin 22053656d2708983942f35ec4b27ca9514df063b 067781576d29a559e61b79bf532589675256bb35
git -C /tmp/wterm cherry-pick -n HEAD..779ae852016035dea45276b6247f6760964fc6e1
git -C /tmp/wterm cherry-pick -n HEAD..22053656d2708983942f35ec4b27ca9514df063b
git -C /tmp/wterm cherry-pick -n HEAD..067781576d29a559e61b79bf532589675256bb35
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
2. **GPU text keeps following the tail (`dist/wterm.js`)**: with `renderer: 'webgl'`, GPU frames leave DOM scrollback rows to an idle text sync.
   - `_setScrollTop` records where a render's programmatic scroll actually landed. After a resize the browser can clamp the tail follow to an older, shorter extent; matching its scroll event against the unclamped target read the pane's own scroll as the user leaving the tail and stranded it in history.
   - A direct `_doRender` (the GPU text sync, which shares the runway's 150 ms idle delay, a resize or a prompt jump) drops the runway-only tag of the scheduled render it replaces, so the render that mounts the streamed rows still follows the tail.

3. **GPU flush during terminal fit (`dist/gpu-renderer.js`)**: a microtask copies the shared tile batch before paint. A fit can render inside ResizeObserver delivery, where resizing a body-level flush probe would leave an undelivered notification (#699).
4. **GPU glyph ink outside the cell (`dist/gpu-renderer.js`)**: slanted letters and symbols wider than their cell keep the ink that hangs over the neighboring cells, as in DOM rows.
   - An atlas glyph takes up to three extra slots on each side its ink needs. After the cells, two blended draws add the ink left and right of them, skipped when no row has any. A block element, a focused block cursor or a cell on a different background covers ink reaching it from the cells before it.
   - A glyph counts as color only if the font painted it in color. Text symbols with an emoji form (✔ ⚠ ☐) take the cell's color.
5. **GPU text during wheel input (`dist/wterm.js`)**: a wheel event brings the DOM text current only when it can scroll back into history, and never hides the GPU canvas itself. The canvas scrolls with the rows, and the render after a scroll that leaves the tail hides it. Wheel events past the end or sent to the application no longer alternate between GPU and DOM text.

6. **DOM text during live output (`dist/renderer.js`)**: a mounted history row skips rebuilding its spans when the Office core confirms that all its cells still match. Row metadata is always refreshed. ASCII runs use their text directly for cursor splits.

## Fixed upstream

- **Issue #305 (`_setScrollTop` forced layout on ALT frames)**: upstream #329 skips a frame's `scrollTop` write when it would move less than one pixel, except for explicit restores.
- **GPU scroll extent**: #346 keeps the scrollback height matched to the buffer on every GPU frame, replacing the Office patch that stretched the bottom spacer.

## Packaging for fresh `npm ci`

To wire this vendored package into the root build (web, Electron, and Android `tools/android-terminal.mjs`):

1. In root `package.json`, point `"@wterm/dom"` to `"file:vendor/wterm-dom"` (keeping `"@wterm/core": "0.6.1"` unchanged).
2. Refresh `package-lock.json` with `npm install --package-lock-only` (or `npm install`).
3. Verify fresh install and parity with `npm ci && node tools/vendor-wterm-dom.mjs --check && npm run build`.
