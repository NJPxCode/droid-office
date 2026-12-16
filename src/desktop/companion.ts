import { app, BrowserWindow, clipboard, dialog, type Input, Menu, type MenuItemConstructorOptions, type MessageBoxOptions, screen, shell } from 'electron';
import { COMPANION_MIN_HEIGHT, COMPANION_MIN_WIDTH, type CompanionBounds, type ResolvedCompanionBounds, resolveCompanionBounds } from './companion-bounds.js';
import { contextMenu } from './edit-menu.js';
import { companionNavigation, companionWindowOpenAction } from './links.js';
import { reportDesktopError } from './office.js';
import { CrashPolicy } from './presenter-recovery.js';
import { rendererCrashFailure } from './startup-failure.js';
import { logStartupFailure, requirePresenter } from './startup.js';
export type CompanionCommand = 'close-pane' | 'send-home' | 'auto-layout';
export type OcclusionHandle = { isVisible(): boolean; close(): void };
export type CompanionWindowOptions = {
  officeUrl: () => string | undefined;
  isQuitting?: () => boolean;
  isSwitching?: () => boolean;
  bounds?: CompanionBounds;
  onBoundsChange?: (bounds: CompanionBounds) => void;
  watchOcclusion?: (win: BrowserWindow, onVisible: (visible: boolean) => void) => OcclusionHandle | undefined;
};
const COMPANION_CHROME = `.dashboard .dash-top{-webkit-app-region:drag}.dashboard .dash-top-upper{padding-left:88px}.dashboard.companion-fullscreen .dash-top-upper{padding-left:var(--space-3)}.dashboard .dash-top :is(button,input,select,a),.dashboard :is(.dash-top-lower,.dash-quiet-pop,.dash-layout-pop),.dashboard .backdrop{-webkit-app-region:no-drag}.dashboard .dash-top .dash-office{max-width:180px}`;
function companionCommand(input: Pick<Input, 'type' | 'key' | 'meta' | 'control' | 'alt' | 'shift'>): CompanionCommand | undefined {
  if (input.type !== 'keyDown' || !input.meta || input.control || input.alt || input.key.toLowerCase() !== 'w') return;
  return input.shift ? 'send-home' : 'close-pane';
}
export function sendCompanionCommand(target: { isDestroyed(): boolean; getURL(): string; executeJavaScript(s: string): Promise<unknown> } | undefined, officeUrl: string | undefined, command: CompanionCommand): boolean {
  if (!target || target.isDestroyed() || !officeUrl) return false;
  try {
    const url = new URL(target.getURL());
    return url.origin !== new URL(officeUrl).origin || url.pathname !== '/dashboard' ? false : (void target.executeJavaScript(`window.dispatchEvent(new Event('droid-office:${command}'))`).catch(() => {}), true);
  } catch {
    return false;
  }
}
export const companionWindowMenu = ({
  isCompanionFocused,
  run,
  closeCompanion,
  closeSecondary,
}: {
  isCompanionFocused(): boolean;
  run(c: CompanionCommand): boolean;
  closeCompanion(): void;
  closeSecondary(): void;
}): MenuItemConstructorOptions[] => [
  {
    label: 'Close Pane',
    accelerator: 'Cmd+W',
    click: () => {
      if (!isCompanionFocused()) return closeSecondary();
      if (!run('close-pane')) closeCompanion();
    },
  },
  {
    label: 'Send Home…',
    accelerator: 'Shift+Cmd+W',
    click: () => {
      if (isCompanionFocused()) run('send-home');
    },
  },
  {
    label: 'Auto Layout',
    accelerator: 'Cmd+`',
    click: () => {
      if (isCompanionFocused()) run('auto-layout');
    },
  },
  { label: 'Close Window', click: closeCompanion },
];
const companionVisibilityScript = (occluded: boolean): string =>
  `(()=>{const k=Symbol.for('droid-office.companion-visibility'),w=window;let s=w[k];if(!s){const hd=Object.getOwnPropertyDescriptor(Document.prototype,'hidden'),vd=Object.getOwnPropertyDescriptor(Document.prototype,'visibilityState'),nh=(d)=>Boolean(hd?.get?.call(d)),nv=(d)=>(vd?.get?vd.get.call(d):'visible');s={occluded:false,nativeHidden:()=>nh(document)};Object.defineProperty(document,'hidden',{configurable:true,enumerable:true,get(){return s.occluded||nh(this);}});Object.defineProperty(document,'visibilityState',{configurable:true,enumerable:true,get(){return s.occluded||nh(this)?'hidden':nv(this);}});Object.defineProperty(w,k,{value:s,enumerable:false});}const was=s.occluded||s.nativeHidden();s.occluded=${occluded};if(was!==(s.occluded||s.nativeHidden()))document.dispatchEvent(new Event('visibilitychange'));})()`;
