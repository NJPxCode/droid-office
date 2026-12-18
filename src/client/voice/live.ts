import { withToken } from '../token';
import { LiveCall as SharedLiveCall, LiveCallError, type LiveEvents as SharedLiveEvents, type LiveTransport } from '../../shared/live-call';
import type { LiveModelPrices } from '../../shared/voice-cost';
import { liveThinkingLevel } from '../../shared/live-delivery';
import { base64ToPcm, pcmToBase64 } from './audio';
const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
type Session = { token: string; model: string; tools?: string[]; setup: Record<string, unknown>; expiresAt: number; prices?: LiveModelPrices };
export { LiveCallError };
export type LiveEvents = Omit<SharedLiveEvents, 'audio'> & { audio(pcm: Int16Array): void };
/** A resumed call asks for the model, tools and thinking level it started with, so a settings change waits for the next call. */
async function mint(resume?: { handle: string; model?: string; tools?: string[]; thinkingLevel?: string }): Promise<Session> {
  let res: Response;
  try {
    res = await fetch(withToken('/api/live/session'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(resume ?? {}), credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new LiveCallError('Couldn’t reach the office to start the call.');
  }
  const body = (await res.json().catch(() => ({}))) as Partial<Session> & { error?: string; noKey?: boolean };
  if (!res.ok || !body.token || !body.setup) throw new LiveCallError(body.error ?? `The office couldn’t start a call (${res.status}).`, !!body.noKey);
  return body as Session;
}
/** The browser reaches Gemini with a one-use token the office mints, locked to the front desk setup. */
function browser(minted: { session?: Session }): LiveTransport {
  return {
    async connect(handle) {
      const started = minted.session;
      const thinkingLevel = liveThinkingLevel(started?.setup);
      const session = await mint(handle ? { handle, model: started?.model, tools: started?.tools, ...(thinkingLevel ? { thinkingLevel } : {}) } : undefined);
      minted.session = session;
      return { url: `${ENDPOINT}?access_token=${encodeURIComponent(session.token)}`, setup: session.setup };
    },
    open(target, on) {
      const ws = new WebSocket(target.url);
      ws.onopen = () => on.opened();
      ws.onerror = () => on.failed();
      ws.onclose = (e) => on.closed(e.code, e.reason);
      ws.onmessage = async (e) => on.text(typeof e.data === 'string' ? e.data : await (e.data as Blob).text());
      return {
        get open() {
          return ws.readyState === WebSocket.OPEN;
        },
        send: (data) => ws.send(data),
        close: (code, reason) => {
          ws.onopen = ws.onerror = ws.onclose = ws.onmessage = null;
          ws.close(code, reason);
        },
      };
    },
  };
}
/** One Gemini Live call from the browser, on the shared transport logic in `src/shared/live-call.ts`. */
export class LiveCall extends SharedLiveCall {
  private readonly minted: { session?: Session };
  constructor(on: LiveEvents) {
    const minted: { session?: Session } = {};
    super({ ...on, audio: (data) => on.audio(base64ToPcm(data)) }, browser(minted));
    this.minted = minted;
  }
  /** The session the call runs on: its model, tools and the paid-tier rates it is priced at. */
  get session(): Session | undefined {
    return this.minted.session;
  }
  sendAudio(pcm: Int16Array) {
    this.sendAudioData(pcmToBase64(pcm));
  }
}
