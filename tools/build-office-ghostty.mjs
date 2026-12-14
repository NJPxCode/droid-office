#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const VERSION = '1.0.2';
const URL = `https://release.files.ghostty.org/libghostty-vt/${VERSION}/ghostty-vt-${VERSION}-small.wasm`;
const EXPECTED_SHA256 = 'db63f0ed3525b5b562bdc80158bdca2bbdc1e978f8db5baf28d0db56b3fbdc2a';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(root, 'src/client/public/terminal/ghostty-vt.wasm');
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function main() {
  const verifyOnly = process.argv.includes('--verify');
  if (verifyOnly) {
    const bytes = await readFile(target);
    const actual = sha256Hex(bytes);
    if (actual !== EXPECTED_SHA256) throw new Error(`Checksum mismatch for ${target}: expected ${EXPECTED_SHA256}, got ${actual}`);
    console.log(`Verified ${target} (${bytes.byteLength} bytes, libghostty-vt ${VERSION}, sha256=${actual})`);
    return;
  }
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`Failed to download ${URL}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const actual = sha256Hex(bytes);
  if (actual !== EXPECTED_SHA256) throw new Error(`Downloaded binary SHA-256 mismatch: expected ${EXPECTED_SHA256}, got ${actual}`);
  void (await mkdir(dirname(target), { recursive: true }), await writeFile(target, bytes), console.log(`Updated ${target} (${bytes.byteLength} bytes, libghostty-vt ${VERSION}, sha256=${actual})`));
}
main().catch((error) => void (console.error(error instanceof Error ? error.message : String(error)), (process.exitCode = 1)));
