import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { extractMarkdownTitle } from '../../shared/whiteboard-markdown.js';
import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';
import { findCard, readerOf, type Anchor, type Board, type Card, type Op } from '../../shared/whiteboard.js';
import { formatImageLines, OfficeImageStore, type OfficeImageRef } from '../office-images.js';
import { floorNamed } from '../remote-office.js';
import type { WhiteboardStore } from '../whiteboard.js';
import { readBoard, workerAuthor } from '../whiteboard-agent.js';
import { cardFolder, ensureCardFolder } from '../whiteboard/card-files.js';
import { checkFileSource, inlineRefusal, sourceFields, type CheckedSource } from '../whiteboard/file-source.js';
import { cardDeepLink, enrichWhiteboardRead, floorDeepLink, mcpDeepLinkBase } from './deep-links.js';
import { initCard } from './whiteboard-init.js';
import { floorArg } from './team-events.js';
import { formatRead, printable } from './whiteboard-format.js';
import type { PresentResult } from '../server-runtime/whiteboard-present.js';
import { officeAccess, officeError, officeResult, ownFloor, record, type OfficeMcpCaller, type OfficeMcpDeps, type OfficeMcpServer } from './index.js';

export const instructions = `The Whiteboard holds reviewable screenshots, recordings, mockups, diagrams, plans, decisions, and forms (keep short answers in your terminal). Write Markdown, HTML, an image, a video, or a folder with entry in your card folder (office_whoami prints it; git ignores it). Use whiteboard_card source: {path}, then edit the file for live updates, or checkout for a card without an editable file. Prefer Markdown (theme: light frontmatter, buttons in wb-actions fences). Load whiteboard-guide for apps, custom HTML or Factory marks. Use stable data-wb-id anchors. Never put secrets in cards (the sandbox has network access).
For interactive tools use whiteboard_card action: "init", template: "app". Every save rebuilds. Test the successful build with action: "preview", card: id in a browser at 1280, 640 and 360 px; the 1280 px PNG isn't an interaction test. Read feedback with whiteboard_read (onlyChanged: true for unread only, peek: true without advancing reads).
After creating a card, name its title and id in your terminal. Use show: true on create/update for the 3D wall. Pass present: true on create or init (or action: "present" later) to request a pane without taking focus. Sent means dispatched, not opened. Don't present routine updates.
window.whiteboard API: state.get(path?), state.set([path,]val), state.merge([path,]obj), state.del(path), on('state'|'ready'|'mode'|'seek',fn), action(name,data?), card {id,title,author}, rendering (skip side effects when true). Plain inputs save to state.fields; data-wb-action buttons record state.actions[name]. Decision buttons that notify you need data-wb-ping="message" (e.g. <button data-wb-action="accept" data-wb-ping="Approved">Approve</button>): pressing types into the terminal of the worker whose file the card follows, sets state.pinged[name], and disables the button (data-wb-ping-state="ready"|"sent"|"unavailable") until re-armed via whiteboard_state del pinged.<name>.
Disk paths resolve against your working folder. You may also link another file you can read, such as a tracked docs/design.md. Board state lives in .droid-office/whiteboard/ (board.json, read-only blobs); change it only via whiteboard_* tools. SSH workers send inline html or markdown instead, since the office can't read their files.`;

// Each argument is one flat, closed object checked by the handler, never a union of closed objects: Droid validates
// Script tool calls with Ajv removeAdditional, which strips keys while trying each anyOf branch and empties the value.
const point = z.object({ x: z.number(), y: z.number() });
const anchor = z
  .object({
    on: z.string().optional().describe('A data-wb-id.'),
    selector: z.string().optional().describe('A CSS selector, instead of on.'),
    quote: z.string().optional().describe('Text inside the selected element.'),
    at: point.optional().describe('Page position, the fallback when the element is missing.'),
    offset: point.optional().describe('From the element top-left, with on or selector.'),
  })
  .strict();
const actionButton = z
  .object({
    action: z.string().describe('Action name recorded in state.actions.<action>.'),
    label: z.string().describe('Button words shown on the card.'),
    ping: z.string().optional().describe('Message typed into your terminal when the owner presses this button.'),
    primary: z.boolean().optional().describe('Style as the primary inverted Factory CTA.'),
  })
  .strict();
const source = z
  .object({
    path: z.string().optional().describe('The file or folder the card follows live, normally in your card folder: .md/.markdown, .html/.htm, an image, a video, or a folder.'),
    entry: z.string().optional().describe('With a folder: the page inside it, default index.html.'),
    caption: z.string().optional().describe('With an image or video: caption shown on the card.'),
    poster: z.string().optional().describe('With a video: poster image file.'),
    theme: z.enum(['dark', 'light']).optional().describe('With an image or video: dark (default) or light. Markdown sets theme: in its frontmatter.'),
    canvas: z.literal(true).optional().describe('Create only: a blank canvas.'),
    html: z.string().optional().describe('SSH workers only: inline HTML.'),
    markdown: z.string().optional().describe('SSH workers only: inline Markdown.'),
    actions: z.array(actionButton).optional().describe('SSH workers only, with markdown: buttons at the bottom of the document.'),
  })
  .strict();
