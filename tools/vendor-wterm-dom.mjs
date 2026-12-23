import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
export const UPSTREAM_DIR = path.join(root, 'node_modules/@wterm/dom');
export const VENDOR_DIR = path.join(root, 'vendor/wterm-dom');
export const UPSTREAM_REPO = 'https://github.com/vercel-labs/wterm';
export const UPSTREAM_COMMIT = 'ca7d75719ee4997240f6257f4cfed43e743ea08d';
const GPU_COMMIT = '779ae852016035dea45276b6247f6760964fc6e1';
const SCALE_COMMIT = '22053656d2708983942f35ec4b27ca9514df063b';
const INPUT_COMMIT = '067781576d29a559e61b79bf532589675256bb35';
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
  return patchRowContent(out);
}
export function patchRowContent(source) {
  const out = replaceExact(
    source,
    'renderer.js retained history',
    `        this._buildRowContent(rowEl, (col) => core.getScrollbackCell(sbOffset, col), lineLen, -1, -1);
        const content = this.rowText.get(rowEl);`,
    `        const prior = this.rowText.get(rowEl)?.snapshot;
        const snapshot = core.scrollbackSnapshot?.(sbOffset, prior);
        if (!snapshot || snapshot !== prior || this.colorsChanged)
            this._buildRowContent(rowEl, (col) => core.getScrollbackCell(sbOffset, col), lineLen, -1, -1);
        const content = this.rowText.get(rowEl);
        content.snapshot = snapshot;`,
  );
  // Only single-code-unit ASCII enters a run. Its string already has one index per cell.
  return out
    .replace(/^ +(?:let )?runCells(?: = \[(?:ch)?\]|\.push\(ch\));\n/gm, '')
    .replaceAll('runCells', 'runText')
    .replaceAll(/runText\.slice\(([^)]+)\)\.join\(""\)/g, 'runText.slice($1)');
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
  let out = source;
  const patch = (label, find, replacement) => {
    out = replaceExact(out, label, find, replacement);
  };
  patch(
    'GPU probe fields',
    `        this.probe = null;
        this.probeObserver = null;
`,
    '',
  );
  patch(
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
  patch(
    'GPU ink bits',
    `const DECO_DIM = 256;
`,
    `const DECO_DIM = 256;
// Cells of glyph ink left and right of the cell, two bits each.
const DECO_INK_LEFT_SHIFT = 9;
const DECO_INK_RIGHT_SHIFT = 11;
const MAX_INK_CELLS = 3;
`,
  );
  patch(
    'GPU vertex part uniform',
    `uniform float atlasSize;
out vec2 vLocal;`,
    `uniform float atlasSize;
// 0 draws the cell; 1 and 2 draw glyph ink left and right of it.
uniform int part;
out vec2 vLocal;`,
  );
  patch(
    'GPU vertex position',
    `  vec2 pos = origin + corner * vec2(cellSize.x * w, cellSize.y);`,
    `  float ink = float((misc >> (part == 1 ? \${16 + DECO_INK_LEFT_SHIFT}u : \${16 + DECO_INK_RIGHT_SHIFT}u)) & 3u);
  // Neighboring parts compute their shared edge identically, so no pixel is
  // drawn twice or skipped.
  float x = part == 0 ? corner.x * w : part == 1 ? (corner.x - 1.0) * ink : w + corner.x * ink;
  vec2 local = vec2(x, corner.y);
  vec2 pos = origin + local * cellSize;`,
  );
  patch(
    'GPU vertex atlas position',
    `  vUv = (slotOrigin + corner * vec2(cellSize.x * w, cellSize.y)) / atlasSize;
  vLocal = corner * vec2(w, 1.0);`,
    `  vUv = (slotOrigin + local * cellSize) / atlasSize;
  vLocal = local;`,
  );
  patch(
    'GPU fragment part uniform',
    `uniform sampler2D atlas;
uniform vec2 cellSize;`,
    `uniform sampler2D atlas;
uniform highp int part;
uniform vec2 cellSize;`,
  );
  patch(
    'GPU fragment ink',
    `  uint deco = vMisc >> 16;
  // Premultiplied output`,
    `  uint deco = vMisc >> 16;
  if (part != 0) {
    vec4 t = texture(atlas, vUv);
    vec4 ink = vec4(((deco & \${DECO_COLOR_GLYPH}u) != 0u ? t.rgb : vFg.rgb) * t.a, t.a);
    color = (deco & \${DECO_DIM}u) != 0u ? ink * 0.5 : ink;
    return;
  }
  // Premultiplied output`,
  );
  patch(
    'GPU atlas slot',
    `    /** Packed slot coordinate, with bit 31 set for color (emoji) glyphs. */
    slot(text, bold, italic, wide) {`,
    `    /**
     * Whether the font paints this text in its own colors. Many symbols with an
     * emoji form (✔ ⚠ ☐) come from a text font and take the cell's color, so
     * only the painted pixels tell.
     */
    paintsColor(text, font) {
        if (!/[\\p{Emoji}\\p{Extended_Pictographic}]/u.test(text) || /^[\\u0000-\\u024f]$/.test(text))
            return false;
        const width = this.slotW * (2 + MAX_INK_CELLS);
        this.probe ??= new OffscreenCanvas(width, this.slotH).getContext("2d", { willReadFrequently: true });
        const probe = this.probe;
        probe.clearRect(0, 0, width, this.slotH);
        probe.font = font;
        probe.fillStyle = "#fff";
        probe.fillText(text, 0, this.baseline);
        const { data } = probe.getImageData(0, 0, width, this.slotH);
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] > 127 && Math.min(data[i], data[i + 1], data[i + 2]) < 250)
                return true;
        }
        return false;
    }
    /**
     * Packed slot coordinate of the glyph's cell. Bits 27-28 and 29-30 count the
     * slots its ink takes right and left of that cell; bit 31 marks color glyphs.
     */
    slot(text, bold, italic, wide) {`,
  );
  patch(
    'GPU atlas allocation',
    `        const span = wide ? 2 : 1;
        if (span === 2 && this.nextSlot % this.slotsPerRow === this.slotsPerRow - 1)
            this.nextSlot++;
        const capacity = this.slotsPerRow * Math.floor(ATLAS_SIZE / this.slotH);
        if (this.nextSlot + span > capacity)
            this.clear();
        const index = this.nextSlot;
        this.nextSlot += span;
        const x = (index % this.slotsPerRow) * this.slotW;
        const y = Math.floor(index / this.slotsPerRow) * this.slotH;
        const ctx = this.ctx;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, Math.ceil(this.cellW * span), this.slotH);
        ctx.clip();
        ctx.font = \`\${italic ? "italic " : ""}\${this.weight(bold)}\${this.font.size * this.dpr}px \${this.font.family}\`;
        ctx.textBaseline = "alphabetic";`,
    `        const span = wide ? 2 : 1;
        const ctx = this.ctx;
        const font = \`\${italic ? "italic " : ""}\${this.weight(bold)}\${this.font.size * this.dpr}px \${this.font.family}\`;
        ctx.save();
        ctx.font = font;
        ctx.textBaseline = "alphabetic";
        // DOM rows let slanted and oversized glyphs hang over the next cells.
        const ink = ctx.measureText(text);
        const advance = this.cellW * span;
        const inkRight = Math.ceil(ink.actualBoundingBoxRight);
        const left = Math.min(MAX_INK_CELLS, Math.ceil(Math.max(0, Math.ceil(ink.actualBoundingBoxLeft)) / this.cellW));
        // A cell at a fractional offset can cover one device pixel less.
        const right = inkRight > Math.floor(advance)
            ? Math.min(MAX_INK_CELLS, Math.max(1, Math.ceil((inkRight - advance) / this.cellW)))
            : 0;
        const slots = left + span + right;
        const room = this.slotsPerRow - (this.nextSlot % this.slotsPerRow);
        if (slots > room)
            this.nextSlot += room;
        const capacity = this.slotsPerRow * Math.floor(ATLAS_SIZE / this.slotH);
        if (this.nextSlot + slots > capacity)
            this.clear();
        const index = this.nextSlot + left;
        this.nextSlot += slots;
        const x = (index % this.slotsPerRow) * this.slotW;
        const y = Math.floor(index / this.slotsPerRow) * this.slotH;
        ctx.beginPath();
        ctx.rect(x - left * this.slotW, y, slots * this.slotW, this.slotH);
        ctx.clip();`,
  );
  patch(
    'GPU atlas packing',
    `        const color = /\\p{Extended_Pictographic}/u.test(text) &&
            !/^[\\u0000-\\u024f]+$/.test(text);
        const coord = (index % this.slotsPerRow) | (Math.floor(index / this.slotsPerRow) << 16);
        const packed = color ? (coord | 0x80000000) >>> 0 : coord;`,
    `        const color = this.paintsColor(text, font) ? 1 : 0;
        const coord = (index % this.slotsPerRow) | (Math.floor(index / this.slotsPerRow) << 16);
        const packed = (coord | (right << 27) | (left << 29) | (color << 31)) >>> 0;`,
  );
  patch(
    'GPU part uniform location',
    `            "cursorColor",
        ])`,
    `            "cursorColor",
            "part",
        ])`,
  );
  patch(
    'GPU ink rows',
    `            this.data = new Uint32Array(cols * rows * STRIDE);
`,
    `            this.data = new Uint32Array(cols * rows * STRIDE);
            // Rows with ink outside its cell: bit 0 left, bit 1 right.
            this.inkRows = new Uint8Array(rows);
`,
  );
  patch(
    'GPU row ink reset',
    `        let o = row * this.cols * STRIDE;
        for (let col = 0; col < this.cols; col++, o += STRIDE) {`,
    `        let o = row * this.cols * STRIDE;
        this.inkRows[row] = 0;
        for (let col = 0; col < this.cols; col++, o += STRIDE) {`,
  );
  patch(
    'GPU wide continuation',
    `            if (continuesWide) {
                data[o + 5] = 0;`,
    `            if (continuesWide) {
                data[o + 4] = 0;
                data[o + 5] = 0;`,
  );
  patch(
    'GPU cell ink',
    `                slot = packed & 0x7fffffff;
                if (packed & 0x80000000)
                    deco |= DECO_COLOR_GLYPH;`,
    `                slot = packed & 0x07ffffff;
                if (packed & 0x80000000)
                    deco |= DECO_COLOR_GLYPH;
                const right = (packed >>> 27) & 3;
                const left = (packed >>> 29) & 3;
                deco |= (left << DECO_INK_LEFT_SHIFT) | (right << DECO_INK_RIGHT_SHIFT);
                this.inkRows[row] |= (left ? 1 : 0) | (right ? 2 : 0);`,
  );
  patch(
    'GPU cell background over ink',
    `            data[o + 6] = ul;
        }
    }
`,
    `            data[o + 6] = ul;
            if (this.inkRows[row] & 2) {
                if (mask && cell.char >= 0x2580)
                    this.coverInk(o);
                else if (!clear)
                    this.coverInk(o, data[o + 1]);
            }
        }
    }
    /**
     * Ends ink from the cells before instance \`o\` at its left edge, as a DOM span's
     * background does. Cells already on \`background\` keep their ink over it.
     */
    coverInk(o, background) {
        const data = this.data;
        const shift = 16 + DECO_INK_RIGHT_SHIFT;
        const row = o - (o % (this.cols * STRIDE));
        for (let p = Math.max(row, o - (MAX_INK_CELLS + 1) * STRIDE); p < o; p += STRIDE) {
            const free = (o - p) / STRIDE - data[p + 5];
            if (((data[p + 4] >>> shift) & 3) > free && data[p + 1] !== background)
                data[p + 4] = ((data[p + 4] & ~(3 << shift)) | (free << shift)) >>> 0;
        }
    }
`,
  );
  patch(
    'GPU cursor save',
    `            const saved = this.data.slice(o, o + STRIDE);`,
    `            const from = Math.max(c.row * this.cols * STRIDE, o - (MAX_INK_CELLS + 1) * STRIDE);
            const saved = this.data.slice(from, o + STRIDE);`,
  );
  patch(
    'GPU block cursor over ink',
    `                this.data[o + 1] = ((cur << 8) | 0xff) >>> 0;
            }`,
    `                this.data[o + 1] = ((cur << 8) | 0xff) >>> 0;
                this.coverInk(o);
            }`,
  );
  patch('GPU cursor restore', `            this.data.set(saved, o);`, `            this.data.set(saved, from);`);
  patch(
    'GPU ink draw',
    `        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.cols * this.rows);
`,
    `        const cells = this.cols * this.rows;
        gl.uniform1i(ctx.uniforms.part, 0);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cells);
        const ink = this.inkRows.reduce((sides, row) => sides | row, 0);
        if (ink) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            for (const part of [1, 2]) {
                if (!(ink & part))
                    continue;
                gl.uniform1i(ctx.uniforms.part, part);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cells);
            }
            gl.disable(gl.BLEND);
        }
`,
  );
  return out;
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
    'wterm.js wheel text sync',
    `        /** Selection and wheel scrolling start from current DOM text. */
        this._onTextNeeded = () => {
            this._syncText();
            this.renderer?.yieldToDom();
        };`,
    `        /** Selection starts from current DOM text. */
        this._onTextNeeded = () => {
            this._syncText();
            this.renderer?.yieldToDom();
        };
        // The canvas scrolls with the rows, and the render after a scroll that leaves
        // the tail hides it. Hiding it here would flash DOM text on every wheel event
        // that cannot scroll: past the end, or sent to the application.
        this._onHistoryWheel = (event) => {
            if (Math.min(event.deltaX, event.deltaY) < 0 && this.element.scrollTop > 0)
                this._syncText();
        };`,
  );
  out = replaceExact(out, 'wterm.js wheel listener', `            element.addEventListener("wheel", this._onTextNeeded, {`, `            element.addEventListener("wheel", this._onHistoryWheel, {`);
  out = replaceExact(out, 'wterm.js wheel cleanup', `        this.element.removeEventListener("wheel", this._onTextNeeded, true);`, `        this.element.removeEventListener("wheel", this._onHistoryWheel, true);`);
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
    `        this.renderer.render(this.bridge, {`,
    `        const overscan = this._scrollOverscan(frame.rowHeight, frame.scrollbackCount, frame.followOutput);
        this.renderer.render(this.bridge, {
            overscanBefore: overscan.before,
            overscanAfter: overscan.after,
            marginBefore: overscan.marginBefore,
            marginAfter: overscan.marginAfter,`,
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

