import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
export const UPSTREAM_DIR = path.join(root, 'node_modules/@wterm/dom');
export const VENDOR_DIR = path.join(root, 'vendor/wterm-dom');
export const UPSTREAM_REPO = 'https://github.com/nikships/wterm';
export const UPSTREAM_COMMIT = '779ae852016035dea45276b6247f6760964fc6e1';
const BASE_COMMIT = '22ec25e74e2a3985864801df238f4033de572113';
const UPSTREAM_VERSION = '0.6.1';
function replaceExact(source, label, find, replacement) {
  const first = source.indexOf(find);
  if (first === -1) throw new Error(`vendor-wterm-dom: expected anchor not found for ${label}`);
  if (source.indexOf(find, first + 1) !== -1) throw new Error(`vendor-wterm-dom: expected unique anchor for ${label}`);
  return source.slice(0, first) + replacement + source.slice(first + find.length);
}
export function patchRendererJs(source) {
  let out = source;
  out = replaceExact(
    out,
    'renderer.js overscan options',
    `        const overscan = viewport?.overscanRows ?? DEFAULT_SCROLLBACK_OVERSCAN_ROWS;
        const hasDiscardedCount = viewport?.scrollbackDiscardedCount !== undefined;
        const discardedCount = viewport?.scrollbackDiscardedCount ?? 0;
        const viewportHeight = viewport && viewport.clientHeight > 0
            ? viewport.clientHeight
            : this.rows * rowHeight;
        const firstVisible = virtual
            ? Math.floor(viewport.scrollTop / rowHeight)
            : 0;
        const visibleRows = virtual
            ? Math.ceil(viewportHeight / rowHeight)
            : scrollbackCount;
        const start = virtual
            ? Math.max(0, Math.min(scrollbackCount, firstVisible - overscan))
            : 0;
        const end = virtual
            ? Math.max(start, Math.min(scrollbackCount, firstVisible + visibleRows + overscan))
            : scrollbackCount;`,
    `        const overscan = viewport?.overscanRows ?? DEFAULT_SCROLLBACK_OVERSCAN_ROWS;
        const overscanBefore = viewport?.overscanBefore ?? overscan;
        const overscanAfter = viewport?.overscanAfter ?? overscan;
        const hasDiscardedCount = viewport?.scrollbackDiscardedCount !== undefined;
        const discardedCount = viewport?.scrollbackDiscardedCount ?? 0;
        const viewportHeight = viewport && viewport.clientHeight > 0
            ? viewport.clientHeight
            : this.rows * rowHeight;
        const firstVisible = virtual
            ? Math.floor(viewport.scrollTop / rowHeight)
            : 0;
        const visibleRows = virtual
            ? Math.ceil(viewportHeight / rowHeight)
            : scrollbackCount;
        const start = virtual
            ? Math.max(0, Math.min(scrollbackCount, firstVisible - overscanBefore))
            : 0;
        const end = virtual
            ? Math.max(start, Math.min(scrollbackCount, firstVisible + visibleRows + overscanAfter))
            : scrollbackCount;`,
  );
  out = replaceExact(
    out,
    'renderer.js overscan margin guard',
    `        const margin = Math.ceil(overscan / 2);
        if (virtual &&
            contentUnchanged &&
            !selectionInContainer &&
            !viewport?.selectedRows &&
            rowHeight === this._scrollbackRowHeight &&
            this._scrollbackKeys.length === last - first &&
            this._scrollbackKeys.length <= visibleRows + 2 * overscan &&
            first <= Math.max(0, Math.min(scrollbackCount, firstVisible - margin)) &&
            last >= Math.min(scrollbackCount, firstVisible + visibleRows + margin))
            return;`,
    `        const marginBefore = viewport?.marginBefore ?? Math.ceil(overscanBefore / 2);
        const marginAfter = viewport?.marginAfter ?? Math.ceil(overscanAfter / 2);
        if (virtual &&
            contentUnchanged &&
            !selectionInContainer &&
            !viewport?.selectedRows &&
            rowHeight === this._scrollbackRowHeight &&
            this._scrollbackKeys.length === last - first &&
            this._scrollbackKeys.length <= visibleRows + overscanBefore + overscanAfter &&
            first <= Math.max(0, Math.min(scrollbackCount, firstVisible - marginBefore)) &&
            last >= Math.min(scrollbackCount, firstVisible + visibleRows + marginAfter))
            return;`,
  );
  return out;
}
export function patchRendererDts(source) {
  return replaceExact(
    source,
    'renderer.d.ts ScrollbackViewport',
    `    overscanRows?: number;`,
    `    overscanRows?: number;
    overscanBefore?: number;
    overscanAfter?: number;
    marginBefore?: number;
    marginAfter?: number;`,
  );
}
export function patchGpuRendererJs(source) {
  const out = replaceExact(
    source,
    'GPU probe fields',
    `        this.probe = null;
        this.probeObserver = null;
`,
    '',
  );
  return replaceExact(
    out,
    'GPU flush probe',
    `    // Resize observers run after this frame's animation callbacks and before
    // paint, so every terminal that rendered this frame lands in one flush.
    scheduleFlush() {
        if (this.flushScheduled)
            return;
        this.flushScheduled = true;
        if (!this.probe) {
            this.probe = document.createElement("div");
            this.probe.style.cssText =
                "position:fixed;left:0;top:0;height:0;width:0;visibility:hidden;pointer-events:none";
            this.probe.setAttribute("aria-hidden", "true");
            this.probeObserver = new ResizeObserver(() => {
                if (this.flushScheduled)
                    this.flush();
            });
        }
        if (!this.probe.isConnected) {
            document.body.appendChild(this.probe);
            this.probeObserver.observe(this.probe);
        }
        this.probe.style.width = this.probe.style.width === "1px" ? "2px" : "1px";
    }`,
    `    // WTerm renders scheduled terminals in one callback. Copy their tiles
    // before paint, even when a resize observer triggers a direct render.
    scheduleFlush() {
        if (this.flushScheduled)
            return;
        this.flushScheduled = true;
        queueMicrotask(() => this.flush());
    }`,
  );
}
export function patchWtermJs(source) {
  let out = source;
  out = replaceExact(
    out,
    'wterm.js scroll overscan fields',
    `        this._programmaticScrollTop = null;
        this._pendingResizeScrollTop = null;`,
    `        this._programmaticScrollTop = null;
        this._pendingResizeScrollTop = null;
        this._lastUserScrollTop = null;
        this._scrollDirection = 0;
        this._scrollPeakRows = 0;
        this._scrollIdleTimer = null;
        this._tailRunwayReady = true;
        this._tailRunwayTimer = null;
        this._tailRunwayRenderOnly = false;
        this._lastOutputAt = 0;`,
  );
  out = replaceExact(
    out,
    'wterm.js _onCoreUpdate runway reset',
    `            this.renderer?.beforeMutation(this.bridge);
            this._historySelection.invalidate();`,
    `            this._markOutputActivity();
            this.renderer?.beforeMutation(this.bridge);
            this._historySelection.invalidate();`,
  );
  out = replaceExact(
    out,
    'wterm.js _onScroll velocity tracking',
    `        this._onScroll = () => {
            if (this._pendingResizeScrollTop !== null)
                return;
            const atBottom = this._isScrolledToBottom();
            if (this._shouldScrollToBottom && atBottom) {
                this._programmaticScrollTop = null;
                return;
            }
            if (this._programmaticScrollTop !== null &&
                Math.abs(this.element.scrollTop - this._programmaticScrollTop) <=
                    PROGRAMMATIC_SCROLL_TOLERANCE) {
                this._programmaticScrollTop = null;
                return;
            }
            this._programmaticScrollTop = null;
            this._shouldScrollToBottom = false;
            this._scheduleRender();
        };`,
    `        this._onScroll = () => {
            if (this._pendingResizeScrollTop !== null)
                return;
            const currentTop = this.element.scrollTop;
            const atBottom = this._isScrolledToBottom();
            if (this._shouldScrollToBottom && atBottom) {
                this._programmaticScrollTop = null;
                this._lastUserScrollTop = currentTop;
                return;
            }
            if (this._programmaticScrollTop !== null &&
                Math.abs(currentTop - this._programmaticScrollTop) <=
                    PROGRAMMATIC_SCROLL_TOLERANCE) {
                this._programmaticScrollTop = null;
                this._lastUserScrollTop = currentTop;
                return;
            }
            this._programmaticScrollTop = null;
            this._shouldScrollToBottom = false;
            const rowHeight = this._rowHeight || 17;
            if (this._lastUserScrollTop !== null) {
                const delta = currentTop - this._lastUserScrollTop;
                if (delta !== 0) {
                    const dir = delta < 0 ? -1 : 1;
                    const stepRows = Math.abs(delta) / rowHeight;
                    if (dir !== this._scrollDirection) {
                        this._scrollDirection = dir;
                        this._scrollPeakRows = stepRows;
                    }
                    else {
                        this._scrollPeakRows = Math.max(this._scrollPeakRows * 0.85, stepRows);
                    }
                    this._bumpScrollIdle();
                }
            }
            this._lastUserScrollTop = currentTop;
            this._scheduleRender();
        };`,
  );
  out = replaceExact(
    out,
    'wterm.js write() runway reset',
    `        this._historySelection.invalidate();
        this.renderer?.beforeMutation(this.bridge);
        if (this.debug)`,
    `        this._historySelection.invalidate();
        this._markOutputActivity();
        this.renderer?.beforeMutation(this.bridge);
        if (this.debug)`,
  );
  out = replaceExact(
    out,
    'wterm.js overscan helpers before _isScrolledToBottom',
    `    _isScrolledToBottom() {`,
    `    _markOutputActivity() {
        this._tailRunwayReady = false;
        this._tailRunwayRenderOnly = false;
        this._lastOutputAt = performance.now();
        if (this._tailRunwayTimer !== null)
            return;
        const schedule = (delay) => {
            this._tailRunwayTimer = setTimeout(() => {
                if (this._destroyed) {
                    this._tailRunwayTimer = null;
                    return;
                }
                const remaining = 150 - (performance.now() - this._lastOutputAt);
                if (remaining > 10) {
                    schedule(Math.ceil(remaining));
                    return;
                }
                this._tailRunwayTimer = null;
                this._tailRunwayReady = true;
                if (this._shouldScrollToBottom && this.bridge && this.bridge.getScrollbackCount() > 10) {
                    const runwayOnly = !pendingRenders.has(this);
                    this._scheduleRender();
                    if (runwayOnly && pendingRenders.has(this))
                        this._tailRunwayRenderOnly = true;
                }
            }, delay);
        };
        schedule(150);
    }
    _bumpScrollIdle() {
        if (this._scrollIdleTimer !== null)
            clearTimeout(this._scrollIdleTimer);
        this._scrollIdleTimer = setTimeout(() => {
            this._scrollIdleTimer = null;
            this._scrollDirection = 0;
            this._scrollPeakRows = 0;
            if (!this._destroyed && this.bridge && this.bridge.getScrollbackCount() > 0)
                this._scheduleRender();
        }, 250);
    }
    _baseOverscanRows(rowHeight) {
        return Math.min(60, Math.max(40, Math.ceil(760 / Math.max(8, rowHeight))));
    }
    _scrollOverscan(rowHeight, scrollbackCount, followOutput) {
        if (scrollbackCount <= 0) {
            return { before: 10, after: 10, marginBefore: 5, marginAfter: 5 };
        }
        const base = this._baseOverscanRows(rowHeight);
        if (followOutput) {
            if (!this._tailRunwayReady) {
                return { before: 10, after: 10, marginBefore: 5, marginAfter: 5 };
            }
            return { before: base, after: 10, marginBefore: base - 4, marginAfter: 5 };
        }
        const baseMargin = Math.max(base - 4, Math.ceil(base * 0.85));
        if (!this._scrollPeakRows) {
            return { before: base, after: base, marginBefore: baseMargin, marginAfter: baseMargin };
        }
        const lead = Math.min(120, Math.max(base, Math.ceil(this._scrollPeakRows * 2.2) + 20));
        const leadMargin = Math.max(base, lead - 6);
        if (this._scrollDirection < 0) {
            return { before: lead, after: base, marginBefore: leadMargin, marginAfter: baseMargin };
        }
        if (this._scrollDirection > 0) {
            return { before: base, after: lead, marginBefore: baseMargin, marginAfter: leadMargin };
        }
        return { before: lead, after: lead, marginBefore: leadMargin, marginAfter: leadMargin };
    }
    _isScrolledToBottom() {`,
  );
  out = replaceExact(
    out,
    'wterm.js _renderFrame directional overscan',
    `        this.renderer.render(this.bridge, {
            scrollTop: frame.followOutput
                ? Math.max(0, (frame.scrollbackCount + this.rows) * frame.rowHeight -
                    frame.clientHeight)
                : frame.scrollTop,
            clientHeight: frame.clientHeight,
            rowHeight: frame.rowHeight,
            scrollbackDiscardedCount: frame.discardedCount,
            charWidth: this._charWidth,
            live: frame.followOutput,
        });`,
    `        const overscan = this._scrollOverscan(frame.rowHeight, frame.scrollbackCount, frame.followOutput);
        this.renderer.render(this.bridge, {
            scrollTop: frame.followOutput
                ? Math.max(0, (frame.scrollbackCount + this.rows) * frame.rowHeight -
                    frame.clientHeight)
                : frame.scrollTop,
            clientHeight: frame.clientHeight,
            rowHeight: frame.rowHeight,
            scrollbackDiscardedCount: frame.discardedCount,
            charWidth: this._charWidth,
            live: frame.followOutput,
            overscanBefore: overscan.before,
            overscanAfter: overscan.after,
            marginBefore: overscan.marginBefore,
            marginAfter: overscan.marginAfter,
        });`,
  );
  out = replaceExact(
    out,
    'wterm.js _setScrollTop records the landed offset',
    `        this._programmaticScrollTop = target;
        this.element.scrollTop = target;
    }`,
    `        this.element.scrollTop = target;
        // GPU frames defer DOM scrollback, so the browser can clamp a tail follow to
        // the older, shorter extent. Its scroll event reports where it landed; matching
        // the target instead would read our own scroll as the user leaving the tail.
        this._programmaticScrollTop = this.element.scrollTop;
    }`,
  );
  out = replaceExact(
    out,
    'wterm.js _doRender supersedes the runway repaint',
    `    _doRender() {
        this._cancelScheduledRender();`,
    `    _doRender() {
        this._cancelScheduledRender();
        // A direct render (GPU text sync, resize, prompt jump) replaces the scheduled
        // runway repaint and can mount new rows, so it follows the tail as usual.
        this._tailRunwayRenderOnly = false;`,
  );
  out = replaceExact(
    out,
    'wterm.js _readRender skipFollowScroll',
    `            followOutput: this._shouldScrollToBottom,
            restoreScroll: this._pendingResizeScrollTop !== null || discardedDelta > 0,
        };`,
    `            followOutput: this._shouldScrollToBottom,
            skipFollowScroll: this._tailRunwayRenderOnly,
            restoreScroll: this._pendingResizeScrollTop !== null || discardedDelta > 0,
        };`,
  );
  out = replaceExact(
    out,
    'wterm.js _scrollRender skipFollowScroll',
    `    _scrollRender(frame) {
        this._pendingResizeScrollTop = null;
        if (frame.followOutput) {
            this._setScrollTop(frame.maxScrollTop, frame);
        }`,
    `    _scrollRender(frame) {
        this._pendingResizeScrollTop = null;
        this._tailRunwayRenderOnly = false;
        if (frame.followOutput && !frame.skipFollowScroll) {
            this._setScrollTop(frame.maxScrollTop, frame);
        }`,
  );
  out = replaceExact(
    out,
    'wterm.js destroy() timer cleanup',
    `        if (this._textSyncTimer !== null)
            clearTimeout(this._textSyncTimer);
        this._textSyncTimer = null;`,
    `        if (this._textSyncTimer !== null)
            clearTimeout(this._textSyncTimer);
        this._textSyncTimer = null;
        if (this._scrollIdleTimer !== null)
            clearTimeout(this._scrollIdleTimer);
        this._scrollIdleTimer = null;
        if (this._tailRunwayTimer !== null)
            clearTimeout(this._tailRunwayTimer);
        this._tailRunwayTimer = null;`,
  );
  return out;
}
const PATCHES_MD = `# Vendored \`@wterm/dom\`

- **Source**: \`${UPSTREAM_REPO}\` commit \`${UPSTREAM_COMMIT}\` (branch \`office/gpu-text\`), directory \`packages/@wterm/dom\`. It is \`https://github.com/vercel-labs/wterm\` \`main\` at \`${BASE_COMMIT}\` (2026-12-05, after \`v0.6.1\`) plus the commits listed below. Its \`package.json\` still reports \`0.6.1\` and it runs on the published \`@wterm/core@0.6.1\`, whose only later change is its source maps.
- **Unreleased upstream fixes included**: #325 (macOS Ctrl+V reaches the program, the input textarea follows a shrinking buffer, touch keyboards stop doubling words), #326 (\`--term-block-bg\`, quadrant and box-drawing seams), #327 (copying across unmounted history), #328 (Find keeps its matches across writes, Firefox scroll jitter) and #329 (no redundant \`scrollTop\` writes, focus reports keep the scroll position, SGR wheel reports follow scrolled distance).
- **Open upstream pull request included**: #346 (WebGL wide-cell UVs, glyph centering and weight, scrollback height kept in sync during GPU frames).
- **WebGL renderer fixes on the fork, each proposed upstream separately**:
  - The default background stays unpainted in GPU frames, so translucent themes and Kitty images below the text show through, and the stale DOM grid under the canvas is hidden.
  - Box-drawing lines (light, heavy and rounded, as DOM rows stroke them) are drawn by the shader instead of font glyphs.
  - Text, underlines and strikethrough sit on the baseline DOM rows use (font metrics rounded to whole CSS pixels, half-leading floored).
  - Double, curly, dotted and dashed underlines and SGR 58 underline colors from the Ghostty core.
  - Dim cells fade the whole pixel like DOM \`opacity: 0.5\`, color glyph edges keep straight alpha, and a lost WebGL context shows the DOM rows again.
- **License**: Apache-2.0 (see \`LICENSE\` in this directory, preserved unmodified from upstream)
- **Generator**: \`node tools/vendor-wterm-dom.mjs --upstream=<built @wterm/dom>\` (verify with \`node tools/vendor-wterm-dom.mjs --check\`)

## Rebuilding from source

The build is reproducible: upstream \`v0.6.1\` built this way matches the published npm \`dist/\` byte for byte.

\`\`\`sh
git clone ${UPSTREAM_REPO} /tmp/wterm && git -C /tmp/wterm checkout ${UPSTREAM_COMMIT}
(cd /tmp/wterm && pnpm install --frozen-lockfile --filter "@wterm/dom..." && pnpm --filter "@wterm/dom..." run build)
node tools/vendor-wterm-dom.mjs --upstream=/tmp/wterm/packages/@wterm/dom
\`\`\`

## Applied patches

1. **Issue #310 — Velocity-adaptive directional scrollback overscan (\`dist/renderer.js\`, \`dist/renderer.d.ts\`, \`dist/wterm.js\`)**
   - Adds directional overscan (\`overscanBefore\`, \`overscanAfter\`, \`marginBefore\`, \`marginAfter\`) to \`DOMRenderer.syncScrollback\`.
   - Tracks passive \`scroll\` velocity and direction in \`WTerm\`, expanding mounted scrollback ahead of travel (40-row base runway, up to 120 rows in the active scroll direction) and shrinking back to the bounded base window after 250 ms idle.
   - Keeps stock 10-row overscan during active live-tail streaming (\`followOutput\`), warming the 40-row bottom runway once output settles for 150 ms so streaming CPU cost is unchanged while initial fast wheel scrolls up from the bottom stay blank-free.
   - Keeps that quiet-tail runway repaint from moving a fractional reader position. The repaint is tagged only when a new render was actually scheduled, so a paused fit cannot suppress the settled tail follow.
   - Leaves native scroll mechanics untouched (\`scroll\` remains passive; no \`wheel\` or \`pointerdown\` interception).
   - Preserves all Droid Office internal hooks (\`_pendingResizeScrollTop\`, \`_shouldScrollToBottom\`, \`clearDirty\`).
2. **GPU text keeps following the tail (\`dist/wterm.js\`)**: with \`renderer: 'webgl'\`, GPU frames leave DOM scrollback rows to an idle text sync.
   - \`_setScrollTop\` records where a render's programmatic scroll actually landed. After a resize the browser can clamp the tail follow to an older, shorter extent; matching its scroll event against the unclamped target read the pane's own scroll as the user leaving the tail and stranded it in history.
   - A direct \`_doRender\` (the GPU text sync, which shares the runway's 150 ms idle delay, a resize or a prompt jump) drops the runway-only tag of the scheduled render it replaces, so the render that mounts the streamed rows still follows the tail.

3. **GPU flush during terminal fit (\`dist/gpu-renderer.js\`)**: a microtask copies the shared tile batch before paint. A fit can render inside ResizeObserver delivery, where resizing a body-level flush probe would leave an undelivered notification (#699).

## Fixed upstream

- **Issue #305 (\`_setScrollTop\` forced layout on ALT frames)**: upstream #329 skips a frame's \`scrollTop\` write when it would move less than one pixel, except for explicit restores.
- **GPU scroll extent**: #346 keeps the scrollback height matched to the buffer on every GPU frame, replacing the Office patch that stretched the bottom spacer.

## Packaging for fresh \`npm ci\`

To wire this vendored package into the root build (web, Electron, and Android \`tools/android-terminal.mjs\`):

1. In root \`package.json\`, point \`"@wterm/dom"\` to \`"file:vendor/wterm-dom"\` (keeping \`"@wterm/core": "0.6.1"\` unchanged).
2. Refresh \`package-lock.json\` with \`npm install --package-lock-only\` (or \`npm install\`).
3. Verify fresh install and parity with \`npm ci && node tools/vendor-wterm-dom.mjs --check && npm run build\`.
`;
function buildPackageJson(upstreamPkgText) {
  const pkg = JSON.parse(upstreamPkgText);
  const dependencies = Object.fromEntries(Object.entries(pkg.dependencies ?? {}).map(([name, range]) => [name, String(range).startsWith('workspace:') ? UPSTREAM_VERSION : range]));
  return `${JSON.stringify(
    {
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      type: pkg.type,
      main: pkg.main,
      types: pkg.types,
      exports: pkg.exports,
      files: pkg.files,
      dependencies,
      license: pkg.license,
      homepage: pkg.homepage,
      repository: pkg.repository,
    },
    null,
    2,
  )}\n`;
}
function collectFiles(dir, base = dir) {
  const result = new Map();
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) for (const [k, v] of collectFiles(full, base)) result.set(k, v);
    else result.set(path.relative(base, full), readFileSync(full));
  }
  return result;
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export function generateExpectedFiles(upstreamDir = UPSTREAM_DIR) {
  const pkgText = readFileSync(path.join(upstreamDir, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgText);
  if (pkg.name !== '@wterm/dom' || pkg.version !== UPSTREAM_VERSION) throw new Error(`vendor-wterm-dom: expected @wterm/dom@${UPSTREAM_VERSION} in ${upstreamDir}, found ${pkg.name}@${pkg.version}`);
  const license = [path.join(upstreamDir, 'LICENSE'), path.join(upstreamDir, '../../../LICENSE')].find((file) => existsSync(file));
  if (!license) throw new Error(`vendor-wterm-dom: no LICENSE in or above ${upstreamDir}`);
  const files = new Map();
  files.set('.gitignore', Buffer.from('# Override root .gitignore `dist` so the vendored package is tracked in git.\n!dist/\n!dist/**\n', 'utf8'));
  files.set('LICENSE', readFileSync(license));
  void (files.set('PATCHES.md', Buffer.from(PATCHES_MD, 'utf8')), files.set('package.json', Buffer.from(buildPackageJson(pkgText), 'utf8')));
  files.set('src/terminal.css', readFileSync(path.join(upstreamDir, 'src/terminal.css')));
  const distFiles = collectFiles(path.join(upstreamDir, 'dist'));
  for (const [rel, buf] of distFiles) {
    let outBuf = buf;
    if (rel === 'gpu-renderer.js') outBuf = Buffer.from(patchGpuRendererJs(buf.toString('utf8')), 'utf8');
    else if (rel === 'renderer.js') outBuf = Buffer.from(patchRendererJs(buf.toString('utf8')), 'utf8');
    else if (rel === 'renderer.d.ts') outBuf = Buffer.from(patchRendererDts(buf.toString('utf8')), 'utf8');
    else if (rel === 'wterm.js') outBuf = Buffer.from(patchWtermJs(buf.toString('utf8')), 'utf8');
    files.set(path.join('dist', rel), outBuf);
  }
  return files;
}
export function writeVendorPackage(targetDir = VENDOR_DIR, upstreamDir = UPSTREAM_DIR) {
  const expected = generateExpectedFiles(upstreamDir);
  if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const [rel, buf] of expected) {
    const dest = path.join(targetDir, rel);
    void (mkdirSync(path.dirname(dest), { recursive: true }), writeFileSync(dest, buf));
  }
  return expected.size;
}
export const isSelfSymlink = (upstreamDir = UPSTREAM_DIR, targetDir = VENDOR_DIR) => (!existsSync(upstreamDir) || !existsSync(targetDir) ? false : realpathSync(upstreamDir) === realpathSync(targetDir));
export function checkVendorPackage(targetDir = VENDOR_DIR, upstreamDir = UPSTREAM_DIR) {
  if (!existsSync(targetDir)) return { ok: false, diffs: [`missing directory: ${targetDir}`] };
  const diffs = [];
  for (const required of ['LICENSE', 'PATCHES.md', 'package.json', 'src/terminal.css', 'dist/index.js', 'dist/renderer.js', 'dist/renderer.d.ts', 'dist/wterm.js', 'dist/gpu-renderer.js'])
    if (!existsSync(path.join(targetDir, required))) diffs.push(`missing: ${required}`);
  if (diffs.length > 0) return { ok: false, diffs };
  if (!isSelfSymlink(upstreamDir, targetDir)) {
    const expected = generateExpectedFiles(upstreamDir);
    const actual = collectFiles(targetDir);
    for (const [rel, buf] of expected) {
      const cur = actual.get(rel);
      if (!cur) diffs.push(`missing: ${rel}`);
      else if (sha256(cur) !== sha256(buf)) diffs.push(`mismatch: ${rel}`);
    }
    for (const rel of actual.keys()) if (!expected.has(rel)) diffs.push(`unexpected: ${rel}`);
    return { ok: diffs.length === 0, diffs, mode: 'upstream-parity' };
  }
  const rendererJs = readFileSync(path.join(targetDir, 'dist/renderer.js'), 'utf8');
  const wtermJs = readFileSync(path.join(targetDir, 'dist/wterm.js'), 'utf8');
  if (!rendererJs.includes('viewport?.overscanBefore')) diffs.push('dist/renderer.js missing overscanBefore patch');
  if (!wtermJs.includes('_scrollOverscan(')) diffs.push('dist/wterm.js missing _scrollOverscan patch');
  if (!rendererJs.includes('_syncGpuScrollbackHeight(')) diffs.push('dist/renderer.js predates wterm #346');
  if (!readFileSync(path.join(targetDir, 'dist/gpu-renderer.js'), 'utf8').includes('lineMetrics(')) diffs.push('dist/gpu-renderer.js predates the fork GPU fixes');
  if (!rendererJs.includes('--term-block-bg')) diffs.push(`dist/renderer.js predates upstream ${UPSTREAM_COMMIT.slice(0, 8)}`);
  if (!readFileSync(path.join(targetDir, 'LICENSE'), 'utf8').includes('Apache License')) diffs.push('LICENSE missing Apache License text');
  return { ok: diffs.length === 0, diffs, mode: 'self-check' };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const upstreamArg = process.argv.find((a) => a.startsWith('--upstream='));
  const upstreamDir = upstreamArg ? path.resolve(upstreamArg.slice('--upstream='.length)) : UPSTREAM_DIR;
  if (check) {
    const result = checkVendorPackage(VENDOR_DIR, upstreamDir);
    if (!result.ok) void (console.error(`vendor/wterm-dom is out of date:\n${result.diffs.map((d) => `  - ${d}`).join('\n')}`), process.exit(1));
    console.log(`vendor/wterm-dom verified (${result.mode}).`);
  } else {
    if (isSelfSymlink(upstreamDir, VENDOR_DIR)) void (console.error('vendor-wterm-dom: node_modules/@wterm/dom already links to vendor/wterm-dom; pass --upstream=<unpatched-@wterm/dom-dir> to regenerate.'), process.exit(1));
    const count = writeVendorPackage(VENDOR_DIR, upstreamDir);
    console.log(`Generated vendor/wterm-dom (${count} files).`);
  }
}