type Source = z.infer<typeof source>;
/** What SSH workers send: inline content, since the office can't read their files. */
const INLINE = ['html', 'markdown', 'canvas'] as const;
type InlineKind = (typeof INLINE)[number];
const box = z.object({ x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional() });
const newId = (prefix: string) => `${prefix}-${randomBytes(5).toString('hex')}`;
const dotted = (value?: string) => (!value || value === '.' ? [] : value.split('.'));

/** Resolve relative disk sources against the caller's working folder, leaving package entries and URLs as given. */
function resolvePaths(ops: Record<string, unknown>[], cwd: string): Op[] {
  const absolute = (value: unknown) => (typeof value === 'string' ? path.resolve(cwd, value) : value);
  return ops.map((original) => {
    const op = { ...original };
    if (record(op.content) && record(op.content.load)) {
      const load = { ...op.content.load };
      for (const key of ['path', 'poster']) {
        if (key in load && load[key] !== undefined) load[key] = absolute(load[key]);
      }
      op.content = { ...op.content, load };
    }
    if (record(op.file) && typeof op.file.load === 'string') op.file = { ...op.file, load: absolute(op.file.load) };
    if (op.op === 'card.linkTo') {
      op.path = absolute(op.path);
      if (op.poster !== undefined) op.poster = absolute(op.poster);
    }
    return op as unknown as Op;
  });
}

function usesDisk(op: Record<string, unknown>): boolean {
  if (op.op === 'card.linkTo') return true;
  if (record(op.file) && typeof op.file.load === 'string') return true;
  const content = op.content;
  if (!record(content) || !record(content.load)) return false;
  const load = content.load;
  return Object.keys(load).some((key) => !['html', 'markdown', 'theme', 'actions', 'caption', 'title'].includes(key));
}

/**
 * Whether a floor worker or the Orchestrator may take over a card's healthy link: refused while the
 * worker who linked it is still around, unless the call says `takeover`.
 */
function takeoverProblem(card: Card | undefined, caller: OfficeMcpCaller, active: (id: string) => boolean, takeover: unknown): string | undefined {
  const link = card?.link;
  if (!card || link?.status !== 'ok' || link.author.kind !== 'worker' || link.author.id === caller.worker.id || takeover === true) return undefined;
  if (!active(link.author.id)) return undefined;
  return `Card "${card.id}" follows ${link.path}, which ${link.author.name} linked and still edits. Pass takeover: true to take it over (its buttons then tell you).`;
}

/**
 * The batch allowlist for every agent but SSH workers: content comes only from files, as live links.
 * `card.create` is a canvas or `content: { load: { path, … } }`; `card.linkTo` takes the same options;
 * `card.content` and `card.unlink` are refused. Everything else passes through.
 */
function fileOnlyProblem(ops: Record<string, unknown>[], board: Board, caller: OfficeMcpCaller, cwd: string, active: (id: string) => boolean): string | undefined {
  const folder = cardFolder(cwd, caller.worker.id);
  for (const [i, op] of ops.entries()) {
    const at = `Operation ${i} (${String(op.op)})`;
    if (op.op === 'card.create') {
      if (op.kind === 'canvas') {
        if (op.content !== undefined) return `${at}: a canvas has no content.`;
        continue;
      }
      const load = record(op.content) && record(op.content.load) ? op.content.load : undefined;
      if (!load || Object.keys(op.content as object).some((k) => k !== 'load')) return `${at}: ${inlineRefusal(folder)} In a batch that is content: {load: {path}}.`;
      const checked = checkFileSource(load, cwd, ['dir']);
      if (typeof checked === 'string') return `${at}: ${checked}`;
    } else if (op.op === 'card.content') {
      return `${at}: a card's content comes from its file. Edit the file it follows, relink it with card.linkTo, or use whiteboard_card action "checkout" to get an editable copy.`;
    } else if (op.op === 'card.unlink') {
      return `${at}: agent cards always follow a file. Relink it with card.linkTo instead.`;
    } else if (op.op === 'card.linkTo') {
      const { op: _op, card: _card, takeover, ...rest } = op;
      const checked = checkFileSource(rest, cwd, ['dir']);
      if (typeof checked === 'string') return `${at}: ${checked}`;
      const problem = takeoverProblem(typeof op.card === 'string' ? findCard(board, op.card) : undefined, caller, active, takeover);
      if (problem) return `${at}: ${problem}`;
    }
  }
  return undefined;
}

