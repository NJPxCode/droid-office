import { type GeminiConnectionState, isValidGeminiApiKey, type WakeFilterTelemetry } from '../shared/gemini-decisions.js';
import type { ServerMsg } from '../shared/protocol.js';
import { type FetchLike, type GeminiDecisionsStore, probeGeminiKey } from './gemini-decisions.js';
type GeminiConnectionOptions = { store: GeminiDecisionsStore; broadcastGemini: (state: GeminiConnectionState) => void; wakeTelemetry: () => WakeFilterTelemetry; fetchImpl?: FetchLike; now?: () => number };
export class GeminiConnection {
  private probeAbort?: AbortController;
  private checking = false;
  constructor(private readonly opts: GeminiConnectionOptions) {}
  private now(): number {
    return (this.opts.now ?? Date.now)();
  }
  state(): GeminiConnectionState {
    return {
      connected: this.opts.store.connected(),
      wakeFilterOn: this.opts.store.wakeFilterOn(),
      wakeFilter: this.opts.wakeTelemetry(),
      ...(this.opts.store.fingerprint() ? { fingerprint: this.opts.store.fingerprint() } : {}),
      ...(this.opts.store.at() !== undefined ? { at: this.opts.store.at() } : {}),
      ...(this.opts.store.checkedAt() !== undefined ? { checkedAt: this.opts.store.checkedAt() } : {}),
      ...(this.checking ? { checking: true } : {}),
      ...(this.opts.store.rejected() ? { rejected: this.opts.store.rejected() } : {}),
    };
  }
  async connect(rawKey: string, by: string, reply: (msg: Extract<ServerMsg, { t: 'gemini.setup' }>) => void): Promise<void> {
    const key = rawKey.trim();
    if (!key) {
      reply({ t: 'gemini.setup', ok: false, error: 'Enter a Gemini API key.' });
      return;
    }
    if (!isValidGeminiApiKey(key)) {
      reply({ t: 'gemini.setup', ok: false, error: 'Enter a valid Google AI Studio key (starts with AIza).' });
      return;
    }
    this.probeAbort?.abort();
    const abort = new AbortController();
    void ((this.probeAbort = abort), (this.checking = true), this.opts.broadcastGemini(this.state()));
    const probe = await probeGeminiKey(key, { fetchImpl: this.opts.fetchImpl, signal: abort.signal, now: this.opts.now });
    if (this.probeAbort !== abort) {
      reply({ t: 'gemini.setup', ok: false, error: 'Cancelled.' });
      return;
    }
    void ((this.probeAbort = undefined), (this.checking = false));
    if (!probe.ok) {
      void (this.opts.broadcastGemini(this.state()), reply({ t: 'gemini.setup', ok: false, error: probe.error }));
      return;
    }
    const saveErr = this.opts.store.saveKey(key, by, this.now());
    if (saveErr) {
      void (this.opts.broadcastGemini(this.state()), reply({ t: 'gemini.setup', ok: false, error: saveErr }));
      return;
    }
    void (this.opts.broadcastGemini(this.state()), reply({ t: 'gemini.setup', ok: true, latencyMs: probe.latencyMs }));
  }
  async check(reply: (msg: Extract<ServerMsg, { t: 'gemini.setup' }>) => void): Promise<void> {
    const key = this.opts.store.apiKey();
    if (!key) {
      reply({ t: 'gemini.setup', ok: false, error: 'No Gemini API key is connected.' });
      return;
    }
    this.probeAbort?.abort();
    const abort = new AbortController();
    void ((this.probeAbort = abort), (this.checking = true), this.opts.broadcastGemini(this.state()));
    const probe = await probeGeminiKey(key, { fetchImpl: this.opts.fetchImpl, signal: abort.signal, now: this.opts.now });
    if (this.probeAbort !== abort) {
      reply({ t: 'gemini.setup', ok: false, error: 'Cancelled.' });
      return;
    }
    void ((this.probeAbort = undefined), (this.checking = false));
    if (!probe.ok) {
      void (this.opts.store.markChecked(this.now(), probe.keyRejected ? probe.error : this.opts.store.rejected()), this.opts.broadcastGemini(this.state()), reply({ t: 'gemini.setup', ok: false, error: probe.error }));
      return;
    }
    void (this.opts.store.markChecked(this.now(), undefined), this.opts.broadcastGemini(this.state()), reply({ t: 'gemini.setup', ok: true, latencyMs: probe.latencyMs }));
  }
  disconnect(): string | undefined {
    void (this.probeAbort?.abort(), (this.probeAbort = undefined), (this.checking = false));
    const err = this.opts.store.disconnect();
    return err ? err : (this.opts.broadcastGemini(this.state()), undefined);
  }
  setWakeFilterOn(on: boolean): string | undefined {
    const err = this.opts.store.setWakeFilterOn(on);
    return err ? err : (this.opts.broadcastGemini(this.state()), undefined);
  }
  stop(): void {
    void (this.probeAbort?.abort(), (this.probeAbort = undefined));
  }
}
