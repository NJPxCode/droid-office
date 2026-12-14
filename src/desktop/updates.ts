import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { app, type BaseWindow, BrowserWindow, type IpcMainEvent, ipcMain, powerMonitor, autoUpdater as squirrel } from 'electron';
import updater from 'electron-updater';
import { UpdateController } from './update-controller.js';
import { UpdateSchedule } from './update-schedule.js';
import { UPDATE_ACTIONS, type UpdateAction, type UpdatePhase, type UpdateView, updateView } from './update-view.js';
const { autoUpdater, CancellationToken } = updater;
const WIDTH = 440;
const PRELOAD = fileURLToPath(new URL('./update-preload.cjs', import.meta.url));
const PAGE = `<!doctype html><meta charset="utf-8"><title>Software Update</title><style>:root{color-scheme:dark}html,body{margin:0;background:#111;color:#e8e8e8;font:13px -apple-system,system-ui,sans-serif;-webkit-user-select:none;user-select:none;cursor:default;overflow:hidden}main{padding:20px 22px 18px}.label{font:600 11px ui-monospace,monospace;letter-spacing:.2em;color:#ef6f2e}h1{font-size:15px;font-weight:600;margin:10px 0 6px}p{color:#9a9a9a;margin:0;line-height:1.45;white-space:pre-wrap;word-break:break-word}.bar{position:relative;height:6px;border-radius:3px;background:#2a2a2a;overflow:hidden;margin-top:14px}.fill{position:absolute;inset:0 auto 0 0;width:0;background:#ef6f2e;border-radius:3px;transition:width .2s}.indeterminate .fill{width:30%;transition:none;animation:slide 1.2s ease-in-out infinite}@keyframes slide{from{left:-30%}to{left:100%}}.buttons{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}.buttons:empty{display:none}button{font:inherit;padding:5px 14px;border-radius:6px;border:1px solid #3a3a3a;background:#232323;color:#e8e8e8}button:hover{background:#2d2d2d}button.primary{background:#ef6f2e;border-color:#ef6f2e;color:#111;font-weight:600}button.primary:hover{background:#f58449}button:focus-visible{outline:2px solid #f58449;outline-offset:2px}[hidden]{display:none!important}</style><main><div class="label">DROID OFFICE</div><h1 id="title"></h1><p id="detail"></p><div class="bar" id="bar"><div class="fill" id="fill"></div></div><div class="buttons" id="buttons"></div></main><script>const $=(id)=>document.getElementById(id);let esc,shown='';window.droidUpdate.onView((v)=>{$('title').textContent=v.title;$('detail').textContent=v.detail||'';$('detail').hidden=!v.detail;const b=$('bar');b.hidden=v.progress===undefined;b.classList.toggle('indeterminate',v.progress==='indeterminate');$('fill').style.width=typeof v.progress==='number'?(v.progress*100).toFixed(1)+'%':'';esc=v.escape;const k=JSON.stringify(v.buttons);if(k!==shown){shown=k;const box=$('buttons');box.replaceChildren(...v.buttons.map((x)=>{const el=document.createElement('button');el.textContent=x.label;if(x.primary)el.className='primary';el.onclick=()=>window.droidUpdate.act(x.action);return el;}));box.querySelector('.primary')?.focus();}window.droidUpdate.height(document.querySelector('main').offsetHeight);});document.addEventListener('keydown',(e)=>{if(e.key==='Escape'&&esc)window.droidUpdate.act(esc);});</script>`;
class UpdateWindow {
  private readonly win: BrowserWindow;
  private view?: UpdateView;
  private loaded = false;
  private closing = false;
  private readonly onActionIpc = (e: IpcMainEvent, action: unknown) => {
    if (e.sender === this.win.webContents && UPDATE_ACTIONS.includes(action as UpdateAction)) this.o.onAction(action as UpdateAction);
  };
  private readonly onHeightIpc = (e: IpcMainEvent, px: unknown) => {
    if (e.sender !== this.win.webContents || typeof px !== 'number' || !Number.isFinite(px)) return;
    const height = Math.min(600, Math.max(120, Math.ceil(px)));
    if (this.win.getContentSize()[1] !== height) this.win.setContentSize(WIDTH, height);
    if (!this.win.isVisible()) this.win.show();
  };
  constructor(private readonly o: { parent?: BaseWindow; onAction: (a: UpdateAction) => void; onClosed: () => void }) {
    const parent = o.parent && !o.parent.isDestroyed() ? o.parent : undefined;
    this.win = new BrowserWindow({
      parent,
      modal: Boolean(parent),
      width: WIDTH,
      height: 170,
      useContentSize: true,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'Software Update',
      backgroundColor: '#111111',
      webPreferences: { sandbox: true, contextIsolation: true, spellcheck: false, preload: PRELOAD },
    });
    void (ipcMain.on('update:action', this.onActionIpc), ipcMain.on('update:height', this.onHeightIpc), this.win.webContents.on('will-navigate', (e) => e.preventDefault()));
    void (this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })), this.win.webContents.once('did-finish-load', () => void ((this.loaded = true), this.send())));
    this.win.on('closed', () => void (ipcMain.off('update:action', this.onActionIpc), ipcMain.off('update:height', this.onHeightIpc), o.onClosed()));
    void this.win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`).catch(() => {});
  }
  get open() {
    return !this.closing && !this.win.isDestroyed();
  }
  render(view: UpdateView) {
    void ((this.view = view), this.send());
  }
  focus() {
    if (!this.open) return;
    if (this.o.parent && !this.o.parent.isDestroyed()) this.o.parent.show();
    void (this.win.show(), this.win.focus());
  }
  close() {
    if (!this.open) return;
    void ((this.closing = true), this.win.close());
  }
  private send() {
    if (this.loaded && this.view && this.open) this.win.webContents.send('update:view', this.view);
  }
}
export type UpdatesOptions = { log: string; beforeInstall: () => Promise<void>; parent: () => BaseWindow | undefined };
export class Updates {
  private readonly schedule: UpdateSchedule;
  private window?: UpdateWindow;
  private checkedVersion?: string;
  readonly controller: UpdateController;
  constructor(private readonly o: UpdatesOptions) {
    this.schedule = new UpdateSchedule(powerMonitor, () => this.controller.check(false));
    const write = (level: string) => (msg: unknown) => {
      try {
        appendFileSync(o.log, `${new Date().toISOString()} ${level} ${String(msg)}\n`);
      } catch {}
    };
    void ((autoUpdater.logger = { info: write('info'), warn: write('warn'), error: write('error'), debug: write('debug') }), (autoUpdater.autoDownload = false), (autoUpdater.autoInstallOnAppQuit = true));
    this.controller = new UpdateController({
      enabled: app.isPackaged,
      currentVersion: app.getVersion(),
      check: () =>
        this.schedule.track(async () => {
          const result = await autoUpdater.checkForUpdates();
          return (this.checkedVersion = result?.isUpdateAvailable ? result.updateInfo.version : undefined);
        }),
      download: (version, preparing) => {
        if (version !== this.checkedVersion) throw new Error('The offered update changed. Check for updates again before installing.');
        const token = new CancellationToken();
        const ready = squirrelReady();
        const promise = (async () => {
          try {
            await autoUpdater.downloadUpdate(token);
            if (token.cancelled) return;
            void (preparing(), await ready.promise);
          } finally {
            ready.dispose();
          }
        })();
        return { promise, cancel: () => void (token.cancel(), ready.dispose()) };
      },
      beforeInstall: o.beforeInstall,
      quitAndInstall: () => autoUpdater.quitAndInstall(false, true),
      render: (phase, open) => this.show(phase, open),
      close: () => this.window?.close(),
    });
    autoUpdater.on('download-progress', (p) => this.controller.progress(p.transferred, p.total));
  }
  get enabled() {
    return app.isPackaged;
  }
  start() {
    if (this.enabled) this.schedule.start();
  }
  stop() {
    this.schedule.stop();
  }
  check(manual: boolean) {
    const c = this.controller.check(manual);
    if (manual) this.window?.focus();
    return c;
  }
  private show(phase: UpdatePhase, open: boolean) {
    if (!open && !this.window?.open) return;
    if (!this.window?.open) {
      const opened = new UpdateWindow({
        parent: this.o.parent(),
        onAction: (a) => this.controller.act(a),
        onClosed: () => {
          if (this.window === opened) void ((this.window = undefined), this.controller.closed());
        },
      });
      this.window = opened;
    }
    this.window.render(updateView(phase, app.getVersion()));
  }
}
function squirrelReady(): { promise: Promise<void>; dispose: () => void } {
  if (process.platform !== 'darwin') return { promise: Promise.resolve(), dispose: () => {} };
  let dispose = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    const ok = () => void (dispose(), resolve());
    const fail = (err: Error) => void (dispose(), reject(err));
    void ((dispose = () => void (squirrel.off('update-downloaded', ok), squirrel.off('error', fail))), squirrel.on('update-downloaded', ok), squirrel.on('error', fail));
  });
  return promise.catch(() => {}), { promise, dispose };
}