interface BoardFloor {
  id: string;
  name: string;
  dir: string;
  whiteboard: WhiteboardStore;
  /** Whether a worker is still around to own its links: on this floor, or the Orchestrator. */
  active(id: string): boolean;
}

function applyOnFloor(floor: BoardFloor, caller: OfficeMcpCaller, ops: Record<string, unknown>[], extra: Record<string, unknown> = {}, linkBase?: string) {
  if (caller.worker.ssh && ops.some(usesDisk)) return officeError('SSH workers can use inline Whiteboard content, but the office cannot read files from the remote checkout.');
  const store = floor.whiteboard;
  if (!caller.worker.ssh) {
    const problem = fileOnlyProblem(ops, store.board, caller, caller.cwd ?? floor.dir, floor.active);
    if (problem) return officeError(printable(problem));
  }
  const out = store.apply({ epoch: store.issueEpoch(), seq: 1, ops: resolvePaths(ops, caller.cwd ?? floor.dir) }, workerAuthor(caller.worker), 'agent');
  if (out.kind !== 'ack') return officeError(out.reason === 'invalid' ? printable(out.error.message) : 'The batch expired. Read the board before retrying.');
  const removed = ops.some((op) => op.op === 'card.rm');
  const deepLink = typeof extra.deepLink === 'string' ? extra.deepLink : !removed && typeof extra.card === 'string' ? cardDeepLink(extra.card, floor.id, linkBase) : undefined;
  return officeResult(`Done at revision ${out.rev}.${extra.card ? ` Card: ${extra.card}.` : ''}${extra.id ? ` Mark: ${extra.id}.` : ''}`, { ok: true, rev: out.rev, ...(deepLink ? { deepLink } : {}), ...extra });
}

function resolveBoardFloor(caller: OfficeMcpCaller, deps: OfficeMcpDeps, floorRef?: string): BoardFloor | string {
  const activeOn = (workers: { get(id: string): unknown }) => (id: string) => id === ORCHESTRATOR_ID || !!workers.get(id);
  if (!caller.building) {
    const own = ownFloor(caller);
    if (floorRef !== undefined) {
      const want = floorRef.trim();
      const matchesOwn = want === own.id || want.toLowerCase() === own.name.toLowerCase() || (path.isAbsolute(want) && path.resolve(want) === path.resolve(own.dir));
      if (!matchesOwn) return 'Floor workers can access only their own floor’s Whiteboard';
    }
    return { id: own.id, name: own.name, dir: own.dir, whiteboard: own.whiteboard, active: activeOn(own.workers) };
  }
  const all = deps.remote?.floors() ?? [];
  if (!all.length) return 'No floor is open.';
  const of = (f: (typeof all)[number]): BoardFloor => ({ id: f.id, name: f.def.name, dir: f.dir, whiteboard: f.whiteboard, active: activeOn(f.workers) });
  if (floorRef === undefined) {
    if (all.length === 1) return of(all[0]);
    return 'Name the floor whose Whiteboard to read or write: pass floor with an open floor’s id, name or path from office_floors.';
  }
  const named = floorNamed(all, floorRef);
  if (typeof named === 'string') return named;
  return of(named);
}

/** An SSH worker's inline source: html, markdown (with theme and actions) or canvas, as today. */
function inlineSourceOf(value: Source): { kind: InlineKind; load: Record<string, unknown> } | string {
  const fileKeys = (['path', 'entry', 'caption', 'poster'] as const).filter((key) => value[key] !== undefined);
  if (fileKeys.length) return 'SSH workers can use inline HTML, Markdown or canvas Whiteboard content; the office cannot read remote files.';
  const given = INLINE.filter((key) => value[key] !== undefined);
  if (given.length !== 1) return given.length ? `source takes exactly one of html, markdown or canvas, not ${given.join(' and ')}.` : 'source needs one of html, markdown or canvas, for example {"markdown": "# Plan\\n..."}.';
  const kind = given[0];
  if (value.theme !== undefined && kind !== 'markdown') return `theme goes with markdown, not ${kind}.`;
  if (value.actions !== undefined && kind !== 'markdown') return `actions goes with markdown, not ${kind}.`;
  const load: Record<string, unknown> = { [kind]: value[kind] };
  if (value.theme !== undefined) load.theme = value.theme;
  if (value.actions !== undefined) load.actions = value.actions;
  return { kind, load };
}

/** A file source's title when none is given: a Markdown file's H1, else the file or folder name. */
function fileTitle(s: CheckedSource): string {
  if (s.kind === 'markdown') {
    try {
      const h1 = extractMarkdownTitle(readFileSync(s.path, 'utf8'));
      if (h1) return h1;
    } catch {
      // loading reports a missing or unreadable file
    }
  }
  return s.kind === 'package' ? path.basename(s.path) : path.basename(s.path, path.extname(s.path));
}

