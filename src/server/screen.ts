import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CellData, TerminalCore, TerminalPosition, TerminalRowMetadata, TerminalThemeColors, TrackedTerminalPosition } from '@wterm/core';
import { KITTY_CELL_PX_H, KITTY_CELL_PX_W, KittyGraphicsStore, type KittyCheckpointPlacement, type KittyGraphicsCheckpoint, type KittyPlaceRequest } from '../shared/kitty.js';
import { OfficeGhosttyCore } from '../shared/office-ghostty/index.js';
import { TERMINAL_CHECKPOINT_FORMAT, type TerminalCheckpoint } from '../shared/terminal-snapshot.js';
import { VtScanner } from '../shared/vt-scanner.js';
import { SCROLLBACK } from './ptys.js';
export const SERVER_CELL_PX_W = KITTY_CELL_PX_W;
export const SERVER_CELL_PX_H = KITTY_CELL_PX_H;
const GRAPHICS_HANDLE_LIMIT = 60;
const MAX_DIRECT_PLACEMENTS = 128;
export type ServerCellData = CellData & { overline?: boolean; underlineColorIndex?: number };
export type GhosttyScreenView = {
  getCols(): number;
  getRows(): number;
  getCell(row: number, col: number): ServerCellData;
  getRowMetadata?(row: number): TerminalRowMetadata | null;
  getScrollbackCount(): number;
  getScrollbackLineLen(offset: number): number;
  getScrollbackCell(offset: number, col: number): ServerCellData;
  getScrollbackRowMetadata?(offset: number): TerminalRowMetadata | null;
};
export type GhosttyScreenKind = 'normal' | 'alternate';
export type ServerGhosttyCore = TerminalCore & {
  getCell(row: number, col: number): ServerCellData;
  getScrollbackCell(offset: number, col: number): ServerCellData;
  checkpoint(): Uint8Array;
  restore(bytes: Uint8Array, expected?: { cols: number; rows: number }): void;
  dispose(): void;
  getScreenScrollbackCount?(screen: GhosttyScreenKind): number;
  getScreenCell?(screen: GhosttyScreenKind, row: number, col: number): ServerCellData;
  getScreenScrollbackCell?(screen: GhosttyScreenKind, offset: number, col: number): ServerCellData;
  getScreenScrollbackLineLen?(screen: GhosttyScreenKind, offset: number): number;
  getScreenRowMetadata?(screen: GhosttyScreenKind, row: number): TerminalRowMetadata | null;
  getScreenScrollbackRowMetadata?(screen: GhosttyScreenKind, offset: number): TerminalRowMetadata | null;
};
const SERVER_THEME_COLORS: TerminalThemeColors = {
  foreground: 0xe6edf3,
  background: 0x000000,
  cursor: 0xee6018,
  palette: [0x282a36, 0xff5c7a, 0x7cf29a, 0xffd166, 0x6cb6ff, 0xd69cff, 0x72ddf7, 0xe6e6f0, 0x6c7086, 0xff8fa3, 0xa6f4b8, 0xffe29a, 0x9ccfff, 0xe5c1ff, 0xa5ecfb, 0xffffff],
};
let compiledWasm: WebAssembly.Module | undefined;
function resolveGhosttyWasmPath(): string {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(dir, '../../public/terminal/ghostty-vt.wasm'), path.resolve(dir, '../client/public/terminal/ghostty-vt.wasm')];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  throw new Error(`ghostty-vt.wasm not found (checked ${candidates.join(', ')})`);
}
export const loadGhosttyModule = (): WebAssembly.Module => (compiledWasm ??= new WebAssembly.Module(readFileSync(resolveGhosttyWasmPath())));
export type KittyRowAnchor = { readonly line: number; readonly isDisposed: boolean; dispose(): void };
export type DirectKittyPlacement = {
  imageId: number;
  placementId: number;
  marker: KittyRowAnchor;
  col: number;
  cols: number;
  rows: number;
  z: number;
  srcX?: number;
  srcY?: number;
  srcW?: number;
  srcH?: number;
  offsetX?: number;
  offsetY?: number;
};
export type ServerTerminalKitty = { readonly graphics: KittyGraphicsStore; readonly directPlacements: DirectKittyPlacement[]; imageGeneration: number; setReply(fn: ((data: string) => void) | undefined): void };
export type ServerTerminalOptions = { cols: number; rows: number; scrollback?: number; onTitleChange?: (title: string) => void; onWriteParsed?: () => void; onResize?: (cols: number, rows: number) => void; core?: ServerGhosttyCore };
type GraphicsAnchorTracker = {
  anchor(): KittyRowAnchor | undefined;
  pinAt(row: number): KittyRowAnchor | undefined;
  restoreSaved(history: number, rows: readonly number[]): (KittyRowAnchor | undefined)[];
  savedRow(anchor: KittyRowAnchor): number | undefined;
  savedHistory(): number | undefined;
  hasRegion(): boolean;
  hasHorizontalMargins(): boolean;
  restoreMargins(region: boolean, horizontalMargins: boolean): void;
  parsed(): void;
  resized(): void;
  reset(): void;
  dispose(): void;
};
function createGraphicsAnchors(core: ServerGhosttyCore, scanner: VtScanner): GraphicsAnchorTracker {
  const anchors = new Map<KittyRowAnchor, TrackedTerminalPosition | null>();
  let saved: { cols: number; rows: number; history: number; positions: Map<KittyRowAnchor, TerminalPosition> } | undefined;
  let returning = false;
  let region = false;
  let horizontalMargins = false;
  const discardSaved = () => {
    if (saved) for (const a of [...saved.positions.keys()]) a.dispose();
    void ((saved = undefined), (returning = false));
  };
  const dropLive = (start = 0) => {
    if (!anchors.size || saved) return false;
    const first = core.getScrollbackCount() + start;
    for (const a of [...anchors.keys()]) if (a.line < 0 || a.line >= first) a.dispose();
    return false;
  };
  const makeAnchor = (handle: TrackedTerminalPosition | null): KittyRowAnchor => {
    const anchor: KittyRowAnchor = {
      get line() {
        return anchors.get(anchor)?.resolve()?.row ?? -1;
      },
      get isDisposed() {
        return !anchors.has(anchor);
      },
      dispose() {
        saved?.positions.delete(anchor);
        if (saved && saved.positions.size === 0) saved = undefined;
        void (anchors.get(anchor)?.dispose(), anchors.delete(anchor));
      },
    };
    return anchors.set(anchor, handle), anchor;
  };
  const pinAt = (row: number): KittyRowAnchor | undefined => {
    if (row < 0 || !core.trackPosition) return undefined;
    const position: TerminalPosition = { row, col: 0 };
    let handle = anchors.size < GRAPHICS_HANDLE_LIMIT ? core.trackPosition(position) : null;
    if (!handle) {
      for (const a of [...anchors.keys()]) if (a.line < 0) a.dispose();
      if (anchors.size >= GRAPHICS_HANDLE_LIMIT) return undefined;
      handle = core.trackPosition(position);
    }
    return !handle ? undefined : makeAnchor(handle);
  };
  const hooks = [
    ...['L', 'M'].map((final) => scanner.registerCsiHandler({ final }, () => anchors.size > 0 && !saved && dropLive(core.getCursor().row))),
    ...['S', 'T'].map((final) => scanner.registerCsiHandler({ final }, () => dropLive())),
    scanner.registerEscHandler({ final: 'M' }, () => anchors.size > 0 && !saved && core.getCursor().row === 0 && dropLive()),
    ...['', '?'].map((prefix) =>
      scanner.registerCsiHandler({ prefix, final: 'J' }, ([rawMode]) => {
        const mode = typeof rawMode === 'number' ? rawMode : 0;
        if (anchors.size && !saved) {
          const history = core.getScrollbackCount();
          const cursor = core.getCursor();
          const firstErased = cursor.row + (cursor.col === core.getCols() - 1 ? 0 : 1);
          for (const a of [...anchors.keys()]) {
            const row = a.line - history;
            if (row >= 0 && (mode === 2 || (mode === 0 && row >= firstErased) || (mode === 1 && row < cursor.row))) a.dispose();
          }
        }
        return false;
      }),
    ),
    scanner.registerCsiHandler({ final: 'r' }, ([rawTop, rawBottom]) => {
      const top = typeof rawTop === 'number' && rawTop > 0 ? rawTop : 1;
      const bottom = typeof rawBottom === 'number' && rawBottom > 0 ? rawBottom : core.getRows();
      return (region = top !== 1 || bottom !== core.getRows()), region && dropLive();
    }),
    scanner.registerCsiHandler({ prefix: '?', final: 'r' }, (params) => {
      if (params.some((p) => p === 3 || p === 47 || p === 1047 || p === 1049)) discardSaved();
      return false;
    }),
    ...['h', 'l'].map((final) =>
      scanner.registerCsiHandler({ prefix: '?', final }, (params) => {
        if (params.includes(3)) discardSaved();
        const switchesScreen = params.some((p) => p === 47 || p === 1047 || p === 1049);
        if (switchesScreen && final === 'h' && !core.usingAltScreen() && anchors.size && !saved && !params.includes(3)) {
          void ((saved = { cols: core.getCols(), rows: core.getRows(), history: core.getScrollbackCount(), positions: new Map() }), (returning = false));
          for (const [a, handle] of [...anchors]) {
            const pos = handle?.resolve();
            if (!pos) a.dispose();
            else void (saved.positions.set(a, pos), handle?.dispose(), anchors.set(a, null));
          }
          if (saved && saved.positions.size === 0) saved = undefined;
        }
        if (switchesScreen && final === 'l' && core.usingAltScreen()) returning = true;
        if (params.includes(69) && horizontalMargins !== (final === 'h')) void ((horizontalMargins = final === 'h'), dropLive());
        return false;
      }),
    ),
  ];
  return {
    anchor() {
      return region || horizontalMargins || core.usingAltScreen() ? undefined : pinAt(core.getScrollbackCount() + core.getCursor().row);
    },
    pinAt,
    restoreSaved(history, rows) {
      discardSaved();
      if (!rows.length) return [];
      const positions = new Map<KittyRowAnchor, TerminalPosition>();
      return (
        (saved = { cols: core.getCols(), rows: core.getRows(), history, positions }),
        rows.map((row) => {
          if (row < 0) return undefined;
          const a = makeAnchor(null);
          return positions.set(a, { row, col: 0 }), a;
        })
      );
    },
    savedRow(anchor) {
      return saved?.positions.get(anchor)?.row;
    },
    savedHistory() {
      return saved?.history;
    },
    hasRegion() {
      return region;
    },
    hasHorizontalMargins() {
      return horizontalMargins;
    },
    restoreMargins(nextRegion, nextHorizontalMargins) {
      void ((region = nextRegion), (horizontalMargins = nextHorizontalMargins));
    },
    parsed() {
      if (!saved || core.usingAltScreen()) return;
      if (!returning || saved.cols !== core.getCols() || saved.rows !== core.getRows() || saved.history !== core.getScrollbackCount()) {
        discardSaved();
        return;
      }
      const next = saved;
      void ((saved = undefined), (returning = false));
      for (const [a, pos] of next.positions) {
        if ((region || horizontalMargins) && pos.row >= next.history) {
          a.dispose();
          continue;
        }
        const handle = core.trackPosition?.(pos) ?? null;
        if (handle) anchors.set(a, handle);
        else a.dispose();
      }
    },
    resized: discardSaved,
    reset() {
      void ((region = false), (horizontalMargins = false), (returning = false), (saved = undefined));
      for (const a of [...anchors.keys()]) a.dispose();
    },
    dispose() {
      this.reset();
      for (const hook of hooks) hook.dispose();
    },
  };
}
export class ServerTerminal {
  readonly core: ServerGhosttyCore;
  readonly scanner = new VtScanner();
  readonly kitty: ServerTerminalKitty;
  private readonly graphics = new KittyGraphicsStore();
  private readonly directPlacements: DirectKittyPlacement[] = [];
  private readonly anchors: GraphicsAnchorTracker;
  private readonly scannerHooks: { dispose(): void }[] = [];
  private reply?: (data: string) => void;
  private lastTitle = '';
  private disposed = false;
  private readonly onTitleChangeCb?: (title: string) => void;
  private readonly onWriteParsedCb?: () => void;
  private readonly onResizeCb?: (cols: number, rows: number) => void;
  constructor(opts: ServerTerminalOptions) {
    void ((this.onTitleChangeCb = opts.onTitleChange), (this.onWriteParsedCb = opts.onWriteParsed), (this.onResizeCb = opts.onResize));
    this.core = opts.core ?? (new OfficeGhosttyCore(loadGhosttyModule(), { scrollbackLines: opts.scrollback ?? SCROLLBACK, cellWidthPx: SERVER_CELL_PX_W, cellHeightPx: SERVER_CELL_PX_H }) as unknown as ServerGhosttyCore);
    void (this.core.init(opts.cols, opts.rows), this.core.setThemeColors?.(SERVER_THEME_COLORS, { quiet: true }));
    const self = this;
    void ((this.kitty = {
      graphics: this.graphics,
      directPlacements: this.directPlacements,
      imageGeneration: 0,
      setReply(fn) {
        self.reply = fn;
      },
    }),
    (this.anchors = createGraphicsAnchors(this.core, this.scanner)));
    this.installHooks();
  }
  get cols(): number {
    return this.core.getCols();
  }
  get rows(): number {
    return this.core.getRows();
  }
  get title(): string {
    return this.lastTitle;
  }
  get usingAltScreen(): boolean {
    return this.core.usingAltScreen();
  }
  screenView(which: 'active' | GhosttyScreenKind): GhosttyScreenView {
    const core = this.core;
    if (which === 'active' || (which === 'alternate' ? core.usingAltScreen() : !core.usingAltScreen())) return core;
    if (!core.getScreenCell || !core.getScreenScrollbackCell || !core.getScreenScrollbackCount || !core.getScreenScrollbackLineLen) return core;
    return {
      getCols: () => core.getCols(),
      getRows: () => core.getRows(),
      getCell: (row, col) => core.getScreenCell!(which, row, col),
      getRowMetadata: (row) => core.getScreenRowMetadata?.(which, row) ?? null,
      getScrollbackCount: () => core.getScreenScrollbackCount!(which),
      getScrollbackLineLen: (offset) => core.getScreenScrollbackLineLen!(which, offset),
      getScrollbackCell: (offset, col) => core.getScreenScrollbackCell!(which, offset, col),
      getScrollbackRowMetadata: (offset) => core.getScreenScrollbackRowMetadata?.(which, offset) ?? null,
    };
  }
  setResponder(reply: ((data: string) => void) | undefined): void {
    this.reply = reply;
  }
  write(data: string): void {
    if (this.disposed || !data) return;
    void (this.scanner.write(data, (chunk) => this.writeNative(chunk)), this.pollTitle(), this.onWriteParsedCb?.());
  }
  resize(cols: number, rows: number): void {
    if (this.disposed) return;
    if (cols === this.core.getCols() && rows === this.core.getRows()) return;
    void (this.anchors.resized(), this.prunePlacements(), this.core.resize(cols, rows), this.drainResponses(), this.onResizeCb?.(this.core.getCols(), this.core.getRows()));
  }
  checkpoint(): TerminalCheckpoint {
    this.prunePlacements();
    const bytes = this.core.checkpoint();
    const data = Buffer.from(bytes).toString('base64');
    const continuation = this.scanner.checkpoint();
    const graphics = this.checkpointGraphics();
    return { format: TERMINAL_CHECKPOINT_FORMAT, data, ...(graphics !== undefined ? { graphics } : {}), ...(continuation !== undefined ? { continuation } : {}), cols: this.core.getCols(), rows: this.core.getRows() };
  }
  restore(snapshot: TerminalCheckpoint): void {
    if (this.disposed) return;
    if (snapshot.format !== TERMINAL_CHECKPOINT_FORMAT) throw new Error(`Unsupported terminal checkpoint format: ${String((snapshot as { format?: unknown }).format)}`);
    const bytes = new Uint8Array(Buffer.from(snapshot.data, 'base64'));
    void (this.core.restore(bytes, snapshot), this.discardResponses(), this.resetSidecars(), this.scanner.reset(), this.scanner.restore(snapshot.continuation), this.restoreGraphics(snapshot.graphics));
    void (this.kitty.imageGeneration++, this.pollTitle(), this.onWriteParsedCb?.());
  }
  dispose(): void {
    if (this.disposed) return;
    void ((this.disposed = true), (this.reply = undefined));
    for (const h of this.scannerHooks) h.dispose();
    void ((this.scannerHooks.length = 0), this.anchors.dispose(), this.clearPlacements(), this.graphics.reset(), this.scanner.reset(), this.core.dispose());
  }
  private writeNative(chunk: string): void {
    if (!chunk || this.disposed) return;
    void (this.core.writeString(chunk), this.anchors.parsed(), this.drainResponses());
  }
  private drainResponses(): void {
    while (!this.disposed) {
      const res = this.core.getResponse();
      if (!res) break;
      this.reply?.(res);
    }
  }
  private discardResponses(): void {
    while (!this.disposed) {
      const res = this.core.getResponse();
      if (!res) break;
    }
  }
  private pollTitle(): void {
    if (this.disposed) return;
    const next = this.core.getTitle();
    if (next !== null && next !== this.lastTitle) void ((this.lastTitle = next), this.onTitleChangeCb?.(next));
  }
  private prunePlacements(): void {
    const inAlt = this.core.usingAltScreen();
    for (let i = this.directPlacements.length - 1; i >= 0; i--) {
      const m = this.directPlacements[i].marker;
      if (m.isDisposed || (!inAlt && m.line < 0)) void (m.dispose(), this.directPlacements.splice(i, 1));
    }
  }
  private clearPlacements(match?: (p: DirectKittyPlacement) => boolean): void {
    for (let i = this.directPlacements.length - 1; i >= 0; i--) if (!match || match(this.directPlacements[i])) void (this.directPlacements[i].marker.dispose(), this.directPlacements.splice(i, 1));
  }
  private resetSidecars(): void {
    void (this.graphics.reset(), this.anchors.reset(), this.clearPlacements(), this.kitty.imageGeneration++);
  }
  private placeDirect(imageWidth: number, imageHeight: number, req: KittyPlaceRequest): string | undefined {
    if (req.unicode) return undefined;
    this.prunePlacements();
    const cols = Math.max(1, req.cols ?? (imageWidth > 0 ? Math.ceil(imageWidth / SERVER_CELL_PX_W) : 10));
    const rows = Math.max(1, req.rows ?? (imageHeight > 0 ? Math.ceil(imageHeight / SERVER_CELL_PX_H) : 5));
    if (req.placementId > 0) this.clearPlacements((p) => p.imageId === req.imageId && p.placementId === req.placementId);
    const startCol = this.core.getCursor().col;
    const marker = this.anchors.anchor();
    if (marker) {
      this.directPlacements.push({
        imageId: req.imageId,
        placementId: req.placementId,
        marker,
        col: startCol,
        cols,
        rows,
        z: req.z,
        ...(req.srcX !== undefined ? { srcX: req.srcX } : {}),
        ...(req.srcY !== undefined ? { srcY: req.srcY } : {}),
        ...(req.srcW !== undefined ? { srcW: req.srcW } : {}),
        ...(req.srcH !== undefined ? { srcH: req.srcH } : {}),
        ...(req.offsetX !== undefined ? { offsetX: req.offsetX } : {}),
        ...(req.offsetY !== undefined ? { offsetY: req.offsetY } : {}),
      });
      while (this.directPlacements.length > MAX_DIRECT_PLACEMENTS) this.directPlacements.shift()?.marker.dispose();
    }
    if (!req.noCursorMove) {
      const down = rows > 1 ? '\n'.repeat(rows - 1) : '';
      const targetCol = Math.min(this.core.getCols(), startCol + cols + 1);
      return `${down}\x1b[${targetCol}G`;
    }
    return undefined;
  }
  private handleApcBody(body: string): string | undefined {
    const res = this.graphics.processApc(body);
    if (res.reply) this.reply?.(res.reply);
    const eff = res.effect;
    if (eff.type === 'image') {
      this.kitty.imageGeneration++;
      if (eff.display) return this.placeDirect(eff.image.width, eff.image.height, eff.display);
    } else if (eff.type === 'place') return this.kitty.imageGeneration++, this.placeDirect(eff.image.width, eff.image.height, eff.display);
    else if (eff.type === 'animate') this.kitty.imageGeneration++;
    else if (eff.type === 'delete') {
      this.kitty.imageGeneration++;
      if (eff.selector.toLowerCase() === 'a') this.clearPlacements();
      else if (eff.imageId !== undefined) this.clearPlacements((p) => p.imageId === eff.imageId && (!eff.placementId || p.placementId === eff.placementId));
    }
    return undefined;
  }
  private checkpointGraphics(): string | undefined {
    const inAlt = this.core.usingAltScreen();
    const placements: KittyCheckpointPlacement[] = [];
    for (const p of this.directPlacements) {
      if (p.marker.isDisposed || !this.graphics.get(p.imageId)) continue;
      const row = inAlt ? this.anchors.savedRow(p.marker) : p.marker.line;
      if (row === undefined || row < 0) continue;
      placements.push({
        imageId: p.imageId,
        placementId: p.placementId,
        row,
        col: p.col,
        cols: p.cols,
        rows: p.rows,
        z: p.z,
        ...(p.srcX !== undefined ? { srcX: p.srcX } : {}),
        ...(p.srcY !== undefined ? { srcY: p.srcY } : {}),
        ...(p.srcW !== undefined ? { srcW: p.srcW } : {}),
        ...(p.srcH !== undefined ? { srcH: p.srcH } : {}),
        ...(p.offsetX !== undefined ? { offsetX: p.offsetX } : {}),
        ...(p.offsetY !== undefined ? { offsetY: p.offsetY } : {}),
      });
    }
    const store = this.graphics.checkpoint();
    const normalHistory = inAlt && placements.length > 0 ? this.anchors.savedHistory() : undefined;
    const region = this.anchors.hasRegion() ? true : undefined;
    const horizontalMargins = this.anchors.hasHorizontalMargins() ? true : undefined;
    if (!store && placements.length === 0 && !region && !horizontalMargins) return undefined;
    const cp: KittyGraphicsCheckpoint = { ...(store ? { store } : {}), placements, ...(normalHistory !== undefined ? { normalHistory } : {}), ...(region ? { region } : {}), ...(horizontalMargins ? { horizontalMargins } : {}) };
    return JSON.stringify(cp);
  }
  private restoreGraphics(raw?: string): void {
    if (!raw) return;
    let cp: KittyGraphicsCheckpoint;
    try {
      cp = JSON.parse(raw) as KittyGraphicsCheckpoint;
    } catch {
      return;
    }
    void (this.graphics.restore(cp.store), this.anchors.restoreMargins(!!cp.region, !!cp.horizontalMargins));
    if (!Array.isArray(cp.placements) || cp.placements.length === 0) return;
    const pushPlacement = (p: KittyCheckpointPlacement, marker: KittyRowAnchor | undefined) => {
      if (!marker) return;
      this.directPlacements.push({
        imageId: p.imageId,
        placementId: p.placementId,
        marker,
        col: p.col,
        cols: p.cols,
        rows: p.rows,
        z: p.z,
        ...(p.srcX !== undefined ? { srcX: p.srcX } : {}),
        ...(p.srcY !== undefined ? { srcY: p.srcY } : {}),
        ...(p.srcW !== undefined ? { srcW: p.srcW } : {}),
        ...(p.srcH !== undefined ? { srcH: p.srcH } : {}),
        ...(p.offsetX !== undefined ? { offsetX: p.offsetX } : {}),
        ...(p.offsetY !== undefined ? { offsetY: p.offsetY } : {}),
      });
    };
    if (this.core.usingAltScreen()) {
      if (typeof cp.normalHistory !== 'number') return;
      const markers = this.anchors.restoreSaved(
        cp.normalHistory,
        cp.placements.map((p) => p.row),
      );
      for (let i = 0; i < cp.placements.length; i++) pushPlacement(cp.placements[i], markers[i]);
    } else for (const p of cp.placements) pushPlacement(p, this.anchors.pinAt(p.row));
  }
  private installHooks(): void {
    this.scannerHooks.push(
      this.scanner.registerApcHandler((body) => {
        if (!body.startsWith('G')) return false;
        const cursorMove = this.handleApcBody(body.slice(1));
        if (cursorMove) this.writeNative(cursorMove);
        return true;
      }),
    );
    this.scannerHooks.push(
      this.scanner.registerCsiHandler({ final: 't' }, (params) => {
        const op = params[0];
        if (op === 16) return this.reply?.(`\x1b[6;${SERVER_CELL_PX_H};${SERVER_CELL_PX_W}t`), true;
        if (op === 14) return this.reply?.(`\x1b[4;${this.core.getRows() * SERVER_CELL_PX_H};${this.core.getCols() * SERVER_CELL_PX_W}t`), true;
        return op === 18 ? (this.reply?.(`\x1b[8;${this.core.getRows()};${this.core.getCols()}t`), true) : false;
      }),
    );
    this.scannerHooks.push(this.scanner.registerCsiHandler({ prefix: '>', final: 'q' }, (params) => (!params.length || params[0] === 0 ? (this.reply?.('\x1bP>|droid-office(1.0)\x1b\\'), true) : false)));
    this.scannerHooks.push(this.scanner.registerEscHandler({ final: 'c' }, () => (this.resetSidecars(), false)));
  }
}
export const getTerminalKitty = (term: ServerTerminal): ServerTerminalKitty => term.kitty;
export const setTerminalResponder = (term: ServerTerminal, reply: ((data: string) => void) | undefined): void => void term.setResponder(reply);
