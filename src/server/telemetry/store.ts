import { randomBytes } from 'node:crypto';
import { createReadStream, writeFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { TelemetryClientEvent, TelemetryState } from '../../shared/protocol.js';
import { telemetryOverride } from '../config.js';
import { SavedSwitch } from '../saved-switch.js';
import { TelemetrySecrets } from './secrets.js';

export type Surface = 'office' | 'dashboard' | 'mac' | 'mac-companion' | 'android' | 'agent' | 'guest';
export type Correlation = { cid?: string; aid?: string; rid?: string; worker?: string; floor?: string; sessionId?: string };
export type EventInput = Correlation & {
  src: 'server' | 'mcp' | 'ws' | 'ui' | 'desktop';
  surface: Surface;
  type: TelemetryClientEvent['type'] | 'mcp.request' | 'mcp.tool_call' | 'ws.action' | 'ws.input' | 'ws.out' | 'ws.session' | 'worker.lifecycle' | 'server.error' | 'desktop.error' | 'telemetry.meta';
  d: Record<string, unknown>;
};
export type TelemetryEvent = EventInput & { v: 1; id: string; at: string; boot: string; ms: number };
type Segment = { file: string; start: number; bytes: number };
const retention = { segmentBytes: 16 * 1024 ** 2, maxBytes: 512 * 1024 ** 2, days: 21 };
const SWITCH = 'telemetry.json';
const folder = (dataDir: string) => path.join(dataDir, 'telemetry');
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

async function segments(dir: string): Promise<Segment[]> {
  const files: Segment[] = [];
  try {
    for (const name of (await readdir(dir)).sort()) {
      if (!/^\d{13}-[a-f0-9]+\.jsonl$/.test(name)) continue;
      const file = path.join(dir, name);
      try {
        const { size } = await stat(file);
        files.push({ file, start: Number(name.slice(0, 13)), bytes: size });
      } catch (err) {
        if (!missing(err)) throw err;
      }
    }
  } catch (err) {
    if (!missing(err)) throw err;
  }
  return files;
}
function totals(files: Segment[]) {
  const first = files.find((f) => f.bytes);
  return { bytes: files.reduce((sum, f) => sum + f.bytes, 0), oldest: first ? new Date(first.start).toISOString() : undefined };
}
export async function telemetryStatus(dataDir: string, override = telemetryOverride()): Promise<TelemetryState> {
  const dir = folder(dataDir);
  const on = override ?? new SavedSwitch(dataDir, SWITCH, false, () => {}).on;
  const state = { on, path: dir, locked: override !== undefined };
  try {
    return { ...state, ...totals(await segments(dir)) };
  } catch (err) {
    return { ...state, on: false, bytes: 0, error: (err as Error).message };
  }
}
export async function* readTelemetry(dataDir: string, since = 0): AsyncGenerator<TelemetryEvent> {
  const files = await segments(folder(dataDir));
  for (const [index, segment] of files.entries()) {
    if (files[index + 1]?.start < since) continue;
    const stream = createReadStream(segment.file, 'utf8');
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        let row: TelemetryEvent;
        try {
          row = JSON.parse(line);
        } catch {
          continue; // A process may have died partway through the final write.
        }
        if (row?.v === 1 && row.id && row.d && Date.parse(row.at) >= since) yield row;
      }
    } catch (err) {
      if (!missing(err)) throw err; // A live office may have just pruned this segment.
    } finally {
      stream.destroy();
    }
  }
}

