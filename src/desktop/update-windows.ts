import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WindowMode } from './settings.js';
export type UpdateWindows = { open: boolean; mode?: WindowMode };
export function saveUpdateWindows(file: string, windows: UpdateWindows) {
  try {
    void (mkdirSync(path.dirname(file), { recursive: true }), writeFileSync(file, `${JSON.stringify(windows)}\n`, { mode: 0o600 }));
  } catch {}
}
export function takeUpdateWindows(file: string): UpdateWindows | undefined {
  try {
    const text = readFileSync(file, 'utf8');
    unlinkSync(file);
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object') return;
    if ('open' in raw && typeof raw.open === 'boolean') return { open: raw.open };
    if ('office' in raw && 'companion' in raw && typeof raw.office === 'boolean' && typeof raw.companion === 'boolean')
      return { open: raw.office || raw.companion, ...(raw.companion && !raw.office ? { mode: 'companion' as const } : raw.office ? { mode: 'office' as const } : {}) };
  } catch {}
}
