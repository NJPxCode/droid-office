import type http from 'node:http';
import type { Floor } from '../floor.js';
import { officePrompt, type OfficePrompts } from '../prompts.js';
import type { ClientMsg } from '../../shared/protocol.js';
import { workerMessageVars } from '../../shared/prompts.js';
import { MAX_ASSET_BYTES, MAX_HTML_BYTES, OWNER_AUTHOR, PINGED_KEY, findCard, parseEnvelope, pinged, readPoint, type Author, type Card, type Message } from '../../shared/whiteboard.js';
import { floorCardBases } from '../whiteboard/card-files.js';
import { pingEligibility } from '../../shared/whiteboard-ping.js';
import { renderInfo, renderStatus } from '../whiteboard.js';
import { deliverPress, freshPresses, type ButtonPress } from '../whiteboard-buttons.js';
import type { Client, SendTo } from './client.js';
import { readBytes, readUpload, send, sendSandboxed, serveCardFrom, str } from './http-utils.js';
function pingPreview(card: Card, since: number) {
  let latest: { thread: string; resolved: boolean; message: Message } | undefined;
  for (const thread of card.threads)
    for (const message of thread.messages) {
      if (message.author.kind !== 'owner' || message.stamp.author.kind !== 'owner' || message.stamp.rev <= since) continue;
      if (!latest || message.stamp.rev >= latest.message.stamp.rev) latest = { thread: thread.id, resolved: thread.resolved, message };
    }
  const line = (text: string) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const title = `Title: ${line(card.title)}`;
  if (!latest) return title;
  const body = Array.from(line(latest.message.text));
  return `${title}\nLatest unread comment (${latest.thread}/${latest.message.id}${latest.resolved ? ', resolved' : ''}): ${body.slice(0, 400).join('')}${body.length > 400 ? '…' : ''}`;
}
export function createWhiteboardRuntime({
  floors,
  cardBases,
  prompts,
  sendTo,
  warn,
  sees,
}: {
  floors: Map<string, Floor>;
  cardBases?: () => string[];
  prompts: OfficePrompts;
  sendTo: SendTo;
  warn(c: Client, error: string | undefined): void;
  sees(c: Client, workerId: string): boolean;
}) {
  const serveCard = (req: http.IncomingMessage, res: http.ServerResponse, rest: string) => serveCardFrom(req, res, floors, rest);
  const whiteboardRequest = async (req: http.IncomingMessage, res: http.ServerResponse, p: string, url: URL, floor: Floor | undefined, own: boolean) => {
    if (!floor) return send(res, 404, { error: 'No such floor' });
    const store = floor.whiteboard;
    const cardId = str(url.searchParams.get('card'), 64);
    const card = store.board.cards.find((x) => x.id === cardId);
    if (p === '/api/whiteboard/render/status' && req.method === 'GET') return send(res, 200, renderStatus(store.renderer, card, cardId));
    if (p === '/api/whiteboard/render' && req.method === 'GET') {
      const image = store.renderer.latest(cardId).image;
      if (!image) {
        const status = store.renderer.status();
        return status.available ? send(res, 404, { error: 'This card has no image yet', status: renderStatus(store.renderer, card, cardId) }) : send(res, 503, status);
      }
      const tile = Math.max(0, Math.floor(Number(url.searchParams.get('tile')) || 0));
      const body = url.searchParams.get('size') === 'thumb' ? (image.thumb ?? image.tiles[0]) : image.tiles[tile];
      if (!body) return send(res, 404, { error: `This image has ${image.tiles.length} tiles` });
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': String(body.length),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-whiteboard-rev': String(image.rev),
        'x-whiteboard-rendered-at': String(image.at),
        'x-whiteboard-age-ms': String(Math.max(0, Date.now() - image.at)),
        'x-whiteboard-current': card && renderStatus(store.renderer, card, cardId).image?.current ? '1' : '0',
        'x-whiteboard-tiles': String(image.tiles.length),
        'x-whiteboard-tile-height': String(image.tileHeight),
        'x-whiteboard-size': `${image.width}x${image.height}`,
      });
      return res.end(body);
    }
    if (p === '/api/whiteboard/file' && req.method === 'GET') {
      const got = store.cardFile(cardId, str(url.searchParams.get('hash'), 64));
      return got ? sendSandboxed(res, got.ref.mime, got.body, 'private, max-age=31536000, immutable') : send(res, 404, { error: 'This card holds no such file' });
    }
    if (p === '/api/whiteboard/blob') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST the file' }, { allow: 'POST' });
      if (!own) return send(res, 403, { error: 'Forbidden' });
      const body = await readUpload(req, res, MAX_ASSET_BYTES, `That file is too big for the Whiteboard (${MAX_ASSET_BYTES / 1024 / 1024} MB a file at most)`);
      if (!body) return;
      if (floors.get(floor.id) !== floor) return send(res, 404, { error: 'The floor closed' });
      return send(res, 200, store.stage(body, str(url.searchParams.get('mime') || req.headers['content-type'], 128) || 'application/octet-stream'));
    }
    if (p === '/api/whiteboard/linked-markdown') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST the Markdown' }, { allow: 'POST' });
      if (!own) return send(res, 403, { error: 'Forbidden' });
      let body: unknown;
      try {
        body = JSON.parse((await readBytes(req, MAX_HTML_BYTES * 2)).toString('utf8'));
      } catch (err) {
        return (err as Error).message === 'too large' ? send(res, 413, { error: 'That Markdown is too big for a card' }) : send(res, 400, { error: 'Send JSON { card, baseLink, baseHash, markdown }' });
      }
      const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      const base = (b.baseLink && typeof b.baseLink === 'object' ? b.baseLink : {}) as Record<string, unknown>;
      if (typeof b.card !== 'string' || typeof b.markdown !== 'string' || typeof b.baseHash !== 'string' || typeof base.path !== 'string' || !base.author || typeof base.author !== 'object')
        return send(res, 400, { error: 'Send JSON { card, baseLink: { path, author }, baseHash, markdown }' });
      if (floors.get(floor.id) !== floor) return send(res, 404, { error: 'The floor closed' });
      const out = store.writeLinkedMarkdown({ card: b.card, baseLink: { path: base.path, author: base.author as Author }, baseHash: b.baseHash, markdown: b.markdown }, floorCardBases(floor.dir, cardBases?.() ?? []));
      return send(res, out.status, out);
    }
    return send(res, 404, { error: 'Not found' });
  };
  const sendBoard = (c: Client, floor: Floor) => {
    const store = floor.whiteboard;
    let epoch = c.boards.get(floor.id);
    if (!epoch) c.boards.set(floor.id, (epoch = store.issueEpoch()));
    sendTo(c, { t: 'whiteboard', floor: floor.id, update: { kind: 'snapshot', board: store.board, epoch }, caps: store.allCaps(), renderer: store.renderer.status() });
    for (const card of store.board.cards) {
      const info = renderInfo(store.renderer, card, card.id);
      if (info) sendTo(c, { t: 'whiteboard.rendered', floor: floor.id, card: card.id, info });
    }
  };
  const pressButtons = (c: Client, floor: Floor, presses: ButtonPress[]) => {
    for (const press of presses) {
      const card = findCard(floor.whiteboard.board, press.card);
      if (!card || !pinged(card.state, press.name)) continue;
      const out = deliverPress(floor.whiteboard.board, press, floor.everyone(), floor.workers, floor.def.name, prompts, (id) => sees(c, id));
      if (out.ok) continue;
      void (floor.whiteboard.applyOffice([{ op: 'state.del', card: press.card, path: [PINGED_KEY, press.name] }]), warn(c, `“${press.ping.label || press.name}” didn't reach a worker: ${out.error}`));
    }
  };
  const applyBoard = (c: Client, floorId: string, raw: unknown, settle: (error?: string) => void = () => {}) => {
    const reject = (error: string) => void (settle(error), warn(c, error));
    const floor = floors.get(floorId);
    if (!floor) return reject('That floor is no longer in the building');
    const env = parseEnvelope(raw);
    if (typeof env === 'string') return reject(`The Whiteboard change was malformed: ${env}`);
    const presses = freshPresses(floor.whiteboard.board, env.ops);
    let out: ReturnType<typeof floor.whiteboard.apply>;
    try {
      out = floor.whiteboard.apply(env, OWNER_AUTHOR, 'window');
    } catch (err) {
      return console.error(`droid-office: the ${floor.def.name} Whiteboard couldn't be saved:`, err), reject(`The Whiteboard couldn't be saved: ${(err as Error).message}`);
    }
    const head = { epoch: env.epoch, seq: env.seq };
    if (out.kind === 'ack') {
      void (settle(out.duplicate ? 'Already applied' : undefined), sendTo(c, { t: 'whiteboard', floor: floor.id, update: { kind: 'ack', ...head, rev: out.rev } }));
      if (!out.duplicate) pressButtons(c, floor, presses);
    } else {
      settle(out.reason === 'expired' ? 'Expired' : out.error.message);
      sendTo(c, { t: 'whiteboard', floor: floor.id, update: out.reason === 'expired' ? { kind: 'rejected', ...head, reason: 'expired' } : { kind: 'rejected', ...head, reason: 'invalid', error: out.error } });
    }
  };
  const pingWorker = (c: Client, msg: Extract<ClientMsg, { t: 'whiteboard.ping' }>, settle: (error?: string) => void = () => {}) => {
    const id = str(msg.worker, 32);
    const reply = (ok: boolean, rest: { how?: 'type' | 'resume' | 'queue'; error?: string }) => (settle(ok ? undefined : (rest.error ?? 'Not pinged')), sendTo(c, { t: 'whiteboard.pinged', worker: id, ok, ...rest }));
    let floor: Floor | undefined;
    let info: ReturnType<Floor['everyone']>[number] | undefined;
    for (const f of floors.values())
      if ((info = f.everyone().find((w) => w.id === id))) {
        floor = f;
        break;
      }
    if (!floor || !info) return reply(false, { error: 'That worker is no longer in the office' });
    const can = pingEligibility(info);
    if (!can.ok) return reply(false, { error: can.reason });
    let text: string;
    if (msg.card === undefined) text = officePrompt(prompts, 'whiteboard.ping', { floor: floor.def.name });
    else {
      const board = floor.whiteboard.board;
      const card = msg.card?.floor === floor.id && findCard(board, msg.card.id);
      if (!card) return reply(false, { error: 'That card is no longer on this worker’s Whiteboard.' });
      text = officePrompt(prompts, 'whiteboard.cardPing', { card: card.id, ...workerMessageVars(pingPreview(card, readPoint(board, id, card.id))) });
    }
    const err = can.how === 'resume' ? floor.workers.resume(id, text) : can.how === 'queue' && floor.workers.notice(id, text) ? undefined : floor.workers.prompt(id, text, [], can.how === 'queue');
    return err ? reply(false, { error: `${info.name}: ${err}` }) : reply(true, { how: can.how });
  };
  return { serveCard, whiteboardRequest, sendBoard, applyBoard, pingWorker };
}
