import type { TerminalCore, TerminalPosition } from "@wterm/core";
import { type GraphicsLayerOptions } from "./graphics-layer.js";
import { type SelectionUnit } from "./selection-range.js";
export interface RenderViewport {
    scrollTop: number;
    clientHeight: number;
    rowHeight: number;
    overscanRows?: number;
    overscanBefore?: number;
    overscanAfter?: number;
    marginBefore?: number;
    marginAfter?: number;
    scrollbackDiscardedCount?: number;
    charWidth?: number;
    selectedRows?: {
        start: number;
        end: number;
    };
    /** Following live output at the bottom; lets the GPU path paint the grid. */
    live?: boolean;
}
export declare class Renderer {
    private container;
    private rows;
    private cols;
    private rowEls;
    private prevCursorRow;
    private prevCursorCol;
    private prevCursorVisible;
    private rowIds;
    private _scrollbackRowEls;
    private _scrollbackKeys;
    private _scrollbackRowHeight;
    private _scrollbackHeight;
    private _scrollbackDirty;
    private _scrollbackGapSpacers;
    private _renderedScrollbackCount;
    private _renderedDiscardedCount;
    private _scrollbackTopSpacer;
    private _scrollbackBottomSpacer;
    private graphics;
    private searchLayer;
    private rowText;
    private rowParts;
    private rowBackground;
    private selection;
    private needsSetup;
    private colorsChanged;
    private painted;
    private colorHost;
    private viewport;
    private gpu;
    private gpuWanted;
    private gpuShown;
    /** Every GPU row must be rebuilt: the DOM path painted frames the GPU missed. */
    private gpuAllDirty;
    /** Grid rows whose DOM text lags the GPU frame. */
    private staleRows;
    private staleScrollback;
    private forceText;
    private searchActive;
    private gpuPalette;
    private gpuCursor;
    private gpuCoreCursor;
    private hostObserver;
    private blinkTimer;
    private cellCanvas;
    private cellContext;
    private cellImage;
    private cellPixels;
    private cellEdges;
    private cellTop;
    private cellBottom;
    private cellBandUsed;
    private cellEnabled;
    private cellSuspended;
    private cellRowHeight;
    private cellCharWidth;
    get hasImageFlow(): boolean;
    constructor(container: HTMLElement, options?: GraphicsLayerOptions & {
        colorHost?: HTMLElement;
        renderer?: "dom" | "webgl";
    });
    setup(cols: number, rows: number): void;
    /**
     * Sizes the live-row color canvas to the grid and rounds column edges to
     * whole CSS pixels. A row holding a block the canvas cannot paint is drawn
     * in DOM cells instead, where the browser snaps every edge itself.
     */
    private syncCellCanvas;
    /** Frees the canvas bitmap and pixel buffer until a row needs them again. */
    private releaseCellImage;
    /** Allocates the canvas bitmap on the first row that has canvas cells. */
    private ensureCellImage;
    /** Expands one row's cell colors into its canvas band and uploads it. */
    private paintCellBand;
    /**
     * Writes one row as parts. A block the canvas cannot paint sends the whole
     * row to the DOM, so the browser snaps every edge in it the same way.
     */
    private _buildRowContent;
    private updateRowParts;
    private _updateScrollbackRow;
    private syncScrollback;
    /**
     * Keeps the DOM scrollback height matched to the core during WebGL frames so
     * scrollHeight, scrollTop bottom-pinning, and the GPU canvas offset stay in
     * sync without building scrollback row HTML on every frame.
     */
    private _syncGpuScrollbackHeight;
    /** Applies application color overrides; true when any changed. */
    private syncColorOverrides;
    /** Reuses live row nodes and canvas bands by the core's content identity. */
    private syncLiveRows;
    render(core: TerminalCore, viewport?: RenderViewport): void;
    /** Mounted rows in chronological, retained-buffer coordinates. */
    searchRows(): Generator<{
        row: number;
        element: HTMLDivElement;
    }>;
    /** Whether the browser selection is non-collapsed and wholly inside this terminal. */
    hasNativeSelection(): boolean;
    /** Plain text for the native selection, or null when this terminal does not own it. */
    getSelectionText(core?: TerminalCore): string | null;
    private selectionRows;
    beforeMutation(core: TerminalCore): void;
    /** Resolve a mounted row hit using cell geometry, including wide glyphs. */
    positionAt(target: Element, clientX: number, charWidth: number): TerminalPosition | null;
    select(core: TerminalCore, position: TerminalPosition, unit: SelectionUnit, beforeSelect: () => void): boolean;
    rectangle(core: TerminalCore, start: TerminalPosition, end: TerminalPosition, beforeSelect: () => void): import("./rectangle-selection.js").RectangleSelection | null;
    /** Clamp a drag to the nearest mounted row without mounting extra history. */
    dragPositionAt(clientX: number, clientY: number, charWidth: number): TerminalPosition | null;
    /** Turns the color canvas off so block cells keep their own colored spans. */
    setCanvasSuspended(suspended: boolean): void;
    requestSetup(): void;
    /** Re-read indexed colors in live and retained rows without rebuilding the grid. */
    invalidateColors(): void;
    /** Replaces decorations only, preserving native text selection. */
    setSearchDecorations(decorations: DocumentFragment): void;
    /** DOM text lags the painted GPU frame; a text render brings it current. */
    get textStale(): boolean;
    /** The next render rebuilds DOM text even when the GPU path could paint. */
    requestText(): void;
    /** Shows the DOM text until the GPU path is eligible again, e.g. for selection. */
    yieldToDom(): void;
    /** The GPU path can show this frame: live output with nothing that needs DOM. */
    private _gpuEligible;
    private _gpuFrame;
    /** Cursor focus and blink from the host, as the CSS reads them. */
    private _applyGpuCursor;
    /** Focus and blink classes change without output; redraw the cursor then. */
    private _observeHost;
    /** The cursor with the CSS blink phase applied: on for the first half second. */
    private _blinkedCursor;
    private _syncBlink;
    private _placeGpuCanvas;
    private _hideGpu;
    /** Resolves the theme's CSS colors to RGB for the GPU path. */
    private _readPalette;
    destroy(): void;
}
//# sourceMappingURL=renderer.d.ts.map