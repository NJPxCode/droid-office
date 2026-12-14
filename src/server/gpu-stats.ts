import { execFile } from 'node:child_process';
export type GpuStats = { device: number; renderer: number; tiler: number };
const PERF_BLOCK_RE = /"PerformanceStatistics" = \{([^}]*)\}/g;
const DEVICE_RE = /"Device Utilization %"=(\d+)/;
const RENDERER_RE = /"Renderer Utilization %"=(\d+)/;
const TILER_RE = /"Tiler Utilization %"=(\d+)/;
const stat = (block: string, re: RegExp): number | null => {
  const m = re.exec(block);
  return m ? Number(m[1]) : null;
};
export function parseIoreg(text: string): GpuStats | null {
  let best: GpuStats | null = null;
  for (const m of text.matchAll(PERF_BLOCK_RE)) {
    const device = stat(m[1], DEVICE_RE);
    if (device === null) continue;
    const s = { device, renderer: stat(m[1], RENDERER_RE) ?? device, tiler: stat(m[1], TILER_RE) ?? 0 };
    if (!best || s.device > best.device) best = s;
  }
  return best;
}
const FRESH_MS = 500;
let last: { at: number; stats: Promise<GpuStats | null> } | null = null;
let activeClass: 'AGXAccelerator' | 'IOAccelerator' | null = null;
export function readGpuStats(now = Date.now()): Promise<GpuStats | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  if (last && now - last.at < FRESH_MS) return last.stats;
  const query = (cls: string) => new Promise<string>((resolve) => void execFile('ioreg', ['-r', '-d', '1', '-w0', '-c', cls], { timeout: 2000, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? '' : stdout)));
  const stats = activeClass
    ? query(activeClass).then(parseIoreg)
    : Promise.all([query('AGXAccelerator'), query('IOAccelerator')]).then(([agx, io]) => {
        const agxStats = parseIoreg(agx);
        const ioStats = parseIoreg(io);
        if (agxStats && !ioStats) activeClass = 'AGXAccelerator';
        else if (ioStats && !agxStats) activeClass = 'IOAccelerator';
        else if (agxStats && process.arch === 'arm64') activeClass = 'AGXAccelerator';
        return !agxStats ? ioStats : !ioStats ? agxStats : ioStats.device > agxStats.device ? ioStats : agxStats;
      });
  return (last = { at: now, stats }), stats;
}
