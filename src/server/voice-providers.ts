import { spawn } from 'node:child_process';
import { access, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VoiceProviderInfo } from '../shared/voice-settings.js';
import type { VoiceWordTiming } from '../shared/voice-wire.js';
import { runAsNode } from './worker-runtime/process.js';

const ASSETS = fileURLToPath(new URL('./voice-providers/fish/', import.meta.url));
export const VOICE_PROVIDER_ID = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_AUDIO = 16 * 1024 * 1024;
const MAX_TIMING = 128 * 1024;
const MAX_NOTES = 12_000;
const READ = constants.R_OK;
export type VoiceProvider = VoiceProviderInfo & { dir: string; notes: string; runtime?: 'node' };
export type SynthesizedVoice = { audio: Buffer; words?: VoiceWordTiming[] };

async function regular(file: string, max = Infinity) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > max) throw new Error('Invalid provider file.');
  return info;
}

async function readable(file: string, execute = false) {
  try {
    await regular(file);
    await access(file, READ | (execute ? constants.X_OK : 0));
    return true;
  } catch {
    return false;
  }
}

function providerInfo(raw: unknown, id: string, dir: string, notes: string): VoiceProvider {
  const m = raw as Partial<VoiceProvider> | null;
  if (
    !m ||
    m.id !== id ||
    typeof m.name !== 'string' ||
    !m.name.trim() ||
    m.name.length > 100 ||
    (m.format !== 'mp3' && m.format !== 'wav') ||
    !Number.isInteger(m.sampleRate) ||
    m.sampleRate! < 8000 ||
    m.sampleRate! > 192000 ||
    typeof m.wordTimestamps !== 'boolean' ||
    (m.runtime !== undefined && m.runtime !== 'node')
  )
    throw new Error('Invalid provider.json.');
  return { id, dir, name: m.name, format: m.format, sampleRate: m.sampleRate!, wordTimestamps: m.wordTimestamps, runtime: m.runtime, ready: false, notes };
}

export class VoiceProviders {
  readonly root: string;
  private installed?: Promise<void>;

  constructor(dataDir: string) {
    this.root = path.join(dataDir, 'voice-providers');
  }

  initialize() {
    return (this.installed ??= this.installFish().catch(() => {
      this.installed = undefined;
    }));
  }

  private async installFish() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const dest = path.join(this.root, 'fish');
    await mkdir(dest, { recursive: true, mode: 0o700 });
    if (!(await lstat(dest)).isDirectory()) throw new Error('Invalid bundled provider directory.');
    await Promise.all(['provider.json', 'synth', 'notes.md'].map((name) => cp(path.join(ASSETS, name), path.join(dest, name), { force: false })));
  }

  async get(id: string): Promise<VoiceProvider | undefined> {
    if (!VOICE_PROVIDER_ID.test(id)) return;
    await this.initialize();
    const dir = path.join(this.root, id);
    try {
      if (!(await lstat(dir)).isDirectory()) return;
      const manifest = path.join(dir, 'provider.json');
      const notesFile = path.join(dir, 'notes.md');
      await Promise.all([regular(manifest, 16_000), regular(notesFile, MAX_NOTES)]);
      const [json, notes] = await Promise.all([readFile(manifest, 'utf8'), readFile(notesFile, 'utf8')]);
      const provider = providerInfo(JSON.parse(json), id, dir, notes.trim());
      const credential = id !== 'fish' || (await readable(path.join(dir, 'api.key')));
      return { ...provider, ready: credential && (await readable(path.join(dir, 'synth'), provider.runtime !== 'node')) };
    } catch {
      return;
    }
  }

  async list(): Promise<VoiceProviderInfo[]> {
    await this.initialize();
    const dirs = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const providers = await Promise.all(dirs.filter((entry) => entry.isDirectory()).map(({ name }) => this.get(name)));
    return providers.flatMap((p) => (p ? [{ id: p.id, name: p.name, format: p.format, sampleRate: p.sampleRate, wordTimestamps: p.wordTimestamps, ready: p.ready }] : [])).sort((a, b) => a.name.localeCompare(b.name));
  }
}

function outputMatches(audio: Buffer, provider: VoiceProvider) {
  if (provider.format === 'mp3') return audio.subarray(0, 3).toString('ascii') === 'ID3' || (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0);
  return audio.length >= 44 && audio.subarray(0, 4).toString('ascii') === 'RIFF' && audio.subarray(8, 12).toString('ascii') === 'WAVE';
}

async function readWords(file: string): Promise<VoiceWordTiming[] | undefined> {
  try {
    await regular(file, MAX_TIMING);
    const value: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!Array.isArray(value) || !value.length || value.length > 4_000) return;
    let last = 0;
    const words: VoiceWordTiming[] = [];
    for (const item of value as Partial<VoiceWordTiming>[]) {
      if (!item || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 160 || !Number.isFinite(item.startMs) || !Number.isFinite(item.endMs) || item.startMs! < last || item.endMs! < item.startMs!) return;
      last = item.endMs!;
      words.push({ text: item.text.trim(), startMs: item.startMs!, endMs: last });
    }
    return words;
  } catch {
    return;
  }
}

/** The provider sees text over stdin, never on the process command line. It can only report back through the audio file and word sidecar. */
export async function synthVoice(provider: VoiceProvider, voice: string, text: string, cancelled: AbortSignal): Promise<SynthesizedVoice> {
  if (!provider.ready) throw new Error('Set up this voice provider before using it.');
  const args = [voice];
  const dir = await mkdtemp(path.join(os.tmpdir(), 'office-voice-'));
  const out = path.join(dir, `sentence.${provider.format}`);
  args.push(out);
  const script = path.join(provider.dir, 'synth');
  const node = provider.runtime === 'node';
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(60_000)]);
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(node ? process.execPath : script, node ? [script, ...args] : args, {
        cwd: provider.dir,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'ignore', 'ignore'],
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          ...(node && runAsNode().sh ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
      });
      const stop = () => {
        try {
          if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          // The process exited before the abort handler ran.
        }
      };
      signal.addEventListener('abort', stop, { once: true });
      void (child.stdin.on('error', () => {}), child.stdin.end(text));
      child.on('error', (error) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      });
      child.on('close', (code) => {
        signal.removeEventListener('abort', stop);
        if (signal.aborted) reject(signal.reason);
        else if (code !== 0) reject(new Error('The provider could not synthesize this sentence.'));
        else resolve();
      });
      if (signal.aborted) stop();
    });
    const info = await regular(out, MAX_AUDIO);
    if (!info.size) throw new Error('The provider returned no audio.');
    const audio = await readFile(out);
    if (!outputMatches(audio, provider)) throw new Error('The provider returned an unexpected audio format.');
    const words = provider.wordTimestamps ? await readWords(`${out}.words.json`) : undefined;
    signal.throwIfAborted();
    return { audio, ...(words ? { words } : {}) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
