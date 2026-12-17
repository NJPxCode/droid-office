/** Downsamples the mic to 16 kHz mono PCM16 in 40 ms frames, the format Gemini Live takes. */
const CAPTURE_WORKLET = `class VoiceCapture extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.frame = new Int16Array(640); this.n = 0; this.sum = 0; this.count = 0; this.pos = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.count++; this.pos += 1;
      if (this.pos < this.ratio) continue;
      this.pos -= this.ratio;
      const v = Math.max(-1, Math.min(1, this.sum / this.count));
      this.frame[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      this.sum = 0; this.count = 0;
      if (this.n === this.frame.length) { this.port.postMessage(this.frame.buffer, [this.frame.buffer]); this.frame = new Int16Array(640); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('voice-capture', VoiceCapture);`;
export const level = (pcm: Int16Array): number => {
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 0x8000) ** 2;
  return Math.min(1, Math.sqrt(sum / Math.max(1, pcm.length)) * 4);
};
export function pcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToPcm(data: string): Int16Array {
  const s = atob(data);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
}
export type MicError = 'denied' | 'missing' | 'insecure' | 'failed';
export class Mic {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  muted = false;
  constructor() {
    try {
      this.ctx = new AudioContext();
      void this.ctx.resume().catch(() => this.close());
    } catch {
      this.close();
    }
  }
  async open(onFrame: (pcm: Int16Array) => void): Promise<MicError | undefined> {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return 'insecure';
    const ctx = this.ctx;
    if (!ctx) return 'failed';
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      const name = (err as DOMException).name;
      return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'failed';
    }
    if (!this.ctx) return 'failed';
    try {
      const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      const node = new AudioWorkletNode(ctx, 'voice-capture');
      node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
        const pcm = new Int16Array(e.data);
        // Muted keeps sending silence: Gemini closes a call that hears nothing for two minutes.
        if (this.muted) pcm.fill(0);
        onFrame(pcm);
      };
      ctx.createMediaStreamSource(this.stream).connect(node);
    } catch {
      return 'failed';
    }
  }
  close() {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = this.stream = undefined;
  }
}
/** Plays Gemini's 24 kHz PCM16 replies back to back, and drops them all when the owner barges in. */
export class Speaker {
  private readonly ctx = new AudioContext({ sampleRate: 24000 });
  private readonly analyser = this.ctx.createAnalyser();
  private readonly samples = new Float32Array(512);
  private sources = new Set<AudioBufferSourceNode>();
  private next = 0;
  constructor() {
    this.analyser.fftSize = 512;
    this.analyser.connect(this.ctx.destination);
    void this.ctx.resume().catch(() => undefined);
  }
  play(pcm: Int16Array) {
    if (!pcm.length) return;
    const buffer = this.ctx.createBuffer(1, pcm.length, 24000);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser);
    const at = Math.max(this.ctx.currentTime + 0.02, this.next);
    src.start(at);
    this.next = at + buffer.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }
  get speaking(): boolean {
    return this.next > this.ctx.currentTime;
  }
  level(): number {
    if (!this.speaking) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const v of this.samples) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.samples.length) * 4);
  }
  /** A soft rising two-note chime for a connected call. */
  chime() {
    const t = this.ctx.currentTime + 0.02;
    [660, 880].forEach((hz, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      void ((osc.type = 'sine'), (osc.frequency.value = hz), osc.connect(gain), gain.connect(this.ctx.destination));
      const at = t + i * 0.11;
      void (gain.gain.setValueAtTime(0, at), gain.gain.linearRampToValueAtTime(0.07, at + 0.015), gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22), osc.start(at), osc.stop(at + 0.24));
    });
  }
  interrupt() {
    for (const s of this.sources) s.stop();
    void (this.sources.clear(), (this.next = 0));
  }
  close() {
    this.interrupt();
    void this.ctx.close().catch(() => undefined);
  }
}
