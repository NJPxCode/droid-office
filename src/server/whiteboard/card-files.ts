import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const OFFICE = '.droid-office';
const CARDS = 'cards';
export function cardFolderName(workerId: string): string {
  const safe = workerId.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '');
  return safe || 'worker';
}
export const cardsRoot = (cwd: string): string => path.join(cwd, OFFICE, CARDS);
export const cardFolder = (cwd: string, workerId: string): string => path.join(cardsRoot(cwd), cardFolderName(workerId));
export function ensureCardFolder(cwd: string, workerId: string): string {
  const folder = cardFolder(cwd, workerId);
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
export function isCardRelPath(rel: string): boolean {
  const parts = rel.split(/[\\/]/).filter((p) => p && p !== '.');
  return parts.length >= 4 && parts[0] === OFFICE && parts[1] === CARDS && !parts[2].startsWith('.') && parts.slice(2).every((p) => p !== '..');
}
function canonicalPath(p: string): string {
  const missing: string[] = [];
  let at = path.resolve(p);
  for (;;)
    try {
      return path.join(realpathSync(at), ...missing);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(p);
      void (missing.unshift(path.basename(at)), (at = up));
    }
}
export function cardRootOf(file: string, bases: readonly string[]): { base: string; worker: string; real: string } | undefined {
  const real = canonicalPath(file);
  for (const base of bases) {
    const rel = path.relative(canonicalPath(base), real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (isCardRelPath(rel)) return { base, worker: rel.split(path.sep)[2], real };
  }
  return undefined;
}
export const isCardFilePath = (file: string, bases: readonly string[]): boolean => cardRootOf(file, bases) !== undefined;
export type OfficePlace = { in: 'work' } | { in: 'state'; sub: string | undefined; rest: string[] } | { in: 'unknown' };
export function officePlace(parts: readonly string[]): OfficePlace {
  let at = parts.indexOf(OFFICE);
  while (at >= 0) {
    const sub = parts[at + 1];
    const next = parts.indexOf(OFFICE, at + 1);
    if (sub === 'worktrees' && parts[at + 2] && (next < 0 || next === at + 3)) {
      if (next < 0) return { in: 'work' };
      at = next;
    } else if (sub === 'orchestrator' && next === at + 2) at = next;
    else return next < 0 ? { in: 'state', sub, rest: parts.slice(at + 2) } : { in: 'unknown' };
  }
  return { in: 'work' };
}
export function cardFolderAt(place: OfficePlace): string | undefined {
  if (place.in !== 'state' || place.sub !== CARDS || place.rest.length < 2) return undefined;
  const id = place.rest[0];
  return id && !id.startsWith('.') && place.rest.every((p) => p !== '..') ? id : undefined;
}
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
export function clearCardFolders(cwd: string): void {
  rmSync(cardsRoot(cwd), { recursive: true, force: true });
  try {
    rmdirSync(path.join(cwd, OFFICE));
  } catch {
    // something else is in it, or it's gone: it stays as it is
  }
}
