import type { TerminalCore, TerminalRowMetadata } from "@wterm/core";
/** Text offsets are UTF-16 offsets in a rendered row, not terminal columns. */
export interface RenderedRowText {
    text: string;
    specialCells: {
        start: number;
        end: number;
        col: number;
        width: number;
        omit: boolean;
    }[];
    metadata: TerminalRowMetadata | null;
}
export interface SelectedRow {
    row: number;
    element: HTMLElement;
    content: RenderedRowText;
}
/**
 * Extract only a selection wholly owned by this terminal. Work against the
 * painted snapshot: core state can already be ahead of the visible frame.
 * When a core still matches that snapshot, it fills retained rows between two
 * mounted endpoints without mounting more history. Unknown/missing rows,
 * multiple ranges, and selections outside the terminal stay with the browser
 * rather than silently exporting incomplete history.
 */
export declare function getSelectionText(terminal: HTMLElement, rows: Iterable<SelectedRow>, core?: TerminalCore): string | null;
/** Whether the browser holds a non-collapsed selection this terminal owns. */
export declare function ownsNativeSelection(terminal: HTMLElement): boolean;
export declare function readSelection(terminal: HTMLElement, rows: Iterable<SelectedRow>, core?: TerminalCore): {
    text: string;
    first: {
        row: SelectedRow;
        offset: number;
    };
    last: {
        row: SelectedRow;
        offset: number;
    };
    backward: boolean;
} | null;
/** Anchor an edge to an included cell, so an end at a wrap follows that cell. */
export declare function cellAtOffset(content: RenderedRowText, offset: number, end: boolean): {
    col: number;
    after: boolean;
};
export declare function offsetAtCell(content: RenderedRowText, col: number, after: boolean): number;
export declare function textPoint(element: HTMLElement, offset: number): [Node, number] | null;
//# sourceMappingURL=selection.d.ts.map