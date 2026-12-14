import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEVICE_NAME_MAX, DEVICES_MAX, type PairedDevice, type PairingAddress } from '../shared/devices.js';
type DeviceRecord = PairedDevice & { hash: string; kind?: 'phone' | 'browser' };
export const SEEN_EVERY_MS = 60_000;
const sha256 = (text: string) => createHash('sha256').update(text).digest();
export function cleanDeviceName(raw: unknown, fallback = 'Android phone'): string {
  const text = typeof raw === 'string' ? raw : '';
  const name = Array.from(text.replace(/\s+/g, ' ').trim())
    .filter((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c >= 0x20 && (c < 0x7f || c > 0x9f);
    })
    .join('');
  return Array.from(name).slice(0, DEVICE_NAME_MAX).join('').trim() || fallback;
}
export class DevicesStore {
  private readonly file: string;
  private devices: DeviceRecord[] = [];
  constructor(
    dataDir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = path.join(dataDir, 'devices.json');
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as { devices?: unknown };
      if (Array.isArray(raw.devices))
        for (const d of raw.devices as Partial<DeviceRecord>[]) {
          if (typeof d?.id !== 'string' || typeof d.hash !== 'string' || !/^[0-9a-f]{64}$/.test(d.hash)) continue;
          const pairedAt = typeof d.pairedAt === 'string' ? d.pairedAt : new Date(0).toISOString();
          this.devices.push({
            id: d.id,
            name: cleanDeviceName(d.name, d.kind === 'browser' ? 'Web browser' : 'Android phone'),
            hash: d.hash,
            pairedAt,
            lastSeenAt: typeof d.lastSeenAt === 'string' ? d.lastSeenAt : pairedAt,
            ...(d.kind === 'browser' ? { kind: 'browser' as const } : {}),
          });
        }
    } catch {
      // No phones paired yet, or a file someone mangled: start empty, and the next pairing writes a good one.
    }
  }
  pair(rawName: unknown, kind?: 'browser'): { device: PairedDevice; token: string } | undefined {
    if (this.devices.length >= DEVICES_MAX) return undefined;
    const token = randomBytes(32).toString('base64url');
    const at = new Date(this.now()).toISOString();
    let id: string;
    do id = randomBytes(6).toString('hex');
    while (this.devices.some((d) => d.id === id));
    const record: DeviceRecord = {
      id,
      name: cleanDeviceName(rawName, kind === 'browser' ? 'Web browser' : 'Android phone'),
      hash: sha256(token).toString('hex'),
      pairedAt: at,
      lastSeenAt: at,
      ...(kind === 'browser' ? { kind: 'browser' as const } : {}),
    };
    return this.devices.push(record), this.save(), { device: view(record), token };
  }
  verify(token: string | null | undefined): PairedDevice | undefined {
    if (!token) return undefined;
    const candidate = sha256(token);
    let found: DeviceRecord | undefined;
    for (const d of this.devices) if (timingSafeEqual(candidate, Buffer.from(d.hash, 'hex')) && !found) found = d;
    return found && view(found);
  }
  seen(id: string): void {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return;
    const now = this.now();
    if (now - Date.parse(d.lastSeenAt) < SEEN_EVERY_MS) return;
    void ((d.lastSeenAt = new Date(now).toISOString()), this.save());
  }
  forget(id: string): boolean {
    const before = this.devices.length;
    return (this.devices = this.devices.filter((d) => d.id !== id)), this.devices.length === before ? false : (this.save(), true);
  }
  list(): PairedDevice[] {
    return this.devices.map(view).sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
  }
  private save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      void (writeFileSync(tmp, `${JSON.stringify({ devices: this.devices }, null, 2)}\n`, { mode: 0o600 }), renameSync(tmp, this.file));
    } catch (err) {
      console.error(`droid-office: couldn't save paired phones to ${this.file}: ${(err as Error).message}`);
    }
  }
}
const view = ({ id, name, pairedAt, lastSeenAt, kind }: DeviceRecord): PairedDevice => ({ id, name, pairedAt, lastSeenAt, ...(kind === 'browser' ? { kind } : {}) });
let cachedMachineName: string | undefined;
export function machineName(): string {
  if (cachedMachineName) return cachedMachineName;
  let name = '';
  if (process.platform === 'darwin') {
    try {
      name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      // Not there (a minimal macOS image): the host name below.
    }
  }
  return (cachedMachineName = name || os.hostname().replace(/\.local$/i, '') || 'Droid Office'), cachedMachineName;
}
export function pairingAddresses(origin?: string): PairingAddress[] {
  if (!origin) return [];
  try {
    const url = new URL(origin);
    return url.protocol !== 'https:' || !url.hostname.endsWith('.ts.net') || url.username || url.password ? [] : [{ url: url.origin, kind: 'tailscale', dns: true }];
  } catch {
    return [];
  }
}
