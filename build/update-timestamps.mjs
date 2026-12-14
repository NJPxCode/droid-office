import { createHash } from 'node:crypto';
import { lutimesSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// ZIP headers include mtimes. Fresh copy times invalidate otherwise identical blocks
// throughout the archive, each costing another round trip on GitHub.
const epoch = Date.UTC(1990, 0, 1) / 1000;

function stamp(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) stamp(file);
    // Static asset ETags include size and mtime, so equal-size edits need different
    // times. Use 29 hash bits in ZIP's two-second ticks (1990–2024).
    const ticks = entry.isFile() ? createHash('sha256').update(readFileSync(file)).digest().readUInt32BE() >>> 3 : 0;
    const time = epoch + ticks * 2;
    lutimesSync(file, time, time);
  }
}

export default function afterPack({ appOutDir, packager }) {
  stamp(packager.getResourcesDir(appOutDir));
  stamp(packager.getMacOsElectronFrameworkResourcesDir(appOutDir));
}
