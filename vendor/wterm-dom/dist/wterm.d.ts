import { type TerminalCore, type TerminalPosition, type TerminalThemeColors, type ShellIntegrationState } from "@wterm/core";
import { DebugAdapter } from "./debug.js";
import { type SearchOptions, type SearchState } from "./search.js";
import { type WebMCPOptions } from "./webmcp.js";
export interface WTermOptions {
    cols?: number;
    rows?: number;
    /**
     * A pre-constructed terminal core. When provided, `wasmUrl` is ignored and
     * this core is used directly instead of loading the built-in Zig WASM binary.
     */
    core?: TerminalCore;
    wasmUrl?: string;
    /** Lines of history the core keeps (default: the core's own, 1000 for the built-in core). */
    scrollbackLines?: number;
    autoResize?: boolean;
    /** Maximum rendered Kitty image width in CSS pixels. */
    maxImageWidth?: number;
    /** Maximum rendered Kitty image height in CSS pixels. */
    maxImageHeight?: number;
    /** Force blinking on/off; omit to follow the terminal application's request. */
    cursorBlink?: boolean;
    /** Announce changed terminal text politely while input has focus. Off by default. */
    announceOutput?: boolean;
    /** Suspend painting for an inactive pane while continuing to parse output. */
    renderingPaused?: boolean;
    /**
     * `"webgl"` paints live output on a WebGL2 canvas and keeps the DOM text for
     * selection, search and accessibility, updating it when output goes idle.
     * Falls back to `"dom"` when WebGL2 is unavailable. Defaults to `"dom"`.
     */
    renderer?: "dom" | "webgl";
    /** Let in-page agents read and type into this terminal through WebMCP. */
    webmcp?: boolean | WebMCPOptions;
    debug?: boolean;
    onData?: (data: string) => void;
    /** Raw input bytes, used by X10 mouse reports. */
    onBinary?: (data: Uint8Array) => void;
    onTitle?: (title: string) => void;
    /** Shell-reported OSC 7 URI; empty clears it. Untrusted metadata, not a verified local path. */
    onWorkingDirectory?: (uri: string) => void;
    /** Called with the number of BEL controls since the last delivery. */
    onBell?: (count: number) => void;
    /** Application request only: the host must apply its clipboard policy. No browser clipboard access is automatic. */
    onClipboardWrite?: (text: string) => void;
    /** Latest shell-reported state per parser chunk. Requires a supporting core and OSC 133 markers. */
    onShellIntegration?: (state: ShellIntegrationState) => void;
    onResize?: (cols: number, rows: number) => void;
    onSearchChange?: (state: SearchState) => void;
}
export declare class WTerm {
    element: HTMLElement;
    cols: number;
    rows: number;
    bridge: TerminalCore | null;
    autoResize: boolean;
    debug: DebugAdapter | null;
    private _coreOption;
    private _initialColsExplicit;
    private _initialRowsExplicit;
    private _themeColors;
    private _scrollbackLines;
    /** Colors last read from CSS and handed to the core, to skip repeat updates. */
    private _cssThemeKey;
    private wasmUrl;
    private maxImageWidth;
    private maxImageHeight;
    private _debugEnabled;
    private renderer;
    private input;
    private _renderingPaused;
    private _onVisibilityChange;
    private _synchronizedOutputTimer;
    private _synchronizedOutputState;
    private _synchronizedOutputGeneration;
    private _rendererNeedsSetup;
    private resizeObserver;
    private _destroyed;
    private _rendererOption;
    private _textSyncTimer;
    /** Selection and wheel scrolling start from current DOM text. */
    private _onTextNeeded;
    private _shouldScrollToBottom;
    private _pinnedToBottom;
    private _scrollbackDiscardedCount;
    private _programmaticScrollTop;
    private _pendingResizeScrollTop;
    private _rowHeight;
    private _charWidth;
    private _clientCell;
    private _windowSizeQueryState;
    /** Theme color queries in the output, including ones cut by a write boundary. */
    private _themeQueries;
    private _search;
    private _historySelection;
    private _rectangleDrag;
    private _textCapture;
    private _outputAnnouncements;
    private _searchReveal;
    /** Alternate-screen state of the buffer the published search results came from. */
    private _searchAltScreen;
    private _onClickFocus;
    private _onScroll;
    private _onModifierChange;
    private _onWindowBlur;
    private _onBeforePrint;
    private _onAfterPrint;
    private _onCopy;
    private _onMouseSelect;
    private _webmcp;
    private _unregisterWebMCP;
    private _outputListeners;
    private _title;
    private _workingDirectory;
    private _shellIntegration;
    onData: ((data: string) => void) | null;
    onBinary: ((data: Uint8Array) => void) | null;
    onTitle: ((title: string) => void) | null;
    onWorkingDirectory: ((uri: string) => void) | null;
    onBell: ((count: number) => void) | null;
    onShellIntegration: ((state: ShellIntegrationState) => void) | null;
    onClipboardWrite: ((text: string) => void) | null;
    onResize: ((cols: number, rows: number) => void) | null;
    onSearchChange: ((state: SearchState) => void) | null;
    private _container;
    constructor(element: HTMLElement, options?: WTermOptions);
    init(): Promise<this>;
    private _isScrolledToBottom;
    private _scrollToBottom;
    private _setScrollTop;
    /** Change how many lines of history the core keeps, dropping the oldest. */
    setScrollbackLines(lines: number): void;
    private _applyScrollbackLines;
    /**
     * Apply host colors without writing terminal input or restarting the session.
     * Pass `null` to drop them and answer color queries from the page's CSS again.
     */
    setThemeColors(colors: TerminalThemeColors | null): void;
    /**
     * A core with color scheme reporting (mode 2031) on answers a dark/light
     * change right away, so the reply goes out without waiting for output.
     */
    private _deliverThemeReport;
    write(data: string | Uint8Array): void;
    /**
     * Whether this chunk's query reply reports the new scheme by itself:
     * `CSI ? 996 n` does, and so does an OSC 11 `?` while nothing pins the
     * background, because an application's own OSC 11 color answers in its place.
     */
    private _queryReportsScheme;
    /**
     * Hands the core the theme colors the page's CSS resolves to, unless the
     * host set explicit colors with setThemeColors().
     */
    private _syncCssThemeColors;
    /**
     * Hands replies, bells, titles, clipboard writes, shell state and the
     * working directory to the host. Returns the first host callback error.
     */
    private _deliverCoreEffects;
    /** New state from a core that applies writes asynchronously. */
    private _onCoreUpdate;
    /** Fit the grid to the current element and font metrics. */
    fit(): void;
    private _measureGridSize;
    resize(cols: number, rows: number): void;
    /** Search retained history and the active screen, using plain text. */
    search(query: string, options?: SearchOptions): void;
    findNext(): boolean;
    findPrevious(): boolean;
    clearSearch(): void;
    getSearchState(): SearchState;
    /** Scroll to the previous (-1) or next (1) shell prompt from the viewport top. */
    scrollToPrompt(direction: -1 | 1): boolean;
    /** Enable or stop polite announcements without changing terminal focus. */
    setOutputAnnouncements(enabled: boolean): void;
    /** Expose this terminal to in-page agents through WebMCP, or withdraw it. */
    setWebMCP(options: boolean | WebMCPOptions): void;
    private _registerWebMCP;
    private _webmcpTerminal;
    private _deliverInput;
    /** Pause pane painting without buffering output or stopping terminal effects. */
    setRenderingPaused(paused: boolean): void;
    private _canRender;
    /** Capture retained history and the active screen without changing selection. */
    readText(options?: {
        signal?: AbortSignal;
    }): Promise<string>;
    /**
     * Whether this terminal holds a selection, including a Select All that is
     * still scanning or a browser selection wholly inside it. Copy would use the
     * same state, so a host can route Escape by it before Select All resolves.
     */
    hasSelection(): boolean;
    /** Read the terminal selection with terminal line and cell semantics. */
    getSelectionText(): string | null;
    /** Select retained history and the active screen without mounting extra rows. */
    selectAll(): Promise<boolean>;
    /** Select a word at a cell, with row zero at the oldest retained row. */
    selectWord(position: TerminalPosition): boolean;
    /** Select the logical line containing a retained-buffer row. */
    selectLine(row: number): boolean;
    /** Select inclusive rectangle corners in retained physical-row coordinates. */
    selectRectangle(start: TerminalPosition, end: TerminalPosition): boolean;
    private _selectUnit;
    /** Clear custom selection and any native selection wholly owned by this terminal. */
    clearSelection(): void;
    private _invalidateSearch;
    private _paintSearch;
    focus(): void;
    /** Brings the DOM text current once GPU-painted output goes quiet. */
    private _scheduleTextSync;
    private _syncText;
    private _scheduleRender;
    private _cancelScheduledRender;
    private static _flushRenders;
    private _updateSynchronizedOutput;
    private _armSynchronizedOutputFallback;
    private _cancelSynchronizedOutputFallback;
    /** Prepares colored print output without advancing a paused or synchronized screen. */
    private _setPrintMode;
    private _setupRendererIfNeeded;
    private _setupRenderer;
    private _initialRender;
    private _doRender;
    private _readRender;
    private _renderFrame;
    private _inputContentBottom;
    private _measureRenderScroll;
    private _scrollRender;
    private _finishRender;
    private _deliverTitle;
    private _drainResponses;
    /**
     * Kitty uses xterm window reports to discover the pixel geometry needed for
     * image placement. The core intentionally does not know about the browser
     * viewport, so these two queries are answered at the DOM boundary.
     */
    private _collectWindowSizeQueries;
    private _windowSizeResponse;
    private _pixelSize;
    private _lockHeight;
    private _setRowHeight;
    private _measureCharSize;
    private _setupResizeObserver;
    private _lastContainerRect;
    /** Reserves the part of the element the keyboard covers, below the grid. */
    private _keyboardSpacer;
    private _keyboardInset;
    private _visualViewport;
    private _visualViewportFrame;
    private _onVisualViewportChange;
    /**
     * Height of the element's content box not hidden by a software keyboard: the
     * band between the visual viewport's bottom and the layout viewport's bottom.
     * Parts of the element merely scrolled out of view still count as visible.
     */
    private _visibleContentHeight;
    /** Keeps the grid's last row above the keyboard while the element scrolls to the bottom. */
    private _setKeyboardInset;
    private _fitAutoResize;
    destroy(): void;
}
//# sourceMappingURL=wterm.d.ts.map