function anchorProblem(value: z.infer<typeof anchor>): string | undefined {
  if (value.on !== undefined && value.selector !== undefined) return 'An anchor takes on or selector, not both.';
  if (value.on === undefined && value.selector === undefined) {
    if (!value.at) return 'An anchor needs on (a data-wb-id), selector or at {x,y}.';
    if (value.offset) return 'offset goes with on or selector; use at alone for a page position.';
  }
  if (value.quote !== undefined && value.selector === undefined) return 'quote goes with selector.';
  return undefined;
}

export function formatPresentLine(result: PresentResult | { status: 'pending' }, floorName: string): string {
  switch (result.status) {
    case 'sent':
      return `Present: sent — placement: ${result.placement}. This does not confirm app readiness or that the owner looked.`;
    case 'off':
      return result.reason === 'companion' ? 'Present: off — the web companion is turned off in Settings → Phone & web.' : 'Present: off — presenting is turned off in Settings → Subagents & visits (Workers can open cards beside you).';
    case 'no_companion':
      return `Present: no_companion — no owner web companion is open on floor "${floorName}".`;
    case 'suppressed':
      return result.scope === 'card' ? 'Present: suppressed — cooldown applied (this card was presented within the last 30 s).' : `Present: suppressed — cooldown applied (a card on "${floorName}" was presented within the last 10 s).`;
    case 'pending':
      return 'Present: pending — will present after the first good build completes.';
  }
}

function appendPresentResult(result: ReturnType<typeof officeResult>, present: PresentResult | { status: 'pending' }, floorName: string) {
  const line = formatPresentLine(present, floorName);
  const first = result.content[0];
  if (first?.type === 'text') first.text = `${first.text}\n${line}`;
  else result.content.push({ type: 'text', text: line });
  result.structuredContent = { ...(result.structuredContent as Record<string, unknown>), present: present.status, ...(present.status === 'sent' ? { placement: present.placement } : {}) };
  return result;
}

function anchorOf(value?: z.infer<typeof anchor>): Anchor {
  const fallback = value?.at ?? { x: 40, y: 40 };
  if (value?.on !== undefined || value?.selector !== undefined) {
    const target = value.on !== undefined ? { wbId: value.on } : { selector: value.selector, ...(value.quote === undefined ? {} : { quote: value.quote }) };
    return { kind: 'element', ...target, point: fallback, offset: value.offset ?? { x: 0, y: 0 } };
  }
  return { kind: 'point', point: fallback };
}

