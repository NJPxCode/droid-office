import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import type { FloorDef } from './building.js';
import { ptySocketPath } from './ptys.js';

const state = (dir: string) => path.join(dir, '.droid-office');
const directory = (dir: string) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
const officeRoot = (data: string) => ['floors.json', 'config.json'].some((file) => existsSync(path.join(data, file)));

/** Only Office-owned trees, never paths taken from cards, saved workers or Git. */
function purge(data: string, protectedDirs: Set<string>) {
  for (const file of ['workers.json', 'cloud-workers.json', 'team.json']) rmSync(path.join(data, file), { force: true });
  for (const file of readdirSync(data)) {
    if (/^(?:system-[a-f0-9]{12}\.md|droid-[a-f0-9]{12}\.json)$/.test(file)) rmSync(path.join(data, file), { force: true });
  }
  for (const name of ['whiteboard', 'cards', 'scrollback', 'drops', 'hook-spool', 'setup']) rmSync(path.join(data, name), { recursive: true, force: true });
  const trees = path.join(data, 'worktrees');
  if (!directory(trees)) return;
  for (const tree of readdirSync(trees, { withFileTypes: true })) {
    if (!tree.isDirectory()) continue;
    const nested = state(path.join(trees, tree.name));
    if (!directory(nested) || protectedDirs.has(nested) || officeRoot(nested) || existsSync(path.join(nested, 'hook.cjs'))) continue;
    rmSync(path.join(nested, 'cards'), { recursive: true, force: true });
  }
}

/** A copied registry, replaced folder or subsequent office launch must invalidate a pending deletion. */
export function floorIdentity(dir: string) {
  const data = state(dir);
  const stat = lstatSync(data, { bigint: true });
  const hook = lstatSync(path.join(data, 'hook.cjs'), { bigint: true, throwIfNoEntry: false });
  return `${realpathSync(data)}\0${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${hook?.mtimeNs}`;
}

export function writeRegistry(file: string, value: unknown) {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

interface Removal {
  id: string;
  socket: string;
}

interface Ledger {
  localRecorded?: boolean;
  pending: [string, Removal][];
}

function inactive(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = createConnection(socket);
    const done = (safe: boolean) => {
      client.destroy();
      resolve(safe);
    };
    client.once('connect', () => done(false));
    client.once('error', (err: NodeJS.ErrnoException) => done(err.code === 'ENOENT' || err.code === 'ECONNREFUSED'));
    client.setTimeout(1000, () => done(false));
  });
}

/** The removal record goes to disk before floors.json changes. Only an absent floor may be purged. */
export class FloorCleanup {
  private file: string;

  constructor(private office: string) {
    this.file = path.join(office, 'removed-floors.json');
  }

  private read(): Ledger {
    if (!existsSync(this.file)) return { pending: [] };
    return JSON.parse(readFileSync(this.file, 'utf8'));
  }

  private identity(dir: string, socket: string) {
    return createHash('sha256')
      .update(`${realpathSync(this.office)}\0${floorIdentity(dir)}\0${socket}`)
      .digest('hex');
  }

  record(dir: string, local = false, opened?: string) {
    const data = state(dir);
    if (opened && (!directory(data) || floorIdentity(dir) !== opened)) throw new Error('The floor folder has changed. Restart the office first.');
    if (!existsSync(data)) return;
    if (!directory(data)) throw new Error('Refusing to follow a linked .droid-office folder');
    if (officeRoot(data) && !(local && realpathSync(data) === realpathSync(this.office))) throw new Error('That folder holds another office');
    const ledger = this.read();
    const pending = new Map(ledger.pending);
    const socket = ptySocketPath(data);
    pending.set(realpathSync(dir), { id: this.identity(dir, socket), socket });
    writeRegistry(this.file, { localRecorded: local || ledger.localRecorded, pending: [...pending] });
  }

  async probe(dir: string) {
    if (!path.isAbsolute(dir) || !existsSync(dir)) return;
    const removal = new Map(this.read().pending).get(realpathSync(dir));
    if (!removal || !directory(state(dir)) || removal.id !== this.identity(dir, removal.socket)) return;
    if (!(await inactive(removal.socket))) throw new Error('The terminal host is still running');
    return removal.id;
  }

  finish(dir: string, active: readonly FloorDef[], home: string, stopped?: string | true) {
    const ledger = this.read();
    const pending = new Map(ledger.pending);
    if (!pending.size || !existsSync(dir)) return;
    const key = realpathSync(dir);
    const removal = pending.get(key);
    if (!removal) return;
    const data = state(key);
    const keep = new Set(
      [home, ...active.map((f) => f.dir)]
        .map(state)
        .filter(existsSync)
        .map((p) => realpathSync(p)),
    );
    if (!keep.has(data) && directory(data) && removal.id === this.identity(key, removal.socket)) {
      if (officeRoot(data) && data !== realpathSync(this.office)) throw new Error('That folder holds another office');
      if (stopped !== true && stopped !== removal.id && existsSync(removal.socket)) throw new Error('The terminal host is still running');
      purge(data, keep);
    }
    pending.delete(key);
    writeRegistry(this.file, { ...ledger, pending: [...pending] });
  }

  async recover(active: readonly FloorDef[], home: string, localOff?: string) {
    try {
      // Earlier versions only recorded removals of the office's own checkout.
      if (localOff && !this.read().localRecorded && directory(state(localOff)) && realpathSync(state(localOff)) === realpathSync(this.office)) this.record(localOff, true);
      for (const [dir] of this.read().pending) {
        try {
          this.finish(dir, active, home, await this.probe(dir));
        } catch (err) {
          console.error(`droid-office: couldn't clean ${dir}: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      console.error(`droid-office: couldn't load removed floors: ${(err as Error).message}`);
    }
  }
}
