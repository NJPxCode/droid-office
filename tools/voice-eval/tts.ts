import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
export const TTS_MODEL = 'gemini-3.8-flash-tts';
const VOICES = ['Puck', 'Kore', 'Charon', 'Fenrir', 'Aoede', 'Leda', 'Orus', 'Zephyr'];
/** Speaks `text` with Gemini TTS as 16 kHz mono PCM, the companion microphone format. Cached on disk by text, style and voice. */
export async function speech(key: string, text: string, opts: { style?: string; seed: string; cacheDir: string }): Promise<Int16Array> {
  const voice = VOICES[createHash('sha1').update(opts.seed).digest()[0] % VOICES.length];
  // Director's notes keep the style out of the speech; a transcription pass below rejects clips that read them anyway.
  const prompt = `### DIRECTOR'S NOTES\nSpeak only the transcript, ${opts.style ?? 'naturally, like someone talking on a phone call'}.\n\n### TRANSCRIPT\n${text}`;
  const file = path.join(opts.cacheDir, `${createHash('sha1').update(`${TTS_MODEL}\n${voice}\n${prompt}`).digest('hex').slice(0, 20)}.pcm`);
  if (existsSync(file)) {
    const buf = readFileSync(file);
    return new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
  }
  let lastError = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000 * attempt));
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }),
      signal: AbortSignal.timeout(90_000),
    }).catch((err: Error) => err);
    if (res instanceof Error) {
      lastError = res.message;
      continue;
    }
    const body = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[]; error?: { message?: string } };
    const part = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
    if (!res.ok || !part?.data) {
      lastError = `${res.status} ${body.error?.message ?? 'no audio'}`;
      continue;
    }
    const pcm = to16k(decode(Buffer.from(part.data, 'base64'), part.mimeType ?? ''));
    const heard = await transcribe(key, pcm).catch((err: Error) => `(${err.message})`);
    if (!faithful(text, heard)) {
      lastError = `clip said ${JSON.stringify(heard)}`;
      continue;
    }
    mkdirSync(opts.cacheDir, { recursive: true });
    writeFileSync(file, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    return pcm;
  }
  throw new Error(`Gemini TTS failed: ${lastError}`);
}
/** WAV or raw `audio/L16;rate=N` PCM into samples and rate. */
function decode(buf: Buffer, mime: string): { samples: Int16Array; rate: number } {
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    const rate = buf.readUInt32LE(24);
    let off = 12;
    while (off + 8 <= buf.length) {
      const id = buf.subarray(off, off + 4).toString('ascii');
      const size = buf.readUInt32LE(off + 4);
      if (id === 'data') {
        const data = buf.subarray(off + 8, off + 8 + size);
        return { samples: new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)), rate };
      }
      off += 8 + size;
    }
    throw new Error('WAV without data');
  }
  const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24_000);
  return { samples: new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)), rate };
}
function to16k({ samples, rate }: { samples: Int16Array; rate: number }): Int16Array {
  if (rate === 16_000) return samples;
  const out = new Int16Array(Math.floor((samples.length * 16_000) / rate));
  const step = rate / 16_000;
  for (let i = 0; i < out.length; i++) {
    const x = i * step;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = Math.round(samples[j] * (1 - f) + (samples[Math.min(j + 1, samples.length - 1)] ?? 0) * f);
  }
  return out;
}
const WORDS = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
/** The clip says the line and nothing from the notes. Scripts without spaces (Japanese) compare characters. */
function faithful(text: string, heard: string): boolean {
  if (/director|transcript|naturally|phone call|speak only/i.test(heard) && !/director|transcript|naturally|phone call/i.test(text)) return false;
  const spaced = /\s/.test(text.trim());
  const want = spaced ? WORDS(text) : [...text.replace(/\s/g, '')];
  const got = new Set(spaced ? WORDS(heard) : [...heard.replace(/\s/g, '')]);
  const hit = want.filter((w) => got.has(w)).length;
  const extra = spaced ? WORDS(heard).length - want.length : 0;
  return hit / Math.max(1, want.length) >= 0.7 && extra <= Math.max(4, want.length * 0.3);
}
async function transcribe(key: string, pcm: Int16Array): Promise<string> {
  const header = Buffer.alloc(44);
  const bytes = pcm.byteLength;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  void (header.writeUInt32LE(16, 16), header.writeUInt16LE(1, 20), header.writeUInt16LE(1, 22), header.writeUInt32LE(16_000, 24), header.writeUInt32LE(32_000, 28), header.writeUInt16LE(2, 32), header.writeUInt16LE(16, 34));
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  const wav = Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, bytes)]).toString('base64');
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent', {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: wav } }, { text: 'Transcribe this audio verbatim, in its own language and script. Reply with the transcript only.' }] }],
      generationConfig: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ?? String(res.status));
  return (body.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => !p.thought && p.text)
    .map((p) => p.text)
    .join(' ')
    .trim();
}
