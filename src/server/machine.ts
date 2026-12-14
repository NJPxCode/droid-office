import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineState } from '../shared/protocol.js';
const SAMPLE_MS = 5_000;
const HISTORY = 60;
const MEM_PRESSURE = 90;
const CPU_PRESSURE = 90;
const CPU_WINDOW = 6;
export const MAX_WORKER_LIMIT = 500;
export type Capacity = { full(): string | undefined; room(): number };
type Saved = { limit: number; by: string; at: number };
export function parseWorkerLimit(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v.trim()) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_WORKER_LIMIT ? n : undefined;
}
const TOTAL_MEM = os.totalmem();
const CPU_CORES = os.cpus().length;
function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) void ((idle += c.times.idle), (total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle));
  return { idle, total };
}
function availableMemory(): Promise<number> {
  if (process.platform !== 'darwin') return Promise.resolve(os.freemem());
  return new Promise((resolve) => {
    execFile('sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 2000 }, (err, out) => {
      const level = Number(String(out).trim());
      resolve(!err && Number.isFinite(level) && level >= 0 && level <= 100 ? (os.totalmem() * level) / 100 : os.freemem());
    });
  });
}
export class Machine implements Capacity {
  private saved?: Saved;
  private path: string;
  private timer?: NodeJS.Timeout;
  private last = cpuTimes();
  private cpu = 0;
  private memUsed = 0;
  private history: [number, number][] = [];
  private told = -1;
  constructor(
    dataDir: string,
    private ceiling: number | undefined,
    private count: () => number,
    private onState: (state: MachineState) => void,
  ) {
    void ((this.path = path.join(dataDir, 'machine.json')), this.restore(), (this.memUsed = os.totalmem() - os.freemem()));
  }
  start() {
    void ((this.last = cpuTimes()), void this.sample(false), (this.timer = setInterval(() => void this.sample(), SAMPLE_MS)), this.timer.unref());
  }
  stop() {
    clearInterval(this.timer);
  }
  get limit(): number | undefined {
    const set = this.saved?.limit;
    return set === undefined ? this.ceiling : this.ceiling === undefined ? set : Math.min(set, this.ceiling);
  }
  room(): number {
    const limit = this.limit;
    return limit === undefined ? Infinity : limit - this.count();
  }
  full(): string | undefined {
    const limit = this.limit;
    return limit === undefined || this.count() < limit ? undefined : `The office is at its limit of ${limit} worker${limit === 1 ? '' : 's'} on this machine — send one home before hiring another`;
  }
  state(): MachineState {
    return {
      cpu: this.cpu,
      cores: CPU_CORES,
      memUsed: this.memUsed,
      memTotal: TOTAL_MEM,
      history: this.history.slice(),
      pressure: this.pressure(TOTAL_MEM),
      workers: this.count(),
      limit: this.limit,
      ceiling: this.ceiling,
      set: this.saved && { ...this.saved },
    };
  }
  setLimit(limit: number | undefined, by: string): string | undefined {
    if (limit !== undefined && this.ceiling !== undefined && limit > this.ceiling) return `The office was started with --max-workers ${this.ceiling}, so the limit can't go above ${this.ceiling}`;
    return (this.saved = limit === undefined ? undefined : { limit, by, at: Date.now() }), this.persist(), this.emit(), undefined;
  }
  workersChanged() {
    if (this.count() !== this.told) this.emit();
  }
  private pressure(memTotal: number): string | undefined {
    const why: string[] = [];
    const mem = memTotal ? Math.round((this.memUsed / memTotal) * 100) : 0;
    if (mem >= MEM_PRESSURE) why.push(`memory is ${mem}% used`);
    const recent = this.history.slice(-CPU_WINDOW);
    if (recent.length === CPU_WINDOW) {
      const cpu = Math.round(recent.reduce((n, [c]) => n + c, 0) / recent.length);
      if (cpu >= CPU_PRESSURE) why.push(`the CPU has been ${cpu}% busy for the last ${(CPU_WINDOW * SAMPLE_MS) / 1000} seconds`);
    }
    return why.length ? why.join(' and ') : undefined;
  }
  private async sample(cpu = true) {
    if (cpu) {
      const now = cpuTimes();
      const total = now.total - this.last.total;
      if (total > 0) this.cpu = Math.max(0, Math.min(100, Math.round((1 - (now.idle - this.last.idle) / total) * 100)));
      this.last = now;
    }
    const memTotal = os.totalmem();
    this.memUsed = Math.max(0, memTotal - (await availableMemory()));
    if (cpu) {
      this.history.push([this.cpu, memTotal ? Math.round((this.memUsed / memTotal) * 100) : 0]);
      if (this.history.length > HISTORY) this.history.shift();
    }
    this.emit();
  }
  private emit() {
    const state = this.state();
    void ((this.told = state.workers), this.onState(state));
  }
  private restore() {
    try {
      const s = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<Saved>;
      const limit = parseWorkerLimit(s.limit);
      if (limit !== undefined) this.saved = { limit, by: typeof s.by === 'string' ? s.by : 'someone', at: typeof s.at === 'number' ? s.at : 0 };
    } catch {
      // never set
    }
  }
  private persist() {
    try {
      writeFileSync(this.path, JSON.stringify(this.saved ?? {}, null, 2), { mode: 0o600 });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
