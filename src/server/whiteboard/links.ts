import { lstatSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { findCard, jsonEqual, type Author, type Board, type CardLink, type Op } from '../../shared/whiteboard.js';
import { appSignature } from '../whiteboard-apps.js';
import { LoadError, loadLinkedFile, loadPackage, type Loaded } from '../whiteboard-assets.js';
import type { ApplyOutcome } from './storage.js';

/** How often a linked file is looked at, besides the watcher (which can miss a folder being deleted). */
const LINK_POLL_MS = 2000;
const LINK_DEBOUNCE_MS = 150;

interface PathWatch {
  watcher: FSWatcher;
  ino: bigint;
  recursive: boolean;
}

/** The files a link watches and what they looked like, so a poll can tell when they changed. */
interface LinkWatch {
  card: string;
  link: CardLink;
  files: string[];
  sig: string;
  watchers: Map<string, PathWatch>;
  timer?: NodeJS.Timeout;
  verifyTimer?: NodeJS.Timeout;
  /** The next check reads the files even when they look unchanged (a title the page bakes in changed). */
  force?: boolean;
}

export interface InitialLinkState {
  files: string[];
  sig: string;
}

export interface LinkWatcherHost {
  getBoard(): Board;
  applyOffice(ops: Op[], actor?: Author, blobs?: Map<string, Buffer>): ApplyOutcome;
  linkPollMs?: number;
  linkDebounceMs?: number;
  /** An app link's folder may have changed (`force`: look even if the signature didn't move): the app builder decides whether to build. */
  appChanged?(card: string, force: boolean): void;
}

/** What a load read and what it would read if it appeared: the files a link's signature and watchers cover. */
export function watchedFiles(loaded: Pick<Loaded, 'files' | 'watch'>): string[] {
  return [...new Set([...loaded.files, ...(loaded.watch ?? [])])];
}

/** What the linked files look like now, cheaply: sizes, times and inodes (a folder link walks the folder). */
export function signatureFor(link: CardLink, files: string[]): string {
  if (link.app) return appSignature(link.path, 'poll');
  const parts: string[] = [];
  const stat = (f: string) => {
    try {
      const s = statSync(f, { bigint: true });
      return `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`;
    } catch {
      return '-';
    }
  };
  if (link.dir) {
    // Every entry loadPackage reads, at any depth; like it, a symlinked folder is an entry, not walked.
    const walk = (d: string) => {
      let names: string[];
      try {
        names = readdirSync(d).sort();
      } catch {
        parts.push(`${d}:-`);
        return;
      }
      for (const n of names) {
        if (n.startsWith('.') || n === 'node_modules') continue;
        const f = path.join(d, n);
        parts.push(`${f}:${stat(f)}`);
        try {
          if (lstatSync(f).isDirectory()) walk(f);
        } catch {
          // gone meanwhile
        }
      }
    };
    walk(link.path);
  } else for (const f of [...files].sort()) parts.push(`${f}:${stat(f)}`);
  return parts.join('|');
}

/**
 * The signature a read settles on: what the files looked like just before it (`before`, taken over
 * `known`), when the read used exactly those files. A change during or after the read then differs from
 * it, so another read follows. A read that found files it hadn't looked at first settles on nothing
 * (`''`), and the next read, which looks at them first, can settle.
 */
export function settledSignature(link: CardLink, known: readonly string[], before: string, read: readonly string[]): string {
  if (link.dir) return before;
  const want = new Set(known);
  const got = new Set(read);
  return want.size === got.size && [...got].every((f) => want.has(f)) ? before : '';
}

/** Keeps linked cards in sync with their files on disk via fs watchers and periodic stat polling. */
export class LinkWatcher {
  private readonly links = new Map<string, LinkWatch>();
  private poll?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly host: LinkWatcherHost) {}

  /** Watchers for every linked card on the board, and none for the rest. `check`: look at each file now. */
  sync(check: boolean, initial?: ReadonlyMap<string, InitialLinkState>): void {
    if (this.stopped) return;
    const board = this.host.getBoard();
    const linked = new Map(board.cards.filter((c) => c.link).map((c) => [c.id, c]));
    for (const [id, w] of this.links) {
      const card = linked.get(id);
      if (!card || card.link!.path !== w.link.path || !!card.link!.dir !== !!w.link.dir) {
        this.unwatch(w);
        this.links.delete(id);
      } else {
        w.link = card.link!;
        const fresh = initial?.get(id);
        if (fresh) {
          w.files = fresh.files;
          w.sig = fresh.sig;
          this.rewatch(w);
          if (this.signature(w) !== w.sig) this.schedule(w);
        }
      }
    }
    for (const [id, card] of linked) {
      let w = this.links.get(id);
      if (!w) {
        w = { card: id, link: card.link!, files: [], sig: '', watchers: new Map() };
        this.links.set(id, w);
        if (check) this.checkLink(w, true);
        else {
          const fresh = initial?.get(id);
          w.files = fresh?.files ?? this.linkFiles(w);
          w.sig = fresh?.sig ?? this.signature(w);
          this.rewatch(w);
          if (this.signature(w) !== w.sig) this.schedule(w);
        }
      } else if (check) {
        this.checkLink(w, true);
      }
    }
    this.syncPoll();
  }

  /** Reads a card's link again soon even if its files look unchanged: its title, which generated pages show, changed. */
  recheck(cardId: string): void {
    const w = this.links.get(cardId);
    if (!w || this.stopped) return;
    w.force = true;
    this.schedule(w);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.poll);
    this.poll = undefined;
    for (const w of this.links.values()) this.unwatch(w);
    this.links.clear();
  }

  private syncPoll(): void {
    if (this.stopped || !this.links.size) {
      if (this.poll) {
        clearInterval(this.poll);
        this.poll = undefined;
      }
      return;
    }
    if (!this.poll) {
      const ms = this.host.linkPollMs ?? LINK_POLL_MS;
      this.poll = setInterval(() => this.pollLinks(), ms);
      this.poll.unref?.();
    }
  }

  /** The files a link reads: a page and its collected assets, or a whole folder. */
  private linkFiles(w: LinkWatch): string[] {
    if (w.link.dir) return [w.link.path];
    const card = findCard(this.host.getBoard(), w.card);
    const root = path.dirname(w.link.path);
    const generated = card?.content?.format && card.content.format !== 'html';
    const assets = Object.keys(card?.content?.files ?? {})
      .filter((rel) => !generated || (rel !== 'index.html' && rel !== 'document.md' && !/^(?:image|video|poster)\.[a-z0-9]+$/i.test(rel)))
      .map((rel) => path.join(root, ...rel.split('/')));
    const poster = w.link.render?.poster;
    return [...new Set([w.link.path, ...assets, ...(poster ? [poster] : [])])];
  }

  private signature(w: LinkWatch): string {
    return signatureFor(w.link, w.files);
  }

  private pollLinks(): void {
    for (const w of this.links.values()) {
      const sig = this.signature(w);
      if (sig === w.sig) continue;
      if (w.link.app) w.sig = sig;
      this.schedule(w);
    }
  }

  private schedule(w: LinkWatch): void {
    // App folders are built, not loaded; the builder settles its own changes.
    if (w.link.app) {
      this.host.appChanged?.(w.card, false);
      return;
    }
    clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      w.timer = undefined;
      if (this.links.get(w.card) === w) this.checkLink(w);
    }, this.host.linkDebounceMs ?? LINK_DEBOUNCE_MS);
    w.timer.unref?.();
  }

  /**
   * Reads a link's files again: its card takes what changed, or shows the link broken (and recovers by
   * itself). Files that look as they did at the last settled read cost a stat, not a load, unless
   * `force`. A read settles on how its files looked before it read them (settledSignature), so a save
   * during or just after the read is read again.
   */
  private checkLink(w: LinkWatch, force = false): void {
    const card = findCard(this.host.getBoard(), w.card);
    if (!card?.link) return;
    const link = card.link;
    if (link.app) {
      w.force = false;
      w.link = link;
      w.files = [link.path];
      w.sig = signatureFor(link, w.files);
      this.rewatch(w);
      this.host.appChanged?.(card.id, true);
      return;
    }
    force = force || !!w.force;
    w.force = false;
    const known = w.files.length ? w.files : this.linkFiles(w);
    const before = signatureFor(link, known);
    if (!force && w.sig && before === w.sig) return;
    let loaded: Loaded | undefined;
    let why: string | undefined;
    try {
      loaded = link.dir ? loadPackage(link.path, card.content?.entry ?? 'index.html') : loadLinkedFile(link.path, card.title, link.render);
    } catch (e) {
      why = e instanceof LoadError ? e.message : `${link.path} can't be read: ${(e as Error).message}`;
    }
    // A failed read keeps watching the link, what it read last, and an explicit poster, so it recovers when any comes back.
    const files = loaded ? watchedFiles(loaded) : [...new Set([link.path, ...known, ...(link.render?.poster ? [link.render.poster] : [])])];
    const readSig = settledSignature(link, known, before, files);
    if (loaded) {
      const ops: Op[] = [];
      if (!card.content || !jsonEqual(card.content, loaded.content)) ops.push({ op: 'card.content', card: card.id, content: loaded.content, viaLink: true });
      if (link.status !== 'ok') {
        const { reason: _reason, ...healthy } = link;
        ops.push({ op: 'card.link', card: card.id, link: { ...healthy, status: 'ok' } });
      }
      if (ops.length) {
        const r = this.host.applyOffice(ops, link.author, loaded.blobs);
        if (r.kind === 'rejected' && r.reason === 'invalid') why = `the file changed, but the card can't take it: ${r.error.reason}`;
      }
    }
    if (why && (link.status !== 'broken' || link.reason !== why)) this.host.applyOffice([{ op: 'card.link', card: card.id, link: { ...link, status: 'broken', reason: why.slice(0, 500) } }], link.author);
    const now = this.links.get(card.id);
    if (now !== w) return;
    w.link = findCard(this.host.getBoard(), card.id)?.link ?? link;
    w.files = files;
    w.sig = readSig;
    this.rewatch(w);
    if (!w.sig || this.signature(w) !== w.sig) this.schedule(w);
  }

  /**
   * fs watchers on both the linked files (for file-level in-place edits) and their folders (for atomic
   * renames, deletions and new files). Existing watchers on unchanged inodes stay open so checkLink
   * never opens a blind spot while FSEvents re-registers.
   */
  private rewatch(w: LinkWatch): void {
    const want = new Map<string, boolean>();
    if (w.link.dir) {
      want.set(w.link.path, true);
      for (const f of w.files.slice(0, 32)) if (f !== w.link.path) want.set(f, false);
    } else {
      for (const f of w.files) want.set(path.dirname(f), false);
      for (const f of w.files.slice(0, 32)) want.set(f, false);
    }
    for (const [target, cur] of w.watchers) {
      if (want.get(target) !== cur.recursive) {
        cur.watcher.close();
        w.watchers.delete(target);
      }
    }
    let added = false;
    for (const [target, recursive] of want) {
      let ino: bigint;
      try {
        ino = statSync(target, { bigint: true }).ino;
      } catch {
        const old = w.watchers.get(target);
        if (old) {
          old.watcher.close();
          w.watchers.delete(target);
        }
        continue;
      }
      const existing = w.watchers.get(target);
      if (existing && existing.ino === ino) continue;
      existing?.watcher.close();
      w.watchers.delete(target);
      try {
        const watcher = watch(target, { persistent: false, recursive }, () => this.schedule(w));
        const entry: PathWatch = { watcher, ino, recursive };
        watcher.on('error', () => {
          watcher.close();
          if (w.watchers.get(target) === entry) w.watchers.delete(target);
        });
        w.watchers.set(target, entry);
        added = true;
      } catch {
        // gone meanwhile: the folder watcher or poll notices when it's back
      }
    }
    if (added) {
      // On macOS, libuv registers FSEventStreams asynchronously with SinceNow on a background thread;
      // re-check the stat signature once after startup so an immediate in-place edit never waits for poll.
      clearTimeout(w.verifyTimer);
      w.verifyTimer = setTimeout(() => {
        w.verifyTimer = undefined;
        if (this.links.get(w.card) === w && !w.timer && this.signature(w) !== w.sig) this.checkLink(w);
      }, this.host.linkDebounceMs ?? LINK_DEBOUNCE_MS);
      w.verifyTimer.unref?.();
    }
  }

  private unwatch(w: LinkWatch): void {
    clearTimeout(w.timer);
    clearTimeout(w.verifyTimer);
    for (const x of w.watchers.values()) x.watcher.close();
    w.watchers.clear();
  }
}
