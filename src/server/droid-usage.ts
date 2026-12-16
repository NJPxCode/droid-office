import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { DroidUsage } from '../shared/droid-usage.js';
import { dayKey } from './factory/credits.js';

const total = z.object({ totalCost: z.number().nonnegative(), totalTokens: z.int().nonnegative() });
const report = z.object({
  daily: z.array(total.extend({ date: z.iso.date() })),
  totals: total.extend({ unpricedModels: z.array(z.string()).optional() }),
});

export function summarizeUsage(input: unknown, now: Date): DroidUsage {
  const { daily, totals } = report.parse(input);
  const { unpricedModels, ...all } = totals;
  const byDate = new Map(daily.map((day) => [day.date, day]));
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i, 12).getTime());
    return byDate.get(date) ?? { date, totalTokens: 0, totalCost: 0 };
  });
  return { all, days, unpriced: Boolean(unpricedModels?.length) };
}

async function readUsage(): Promise<DroidUsage> {
  // Run the pinned native CLI directly: the packaged office has no system Node requirement.
  const require = createRequire(import.meta.url);
  const cli = createRequire(require.resolve('ccusage/package.json')).resolve(`@ccusage/ccusage-${process.platform}-${process.arch}/bin/ccusage${process.platform === 'win32' ? '.exe' : ''}`);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { stdout } = await promisify(execFile)(cli, ['droid', 'daily', '--json', '--timezone', timezone], {
    cwd: homedir(),
    env: { ...process.env, CCUSAGE_TELEMETRY_DISABLED: '1' },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 45_000,
  });
  return summarizeUsage(JSON.parse(stdout), new Date());
}

export function createDroidUsage() {
  let latest: Promise<DroidUsage> | undefined;
  let expires = 0;
  return () => {
    const now = Date.now();
    if (!latest || now >= expires) {
      latest = readUsage();
      expires = now + 240_000;
      latest.catch(() => {
        expires = Date.now() + 30_000;
      });
    }
    return latest;
  };
}