export function register(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  const imageStoreFor = (floorDir: string) => deps.images ?? deps.remote?.images ?? new OfficeImageStore(path.join(floorDir, '.droid-office'));
  const attachCardImages = (result: ReturnType<typeof officeResult>, floor: { dir: string; whiteboard: WhiteboardStore }, cardId: string, caller: OfficeMcpCaller) => {
    if (result.isError) return result;
    const found = findCard(floor.whiteboard.board, cardId);
    if (!found) return result;
    const store = imageStoreFor(floor.dir);
    const refs = store.withUrls(store.collectCardImages(floor.whiteboard, found), caller.remoteOrigin);
    if (!refs?.length) return result;
    result.structuredContent = { ...(result.structuredContent as Record<string, unknown>), images: refs };
    result.content.push({ type: 'text', text: printable(formatImageLines(refs).join('\n')) });
    return result;
  };
  server.tool(
    {
      name: 'whiteboard_read',
      description:
        'Read cards, feedback, build logs and your preview errors. Includes Markdown/HTML, state, marks, CHANGED pieces and downloadable image ids/URLs. Returned cards advance read points unless peek: true; failed reads do not. Use onlyChanged: true for unread updates. With png: true, cards without images stay unread.',
      inputSchema: z.object({
        floor: floorArg,
        cards: z.array(z.string()).optional().describe('Card ids; omit for whole board.'),
        onlyChanged: z.boolean().optional().describe('Return only cards and removals with unread changes since your last read.'),
        feedbackOnly: z.boolean().optional().describe('Only unread messages, changed marks and state fields, plus change summaries. Omit page source, assets and old discussion.'),
        peek: z.boolean().optional().describe('Inspect without advancing your read points.'),
        json: z.boolean().optional().describe('Format text output as JSON.'),
        png: z.boolean().optional().describe('Include PNG tiles with marks. App snapshots are static at 1280 px; use whiteboard_card action "preview" to test interactions.'),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    officeAccess.worker,
    async (args, caller, signal) => {
      const floor = resolveBoardFloor(caller, deps, args.floor);
      if (typeof floor === 'string') return officeError(floor);
      const out = await readBoard(floor.whiteboard, readerOf(workerAuthor(caller.worker)), { id: floor.id, name: floor.name }, { cards: args.cards, onlyChanged: args.onlyChanged, feedbackOnly: args.feedbackOnly, png: args.png, signal });
      const result = officeResult('');
      result.content = [];
      const pngs = new Map<string, string>();
      const cardImages = new Map<string, OfficeImageRef[]>();
      const store = imageStoreFor(floor.dir);
      for (const card of out.cards) {
        if (args.cards && card.link?.app) card.preview = server.previews.report(floor.whiteboard, caller.worker.id, card.id);
        const collected = store.collectCardImages(floor.whiteboard, card, card.png?.ok ? { pngTiles: card.png.tiles, pngRev: card.png.rev } : undefined);
        const refs = store.withUrls(collected, caller.remoteOrigin);
        if (refs?.length) cardImages.set(card.id, refs);
        if (!card.png?.ok) continue;
        const { tiles, ...metadata } = card.png;
        pngs.set(
          card.id,
          `${tiles.length} image tile(s), ${metadata.width}×${metadata.height}, revision ${metadata.rev}, ${metadata.ageMs}ms old; ${metadata.current ? 'current' : 'card changed since snapshot'}${metadata.capped ? `; cut off at ${metadata.capped.capPx}px` : ''}`,
        );
        tiles.forEach((data, index) => {
          const label = { type: 'text' as const, text: `${card.id}, PNG tile ${index + 1}/${tiles.length} (top to bottom).` };
          result.content.push(label, { type: 'image', data, mimeType: 'image/png' });
        });
      }
      // Do not duplicate base64 tiles in JSON text or structuredContent; expose clean {id, url} image references and deep links instead.
      const linkBase = mcpDeepLinkBase(deps);
      const enriched = enrichWhiteboardRead(out, linkBase);
      const structured = {
        ...enriched,
        cards: enriched.cards.map((card) => {
          const imgs = cardImages.get(card.id);
          const pngField = card.png?.ok ? { ...card.png, tiles: undefined, tileCount: card.png.tiles.length } : card.png;
          return {
            ...card,
            ...(pngField ? { png: pngField } : {}),
            ...(imgs?.length ? { images: imgs } : {}),
          };
        }),
      };
      const text = args.json ? JSON.stringify(structured, null, 2) : printable(formatRead(out, { now: Date.now(), full: !!args.cards, onlyChanged: args.onlyChanged, peek: args.peek, pngs, images: cardImages }));
      result.content.unshift({ type: 'text', text });
      result.structuredContent = structured;
      // Build the complete response before recording a read. Rendering failures stay unread.
      if (signal.aborted) return officeError('The read was cancelled before its result reached you, so nothing was marked read.');
      if (!args.peek) {
        const returned = out.returned.filter((id) => !args.png || !out.cards.some((card) => card.id === id && !card.png?.ok));
        if (returned.length) {
          const moved = applyOnFloor(floor, caller, [{ op: 'read', cards: returned, rev: out.rev }]);
          if (moved.isError) return moved;
        }
      }
      return result;
    },
  );
  server.tool(
    {
      name: 'whiteboard_card',
      description:
        'Create or edit a live file card. Init scaffolds an app or Markdown. Preview gives a private browser URL for testing a built app. Show selects the 3D wall; present requests a companion pane without focus (sent does not confirm opening). Update changes the title only. Checkout gives you an editable copy.',
      inputSchema: z.object({
        floor: floorArg,
        action: z.enum(['create', 'update', 'remove', 'show', 'checkout', 'init', 'preview', 'present']).describe('Preview: pass card after a successful app build. Present: request the existing card beside the owner.'),
        card: z.string().optional().describe('Card id (optional on create).'),
        title: z.string().optional(),
        source: source.optional().describe('Create only: {path, entry?, caption?, poster?, theme?} for a file or folder, or {canvas: true}.'),
        show: z.boolean().optional().describe('With create/update: select this card on the 3D wall in the same batch.'),
        grid: z.boolean().optional().describe('Show only: true selects the card grid (omit card).'),
        takeover: z.boolean().optional().describe('Checkout only: take over a card another active worker’s file still drives.'),
        template: z.enum(['app', 'markdown']).optional().describe('Init only: "app" copies a Vite, React and TypeScript app into your card folder and rebuilds the card after every save; "markdown" writes a Markdown file and links it.'),
        name: z.string().optional().describe('Init only: the folder or file name (default: a slug of the title).'),
        present: z.boolean().optional().describe('Create/init: request web companion placement, not a readiness check. App init queues until the first good build.'),
      }),
      annotations: { openWorldHint: false },
    },
    officeAccess.worker,
    async (args, caller) => {
      const floor = resolveBoardFloor(caller, deps, args.floor);
      if (typeof floor === 'string') return officeError(floor);
      const linkBase = mcpDeepLinkBase(deps);
      const apply = (ops: Record<string, unknown>[], extra: Record<string, unknown> = {}, base = linkBase) => applyOnFloor(floor, caller, ops, extra, base);
      if (args.present !== undefined && args.action !== 'create' && args.action !== 'init') {
        return officeError('present is only valid on create or init. Use action: "present" to present an existing card.');
      }
      const presentCard = async (cardId: string): Promise<PresentResult> => {
        if (deps.present) return deps.present({ id: floor.id, name: floor.name }, cardId, { id: caller.worker.id, name: caller.worker.name, color: caller.worker.color });
        return caller.settings.presentCards === false ? { status: 'off', reason: 'setting' } : { status: 'no_companion' };
      };
      const card = args.card ?? (args.action === 'create' || args.action === 'init' ? newId('c') : undefined);
      const cwd = caller.cwd ?? floor.dir;
      const ssh = !!caller.worker.ssh;
      if (args.action === 'show') {
        if (args.grid && card) return officeError('Choose a card or grid:true, not both.');
        return apply([{ op: 'show', selection: card ? { kind: 'card', id: card } : { kind: 'grid' } }], card ? { card, shown: true } : { deepLink: floorDeepLink(floor.id, linkBase) });
      }
      if (!card) return officeError('Give the card id. whiteboard_read lists cards.');
      if (args.action === 'preview') {
        if (ssh || caller.worker.remote || deps.remoteTransport || !deps.hookUrl) return officeError('App previews require a local worker or the local Orchestrator.');
        const worker = caller.worker.id;
        const preview = server.previews.open(floor.whiteboard, worker, card, deps.hookUrl, () => {
          if (!deps.settings().officeMcp || !floor.active(worker)) return false;
          return caller.building ? !!deps.remote?.floors().some((f) => f.whiteboard === floor.whiteboard) : deps.floor(worker)?.whiteboard === floor.whiteboard;
        });
        if (typeof preview === 'string') return officeError(preview);
        return officeResult(
          `Private preview for ${card}, build r${preview.contentRev}: ${preview.previewUrl}\nOpen locally within 10 minutes. Test at 1280, 640 and 360 px. Reload resets state. No live writes or pings; the app can still use the network. Read errors with whiteboard_read({cards:["${card}"],peek:true}). After editing, request a new preview.`,
          { ok: true, card, ...preview },
        );
      }
      if (args.action === 'remove') return apply([{ op: 'card.rm', card }], { card });
      if (args.action === 'present') {
        if (!findCard(floor.whiteboard.board, card)) return officeError(`Card ${card} does not exist on this floor.`);
        const rev = floor.whiteboard.board.rev;
        const deepLink = cardDeepLink(card, floor.id, linkBase);
        const res = officeResult(`Done at revision ${rev}. Card: ${card}.`, { ok: true, rev, card, ...(deepLink ? { deepLink } : {}) });
        return appendPresentResult(res, await presentCard(card), floor.name);
      }
      const presented = async (result: ReturnType<typeof officeResult>) => (args.present && !result.isError ? appendPresentResult(result, await presentCard(card), floor.name) : result);
      if (args.action === 'init') {
        return initCard({ ...args, card }, { floor, caller, cwd, apply, deepLink: (id) => cardDeepLink(id, floor.id, linkBase), presented, queuePresent: deps.queuePresent });
      }
      const showOp = args.show ? [{ op: 'show', selection: { kind: 'card', id: card } }] : [];
      const shown = args.show ? { shown: true } : {};
      if (args.action === 'checkout') {
        if (ssh) return officeError('Checkout writes files on this machine; SSH workers edit cards with inline content.');
        const target = findCard(floor.whiteboard.board, card);
        const problem = takeoverProblem(target, caller, floor.active, args.takeover);
        if (problem) return officeError(printable(problem));
        const out = floor.whiteboard.checkout(card, { folder: ensureCardFolder(cwd, caller.worker.id), actor: workerAuthor(caller.worker) });
        if (!out.ok) return officeError(printable(out.error));
        const lines = [out.noop ? `Card ${card} already follows ${out.path}.` : `Done at revision ${out.rev}. Card ${card} now follows ${out.path}.`, 'Edit that file to update the card.', ...out.notes];
        return officeResult(printable(lines.join('\n')), {
          ok: true,
          card,
          path: out.path,
          ...(out.rev ? { rev: out.rev } : {}),
          ...(out.noop ? { noop: true } : {}),
          ...(out.notes.length ? { notes: out.notes } : {}),
          deepLink: cardDeepLink(card, floor.id, linkBase),
        });
      }
      if (ssh) {
        const picked = args.source ? inlineSourceOf(args.source) : undefined;
        if (typeof picked === 'string') return officeError(picked);
        const content = picked && picked.kind !== 'canvas' ? { load: picked.load } : undefined;
        if (args.action === 'create') {
          const title = args.title !== undefined ? args.title.trim() : picked?.kind === 'markdown' ? (extractMarkdownTitle(String(picked.load.markdown)) ?? '') : '';
          if (!title || !picked) return officeError('Create needs a nonempty title and a source: html, markdown or canvas.');
          return attachCardImages(await presented(apply([{ op: 'card.create', card, title, kind: picked.kind === 'canvas' ? 'canvas' : 'html', ...(content ? { content } : {}) }, ...showOp], { card, ...shown })), floor, card, caller);
        }
        if (picked?.kind === 'canvas') return officeError('Update takes html or markdown; canvas is only for create.');
        const ops: Record<string, unknown>[] = [];
        if (args.title !== undefined) ops.push({ op: 'card.title', card, title: args.title.trim() });
        if (content) ops.push({ op: 'card.content', card, content });
        if (!ops.length) return officeError('Update needs a title or source.');
        return attachCardImages(apply([...ops, ...showOp], { card, ...shown }), floor, card, caller);
      }
      const folder = ensureCardFolder(cwd, caller.worker.id);
      if (args.action === 'update') {
        if (args.source) {
          const now = findCard(floor.whiteboard.board, card)?.link;
          return officeError(printable(now ? `Update changes the title only. Edit ${now.path} to change the card's content.` : `Update changes the title only. Use action "checkout" to get an editable file for this card.`));
        }
        if (args.title === undefined) return officeError('Update needs a title. To change the content, edit the file the card follows.');
        return attachCardImages(apply([{ op: 'card.title', card, title: args.title.trim() }, ...showOp], { card, ...shown }), floor, card, caller);
      }
      if (!args.source) return officeError(printable(`Create needs source: {path} for a file you wrote, or {canvas: true}. ${inlineRefusal(folder)}`));
      const { canvas, html, markdown, actions, ...fields } = args.source;
      if (html !== undefined || markdown !== undefined || actions !== undefined) return officeError(printable(inlineRefusal(folder)));
      if (canvas) {
        if (Object.values(fields).some((v) => v !== undefined)) return officeError('A canvas takes no path or render options.');
        const title = args.title?.trim();
        if (!title) return officeError('A canvas needs a nonempty title.');
        return presented(apply([{ op: 'card.create', card, title, kind: 'canvas' }, ...showOp], { card, ...shown }));
      }
      const checked = checkFileSource(fields, cwd);
      if (typeof checked === 'string') return officeError(printable(checked));
      const title = args.title?.trim() || fileTitle(checked);
      if (!title) return officeError('Create needs a nonempty title.');
      const result = apply([{ op: 'card.create', card, title, kind: 'html', content: { load: sourceFields(checked) } }, ...showOp], { card, path: checked.path, ...shown });
      if (!result.isError) {
        const created = await readBoard(floor.whiteboard, caller.worker.id, floor, { cards: [card] });
        const details = created.cards[0];
        const lines = [
          `File: ${checked.path}. Edit it to update the card; the owner's views update in place.`,
          ...(details?.content?.missing ?? []).map((missing) => `Not collected: ${missing.ref} (${missing.reason})`),
          ...(details?.link?.status === 'broken' ? [`The link is broken: ${details.link.reason}`] : []),
        ];
        result.content.push({ type: 'text', text: printable(lines.join('\n')) });
      }
      return attachCardImages(await presented(result), floor, card, caller);
    },
  );
  server.tool(
    {
      name: 'whiteboard_state',
      description:
        'Set, merge, or delete a dotted state path (e.g. fields.email, pinged.accept; omit for root). Merge recursively writes leaves and replaces arrays; same-leaf writes are last-writer-wins. Use whiteboard_read (with peek: true to leave read points unchanged) to read state.',
      inputSchema: z.object({
        floor: floorArg,
        card: z.string(),
        op: z.enum(['set', 'merge', 'del']),
        path: z.string().optional(),
        value: z.json().optional().describe('JSON value for set/merge (root set and merge require an object).'),
      }),
      annotations: { openWorldHint: false },
    },
    officeAccess.worker,
    (args, caller) => {
      const floor = resolveBoardFloor(caller, deps, args.floor);
      if (typeof floor === 'string') return officeError(floor);
      const linkBase = mcpDeepLinkBase(deps);
      const path = dotted(args.path);
      if (args.op !== 'del' && args.value === undefined) return officeError('Give a JSON value for set or merge.');
      return applyOnFloor(floor, caller, [{ op: `state.${args.op}`, card: args.card, path, ...(args.op === 'del' ? {} : { value: args.value }) }], { card: args.card }, linkBase);
    },
  );
  server.tool(
    {
      name: 'whiteboard_marks',
      description: 'Add or modify a comment thread (add/reply/edit/resolve/reopen/reattach/remove), sticky (add/edit/move/reattach/remove), or picture (add/file/move/reattach/remove) on a card.',
      inputSchema: z.object({
        floor: floorArg,
        card: z.string(),
        kind: z.enum(['comment', 'sticky', 'picture']),
        op: z.enum(['add', 'reply', 'edit', 'resolve', 'reopen', 'move', 'file', 'reattach', 'remove']),
        id: z.string().optional().describe('Existing mark id (generated on add).'),
        message: z.string().optional().describe('Comment message id for edit or single-message remove.'),
        text: z.string().optional().describe('Comment or sticky text.'),
        anchor: anchor.optional().describe('on (data-wb-id), selector (+ optional quote), or at {x,y} at 1280px width.'),
        box: box.optional().describe('Position x,y and/or size w,h.'),
        color: z.enum(['yellow', 'pink', 'blue', 'green', 'purple', 'orange']).optional(),
        file: z.string().optional().describe('Local image path for picture add/file.'),
      }),
      annotations: { openWorldHint: false },
    },
    officeAccess.worker,
    (args, caller) => {
      const floor = resolveBoardFloor(caller, deps, args.floor);
      if (typeof floor === 'string') return officeError(floor);
      const allowed = { comment: ['add', 'reply', 'edit', 'resolve', 'reopen', 'reattach', 'remove'], sticky: ['add', 'edit', 'move', 'reattach', 'remove'], picture: ['add', 'file', 'move', 'reattach', 'remove'] };
      if (!allowed[args.kind].includes(args.op)) return officeError(`${args.kind} supports ${allowed[args.kind].join(', ')}.`);
      if (args.op !== 'add' && !args.id) return officeError('Give the existing mark id. Read the card to find it.');
      if (args.op === 'reattach' && !args.anchor) return officeError('Reattach needs an anchor: on, selector or at.');
      const badAnchor = args.anchor && anchorProblem(args.anchor);
      if (badAnchor) return officeError(badAnchor);
      if (args.op === 'move' && !Object.keys(args.box ?? {}).length && !args.anchor?.at) return officeError('Move needs a box position/size or anchor.at.');
      if (args.kind === 'comment' && ['add', 'reply', 'edit'].includes(args.op) && !args.text?.trim()) return officeError('Give nonempty text for the comment.');
      if (args.kind === 'comment' && args.op === 'edit' && !args.message) return officeError('Editing a comment needs its message id.');
      if (args.kind === 'picture' && ['add', 'file'].includes(args.op) && !args.file) return officeError('Give the local picture file path.');
      const id = args.op === 'add' ? newId({ comment: 't', sticky: 's', picture: 'p' }[args.kind]) : args.id!;
      const op: Record<string, unknown> = { op: `${args.kind}.${args.op === 'remove' ? 'rm' : args.op}`, card: args.card, ...(args.kind === 'comment' ? { thread: id } : { id }) };
      if (args.text !== undefined) op.text = args.text;
      if (args.color !== undefined) op.color = args.color;
      if (args.op === 'add' || args.op === 'reattach') op.anchor = anchorOf(args.anchor);
      if (args.box !== undefined) op.box = args.box;
      if (args.op === 'move' && args.anchor?.at) op.box = { ...args.box, ...args.anchor.at };
      if (args.kind === 'picture' && args.file !== undefined) op.file = { load: args.file };
      if (args.kind === 'comment') {
        if (args.op === 'add' || args.op === 'reply') op.message = newId('m');
        else if (args.message !== undefined) op.message = args.message;
      }
      const out = applyOnFloor(floor, caller, [op], { card: args.card, id, ...(typeof op.message === 'string' ? { message: op.message } : {}) }, mcpDeepLinkBase(deps));
      return args.kind === 'picture' && (args.op === 'add' || args.op === 'file') ? attachCardImages(out, floor, args.card, caller) : out;
    },
  );
  server.tool(
    {
      name: 'whiteboard_apply',
      description: 'Apply an atomic batch of Whiteboard ops, all or nothing. See whiteboard_card / whiteboard_state / whiteboard_marks (or the whiteboard-guide skill) for op shapes.',
      inputSchema: z.object({ floor: floorArg, ops: z.array(z.record(z.string(), z.unknown())).describe('Ordered operations; any invalid op rejects the whole batch.') }),
      annotations: { openWorldHint: false },
    },
    officeAccess.worker,
    (args, caller) => {
      const floor = resolveBoardFloor(caller, deps, args.floor);
      return typeof floor === 'string' ? officeError(floor) : applyOnFloor(floor, caller, args.ops);
    },
  );
}
