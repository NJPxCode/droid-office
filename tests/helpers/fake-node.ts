import { chmodSync, writeFileSync } from 'node:fs';
export function writeFakeNode(filePath: string, body: string, mode = 0o700): void {
  const script = `${filePath}.cjs`;
  writeFileSync(script, body.replace(/^#!\/usr\/bin\/env node\r?\n/, ''));
  void (writeFileSync(filePath, `#!/bin/sh\nunset NODE_V8_COVERAGE\nexport FAKE_ARGV0="$0"\nexec '${process.execPath}' '${script}' "$@"\n`, { mode }), chmodSync(filePath, mode));
}
