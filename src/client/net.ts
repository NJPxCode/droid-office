import type { ClientMsg, ServerMsg } from '../shared/protocol';
import { ORCHESTRATOR_ID } from '../shared/mission-control';
import { lastFloor, spotParams, store, type Profile, type Spot } from './state';
import { startTelemetry, type TelemetrySources } from './telemetry';
import { guestTokenOn, lanToken } from './token';
type Handler = (msg: ServerMsg) => void;
export type NetOptions = TelemetrySources & {
  device?: () => string;
  floor?: () => string | null;
  authorize?: (signal: AbortSignal) => Promise<boolean>;
  unauthorized?: () => void;
  protocols?: () => string[] | undefined;
  closed?: (code: number, reason: string) => boolean;
};
export class Net {
  private ws: WebSocket | null = null;
  private handlers: Handler[] = [];
  private statusHandlers: ((up: boolean) => void)[] = [];
  private retry = 0;
  private closedByUs = false;
  private restartExpected = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private connecting: number | undefined;
  private authorizing?: AbortController;
  private generation = 0;
  private requests = new Map<string, (result: Extract<ServerMsg, { t: 'action.result' }>) => void>();
  private workerViews = new Map<string, Map<object, boolean>>();
  private restoring?: Set<string>;
  private connectedBefore = false;
  capture?: ReturnType<typeof startTelemetry>;
  up = false;
  constructor(
    private profile: () => Profile,
    private where: () => Spot | null,
    private options: NetOptions = {},
  ) {}
  onMessage(h: Handler) {
    return this.handlers.push(h), () => void (this.handlers = this.handlers.filter((fn) => fn !== h));
  }
  onStatus(h: (up: boolean) => void) {
    return this.statusHandlers.push(h), () => void (this.statusHandlers = this.statusHandlers.filter((fn) => fn !== h));
  }
  async connect() {
    if (this.connecting !== undefined || (this.ws && this.ws.readyState <= WebSocket.OPEN)) return;
    this.stopCapture();
    void (clearTimeout(this.timer), (this.closedByUs = false));
    const generation = this.generation;
    this.connecting = generation;
    const controller = new AbortController();
    this.authorizing = controller;
    try {
      if (this.options.authorize && !(await this.options.authorize(controller.signal))) {
        if (generation === this.generation) this.unauthorized();
        return;
      }
    } catch {
      if (generation === this.generation) this.schedule();
      return;
    } finally {
      if (this.connecting === generation) this.connecting = undefined;
      if (this.authorizing === controller) this.authorizing = undefined;
    }
    if (generation !== this.generation) return;
    const { name, color } = this.profile();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ name, color });
    const floor = this.options.floor ? this.options.floor() : (store.floor ?? lastFloor());
    if (floor) q.set('floor', floor);
    const at = spotParams(floor, this.where());
    if (at) for (const [k, v] of Object.entries(at)) q.set(k, v);
    const device = this.options.device?.();
    if (device) q.set('d', device);
    else {
      const t = lanToken();
      if (t) q.set('t', t);
    }
    if (this.options.client) q.set('client', this.options.client);
    if (typeof window !== 'undefined' && ('droidOfficeNative' in window || /Electron\//.test(navigator.userAgent))) q.set('mac', '1');
    if (this.connectedBefore) q.set('reconnect', '1');
    const protocols = this.options.protocols?.();
    const url = `${proto}://${location.host}/ws?${q}`;
    const ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    void ((this.ws = ws),
    (ws.onopen = () => {
      if (this.ws !== ws || generation !== this.generation) return;
      this.connectedBefore = true;
      void ((this.retry = 0), (this.up = true), this.statusHandlers.forEach((h) => h(true)));
    }));
    ws.onmessage = (ev) => {
      if (this.ws !== ws || generation !== this.generation) return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.t === 'telemetry') {
        if (!msg.state.on || guestTokenOn() || ws.readyState !== WebSocket.OPEN) this.stopCapture();
        else
          this.capture ??= startTelemetry(this.options, device || lanToken(), (events) => {
            // Never run a batch back through send() or forward it to a replacement socket.
            if (this.ws === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'telemetry.batch', events } satisfies ClientMsg));
          });
      }
      if (msg.t === 'action.result') this.requests.get(msg.requestId)?.(msg);
      if (msg.t === 'welcome' || msg.t === 'floor.enter') {
        this.restoring = new Set(this.workerViews.keys());
        if (msg.t === 'floor.enter') this.restoring.delete(ORCHESTRATOR_ID);
      }
      for (const h of this.handlers) h(msg);
      if (this.restoring) {
        const pending = this.restoring;
        this.restoring = undefined;
        for (const id of pending) {
          const views = this.workerViews.get(id);
          if (views && store.worker(id)) this.attach(id, [...views.values()].includes(true));
        }
      }
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.stopCapture();
      void ((this.up = false), (this.ws = null), this.uncertain(), this.statusHandlers.forEach((h) => h(false)));
      if (this.closedByUs) return;
      if (this.options.closed?.(event.code, event.reason)) return this.close();
      if (event.code === 4401 || event.code === 4403) return this.unauthorized();
      this.schedule();
    };
  }
  private stopCapture() {
    this.capture?.stop();
    this.capture = undefined;
  }
  private schedule() {
    if (this.closedByUs) return;
    clearTimeout(this.timer);
    const delay = this.restartExpected ? 1000 : Math.min(8000, 500 * 2 ** this.retry++);
    this.timer = setTimeout(() => void this.connect(), delay);
  }
  private unauthorized() {
    void (this.close(), this.options.unauthorized?.());
  }
  private uncertain() {
    for (const [requestId, done] of this.requests) done({ t: 'action.result', requestId, ok: false, error: 'The office did not confirm this action. Check its current state before trying again; it was not replayed.' });
  }
  close() {
    this.stopCapture();
    void ((this.closedByUs = true), this.generation++, this.authorizing?.abort(), (this.authorizing = undefined), (this.connecting = undefined), clearTimeout(this.timer));
    const ws = this.ws;
    void ((this.ws = null), ws?.close(), (this.up = false), this.uncertain(), this.statusHandlers.forEach((h) => h(false)));
  }
  private attach(workerId: string, stream: boolean, additional = false) {
    const restoring = this.restoring?.delete(workerId);
    this.send({ t: 'worker.attach', workerId, ...(stream ? {} : { stream: false }), ...(additional && !restoring ? { additional: true } : {}) });
  }
  // The server holds a single subscription per socket. Each new renderer needs a checkpoint,
  // but releasing one view must not interrupt any others sharing that worker.
  workerView(workerId: string, view: object, stream: boolean | null) {
    const previous = this.workerViews.get(workerId);
    if (stream === null && !previous?.has(view)) return;
    const views = previous ?? new Map<object, boolean>();
    const wasStreaming = [...views.values()].includes(true);
    const additional = stream === true && wasStreaming && !views.get(view);
    if (stream === null) views.delete(view);
    else views.set(view, stream);
    if (!views.size) return void (this.workerViews.delete(workerId), this.send({ t: 'worker.detach', workerId }));
    this.workerViews.set(workerId, views);
    const streaming = [...views.values()].includes(true);
    if (stream || !previous || streaming !== wasStreaming) this.attach(workerId, streaming, additional);
  }
  request(msg: ClientMsg, timeoutMs = msg.t === 'worker.fork' || (msg.t === 'worker.spawn' && msg.worktree) ? 90_000 : 60_000): Promise<Extract<ServerMsg, { t: 'action.result' }>> {
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve) => {
      const done = (result: Extract<ServerMsg, { t: 'action.result' }>) => void (clearTimeout(timer), this.requests.delete(requestId), resolve(result));
      const timer = setTimeout(() => done({ t: 'action.result', requestId, ok: false, error: 'Confirmation timed out. Check the office before trying again; the action was not replayed.' }), timeoutMs);
      this.requests.set(requestId, done);
      const floor = this.options.floor ? this.options.floor() : (store.floor ?? null);
      if (!this.send({ ...msg, requestId, requestFloor: msg.requestFloor ?? floor ?? undefined })) done({ t: 'action.result', requestId, ok: false, error: 'Disconnected. Nothing was sent.' });
    });
  }
  expectRestart() {
    this.restartExpected = true;
  }
  debugDrop() {
    this.stopCapture();
    this.ws?.close();
  }
  send(msg: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const aid = this.capture?.beforeSend();
    this.ws.send(JSON.stringify(aid && !msg.aid ? { ...msg, aid } : msg));
    return true;
  }
}
