// Card folders (docs/whiteboard.md, "Card files"): where agents write the files their Whiteboard cards
// follow. Each worker gets `<working folder>/.droid-office/cards/<worker id>/`, which the office makes
// before the worker starts, with `.droid-office/cards/.gitignore` so git never sees what's in it.

import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OFFICE = '.droid-office';
const CARDS = 'cards';

/** A worker id as one folder name: ids are plain already, but a path must never come from one. */
export function cardFolderName(workerId: string): string {
  const safe = workerId.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '');
  return safe || 'worker';
}

/** `<cwd>/.droid-office/cards`, the folder that holds every worker's card folder there. */
export function cardsRoot(cwd: string): string {
  return path.join(cwd, OFFICE, CARDS);
}

/** A worker's card folder in its working folder. */
export function cardFolder(cwd: string, workerId: string): string {
  return path.join(cardsRoot(cwd), cardFolderName(workerId));
}

/**
 * Makes the worker's card folder and `.droid-office/cards/.gitignore` (`*`) when they're missing, and
 * returns the folder. Never throws: a worker whose folder can't be made still starts, and its first
 * card file write says why.
 */
export function ensureCardFolder(cwd: string, workerId: string): string {
  const folder = cardFolder(cwd, workerId);
  // A working folder that isn't there yet (a worktree git hasn't made) must stay empty for git.
  if (!existsSync(cwd)) return folder;
  try {
    mkdirSync(folder, { recursive: true });
    const ignore = path.join(cardsRoot(cwd), '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n', { flag: 'wx' });
  } catch {
    // a read-only or vanished folder: nothing more to do here
  }
  return folder;
}

/** Whether a path relative to a working folder is inside a card folder: `.droid-office/cards/<id>/…`. */
export function isCardRelPath(rel: string): boolean {
  const parts = rel.split(/[\\/]/).filter((p) => p && p !== '.');
  return parts.length >= 4 && parts[0] === OFFICE && parts[1] === CARDS && !parts[2].startsWith('.') && parts.slice(2).every((p) => p !== '..');
}

/** Where `p` really is: symlinks in its existing part resolved, and the part that isn't there yet kept as written. */
function canonicalPath(p: string): string {
  const missing: string[] = [];
  let at = path.resolve(p);
  for (;;) {
    try {
      return path.join(realpathSync(at), ...missing);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(p);
      missing.unshift(path.basename(at));
      at = up;
    }
  }
}

/**
 * The card root a path is really in, under one of `bases`: `{ base, worker, real }` (`real` the path
 * with every symlink resolved, the one to read and write), or undefined. A symlinked folder in a card
 * folder, or a card root that is a link elsewhere, doesn't count: only where the file really is does.
 */
export function cardRootOf(file: string, bases: readonly string[]): { base: string; worker: string; real: string } | undefined {
  const real = canonicalPath(file);
  for (const base of bases) {
    const rel = path.relative(canonicalPath(base), real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (isCardRelPath(rel)) return { base, worker: rel.split(path.sep)[2], real };
  }
  return undefined;
}

/**
 * Whether `file` is in a card folder directly under one of `bases` (a floor checkout, a worktree, a
 * multi-repo workspace or the Orchestrator's folder), never a `cards` folder elsewhere in a path.
 */
export function isCardFilePath(file: string, bases: readonly string[]): boolean {
  return cardRootOf(file, bases) !== undefined;
}

/**
 * Where an absolute path's segments are with respect to the office's `.droid-office/` folders:
 * `work` outside any (a checkout, or the files of a worktree or workspace), `state` in the state folder
 * of a working folder the office makes (a checkout's, or one in `.droid-office/worktrees/<name>` or
 * `.droid-office/orchestrator`) with the subfolder it's in, or `unknown` for a state folder nested
 * anywhere else (`.droid-office/whiteboard/.droid-office/cards/…`), which is never a working folder.
 */
export type OfficePlace = { in: 'work' } | { in: 'state'; sub: string | undefined; rest: string[] } | { in: 'unknown' };

export function officePlace(parts: readonly string[]): OfficePlace {
  let at = parts.indexOf(OFFICE);
  while (at >= 0) {
    const sub = parts[at + 1];
    const next = parts.indexOf(OFFICE, at + 1);
    if (sub === 'worktrees' && parts[at + 2] && (next < 0 || next === at + 3)) {
      if (next < 0) return { in: 'work' };
      at = next;
    } else if (sub === 'orchestrator' && next === at + 2) {
      at = next;
    } else {
      return next < 0 ? { in: 'state', sub, rest: parts.slice(at + 2) } : { in: 'unknown' };
    }
  }
  return { in: 'work' };
}

/** The card folder name a place is a file in (`.droid-office/cards/<id>/…` of a working folder), or undefined. */
export function cardFolderAt(place: OfficePlace): string | undefined {
  if (place.in !== 'state' || place.sub !== CARDS || place.rest.length < 2) return undefined;
  const id = place.rest[0];
  return id && !id.startsWith('.') && place.rest.every((p) => p !== '..') ? id : undefined;
}

/**
 * The working folders on a floor whose card folders count: the checkout itself and every folder in
 * its `.droid-office/worktrees/` (single worktrees and multi-repo workspaces), plus `extra`.
 */
export function floorCardBases(floorDir: string, extra: readonly string[] = []): string[] {
  const out = [floorDir];
  const trees = path.join(floorDir, OFFICE, 'worktrees');
  try {
    for (const entry of readdirSync(trees, { withFileTypes: true })) if (entry.isDirectory()) out.push(path.join(trees, entry.name));
  } catch {
    // no worktrees yet
  }
  for (const e of extra) if (!out.includes(e)) out.push(e);
  return out;
}

/** Takes the office-made card tree out of a workspace being cleared, and its `.droid-office/` if that's then empty. */
export function clearCardFolders(cwd: string): void {
  rmSync(cardsRoot(cwd), { recursive: true, force: true });
  try {
    rmdirSync(path.join(cwd, OFFICE));
  } catch {
    // something else is in it, or it's gone: it stays as it is
  }
}
