import type { Browser } from 'playwright-core';
import type { WhiteboardRendererStatus } from '../../shared/protocol.js';
import { BrowserError, browserStatus, classifyLaunchError, closeBrowser, ensureBrowser, installCommand, launchBrowser, type InstallProgress } from '../whiteboard-browser.js';
import { failureText, type Failure, type RenderEngineOptions } from './types.js';
const DOWNLOAD_RETRY_MS = 10 * 60_000;
const PROBE_MS = 60_000;
export class BrowserLifecycle {
  private installing?: { percent?: number; message: string };
  private failure?: Failure;
  private downloadFailedAt = 0;
  private probing = false;
  private lastProbe = 0;
  private lastStatus = '';
  private closed = false;
  private idleTimer?: NodeJS.Timeout;
  constructor(
    private readonly opts: RenderEngineOptions,
    private readonly now: () => number,
    private readonly onRecovered: () => void,
  ) {}
  status(): WhiteboardRendererStatus {
    if (this.installing) return { available: false, reason: 'Chromium is downloading for the Whiteboard (about 100 MB, the first time only). Cards render as soon as it is done.', installing: { ...this.installing } };
    if (this.opts.capture) return this.failure ? { available: false, reason: failureText(this.failure) } : { available: true };
    const b = this.browser();
    if (this.failure && !(this.failure.kind === 'not-installed' && b.installed)) return this.probe(), { available: false, reason: failureText(this.failure) };
    if (!b.installed)
      return {
        available: false,
        reason:
          this.opts.download === false
            ? `Chromium isn't downloaded, so cards can't be rendered. Download it (about 100 MB, no admin rights needed) with: ${installCommand()}`
            : `Chromium isn't downloaded yet. The office downloads it (about 100 MB, no admin rights needed) the first time it renders a card; to do it now, run: ${installCommand()}`,
      };
    return { available: true };
  }
  async prepare(): Promise<Browser> {
    if (this.closed) throw new Error('The office is closing');
    const b = this.browser();
    if (!b.installed) {
      if (this.opts.download === false) throw this.fail(new BrowserError(classifyLaunchError(`Executable doesn't exist in ${b.path} (chromium-headless-shell ${b.revision} is not downloaded)`)));
      if (this.failure?.kind === 'download-failed' && this.now() - this.downloadFailedAt < DOWNLOAD_RETRY_MS) throw new Error(failureText(this.failure));
      void ((this.installing ??= { message: 'Starting the Chromium download' }), this.emit());
      try {
        await (this.opts.ensure ?? ensureBrowser)({
          onProgress: (p: InstallProgress) => {
            if (p.phase === 'done' || !this.installing) return;
            void ((this.installing = { ...(p.percent !== undefined ? { percent: p.percent } : {}), message: p.message }), this.emit());
          },
        });
      } catch (err) {
        void ((this.installing = undefined), (this.downloadFailedAt = this.now()));
        throw this.fail(err);
      }
      void ((this.installing = undefined), this.emit());
    }
    try {
      const browser = await (this.opts.launch ?? launchBrowser)();
      if (this.failure) void ((this.failure = undefined), this.emit(), this.onRecovered());
      return browser;
    } catch (err) {
      throw this.fail(err);
    }
  }
  clearIdleClose() {
    if (this.idleTimer) void (clearTimeout(this.idleTimer), (this.idleTimer = undefined));
  }
  scheduleIdleClose(isIdle: () => boolean) {
    this.clearIdleClose();
    if (this.closed || !isIdle() || this.opts.launch || this.opts.capture) return;
    void ((this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (!this.closed && isIdle()) void closeBrowser();
    }, 60_000)),
    this.idleTimer.unref?.());
  }
  async close(): Promise<void> {
    void ((this.closed = true), this.clearIdleClose());
    if (!this.opts.launch && !this.opts.capture) await closeBrowser();
  }
  private browser() {
    try {
      return (this.opts.browserStatus ?? browserStatus)();
    } catch {
      return { installed: false, path: '', revision: '' };
    }
  }
  private fail(err: unknown): Error {
    const e = err instanceof Error ? err : new Error(String(err));
    this.failure =
      e instanceof BrowserError ? { kind: e.kind, summary: e.summary, fix: e.fix || e.detail.split('\n').slice(-3).join(' '), at: this.now() } : { kind: 'other', summary: 'Chromium did not start.', fix: e.message, at: this.now() };
    return (this.lastProbe = this.now()), this.emit(), e;
  }
  private probe() {
    if (this.probing || this.closed || this.now() - this.lastProbe < PROBE_MS) return;
    if (this.failure?.kind === 'download-failed' && this.now() - this.downloadFailedAt < DOWNLOAD_RETRY_MS) return;
    void ((this.probing = true),
    (this.lastProbe = this.now()),
    void this.prepare()
      .catch(() => {})
      .finally(() => void (this.probing = false)));
  }
  private emit() {
    const s = this.status();
    const json = JSON.stringify(s);
    if (json === this.lastStatus) return;
    this.lastStatus = json;
    try {
      this.opts.onStatus?.(s);
    } catch (err) {
      console.error(`droid-office: the renderer's status couldn't be announced: ${(err as Error).message}`);
    }
  }
}
export function createOfficeBlocker(office?: () => { hosts: string[]; ports: number[] }): ((url: URL) => boolean) | undefined {
  const cfg = office?.();
  if (!cfg) return undefined;
  const hosts = new Set(cfg.hosts.map((h) => h.toLowerCase().replace(/^\[|\]$/g, '')));
  const ports = new Set(cfg.ports);
  return (url) => {
    const port = Number(url.port) || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80);
    if (!ports.has(port)) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return hosts.has(host) || host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '::1' || host === '0.0.0.0';
  };
}
