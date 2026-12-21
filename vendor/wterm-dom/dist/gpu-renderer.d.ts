import type { TerminalCore } from "@wterm/core";
export interface GpuMetrics {
    charWidth: number;
    rowHeight: number;
    fontFamily: string;
    fontSize: number;
    fontWeight?: string;
}
export interface GpuPalette {
    fg: number;
    bg: number;
    cursor: number;
    ansi: number[];
}
/**
 * Returns the procedural mask for a box-drawing character DOM rows draw as
 * strokes, or 0. Bold light lines take the heavy stroke, as in the DOM.
 */
export declare function boxMask(cp: number, bold: boolean): number;
/**
 * Where DOM rows paint text decorations, in device pixels from the row top:
 * Chromium's auto thickness is a tenth of the font size, at least one CSS
 * pixel and floored to whole pixels; underlines start half of it (at least one
 * pixel) below the baseline, and line-through is centered a third of the
 * ascent above it.
 */
export declare function lineMetrics(fontSize: number, ascent: number, baseline: number, dpr: number): {
    underlineTop: number;
    thickness: number;
    strikeCenter: number;
    dotUnit: number;
    styledThickness: number;
    doubleOffset: number;
    waveStep: number;
    waveDepth: number;
};
export type GpuCursor = {
    row: number;
    col: number;
    shape: string;
    visible: boolean;
    focused: boolean;
};
/**
 * One terminal's cells on the shared context. Each frame is one instanced
 * draw, handed to this terminal's canvas as an ImageBitmap without a copy.
 */
export declare class GpuGrid {
    readonly canvas: HTMLCanvasElement;
    private output;
    private ctx;
    private vao;
    private instances;
    private atlas;
    private atlasGeneration;
    private data;
    private cols;
    private rows;
    private dpr;
    private metrics;
    private palette;
    private cursor;
    static create(): GpuGrid | null;
    private constructor();
    get contextLost(): boolean;
    /** Sizes the canvas and picks the atlas; true when every row must be rebuilt. */
    configure(cols: number, rows: number, metrics: GpuMetrics, palette: GpuPalette): boolean;
    private rgb;
    /** Rewrites one row's instances from the core. */
    updateRow(core: TerminalCore, row: number): void;
    /** The atlas was cleared for space since these rows were written. */
    get atlasStale(): boolean;
    /** Accepts the current atlas after rebuilding every row against it. */
    acknowledgeAtlas(): void;
    /** Whether a grid of this size fits the shared render target. */
    static fits(cols: number, rows: number, charWidth: number, rowHeight: number): boolean;
    setCursor(cursor: GpuCursor | null): void;
    draw(): void;
    destroy(): void;
}
//# sourceMappingURL=gpu-renderer.d.ts.map