- **Source**: \`${UPSTREAM_REPO}\` main at \`${UPSTREAM_COMMIT}\`, directory \`packages/@wterm/dom\`, plus the GPU branch of \`nikships/wterm\` at \`${GPU_COMMIT}\` and the two DOM fixes below. Office uses the published \`@wterm/core@0.6.1\` with its own Ghostty core, so #348's built-in Zig changes do not ship.
- **Unreleased upstream fixes included**: #325 (macOS Ctrl+V, shrinking buffers and touch keyboards), #326 (\`--term-block-bg\`, quadrant and box-drawing seams), #327 (copying across unmounted history), #328 (Find and Firefox scroll jitter), #329 (scroll writes, focus and SGR wheel distance) and #342 (\`hasSelection()\` includes pending scans and native ranges).
- **Open upstream pull requests included**: #332 at \`${SCALE_COMMIT}\` (unscaled layout metrics), #347 at \`${INPUT_COMMIT}\` (clamp stale input before measuring scroll height) and, via the GPU branch, #346 (WebGL wide-cell UVs, glyph centering and weight, scrollback height kept in sync during GPU frames).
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
git -C /tmp/wterm fetch https://github.com/nikships/wterm ${GPU_COMMIT}
git -C /tmp/wterm fetch origin ${SCALE_COMMIT} ${INPUT_COMMIT}
git -C /tmp/wterm cherry-pick -n HEAD..${GPU_COMMIT}
git -C /tmp/wterm cherry-pick -n HEAD..${SCALE_COMMIT}
git -C /tmp/wterm cherry-pick -n HEAD..${INPUT_COMMIT}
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
4. **GPU glyph ink outside the cell (\`dist/gpu-renderer.js\`)**: slanted letters and symbols wider than their cell keep the ink that hangs over the neighboring cells, as in DOM rows.
   - An atlas glyph takes up to three extra slots on each side its ink needs. After the cells, two blended draws add the ink left and right of them, skipped when no row has any. A block element, a focused block cursor or a cell on a different background covers ink reaching it from the cells before it.
   - A glyph counts as color only if the font painted it in color. Text symbols with an emoji form (✔ ⚠ ☐) take the cell's color.
5. **GPU text during wheel input (\`dist/wterm.js\`)**: a wheel event brings the DOM text current only when it can scroll back into history, and never hides the GPU canvas itself. The canvas scrolls with the rows, and the render after a scroll that leaves the tail hides it. Wheel events past the end or sent to the application no longer alternate between GPU and DOM text.

6. **DOM text during live output (\`dist/renderer.js\`)**: a mounted history row skips rebuilding its spans when the Office core confirms that all its cells still match. Row metadata is always refreshed. ASCII runs use their text directly for cursor splits.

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
  if (!wtermJs.includes('hasSelection()')) diffs.push('dist/wterm.js predates wterm #342');
  if (!wtermJs.includes('layoutPixels(')) diffs.push('dist/wterm.js predates wterm #332');
  if (!wtermJs.includes('clampInputPosition(')) diffs.push('dist/wterm.js predates wterm #347');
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
