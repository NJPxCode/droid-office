import type { TerminalCore } from "@wterm/core";
/** A key press that did not come from a physical keyboard. */
export interface SyntheticKey {
    key: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
}
export declare class InputHandler {
    private selectionActions?;
    private element;
    private textarea;
    private onData;
    private onBinary;
    private getBridge;
    private getCellSize;
    private prepareComposition;
    private readonly touchPrimary;
    private composing;
    private compositionWidth;
    private placedRow;
    private placedCol;
    private placedTop;
    private placedRowHeight;
    private needsPosition;
    private recentCompositionCommit;
    private suppressNextTouchDeleteInput;
    private pendingNativePaste;
    private touchValue;
    private pendingPlaceholderDelete;
    private pendingTouchEnter;
    private mouseButtons;
    private lastMouseMotion;
    private wheelTravelX;
    private wheelTravelY;
    private focused;
    private accessibility;
    private suppressedKeyUps;
    private pressedModifiers;
    private deliveredKeys;
    private tabExitArmed;
    private _onKeyDown;
    private _onKeyUp;
    private _onPaste;
    private _onCompositionStart;
    private _onCompositionEnd;
    private _onInput;
    private _onFocus;
    private _onBlur;
    private _onMouseDown;
    private _onHoverMove;
    private _onMouseMove;
    private _onMouseUp;
    private _onMouseLeave;
    private _onWheel;
    constructor(element: HTMLElement, onData: (data: string, preserveScroll?: boolean) => void, getBridge: () => TerminalCore | null, getCellSize?: () => {
        charWidth: number;
        rowHeight: number;
    } | null, prepareComposition?: () => void, onBinary?: (data: Uint8Array) => void, selectionActions?: {
        selectAll: () => void;
        hasSelection: () => boolean;
        clearSelection: () => void;
    } | undefined);
    focus(): void;
    /**
     * Release a stale textarea position before post-render scroll measurement so
     * an absolutely positioned input cannot hold `.wterm`'s `scrollHeight` open
     * past a shrunk grid. Reads no layout.
     */
    clampInputPosition(contentBottom?: number): void;
    syncInputPosition(contentBottom?: number): void;
    /**
     * The textarea stays where it was placed while nothing is typed, but the
     * buffer can shrink under it (a clear with `ESC[3J`, entering an alternate
     * screen, a reflow, or smaller row metrics), or `focus()` can run before a
     * pending shrink paints. Left below the new last row, it holds the scroll
     * area open past the rows. Reads no layout.
     */
    private placedPastEnd;
    destroy(): void;
    private handleKeyDown;
    private handleKeyUp;
    private handlePaste;
    /** Encode a key press with the rules a physical keydown would use. */
    encodeKey(key: SyntheticKey): string | null;
    /** Send text the way a clipboard paste would. */
    sendPaste(text: string): void;
    private handleCompositionStart;
    private handleCompositionEnd;
    private hideComposition;
    private positionTextarea;
    private sizeComposition;
    private resetInputValue;
    /** Forget what the touch input target typed, after input the terminal sent. */
    resetTouchInput(): void;
    private deferPlaceholderDelete;
    private flushPlaceholderDelete;
    private dropPlaceholderDelete;
    private flushTouchEnter;
    /**
     * Send what a soft keyboard changed in the input target since the last
     * event. Keyboards compose ordinary words and rewrite them before a space or
     * Enter, so the whole value cannot be sent again; only the edited tail can.
     */
    private syncTouchInput;
    /** End a composition the browser replaced with a paste. */
    private finishInterruptedComposition;
    private sendTouchDeletes;
    private handleInput;
    private handleMouse;
    /**
     * Converts wheel travel into whole steps, keeping the sub-step remainder so
     * a gesture split into more events reports the same distance as fewer.
     */
    private takeWheelSteps;
    private resetWheelTravel;
    private stopMouseCapture;
    private keyToSequence;
}
//# sourceMappingURL=input.d.ts.map