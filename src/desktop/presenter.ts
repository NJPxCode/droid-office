import { fileURLToPath } from 'node:url';
import type { RenderScale } from './input-bridge.js';
import { app, BaseWindow, BrowserWindow, dialog, ipcMain, screen, type WebContents } from 'electron';
import { reportDesktopError } from './office.js';
import { PresenterTimers } from './presenter-lifecycle.js';
import {
  HtmlFullScreen,
  InputFrameRate,
  layerPixelFormat,
  type NativeStats,
  osrFrameRate,
  osrPixelFormat,
  PageVisibility,
  pageSize,
  type PresenterReport,
  type PresentMode,
  presentMode,
  summarizeNativeStats,
  TextureLedger,
  windowVisible,
} from './presenter-model.js';
import { CrashPolicy, FirstFrameGate, GPU_REPAINT_MS, GpuRecovery, PaintStall, trustedFrame } from './presenter-recovery.js';
import { failureReason, nativeModuleFailure, rendererCrashFailure, sharedTextureFailure } from './startup-failure.js';
import { failStartup, loadNative, logStartupFailure, requirePresenter, StartupAborted } from './startup.js';
const PAGE_PRELOAD = fileURLToPath(new URL('./page-preload.cjs', import.meta.url));
const FIRST_TEXTURE_MS = 10_000;
export type DisplayState = { type: 'display'; maxFps: number; edr: number; edrPotential: number; scale: number; screen: string; visible: boolean };
type NativePresenter = {
  submit(id: number, ioSurface: Buffer, frameCount?: number, percent?: number, outputHeight?: number): void;
  setPacing(options: { fps?: number; followDisplay?: boolean }): void;
  setHdr(on: boolean): void;
  setDisplaySync(on: boolean): void;
  stats(options?: { reset?: boolean }): NativeStats;
  displayInfo(): Record<string, unknown>;
  capture(callback: (frame: { width: number; height: number; pixelFormat: string; data: Buffer }) => void): void;
  focus(): void;
  close(): void;
};
type NativeModule = {
  Presenter: new (
    windowHandle: Buffer,
    options: { pixelFormat: 'rgbaf16' | 'bgra'; mode: PresentMode; frameLatency?: number; onRelease: (id: number) => void; onState?: (state: Record<string, unknown>) => void; onEvent?: (event: Record<string, unknown>) => void },
  ) => NativePresenter;
  probe(): Record<string, unknown>;
  edrCapable(): boolean;
  now(): number;
};
let moduleCache: NativeModule | undefined;
export const presenterModule = (): NativeModule => (moduleCache ??= loadNative(() => requirePresenter(app.getAppPath()) as unknown as NativeModule));
export type PresenterWindowOptions = { title: string; backgroundColor: string; onFirstFrame: (base: BaseWindow) => void; mode?: PresentMode; frameLatency?: number; officeOrigin: () => string | undefined; isQuitting: () => boolean };
export class PresenterWindow {
  readonly base: BaseWindow;
  readonly page: BrowserWindow;
  readonly contents: WebContents;
  private readonly native: NativePresenter;
  private readonly ledger = new TextureLedger<Electron.OffscreenSharedTexture>();
  private readonly timers = new PresenterTimers();
  private readonly gate = new FirstFrameGate();
  private readonly crashes = new CrashPolicy();
  private readonly gpu = new GpuRecovery();
  private readonly stall = new PaintStall();
  private readonly visibility: PageVisibility;
  private readonly inputRate: InputFrameRate;
  private readonly htmlFullScreen: HtmlFullScreen;
  private readonly mode: PresentMode;
  private readonly onChildGone = (_event: unknown, details: Electron.Details) => this.childGone(details);
  private readonly onBeforeQuit = () => this.quiesce();
  onNativeEvent?: (event: Record<string, unknown>) => void;
  onVisibleChange?: (visible: boolean) => void;
  onGone?: () => void;
  reloading = false;
  private gotTexture = false;
  private shown = false;
  private failed = false;
  private asking = false;
  private closed = false;
  private hdr = false;
  private renderScale: RenderScale = 100;
  private readonly surfaceScale: number;
  private outputHeight = 0;
  private expectedHeight = 0;
  private maxFps = 60;
  constructor(private readonly options: PresenterWindowOptions) {
    this.mode = options.mode ?? presentMode(process.env);
    const mod = presenterModule();
    this.base = new BaseWindow({ width: 1440, height: 900, show: false, title: options.title, backgroundColor: options.backgroundColor });
    const [width, height] = this.base.getContentSize();
    const format = osrPixelFormat(mod.edrCapable());
    const scaleFactor = Math.max(1, ...screen.getAllDisplays().map((d) => d.scaleFactor));
    this.surfaceScale = scaleFactor;
    this.page = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      enableLargerThanScreen: true,
      useContentSize: true,
      width,
      height,
      backgroundColor: '#00000000',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        autoplayPolicy: 'no-user-gesture-required',
        disableHtmlFullscreenWindowResize: true,
        preload: PAGE_PRELOAD,
        offscreen: { useSharedTexture: true, sharedTexturePixelFormat: format, deviceScaleFactor: scaleFactor },
      },
    });
    void ((this.contents = this.page.webContents), this.contents.setIgnoreMenuShortcuts(true));
    this.visibility = new PageVisibility({
      startPainting: () => this.onPage((c) => c.startPainting()),
      stopPainting: () => this.onPage((c) => c.stopPainting()),
      setFrameRate: (fps) => this.onPage((c) => c.setFrameRate(fps)),
      notify: (visible) => this.onVisibleChange?.(visible),
    });
    this.inputRate = new InputFrameRate({ now: () => performance.now(), repeat: (fn, ms) => this.timers.every('input', ms, fn, { unref: true }), reapply: () => this.visibility.reapply(), isVisible: () => this.visibility.isVisible() });
    void (this.page.setOpacity(0), this.page.setIgnoreMouseEvents(true), this.page.setFocusable(false), this.page.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }));
    void (this.page.setContentProtection(true), this.page.setHiddenInMissionControl(true), (this.page.excludedFromShownWindowsMenu = true), this.page.showInactive());
    try {
      this.native = new mod.Presenter(this.base.getNativeWindowHandle(), {
        pixelFormat: layerPixelFormat(format),
        mode: this.mode,
        frameLatency: options.frameLatency,
        onRelease: (id) => void this.ledger.release(id),
        onState: (state) => this.nativeState(state),
        onEvent: (event) => this.onNativeEvent?.(event),
      });
    } catch (err) {
      void (this.page.destroy(), this.base.destroy(), failStartup(nativeModuleFailure(err)));
    }
    void (this.applyDisplay(this.native.displayInfo() as unknown as DisplayState), this.contents.on('paint', (event) => this.paint(event.texture)), this.contents.on('did-finish-load', () => this.watchStall()));
    this.contents.on('input-event', () => this.inputRate.onInput());
    for (const event of ['dom-ready', 'did-navigate', 'did-finish-load'] as const) this.contents.on(event as 'dom-ready', () => this.visibility.reapply());
    void (this.contents.on('render-process-gone', (_e, details) => this.rendererGone(details)), this.contents.on('unresponsive', () => void this.unresponsive()), app.on('child-process-gone', this.onChildGone));
    void (this.base.on('minimize', () => this.setVisible(false)), this.base.on('restore', () => this.setVisible(true)), this.base.on('resize', () => this.resizePage()));
    this.htmlFullScreen = new HtmlFullScreen(this.base, () => this.onPage((c) => void c.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {})));
    void (this.page.on('enter-html-full-screen', () => this.htmlFullScreen.enter()), this.page.on('leave-html-full-screen', () => this.htmlFullScreen.leave()), this.base.on('enter-full-screen', () => this.resizePage()));
    void (this.base.on('leave-full-screen', () => void (this.resizePage(), this.htmlFullScreen.windowLeft())), this.base.once('closed', () => this.dispose()), app.on('before-quit', this.onBeforeQuit));
    void (this.page.once('close', () => this.quiesce()), this.page.once('closed', () => this.dispose()), this.contents.once('destroyed', () => this.quiesce()));
    this.timers.after('watchdog', FIRST_TEXTURE_MS, () =>
      this.noTexture(
        this.gotTexture
          ? `no frame had been drawn within ${FIRST_TEXTURE_MS / 1000} s of the window opening, though the page painted (its shared textures could not be shown)`
          : `no paint event carried a shared texture within ${FIRST_TEXTURE_MS / 1000} s of the window opening`,
      ),
    );
    this.registerIpc();
  }
  get hdrActive(): boolean {
    return this.hdr;
  }
  stats(options: { reset?: boolean; plannedMs?: number; samples?: boolean } = {}): PresenterReport {
    return summarizeNativeStats(this.native.stats({ reset: options.reset }), options.plannedMs ?? 1000 / this.maxFps, options.samples === true, this.mode);
  }
  capture() {
    return new Promise<{ width: number; height: number; pixelFormat: string; data: Buffer }>((resolve) => this.native.capture(resolve));
  }
  focus() {
    if (!this.closed) this.native.focus();
  }
  private gone() {
    return this.closed || this.timers.isStopped || this.contents.isDestroyed() || this.page.isDestroyed();
  }
  private onPage(fn: (contents: WebContents) => void) {
    if (!this.gone()) fn(this.contents);
  }
  private paint(texture: Electron.OffscreenSharedTexture | undefined) {
    if (this.closed) return texture?.release();
    if (!texture) return this.noTexture('a paint event arrived without a shared texture (the offscreen page is not exporting GPU frames)');
    const info = texture.textureInfo;
    const surface = info.handle.ioSurface;
    if (!surface || surface.length < 8) return texture.release(), this.noTexture(`the shared texture has no IOSurface handle (pixel format ${info.pixelFormat})`);
    if (info.widgetType !== 'frame') return texture.release();
    // Resizing the page is asynchronous. Never interpret an old layout as two new layers.
    if (this.expectedHeight && info.codedSize.height !== this.expectedHeight) return texture.release();
    void ((this.gotTexture = true), this.stall.painted(), this.timers.clear('stall'), this.gpu.painted(), this.timers.clear('gpu'));
    if (this.mode === 'link') this.firstDrawn();
    const id = this.ledger.hold(texture);
    try {
      this.native.submit(id, surface, info.metadata.frameCount ?? 0, this.renderScale, this.outputHeight);
    } catch (err) {
      void (this.ledger.release(id), this.noTexture(`the Metal presenter refused a frame: ${failureReason(err)}`, err));
    }
  }
  private watchStall() {
    if (this.gone() || this.failed || !trustedFrame(this.contents.mainFrame.url, this.options.officeOrigin())) return;
    this.stall.arm(Date.now());
    if (!this.timers.has('stall')) this.timers.every('stall', 250, () => this.checkStall(), { unref: true });
  }
  private checkStall() {
    if (this.gone() || this.failed) return this.timers.clear('stall');
    if (!this.visibility.isVisible()) return this.stall.arm(Date.now());
    const action = this.stall.check(Date.now());
    if (action === 'kick') void (console.warn('droid-office: the office page painted nothing after loading; restarting its painting'), this.contents.stopPainting(), this.contents.startPainting(), this.visibility.reapply());
    else if (action === 'reload') void (console.warn('droid-office: the office page still painted nothing; reloading it'), this.reloadPage());
    else if (action === 'fail') void (this.timers.clear('stall'), this.noTexture('the office page loaded but no frame reached the window within 10 s, even after restarting its painting and reloading it'));
  }
  private noTexture(why: string, cause?: unknown) {
    if (this.gone() || this.failed) return;
    void ((this.failed = true), this.timers.clear('watchdog'));
    try {
      failStartup(sharedTextureFailure(why, cause));
    } catch (err) {
      if (!(err instanceof StartupAborted)) throw err;
    }
  }
  setRenderScale(percent: RenderScale) {
    if (this.renderScale === percent) return;
    this.renderScale = percent;
    this.resizePage();
  }
  private resizePage() {
    if (this.gone()) return;
    const [w, h] = this.base.getContentSize();
    const size = pageSize({ width: w!, height: h! }, this.renderScale);
    this.outputHeight = Math.round(h! * this.surfaceScale);
    this.expectedHeight = Math.round(size.height * this.surfaceScale);
    this.page.setContentSize(size.width, size.height);
  }
  private nativeState(state: Record<string, unknown>) {
    if (state.type === 'display') this.applyDisplay(state as unknown as DisplayState);
    else if (state.type === 'scalerFailed' && state.percent === this.renderScale) {
      this.setRenderScale(100);
      this.onPage((page) => void page.executeJavaScript("window.dispatchEvent(new Event('office:scale-failed'))").catch(() => undefined));
    } else if (state.type === 'firstDrawn') this.firstDrawn();
    else if (state.type === 'importFailed' && typeof state.count === 'number' && this.gate.importFailed(state.count)) this.noTexture(`the Metal presenter could not import ${state.count} shared textures in a row and has drawn no frame`);
  }
  private firstDrawn() {
    if (this.closed || this.failed || !this.gate.drawn()) return;
    void ((this.shown = true), this.timers.clear('watchdog'), this.options.onFirstFrame(this.base));
  }
  private rendererGone(details: Electron.RenderProcessGoneDetails) {
    if (this.gone()) return;
    const { reason } = details;
    const action = this.crashes.onGone(reason, Date.now(), this.options.isQuitting());
    if (action !== 'ignore') reportDesktopError('mac', 'renderer-crashed', details);
    console.warn(`droid-office: the office page's process is gone (${reason}): ${action}`);
    if (action === 'reload') this.reloadPage();
    else if (action === 'dialog') void this.askAfterCrash(reason);
  }
  private reloadPage() {
    if (this.gone()) return;
    void ((this.reloading = true), this.timers.after('reloading', 5000, () => void (this.reloading = false), { unref: true }));
    try {
      this.contents.reload();
    } catch (err) {
      const reason = failureReason(err);
      reportDesktopError('mac', 'renderer-reload', reason, err);
      void ((this.reloading = false), console.warn(`droid-office: reloading the office page failed: ${reason}`));
    }
  }
  private async askAfterCrash(reason: string) {
    if (this.asking) return;
    this.asking = true;
    const failure = rendererCrashFailure(`reason: ${reason}`);
    logStartupFailure(failure);
    try {
      const { response } = await dialog.showMessageBox(this.base, { type: 'error', message: failure.title, detail: failure.detail, buttons: ['Reload', 'Quit'], defaultId: 0, cancelId: 1 });
      if (this.gone()) return;
      if (response === 0) void (this.crashes.reset(), this.reloadPage());
      else app.quit();
    } finally {
      this.asking = false;
    }
  }
  private async unresponsive() {
    if (this.gone() || this.asking) return;
    this.asking = true;
    try {
      const { response } = await dialog.showMessageBox(this.base, {
        type: 'warning',
        message: 'The office window is not responding',
        detail: 'The page that draws the office has stopped answering. Wait for it, or reload it.',
        buttons: ['Wait', 'Reload'],
        defaultId: 0,
        cancelId: 0,
      });
      if (!this.gone() && response === 1) this.contents.forcefullyCrashRenderer();
    } finally {
      this.asking = false;
    }
  }
  private childGone(details: Electron.Details) {
    if (this.gone() || details.type !== 'GPU' || details.reason === 'clean-exit') return;
    reportDesktopError('mac', 'gpu-crashed', details);
    void (console.warn(`droid-office: the GPU process is gone (${details.reason})`), this.armGpuTimer());
  }
  private armGpuTimer() {
    this.timers.after('gpu', GPU_REPAINT_MS, () => {
      if (this.gone()) return;
      if (this.gpu.silentFor() === 'reload') void (this.reloadPage(), this.armGpuTimer());
      else this.noTexture('the GPU process crashed and the office page did not paint again after a reload');
    });
  }
  private applyDisplay(state: DisplayState) {
    if (this.gone()) return;
    void ((this.maxFps = osrFrameRate(state.maxFps)), this.visibility.setDisplayRate(this.maxFps), this.native.setPacing({ followDisplay: true }), this.setVisible(windowVisible(state) || !this.shown));
  }
  private setVisible(visible: boolean) {
    if (this.gone()) return;
    void (this.visibility.set(visible), this.timers.clear('settle'));
    if (visible) void (this.timers.after('settle', 500, () => this.visibility.reapply()), this.timers.clear('recheck'));
    else if (!this.timers.has('recheck'))
      this.timers.every('recheck', 1000, () => {
        if (!this.gone() && windowVisible(this.native.displayInfo() as unknown as DisplayState)) this.setVisible(true);
      });
  }
  private registerIpc() {
    const own = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !this.gone() && e.sender === this.contents && e.senderFrame === this.contents.mainFrame && trustedFrame(e.senderFrame?.url, this.options.officeOrigin());
    ipcMain.handle('presenter:stats', (e, reset: unknown, plannedMs: unknown, samples: unknown) =>
      own(e) ? this.stats({ reset: reset === true, plannedMs: typeof plannedMs === 'number' && plannedMs > 0 ? plannedMs : undefined, samples: samples === true }) : null,
    );
    ipcMain.on('presenter:hdr', (e, on: unknown) => {
      if (!own(e) || typeof on !== 'boolean') return;
      void ((this.hdr = on), this.native.setHdr(on));
    });
  }
  private quiesce() {
    if (this.timers.isStopped) return;
    void (this.timers.stop(), this.inputRate.dispose(), app.removeListener('child-process-gone', this.onChildGone), this.onGone?.());
  }
  private dispose() {
    if (this.closed) return;
    void ((this.closed = true), this.quiesce(), app.removeListener('before-quit', this.onBeforeQuit), ipcMain.removeHandler('presenter:stats'), ipcMain.removeAllListeners('presenter:hdr'), this.native.close());
    this.ledger.releaseAll();
    if (!this.page.isDestroyed()) this.page.destroy();
  }
}