export class TelemetryStore {
  readonly boot = randomBytes(8).toString('hex');
  readonly secrets = new TelemetrySecrets();
  private readonly started = performance.now();
  private sequence = 0;
  private part = 0;
  private files?: Segment[];
  private current?: Segment;
  private queue: TelemetryEvent[] = [];
  private timer?: NodeJS.Timeout;
  private writing?: Promise<void>;
  private reported = 0;
  dropped = 0;
  constructor(
    readonly state: TelemetryState,
    private readonly version: string,
    private readonly changed: () => void,
    private readonly limits = retention,
  ) {}
  get depth() {
    return this.queue.length;
  }
  async set(on: boolean, by: string) {
    const file = path.join(path.dirname(this.state.path), SWITCH);
    await writeFile(`${file}.tmp`, JSON.stringify({ on, by, at: Date.now() }), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }
  private stamp(input: EventInput): TelemetryEvent {
    return { v: 1, id: `${this.boot}-${(++this.sequence).toString(36)}`, at: new Date().toISOString(), ms: performance.now() - this.started, boot: this.boot, ...input };
  }
  private meta(event: string, details?: Record<string, unknown>): EventInput {
    return { src: 'server', surface: 'office', type: 'telemetry.meta', d: { event, version: this.version, ...details } };
  }
  record(input: EventInput) {
    if (!this.state.on) return;
    if (this.queue.length >= 2048) {
      this.dropped++;
      return;
    }
    this.queue.push(this.stamp(input));
    this.timer ??= setTimeout(() => void this.flush(), 250).unref();
  }
  mark(event: string) {
    this.record(this.meta(event));
  }
  // The monitor runs immediately before Node exits. Never change the fatal
  // exception's disposition or race an async append to the active file.
  fatal(input: EventInput) {
    try {
      const row = this.stamp(input);
      writeFileSync(this.filename(row), `${this.secrets.stringify(row)}\n`, { mode: 0o600, flag: 'wx' });
    } catch {
      /* No time to retry. */
    }
  }
  private filename(row: TelemetryEvent) {
    return path.join(this.state.path, `${Date.parse(row.at)}-${this.boot}${(++this.part).toString(16).padStart(10, '0')}.jsonl`);
  }
  async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.writing) await this.writing;
    if (!this.queue.length) return;
    const batch = this.queue;
    this.queue = [];
    if (this.dropped > this.reported) {
      batch.push(this.stamp(this.meta('drops', { count: this.dropped - this.reported })));
      this.reported = this.dropped;
    }
    this.writing = this.append(batch)
      .then(
        () => {
          this.state.error = undefined;
        },
        (err: Error) => {
          this.state.error = err.message;
          this.dropped += batch.length;
          this.files = this.current = undefined;
        },
      )
      .finally(() => {
        this.writing = undefined;
        this.changed();
      });
    await this.writing;
  }
  private async append(batch: TelemetryEvent[]) {
    const { segmentBytes, maxBytes, days } = this.limits;
    if (!this.files) {
      await mkdir(this.state.path, { recursive: true, mode: 0o700 });
      this.files = await segments(this.state.path);
    }
    let text = '';
    const write = async () => {
      if (this.current && text) await appendFile(this.current.file, text, { mode: 0o600 });
      text = '';
    };
    let rotations = 0;
    for (let index = 0; index < batch.length || rotations; index++) {
      const row = batch[index] ?? this.stamp(this.meta('rotation', { count: rotations }));
      if (index === batch.length) rotations = 0;
      let line: string;
      try {
        line = `${this.secrets.stringify(row)}\n`;
      } catch {
        this.dropped++;
        continue;
      }
      const size = Buffer.byteLength(line);
      if (size > maxBytes) {
        this.dropped++;
        continue;
      }
      const start = Date.parse(row.at);
      if (!this.current || this.current.bytes + size > Math.min(segmentBytes, maxBytes) || start - this.current.start >= 86400000) {
        await write();
        if (this.current && index < batch.length) rotations++;
        this.current = { file: this.filename(row), start, bytes: 0 };
        this.files.push(this.current);
      }
      this.current.bytes += size;
      text += line;
    }
    await write();
    let { bytes } = totals(this.files);
    while (this.files.length && (this.files[0].start < Date.now() - days * 86400000 || bytes > maxBytes)) {
      await rm(this.files[0].file, { force: true });
      bytes -= this.files.shift()!.bytes;
    }
    Object.assign(this.state, totals(this.files));
  }
  async clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.queue = [];
    await this.writing;
    for (const { file } of await segments(this.state.path)) await rm(file, { force: true });
    this.current = this.files = undefined;
    Object.assign(this.state, totals([]), { error: undefined });
  }
}
