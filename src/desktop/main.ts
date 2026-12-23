import { execFile, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, type BaseWindow, BrowserWindow, clipboard, dialog, Menu, type MenuItemConstructorOptions, nativeImage, Notification, powerMonitor, shell, Tray, type WebContents } from 'electron';
import { companionWindowMenu, createCompanionWindow, sendCompanionCommand } from './companion.js';
import { companionEditMenu, contextMenu, editMenu } from './edit-menu.js';
import { gpuReport } from './gpu.js';
import type { NativeEvent } from './input-events.js';
import { linkAction, windowOpenAction } from './links.js';
import { fetchStatus, forwardDesktopErrors, type Office, officeRestarter, ownOffice, probePort, startOffice } from './office.js';
import { type InputNative, PresenterInput } from './presenter-input.js';
import { DISABLED_CHROMIUM_FEATURES } from './presenter-model.js';
import { PresenterWindow, presenterModule } from './presenter.js';
import { officeRuntime } from './runtime.js';
import { DEFAULT_PORT, defaultOfficeDir, type DesktopSettings, isolatedPortOk, loadSettings, officeArgs, saveSettings } from './settings.js';
import { desktopEnv } from './shell-path.js';
import { enforceRequirements, isStartupCheck, runStartupCheck, StartupAborted } from './startup.js';
import { TRAY_ICON } from './tray-icon.js';
import { listCut, type OfficeStatus, parseStatus, shouldNotifyWaiting, switchLabel, type TrayAction, trayMenu, trayTitle, trayTooltip, type TrayView, WaitingWatch, waitingNotice, type WorkerLink, workerHash } from './tray-model.js';
import { serveHostUpdates } from './update-ipc.js';
import { saveUpdateWindows, takeUpdateWindows } from './update-windows.js';
import { Updates } from './updates.js';
const BACKGROUND = '#050505';
const PORT_TRIES = 20;
const TRAY_REFRESH_MS = 5000;
const NOTICES_AT_ONCE = 3;
app.commandLine.appendSwitch('disable-features', DISABLED_CHROMIUM_FEATURES.join(','));
const userDataSwitch = app.commandLine.getSwitchValue('user-data-dir');
app.setPath('userData', userDataSwitch || path.join(app.getPath('appData'), 'com.nikships.droid-office'));
if (userDataSwitch) app.setPath('logs', path.join(userDataSwitch, 'logs'));
const isolated = Boolean(userDataSwitch);
const settingsFile = path.join(app.getPath('userData'), 'settings.json');
const updateWindowsFile = path.join(app.getPath('userData'), 'update-windows.json');
const logDir = app.getPath('logs');
const officeLog = path.join(logDir, 'office.log');
const gpuLog = path.join(logDir, 'gpu.log');
let settings: DesktopSettings = loadSettings(settingsFile);
let officeEnv: NodeJS.ProcessEnv = process.env;
let win: { base: BaseWindow; contents: WebContents } | undefined;
let office: Office | undefined;
let officeUrl: string | undefined;
let stopping = false;
let quitting = false;
let replacing = false;
let opening = false;
let starting = true;
let windowWanted = !app.commandLine.hasSwitch('quick-send');
let switching = false;
let leavingToMenuBar = false;
let stopWorkersOnQuit = false;
let tray: OfficeTray | undefined;
let watchedUrl: string | undefined;
let trayRequest = 0;
let overflowNotice: Notification | undefined;
let lastBadge = '';
let trayTimer: ReturnType<typeof setInterval> | undefined;
let traySuspended = false;
let trayLocked = false;
let pendingEnv: Promise<NodeJS.ProcessEnv> | undefined;
const waitingWatch = new WaitingWatch();
const notices = new Map<string, Notification>();
const appWindow = () => (win && !win.base.isDestroyed() ? win : undefined);
const companionMode = () => settings.mode === 'companion';
const officePage = (hash = '') => new URL(companionMode() ? `/dashboard${hash}` : hash, officeUrl).toString();
const hideDockIfNoWindows = () => {
  if (!appWindow()) app.dock?.hide();
};
const toFront = () => app.focus({ steal: true });
function trayIconImage(running: boolean) {
  const set = running ? TRAY_ICON.running : TRAY_ICON.stopped;
  const img = nativeImage.createEmpty();
  return img.addRepresentation({ scaleFactor: 1, buffer: Buffer.from(set.x1, 'base64') }), img.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(set.x2, 'base64') }), img;
}
class OfficeTray {
  private readonly tray = new Tray(trayIconImage(false));
  private shown = '';
  constructor(private readonly run: (action: TrayAction) => void) {}
  render(view: TrayView) {
    const items = trayMenu(view);
    const title = trayTitle(view);
    const key = JSON.stringify([view.state, title, items]);
    if (key === this.shown) return;
    void ((this.shown = key), this.tray.setImage(trayIconImage(view.state === 'running')), this.tray.setTitle(title, { fontType: 'monospacedDigit' }), this.tray.setToolTip(trayTooltip(view)));
    this.tray.setContextMenu(
      Menu.buildFromTemplate(
        items.map((item): MenuItemConstructorOptions => {
          if ('type' in item) return item;
          const { action, checked, ...rest } = item;
          return { ...rest, ...(checked !== undefined ? { type: 'checkbox', checked } : {}), ...(action ? { click: () => this.run(action) } : {}) };
        }),
      ),
    );
  }
}
function leaveFullScreen(w: BaseWindow, timeoutMs = 3000): Promise<void> {
  if (w.isDestroyed() || !w.isFullScreen()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      if (!w.isDestroyed()) void (w.removeListener('leave-full-screen', left), w.removeListener('closed', done));
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const left = () => setImmediate(done);
    void (w.once('leave-full-screen', left), w.once('closed', done), w.setFullScreen(false));
  });
}
function downloadBrowser(runtime: string, cli: string, env: NodeJS.ProcessEnv, log: string) {
  let out: number | undefined;
  try {
    out = openSync(log, 'w', 0o600);
    const child = spawn(runtime, [cli, 'browser', 'install'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', out, out] });
    void (child.once('error', () => {}), child.unref());
  } catch {
  } finally {
    if (out !== undefined) closeSync(out);
  }
}
const createTrace = (file: string | undefined): ((line: string) => void) =>
  !file
    ? () => {}
    : (line) => {
        try {
          appendFileSync(file, `${(Date.now() / 1000).toFixed(3)} js ${line}\n`);
        } catch {}
      };
const updates = new Updates({ log: path.join(logDir, 'updates.log'), beforeInstall: () => (saveUpdateWindows(updateWindowsFile, { open: Boolean(appWindow()) }), (quitting = true), stopOffice(true)), parent: () => appWindow()?.base });
function page(title: string, detail = ''): string {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  const html = `<!doctype html><meta charset="utf-8"><title>Droid Office</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:${BACKGROUND};color:#e8e8e8;font:15px -apple-system,system-ui,sans-serif;-webkit-app-region:drag"><div style="text-align:center;max-width:720px;padding:24px"><div style="font:600 13px ui-monospace,monospace;letter-spacing:.2em;color:#ef6f2e">DROID OFFICE</div><p style="font-size:20px;margin:18px 0 10px">${esc(title)}</p><pre style="white-space:pre-wrap;text-align:left;color:#9a9a9a;font:12px ui-monospace,monospace;-webkit-app-region:no-drag">${esc(detail)}</pre></div></body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
function show(url: string) {
  if (!appWindow()) {
    if (!windowWanted) return;
    createWindow(false);
  }
  void ((replacing = true),
  void win!.contents
    .loadURL(url)
    .catch(() => {})
    .finally(() => void (replacing = false)));
}
function createWindow(loadOffice = true, hash = '') {
  void ((windowWanted = true), clearNotices(), void app.dock?.show());
  const created = companionMode() ? openCompanion() : openPresenter();
  void ((win = created), created.base.on('focus', () => clearNotices()));
  created.base.on('closed', () => {
    if (win !== created) return;
    void ((win = undefined), (leavingToMenuBar = false));
    if (quitting) return;
    void ((windowWanted = false), hideDockIfNoWindows(), void refreshTray());
  });
  if (loadOffice && officeUrl) void created.contents.loadURL(officePage(hash)).catch(() => {});
}
function openCompanion(): { base: BaseWindow; contents: WebContents } {
  const base = createCompanionWindow({
    officeUrl: () => officeUrl,
    isQuitting: () => quitting,
    isSwitching: () => switching,
    bounds: settings.companionBounds,
    onBoundsChange: (companionBounds) => void ((settings = { ...settings, companionBounds }), saveSettings(settingsFile, settings)),
  });
  return { base, contents: base.webContents };
}
function openPresenter(): PresenterWindow {
  const created = new PresenterWindow({
    title: 'Droid Office',
    backgroundColor: BACKGROUND,
    onFirstFrame: (base: BaseWindow) => void (base.show(), base.setFullScreen(true)),
    officeOrigin: () => (officeUrl ? new URL(officeUrl).origin : undefined),
    isQuitting: () => quitting,
  });
  const contents = created.contents;
  const input = new PresenterInput({
    page: contents,
    native: presenterModule() as unknown as InputNative,
    shimSource: readFileSync(fileURLToPath(new URL('./page/shim.js', import.meta.url)), 'utf8'),
    setRenderScale: (percent) => created.setRenderScale(percent),
    officeOrigin: () => (officeUrl ? new URL(officeUrl).origin : undefined),
    focused: () => created.base.isFocused(),
    chooseFiles: async ({ multiple, directory, filters }) => {
      const picked = await dialog.showOpenDialog(created.base, { properties: [directory ? 'openDirectory' : 'openFile', ...(multiple ? (['multiSelections'] as const) : [])], ...(filters.length ? { filters } : {}) });
      return picked.canceled ? [] : picked.filePaths;
    },
    log: (message) => console.warn(`droid-office: ${message}`),
    trace: createTrace(process.env.DROID_OFFICE_INPUT_TRACE || undefined),
  });
  void ((created.onNativeEvent = (event) => input.handle(event as unknown as NativeEvent)), (created.onVisibleChange = (visible) => input.setPageVisible(visible)), (created.onGone = () => input.stop()));
  contents.on('context-menu', (_event, params) => {
    const items = contextMenu(
      params,
      contents,
      (url) => officeUrl && linkAction(url, new URL(officeUrl).origin) === 'browser' && void shell.openExternal(url),
      (text) => clipboard.writeText(text),
    );
    if (items.length) Menu.buildFromTemplate(items).popup({ window: created.base, x: params.x, y: params.y });
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (officeUrl && windowOpenAction(url, new URL(officeUrl).origin) === 'browser') void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    const action = officeUrl ? linkAction(url, new URL(officeUrl).origin) : 'ignore';
    if (action === 'app') return;
    e.preventDefault();
    if (action === 'browser') void shell.openExternal(url);
  });
  contents.on('will-prevent-unload', (e) => {
    if (quitting || replacing || leavingToMenuBar || created.reloading || win !== created) return e.preventDefault();
    if (dialog.showMessageBoxSync(created.base, { type: 'question', message: 'Leave the office?', buttons: ['Leave', 'Stay'], defaultId: 1, cancelId: 1 }) === 0) e.preventDefault();
  });
  return created.base.on('closed', () => input.stop()), created;
}
async function moveToApplications(): Promise<boolean> {
  if (!app.isPackaged || process.platform !== 'darwin' || app.isInApplicationsFolder()) return false;
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Move Droid Office to your Applications folder?',
    detail: "It's running from its disk image or from where it was downloaded. From there it can't update itself, and workers' terminals stop working once the disk image is ejected.",
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  try {
    return app.moveToApplicationsFolder();
  } catch (err) {
    return await dialog.showMessageBox({ type: 'warning', message: "Droid Office couldn't move itself", detail: `${(err as Error).message}\n\nDrag it into Applications from the Finder instead.`, buttons: ['OK'] }), false;
  }
}
async function chooseOfficeDir(firstRun: boolean): Promise<string | undefined> {
  const fallback = defaultOfficeDir();
  if (firstRun) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: 'Where does your office live?',
      detail:
        'Droid Office keeps its data (floors, workers, pictures) in a folder. Pick a folder an office already ran in to carry on with it, such as the checkout you ran `npm start` in. You can change this later from Office → Change Office Folder….',
      buttons: [`Use ${fallback.replace(os.homedir(), '~')}`, 'Choose Folder…'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 0) return fallback;
  }
  const picked = await dialog.showOpenDialog({ title: 'Choose the office folder', defaultPath: settings.officeDir ?? fallback, properties: ['openDirectory', 'createDirectory'] });
  return picked.canceled || !picked.filePaths[0] ? (firstRun ? fallback : undefined) : picked.filePaths[0];
}
async function findPort(): Promise<{ port: number; running: boolean }> {
  const first = settings.port ?? DEFAULT_PORT;
  if (isolated) {
    if (!isolatedPortOk(first, await probePort(first))) throw new Error(`--user-data-dir is set: start an office on port ${first} first (not ${DEFAULT_PORT}), and put that port in ${settingsFile}.`);
    return { port: first, running: true };
  }
  for (let port = first; port < first + PORT_TRIES && port <= 65535; port++) {
    const state = await probePort(port);
    if (state === 'office') return { port, running: true };
    if (state === 'free') return { port, running: false };
  }
  throw new Error(`ports ${first} to ${first + PORT_TRIES - 1} are all in use.`);
}
function quickSendEndpoint(port?: number) {
  const file = path.join(app.getPath('userData'), 'quick-send.json');
  try {
    if (port) writeFileSync(file, JSON.stringify({ pid: process.pid, port }), { mode: 0o600 });
    else rmSync(file, { force: true });
  } catch (err) {
    console.warn('Quick Send endpoint unavailable', err);
  }
}
function quickSend() {
  const helpers = app.isPackaged ? path.join(process.resourcesPath, '..', 'Helpers') : path.join(app.getAppPath(), 'native', 'quick-send', 'build');
  const bundle = path.join(helpers, 'Droid Quick Send.app');
  const args = isolated ? ['-n', bundle, '--args', `--user-data-dir=${userDataSwitch}`] : [bundle];
  execFile('/usr/bin/open', args, (err) => {
    if (err) dialog.showErrorBox('Could not open Droid Quick Send', err.message);
  });
}
const officeCli = () => path.join(app.getAppPath(), 'bin', 'droid-office.js');
function watchOffice(mine: Office) {
  void ((office = mine), (officeUrl = mine.url));
  void mine.exited.then((code) => {
    if (office !== mine) return;
    office = undefined;
    if (!stopping && !quitting) void officeStopped(code);
  });
}
// An office this app started earlier still runs the code it was started with and has lost its update channel to the app, so it is restarted; workers and their terminals survive.
async function stopLeftOffice(port: number): Promise<boolean> {
  if (isolated) return false;
  const left = await ownOffice({ port, runtime: officeRuntime(process.execPath), cli: officeCli() });
  if (!left) return false;
  console.warn(`droid-office: restarting the office this app left running on port ${port}; workers keep running`);
  return await left.stop(true), true;
}
async function openOffice() {
  if (quitting || opening || stopping) return;
  quickSendEndpoint();
  void ((opening = true), void refreshTray(), show(page('Opening the office…')));
  try {
    const { port, running } = await findPort();
    if (running && !(await stopLeftOffice(port))) officeUrl = `http://localhost:${port}/`;
    else {
      officeEnv = await ensureOfficeEnv();
      if (quitting) return;
      const dir = settings.officeDir ?? defaultOfficeDir();
      mkdirSync(logDir, { recursive: true });
      watchOffice(
        await startOffice({
          runtime: officeRuntime(process.execPath),
          cli: officeCli(),
          args: [...officeArgs(dir, port)],
          port,
          env: officeEnv,
          log: officeLog,
          onSpawn: (child) => void (serveHostUpdates(child, (command) => updates.controller.remote(command)), forwardDesktopErrors(child)),
        }),
      );
    }
    if (!quitting) quickSendEndpoint(port);
    void ((opening = false), show(officePage()), void refreshTray());
  } catch (err) {
    void ((windowWanted = true), (officeUrl = undefined), (opening = false), void refreshTray(), show(page("The office didn't open", (err as Error).message)), toFront());
    const { response } = await dialog.showMessageBox({ type: 'error', message: "The office didn't open", detail: (err as Error).message, buttons: ['Try Again', 'Show Log', 'Quit'], defaultId: 0 });
    if (response === 0) return openOffice();
    if (response === 1) shell.showItemInFolder(officeLog);
    if (response === 2) app.quit();
  }
}
async function officeStopped(code: number | null) {
  quickSendEndpoint();
  void ((officeUrl = undefined), void refreshTray(), show(page('The office stopped', `exit ${code ?? 'signal'} — see ${officeLog}`)), toFront());
  const { response } = await dialog.showMessageBox({ type: 'warning', message: 'The office stopped', buttons: ['Restart', 'Show Log', 'Quit'], defaultId: 0 });
  if (response === 0) await openOffice();
  if (response === 1) shell.showItemInFolder(officeLog);
  if (response === 2) app.quit();
}
async function stopOffice(keepWorkers: boolean) {
  quickSendEndpoint();
  const running = office;
  if (!running) return;
  stopping = true;
  try {
    await running.stop(keepWorkers);
  } finally {
    if (office === running) office = undefined;
    stopping = false;
  }
}
async function changeOfficeDir() {
  const dir = await chooseOfficeDir(false);
  if (!dir || dir === settings.officeDir || quitting) return false;
  void ((settings = { ...settings, officeDir: dir }), saveSettings(settingsFile, settings));
  if (!office && officeUrl) {
    await dialog.showMessageBox({
      type: 'info',
      message: 'Saved',
      detail: `This window shows an office that was already running on ${officeUrl}, which the app didn't start. The app opens ${dir} once that one is stopped.`,
      buttons: ['OK'],
    });
    return false;
  }
  return true;
}
async function writeGpuReport() {
  try {
    const info = await app.getGPUInfo('complete');
    void (mkdirSync(logDir, { recursive: true }), writeFileSync(gpuLog, gpuReport(info, app.getGPUFeatureStatus() as unknown as Record<string, string>, new Date())));
  } catch (err) {
    console.warn('droid-office: no GPU report', err);
  }
}
function openWindow() {
  if (switching) return;
  void (toFront(), clearNotices());
  const current = appWindow();
  if (current) {
    if (officeUrl && current.contents.isCrashed()) void current.contents.loadURL(officePage()).catch(() => {});
    if (current.base.isMinimized()) current.base.restore();
    void (current.base.show(), current.base.focus());
    return;
  }
  if (officeUrl && !opening) return createWindow(true);
  createWindow(false);
  if (opening) show(page('Opening the office…'));
  else void openOffice();
}
async function switchMode() {
  if (switching) return;
  void ((settings = { ...settings, mode: companionMode() ? 'office' : 'companion' }), saveSettings(settingsFile, settings), Menu.setApplicationMenu(menu()));
  const old = appWindow();
  win = undefined;
  if (old) {
    switching = true;
    try {
      await leaveFullScreen(old.base);
      if (!old.base.isDestroyed()) old.base.close();
    } finally {
      switching = false;
    }
  }
  void refreshTray();
  if (starting) {
    void (createWindow(false), show(page('Opening the office…')));
    return;
  }
  openWindow();
}
function openWorker(link: WorkerLink) {
  if (!officeUrl) return openWindow();
  const hash = workerHash(link);
  void (toFront(), clearNotices());
  const current = appWindow();
  if (!current) return createWindow(true, hash);
  if (current.base.isMinimized()) current.base.restore();
  void (current.base.show(), current.base.focus());
  if (onOffice(current.contents.getURL())) void current.contents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
  else show(officePage(hash));
}
function onOffice(url: string): boolean {
  try {
    return Boolean(officeUrl) && new URL(url).origin === new URL(officeUrl!).origin;
  } catch {
    return false;
  }
}
function clearNotices() {
  for (const n of notices.values()) n.close();
  void (notices.clear(), overflowNotice?.close(), (overflowNotice = undefined));
}
function noticeWaiting(status: OfficeStatus | undefined) {
  const fresh = waitingWatch.next(status);
  if (status && !listCut(status)) {
    const still = new Set(status.waiting.map((w) => w.id));
    for (const [id, n] of notices) if (!still.has(id)) void (n.close(), notices.delete(id));
  }
  if (!status) return;
  const current = appWindow();
  if (!shouldNotifyWaiting({ enabled: settings.notify !== false, supported: Notification.isSupported(), mode: settings.mode ?? 'office', windowOpen: Boolean(current), windowFocused: Boolean(current?.base.isFocused()) })) return;
  for (const w of fresh.slice(0, NOTICES_AT_ONCE)) {
    notices.get(w.id)?.close();
    const n = new Notification(waitingNotice(w, status.floors));
    void (n.on('click', () => void (notices.delete(w.id), openWorker({ worker: w.id, floor: w.floor }))),
    n.on('close', () => {
      if (notices.get(w.id) === n) notices.delete(w.id);
    }),
    notices.set(w.id, n),
    n.show());
  }
  const rest = fresh.length - NOTICES_AT_ONCE;
  if (rest > 0) {
    overflowNotice?.close();
    const n = new Notification({ title: `${rest} more worker${rest === 1 ? '' : 's'} waiting on you`, body: '' });
    void (n.on('click', () => openWindow()),
    n.on('close', () => {
      if (overflowNotice === n) overflowNotice = undefined;
    }),
    (overflowNotice = n),
    n.show());
  }
}
async function leaveToMenuBar() {
  const current = appWindow();
  if (!current) return (windowWanted = false), hideDockIfNoWindows();
  if (!settings.menuBarExplained) {
    const { response } = await dialog.showMessageBox(current.base, {
      type: 'info',
      message: 'Cmd+Q closes the window and keeps the office running',
      detail: 'Workers keep working, and phones and browsers stay connected. Open the office again from the Droid Office icon in the menu bar. To stop the office, choose Quit Droid Office in that menu, or press Option+Cmd+Q.',
      buttons: ['Keep Running in Menu Bar', 'Stop the Office and Quit'],
      defaultId: 0,
      cancelId: 0,
    });
    void ((settings = { ...settings, menuBarExplained: true }), saveSettings(settingsFile, settings));
    if (response === 1) return app.quit();
  }
  if (current.base.isDestroyed()) return;
  void ((leavingToMenuBar = true), current.base.close());
}
async function quitStoppingWorkers() {
  toFront();
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: 'Stop every worker and quit?',
    detail: "The workers' terminals end with the office, instead of waiting for the next office to take them back.",
    buttons: ['Stop Workers and Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return;
  void ((stopWorkersOnQuit = true), app.quit());
}
function trayAction(action: TrayAction) {
  if (action === 'open') openWindow();
  else if (action === 'quickSend') quickSend();
  else if (action === 'notify') {
    void ((settings = { ...settings, notify: settings.notify === false }), saveSettings(settingsFile, settings));
    if (settings.notify === false) clearNotices();
    void refreshTray();
  } else if (action === 'switch') void (toFront(), void switchMode());
  else if (action === 'restart') void restartOffice();
  else if (action === 'updates') void (toFront(), void updates.check(true));
  else if (action === 'quit') app.quit();
  else void quitStoppingWorkers();
}
function ensureOfficeEnv(): Promise<NodeJS.ProcessEnv> {
  return (pendingEnv ??= desktopEnv().then((env) => (officeEnv = env)));
}
function syncTrayTimer() {
  const paused = quitting || traySuspended || trayLocked;
  if (paused && trayTimer) void (clearInterval(trayTimer), (trayTimer = undefined));
  else if (!paused && tray && !trayTimer) trayTimer = setInterval(() => void refreshTray(), TRAY_REFRESH_MS);
}
async function refreshTray() {
  if (!tray) return;
  const request = ++trayRequest;
  const url = opening ? undefined : officeUrl;
  const status = url ? parseStatus(await fetchStatus(url)) : undefined;
  if (request !== trayRequest || url !== (opening ? undefined : officeUrl)) return;
  if (url !== watchedUrl) void (waitingWatch.reset(), clearNotices(), (watchedUrl = url));
  noticeWaiting(status);
  const view: TrayView = {
    state: opening ? 'starting' : officeUrl ? 'running' : 'stopped',
    ...(status ? { status } : {}),
    ownWindows: officeUrl && appWindow() ? 1 : 0,
    mode: settings.mode ?? 'office',
    external: Boolean(officeUrl && !office),
    notify: settings.notify !== false,
    version: app.getVersion(),
  };
  tray.render(view);
  const badge = trayTitle(view);
  if (badge !== lastBadge) void ((lastBadge = badge), app.dock?.setBadge(badge));
}
const restartOffice = officeRestarter(stopOffice, openOffice, () => quitting || opening || starting);
function menu(): Menu {
  const contents = () => win?.contents;
  const base = () => win?.base;
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => void updates.check(true) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { label: 'Close to Menu Bar', accelerator: 'CmdOrCtrl+Q', click: () => void leaveToMenuBar() },
        { label: `Quit ${app.name}`, accelerator: 'Alt+CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    companionMode() ? companionEditMenu() : editMenu(contents),
    {
      label: 'Office',
      submenu: [
        { label: switchLabel(settings.mode ?? 'office'), click: () => trayAction('switch') },
        { label: 'Quick Send to Orchestrator…', click: quickSend },
        { label: 'Restart Office', click: () => void restartOffice() },
        { label: 'Change Office Folder…', click: () => void restartOffice(changeOfficeDir) },
        { type: 'separator' },
        { label: 'Show Office Log', click: () => shell.showItemInFolder(officeLog) },
        { label: 'Show GPU Report', click: () => void writeGpuReport().then(() => shell.showItemInFolder(gpuLog)) },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => contents()?.reload() },
        { label: 'Force Reload', accelerator: 'Shift+CmdOrCtrl+R', click: () => contents()?.reloadIgnoringCache() },
        { label: 'Toggle Developer Tools', accelerator: 'Alt+CmdOrCtrl+I', click: () => contents()?.toggleDevTools() },
        ...(companionMode()
          ? [
              {
                label: 'Actual Size',
                accelerator: 'CmdOrCtrl+0',
                click: () => {
                  const c = contents();
                  if (c && !c.isDestroyed()) void (c.setZoomLevel(0), c.setZoomFactor(1));
                },
              },
            ]
          : []),
        { type: 'separator' },
        { label: 'Toggle Full Screen', accelerator: 'Ctrl+CmdOrCtrl+F', click: () => base()?.setFullScreen(!base()?.isFullScreen()) },
      ],
    },
    {
      label: 'Window',
      role: 'window',
      submenu: [
        { label: 'Minimize', accelerator: 'CmdOrCtrl+M', click: () => base()?.minimize() },
        { label: 'Zoom', click: () => (base()?.isMaximized() ? base()?.unmaximize() : base()?.maximize()) },
        ...(companionMode()
          ? companionWindowMenu({
              isCompanionFocused: () => Boolean(base()?.isFocused()),
              run: (command) => sendCompanionCommand(contents(), officeUrl, command),
              closeCompanion: () => base()?.close(),
              closeSecondary: () => {
                const focused = BrowserWindow.getFocusedWindow();
                if (!focused) return;
                if (focused.webContents.isDevToolsFocused()) focused.webContents.closeDevTools();
                else if (focused !== base()) focused.close();
              },
            })
          : [{ label: 'Close', accelerator: 'CmdOrCtrl+W', click: () => base()?.close() }]),
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}
if (!isStartupCheck() && !app.requestSingleInstanceLock()) app.quit();
else {
  void (app.on('second-instance', (_, argv) => {
    if (!argv.includes('--quick-send')) openWindow();
  }),
  app.on('activate', () => {
    if (!starting) openWindow();
  }),
  app.on('window-all-closed', () => {}));
  app.on('before-quit', (e) => {
    void ((quitting = true), syncTrayTimer(), updates.stop());
    if (!office) return quickSendEndpoint();
    void (e.preventDefault(), void stopOffice(!stopWorkersOnQuit).finally(() => app.quit()));
  });
  void app
    .whenReady()
    .then(async () => {
      enforceRequirements();
      if (isStartupCheck()) return runStartupCheck();
      const updateWindows = takeUpdateWindows(updateWindowsFile);
      if (updateWindows) windowWanted = updateWindows.open;
      if (updateWindows?.mode && updateWindows.mode !== settings.mode) void ((settings = { ...settings, mode: updateWindows.mode }), saveSettings(settingsFile, settings));
      Menu.setApplicationMenu(menu());
      if (!isolated && (await moveToApplications())) return;
      void ((tray = new OfficeTray(trayAction)), powerMonitor.on('suspend', () => void ((traySuspended = true), syncTrayTimer())), powerMonitor.on('resume', () => void ((traySuspended = false), syncTrayTimer(), void refreshTray())));
      void (powerMonitor.on('lock-screen', () => void ((trayLocked = true), syncTrayTimer())), powerMonitor.on('unlock-screen', () => void ((trayLocked = false), syncTrayTimer(), void refreshTray())), void refreshTray());
      void (syncTrayTimer(), show(page('Opening the office…')));
      const envReady = ensureOfficeEnv();
      if (!isolated && !settings.officeDir) void ((settings = { ...settings, officeDir: await chooseOfficeDir(true) }), saveSettings(settingsFile, settings));
      void (await openOffice(), (starting = false), hideDockIfNoWindows(), mkdirSync(logDir, { recursive: true }));
      if (!isolated)
        void (void envReady.then((env) => {
          if (!quitting) downloadBrowser(officeRuntime(process.execPath), officeCli(), env, path.join(logDir, 'browser.log'));
        }),
        updates.start());
    })
    .catch((err: unknown) => {
      if (!(err instanceof StartupAborted)) throw err;
    });
}
