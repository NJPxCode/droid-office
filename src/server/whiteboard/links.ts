import { lstatSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { findCard, jsonEqual, type Author, type Board, type CardLink, type Op } from '../../shared/whiteboard.js';
import { appSignature } from '../whiteboard-apps.js';
import { LoadError, loadLinkedFile, loadPackage, type Loaded } from '../whiteboard-assets.js';
import type { ApplyOutcome } from './storage.js';
const LINK_POLL_MS = 2000;
const LINK_DEBOUNCE_MS = 150;
type PathWatch = { watcher: FSWatcher; ino: bigint; recursive: boolean };
type LinkWatch = { card: string; link: CardLink; files: string[]; sig: string; watchers: Map<string, PathWatch>; timer?: NodeJS.Timeout; verifyTimer?: NodeJS.Timeout; force?: boolean };
export type InitialLinkState = { files: string[]; sig: string };
export type LinkWatcherHost = { getBoard(): Board; applyOffice(ops: Op[], actor?: Author, blobs?: Map<string, Buffer>): ApplyOutcome; linkPollMs?: number; linkDebounceMs?: number; appChanged?(card: string, force: boolean): void };
export const watchedFiles = (loaded: Pick<Loaded, 'files' | 'watch'>): string[] => [...new Set([...loaded.files, ...(loaded.watch ?? [])])];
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
export function settledSignature(link: CardLink, known: readonly string[], before: string, read: readonly string[]): string {
  if (link.dir) return before;
  const want = new Set(known);
  const got = new Set(read);
  return want.size === got.size && [...got].every((f) => want.has(f)) ? before : '';
}
export class LinkWatcher {
  private readonly links = new Map<string, LinkWatch>();
  private poll?: NodeJS.Timeout;
  private stopped = false;
  constructor(private readonly host: LinkWatcherHost) {}
  sync(check: boolean, initial?: ReadonlyMap<string, InitialLinkState>): void {
    if (this.stopped) return;
    const board = this.host.getBoard();
    const linked = new Map(board.cards.filter((c) => c.link).map((c) => [c.id, c]));
    for (const [id, w] of this.links) {
      const card = linked.get(id);
      if (!card || card.link!.path !== w.link.path || !!card.link!.dir !== !!w.link.dir) void (this.unwatch(w), this.links.delete(id));
      else {
        w.link = card.link!;
        const fresh = initial?.get(id);
        if (fresh) {
          void ((w.files = fresh.files), (w.sig = fresh.sig), this.rewatch(w));
          if (this.signature(w) !== w.sig) this.schedule(w);
        }
      }
    }
    for (const [id, card] of linked) {
      let w = this.links.get(id);
      if (!w) {
        void ((w = { card: id, link: card.link!, files: [], sig: '', watchers: new Map() }), this.links.set(id, w));
        if (check) this.checkLink(w, true);
        else {
          const fresh = initial?.get(id);
          void ((w.files = fresh?.files ?? this.linkFiles(w)), (w.sig = fresh?.sig ?? this.signature(w)), this.rewatch(w));
          if (this.signature(w) !== w.sig) this.schedule(w);
        }
      } else if (check) this.checkLink(w, true);
    }
    this.syncPoll();
  }
  recheck(cardId: string): void {
    const w = this.links.get(cardId);
    if (!w || this.stopped) return;
    void ((w.force = true), this.schedule(w));
  }
  stop(): void {
    void ((this.stopped = true), clearInterval(this.poll), (this.poll = undefined));
    for (const w of this.links.values()) this.unwatch(w);
    this.links.clear();
  }
  private syncPoll(): void {
    if (this.stopped || !this.links.size) {
      if (this.poll) void (clearInterval(this.poll), (this.poll = undefined));
      return;
    }
    if (!this.poll) {
      const ms = this.host.linkPollMs ?? LINK_POLL_MS;
      void ((this.poll = setInterval(() => this.pollLinks(), ms)), this.poll.unref?.());
    }
  }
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
    if (w.link.app) {
      this.host.appChanged?.(w.card, false);
      return;
    }
    void (clearTimeout(w.timer),
    (w.timer = setTimeout(() => {
      w.timer = undefined;
      if (this.links.get(w.card) === w) this.checkLink(w);
    }, this.host.linkDebounceMs ?? LINK_DEBOUNCE_MS)),
    w.timer.unref?.());
  }
  private checkLink(w: LinkWatch, force = false): void {
    const card = findCard(this.host.getBoard(), w.card);
    if (!card?.link) return;
    const link = card.link;
    if (link.app) {
      void ((w.force = false), (w.link = link), (w.files = [link.path]), (w.sig = signatureFor(link, w.files)), this.rewatch(w), this.host.appChanged?.(card.id, true));
      return;
    }
    void ((force = force || !!w.force), (w.force = false));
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
    void ((w.link = findCard(this.host.getBoard(), card.id)?.link ?? link), (w.files = files), (w.sig = readSig), this.rewatch(w));
    if (!w.sig || this.signature(w) !== w.sig) this.schedule(w);
  }
  private rewatch(w: LinkWatch): void {
    const want = new Map<string, boolean>();
    if (w.link.dir) {
      want.set(w.link.path, true);
      for (const f of w.files.slice(0, 32)) if (f !== w.link.path) want.set(f, false);
    } else {
      for (const f of w.files) want.set(path.dirname(f), false);
      for (const f of w.files.slice(0, 32)) want.set(f, false);
    }
    for (const [target, cur] of w.watchers) if (want.get(target) !== cur.recursive) void (cur.watcher.close(), w.watchers.delete(target));
    let added = false;
    for (const [target, recursive] of want) {
      let ino: bigint;
      try {
        ino = statSync(target, { bigint: true }).ino;
      } catch {
        const old = w.watchers.get(target);
        if (old) void (old.watcher.close(), w.watchers.delete(target));
        continue;
      }
      const existing = w.watchers.get(target);
      if (existing && existing.ino === ino) continue;
      void (existing?.watcher.close(), w.watchers.delete(target));
      try {
        const watcher = watch(target, { persistent: false, recursive }, () => this.schedule(w));
        const entry: PathWatch = { watcher, ino, recursive };
        void (watcher.on('error', () => {
          watcher.close();
          if (w.watchers.get(target) === entry) w.watchers.delete(target);
        }),
        w.watchers.set(target, entry),
        (added = true));
      } catch {
        // gone meanwhile: the folder watcher or poll notices when it's back
      }
    }
    if (added) {
      clearTimeout(w.verifyTimer);
      w.verifyTimer = setTimeout(() => {
        w.verifyTimer = undefined;
        if (this.links.get(w.card) === w && !w.timer && this.signature(w) !== w.sig) this.checkLink(w);
      }, this.host.linkDebounceMs ?? LINK_DEBOUNCE_MS);
      w.verifyTimer.unref?.();
    }
  }
  private unwatch(w: LinkWatch): void {
    void (clearTimeout(w.timer), clearTimeout(w.verifyTimer));
    for (const x of w.watchers.values()) x.watcher.close();
    w.watchers.clear();
  }
}
