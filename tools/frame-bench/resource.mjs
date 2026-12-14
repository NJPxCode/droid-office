import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
const run = (cmd, args) => new Promise((resolve) => void execFile(cmd, args, { encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out)));
export function cpuSeconds(text) {
  const parts = text.split(':').map(Number);
  return parts.some((n) => !Number.isFinite(n)) ? 0 : parts.reduce((total, n) => total * 60 + n, 0);
}
export const roleOf = (command) => (command.includes('(Renderer)') ? 'renderer' : command.includes('(GPU)') ? 'gpu' : command.includes('Helper') ? 'helper' : 'main');
export function parsePs(text, appPaths) {
  const paths = [appPaths].flat();
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m || !paths.some((p) => m[4].includes(p))) continue;
    out.push({ pid: Number(m[1]), cpuSec: cpuSeconds(m[2]), rssKb: Number(m[3]), role: roleOf(m[4]) });
  }
  return out;
}
export function parseGpu(text) {
  const num = (name) => {
    const m = new RegExp(`"${name}"=(\\d+)`).exec(text);
    return m ? Number(m[1]) : null;
  };
  return { device: num('Device Utilization %'), renderer: num('Renderer Utilization %'), tiler: num('Tiler Utilization %'), memoryMb: num('In use system memory') == null ? null : num('In use system memory') / 1048576 };
}
const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const max = (xs) => {
  const s = xs.filter((x) => x != null);
  return s.length ? Math.max(...s) : null;
};
export function summarize({ first, last, seconds, samples }) {
  const before = new Map(first.map((p) => [p.pid, p]));
  const cpu = { total: 0 };
  for (const p of last) {
    const was = before.get(p.pid);
    if (!was) continue;
    const pct = (Math.max(0, p.cpuSec - was.cpuSec) / seconds) * 100;
    void ((cpu.total += pct), (cpu[p.role] = (cpu[p.role] ?? 0) + pct));
  }
  const rss = samples.map((s) => s.procs.reduce((total, p) => total + p.rssKb, 0) / 1024);
  const rssByRole = {};
  for (const role of new Set(samples.flatMap((s) => s.procs.map((p) => p.role)))) rssByRole[role] = median(samples.map((s) => s.procs.filter((p) => p.role === role).reduce((total, p) => total + p.rssKb, 0) / 1024));
  return {
    seconds,
    cpuPct: cpu,
    rssMb: { median: median(rss), max: max(rss), byRoleMedian: rssByRole },
    processes: Math.max(0, ...samples.map((s) => s.procs.length)),
    gpu: {
      device: { median: median(samples.map((s) => s.gpu.device)), max: max(samples.map((s) => s.gpu.device)) },
      renderer: { median: median(samples.map((s) => s.gpu.renderer)), max: max(samples.map((s) => s.gpu.renderer)) },
      tiler: { median: median(samples.map((s) => s.gpu.tiler)), max: max(samples.map((s) => s.gpu.tiler)) },
      memoryMb: { median: median(samples.map((s) => s.gpu.memoryMb)), max: max(samples.map((s) => s.gpu.memoryMb)) },
    },
  };
}
export async function startResourceSampler(app, every = 1000) {
  const appPaths = [...new Set([path.resolve(app), realpathSync(app)])];
  const ps = async () => parsePs(await run('ps', ['-Ao', 'pid,cputime,rss,command']), appPaths);
  const gpu = async () => parseGpu(await run('ioreg', ['-r', '-d', '1', '-w0', '-c', 'AGXAccelerator']));
  const t0 = Date.now();
  const first = await ps();
  const samples = [];
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const [procs, g] = await Promise.all([ps(), gpu()]);
      void (samples.push({ procs, gpu: g }), await new Promise((r) => setTimeout(r, every)));
    }
  })();
  return {
    async stop() {
      void ((stopped = true), await loop);
      const last = await ps();
      return summarize({ first, last, seconds: (Date.now() - t0) / 1000, samples: samples.length ? samples : [{ procs: last, gpu: await gpu() }] });
    },
  };
}
