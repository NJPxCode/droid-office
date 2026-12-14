import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
const dir = mkdtempSync(path.join(tmpdir(), 'office-test-zdotdir-'));
process.env.ZDOTDIR = dir;
if (process.platform === 'darwin') process.env.SHELL = '/bin/zsh';
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