function defaultWatchOcclusion(win: BrowserWindow, onVisible: (visible: boolean) => void): OcclusionHandle | undefined {
  if (process.platform !== 'darwin' || typeof win.getNativeWindowHandle !== 'function' || typeof app.getAppPath !== 'function') return undefined;
  try {
    const mod = requirePresenter(app.getAppPath()) as { OcclusionWatcher?: new (handle: Buffer, onVisible: (v: boolean) => void) => OcclusionHandle };
    return typeof mod.OcclusionWatcher === 'function' ? new mod.OcclusionWatcher(win.getNativeWindowHandle(), onVisible) : undefined;
  } catch {
    return undefined;
  }
}
export function createCompanionWindow(optionsOrUrl: CompanionWindowOptions | (() => string | undefined)): BrowserWindow {
  const options = typeof optionsOrUrl === 'function' ? { officeUrl: optionsOrUrl } : optionsOrUrl;
  const { officeUrl } = options;
  const primary = screen.getPrimaryDisplay();
  const workAreas = [
    primary.workArea,
    ...screen
      .getAllDisplays()
      .filter((d) => d.id !== primary.id)
      .map((d) => d.workArea),
  ];
  const { fullScreen, maximized, ...frame } = resolveCompanionBounds(options.bounds, workAreas);
  const win = new BrowserWindow({
    title: 'Droid Office · Companion',
    ...frame,
    minWidth: COMPANION_MIN_WIDTH,
    minHeight: COMPANION_MIN_HEIGHT,
    backgroundColor: '#050505',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 12 },
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, partition: 'persist:office-companion' },
  });
  const contents = win.webContents;
  const gone = () => win.isDestroyed() || contents.isDestroyed();
  const navigation = (url: string) => companionNavigation(url, officeUrl() ?? '');
  const openLink = (url: string) => {
    if (companionWindowOpenAction(url, officeUrl() ?? '') === 'browser') void shell.openExternal(url).catch(() => {});
  };
  contents.on('before-input-event', (event, input) => {
    const command = companionCommand(input);
    if (!command) return;
    event.preventDefault();
    if (!input.isAutoRepeat && !sendCompanionCommand(contents, officeUrl(), command) && command === 'close-pane') win.close();
  });
  contents.setWindowOpenHandler(({ url }) => (openLink(url), { action: 'deny' }));
  contents.on('will-navigate', (e, url) => {
    const action = navigation(url);
    if (action === 'allow') return;
    e.preventDefault();
    if (action === 'external') openLink(url);
  });
  void (contents.on('will-redirect', (e, url) => {
    if (navigation(url) !== 'allow') e.preventDefault();
  }),
  contents.on('will-attach-webview', (e) => e.preventDefault()));
  contents.on('context-menu', (_e, params) => {
    const items = contextMenu(params, contents, openLink, (text) => clipboard.writeText(text), {
      replace: (word) => {
        if (!gone()) contents.replaceMisspelling(word);
      },
      add: (word) => {
        if (!gone()) contents.session.addWordToSpellCheckerDictionary(word);
      },
    });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win, x: params.x, y: params.y });
  });
  const syncFullScreenChrome = () => {
    if (!gone()) void contents.executeJavaScript(`document.body?.classList.toggle('companion-fullscreen', ${win.isFullScreen()})`).catch(() => {});
  };
  void (win.on('enter-full-screen', syncFullScreenChrome), win.on('leave-full-screen', syncFullScreenChrome));
  contents.on('dom-ready', () => {
    if (gone()) return;
    void (void contents.insertCSS(COMPANION_CHROME).catch(() => {}), syncFullScreenChrome(), void contents.setVisualZoomLevelLimits(1, 1).catch(() => {}));
    if (contents.getZoomFactor() !== 1) contents.setZoomFactor(1);
  });
  return trackCompanionBounds(win, { fullScreen, maximized, ...frame }, options), trackCompanionOcclusion(win, options), recoverCompanion(win, options), win;
}
function trackCompanionOcclusion(win: BrowserWindow, options: CompanionWindowOptions) {
  const contents = win.webContents;
  const gone = () => win.isDestroyed() || contents.isDestroyed();
  const watch = options.watchOcclusion ?? defaultWatchOcclusion;
  let shown = false,
    occluded = false,
    minimized = false,
    hidden = false,
    effective = false,
    disposed = false;
  let watcher: OcclusionHandle | undefined;
  let recheck: ReturnType<typeof setInterval> | undefined;
  const readVisible = () => {
    try {
      return !watcher || win.isDestroyed() ? true : watcher.isVisible();
    } catch {
      return true;
    }
  };
  const apply = (flag: boolean) => {
    if (!gone()) void contents.executeJavaScript(companionVisibilityScript(flag)).catch(() => {});
  };
  const clearRecheck = () => {
    if (recheck) void (clearInterval(recheck), (recheck = undefined));
  };
  const sync = () => {
    if (disposed) return;
    const next = occluded || minimized || hidden;
    if (occluded && !minimized && !hidden) {
      if (!recheck)
        void ((recheck = setInterval(() => {
          if (disposed) clearRecheck();
          else if (readVisible()) void ((occluded = false), sync());
        }, 1000)),
        recheck.unref());
    } else clearRecheck();
    if (next === effective) return;
    void ((effective = next), apply(next));
  };
  const ensureWatcher = () => {
    if (watcher || win.isDestroyed()) return;
    try {
      watcher = watch(win, (visible) => {
        if (shown) void ((occluded = !visible), sync());
      });
    } catch {
      watcher = undefined;
    }
  };
  win.once('ready-to-show', () => {
    if (!options.isQuitting?.() && !options.isSwitching?.()) void ((shown = true), ensureWatcher());
  });
  void (win.on('show', () => {
    void ((shown = true), ensureWatcher(), (hidden = false));
    if (watcher && !win.isDestroyed()) occluded = !readVisible();
    sync();
  }),
  win.on('hide', () => void ((hidden = true), sync())));
  void (win.on('minimize', () => void ((minimized = true), sync())),
  win.on('restore', () => {
    minimized = false;
    if (watcher && !win.isDestroyed()) occluded = !readVisible();
    sync();
  }));
  const reapply = () => {
    if (!disposed && effective) apply(true);
  };
  void (contents.on('dom-ready', reapply),
  contents.on('did-finish-load', reapply),
  win.once('closed', () => {
    void ((disposed = true), clearRecheck());
    try {
      watcher?.close();
    } catch {}
    watcher = undefined;
  }));
}
function trackCompanionBounds(win: BrowserWindow, restored: ResolvedCompanionBounds, { onBoundsChange, isQuitting, isSwitching }: CompanionWindowOptions) {
  let ready = false;
  let { fullScreen, maximized } = restored;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const saveBounds = () => {
    clearTimeout(timer);
    if (!onBoundsChange || !ready || win.isDestroyed()) return;
    if (!fullScreen) maximized = win.isMaximized();
    onBoundsChange({ ...win.getNormalBounds(), maximized, fullScreen });
  };
  if (onBoundsChange) {
    const schedule = () => void (clearTimeout(timer), (timer = setTimeout(saveBounds, 250)));
    void (win.on('move', schedule), win.on('resize', schedule), win.on('maximize', saveBounds), win.on('unmaximize', saveBounds), win.on('enter-full-screen', () => void ((fullScreen = true), saveBounds())));
    void (win.on('leave-full-screen', () => {
      if (!isSwitching?.() && !isQuitting?.()) fullScreen = false;
      saveBounds();
    }),
    win.on('close', saveBounds),
    win.once('closed', () => clearTimeout(timer)));
  }
  win.once('ready-to-show', () => {
    if (isQuitting?.() || isSwitching?.()) return;
    ready = true;
    if (restored.maximized && !restored.fullScreen) win.maximize();
    win.show();
    if (restored.fullScreen) win.setFullScreen(true);
    else if (!restored.maximized) win.focus();
  });
}
function recoverCompanion(win: BrowserWindow, { officeUrl, isQuitting = () => false, isSwitching }: CompanionWindowOptions) {
  const contents = win.webContents;
  const canRecover = () => !win.isDestroyed() && !contents.isDestroyed() && !isQuitting() && !isSwitching?.();
  const dashboardUrl = () => {
    try {
      const url = officeUrl();
      if (!url) return undefined;
      const d = new URL('/dashboard', url);
      return ['http:', 'https:'].includes(d.protocol) ? d.toString() : undefined;
    } catch {
      return undefined;
    }
  };
  const crashes = new CrashPolicy();
  let prompt: { kind: 'crash' | 'hang'; controller: AbortController } | undefined;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let loadFailed = false;
  const resetRetries = () => void (clearTimeout(retryTimer), (retryTimer = undefined), (retries = 0));
  const reload = () => {
    resetRetries();
    const cur = contents.getURL();
    if (cur && cur !== 'about:blank' && !cur.startsWith('chrome-error:') && !cur.startsWith('data:')) contents.reload();
    else {
      const url = dashboardUrl();
      if (url) void contents.loadURL(url).catch(() => {});
    }
  };
  const dismissPrompt = () => {
    const c = prompt;
    void ((prompt = undefined), c?.controller.abort());
  };
  async function ask(kind: 'crash' | 'hang', box: MessageBoxOptions, handle: (response: number) => void) {
    const current = { kind, controller: new AbortController() };
    prompt = current;
    let response: number;
    try {
      ({ response } = await dialog.showMessageBox(win, { ...box, signal: current.controller.signal }));
    } catch {
      return;
    } finally {
      if (current === prompt) prompt = undefined;
    }
    if (!current.controller.signal.aborted && canRecover()) handle(response);
  }
  contents.on('render-process-gone', (_e, details) => {
    const { reason } = details;
    const action = crashes.onGone(reason, Date.now(), isQuitting());
    if (action === 'ignore' || !canRecover() || prompt?.kind === 'crash') return;
    reportDesktopError('mac-companion', 'renderer-crashed', details);
    void (dismissPrompt(), resetRetries());
    if (action === 'reload') return reload();
    const failure = rendererCrashFailure(`companion reason: ${reason}`);
    logStartupFailure(failure);
    void ask('crash', { type: 'error', message: failure.title, detail: failure.detail, buttons: ['Reload', 'Quit'], defaultId: 0, cancelId: 1 }, (r) => {
      if (r === 0) void (crashes.reset(), reload());
      else app.quit();
    });
  });
  contents.on('unresponsive', () => {
    if (!canRecover() || prompt) return;
    void ask('hang', { type: 'warning', message: 'The companion window is not responding', buttons: ['Wait', 'Reload'], defaultId: 0, cancelId: 0 }, (r) => {
      if (r === 1) void (crashes.reset(), contents.forcefullyCrashRenderer());
    });
  });
  contents.on('responsive', () => {
    if (prompt?.kind === 'hang') dismissPrompt();
  });
  contents.on('did-fail-load', (_e, code, _desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3 || failedUrl.startsWith('data:')) return;
    loadFailed = true;
    if (retryTimer || !canRecover() || !officeUrl()) return;
    const delay = [500, 1500, 3000][retries];
    if (delay === undefined) {
      const url = dashboardUrl();
      console.warn(`droid-office: companion failed to load after ${retries} retries (error ${code})`);
      if (url) {
        const retry = url.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
        const html = `<!doctype html><meta charset="utf-8"><title>Droid Office · Companion</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#050505;color:#e8e8e8;font:16px system-ui,sans-serif;-webkit-app-region:drag"><div style="text-align:center"><p>The companion couldn’t load the office.</p><a style="color:#ef6f2e;-webkit-app-region:no-drag" href="${retry}">Retry</a></div></body>`;
        void contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
      }
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      const url = dashboardUrl();
      if (!canRecover() || !url) return;
      void (retries++, void contents.loadURL(url).catch(() => {}));
    }, delay);
  });
  void (contents.on('did-navigate', () => void (loadFailed = false)),
  contents.on('did-finish-load', () => {
    if (!loadFailed) resetRetries();
  }),
  win.once('closed', () => void (resetRetries(), dismissPrompt())));
}
