import type http from 'node:http';
import path from 'node:path';
import type { Floor } from '../floor.js';
import type { Orchestrator } from '../orchestrator.js';
import type { WorkerThreadReader } from '../worker-thread.js';
import { sendDownload, type mountFactory } from '../factory/index.js';
import { OFFICE_SHELL_ID } from '../../shared/office-shell.js';
import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';
import { DROP_MAX_BYTES } from '../../shared/drops.js';
import { CHAT_ATTACHMENT_PATH, CHAT_BATCH_BYTES, CHAT_BATCH_MAX, CHAT_FILE_BYTES, CHAT_LIMITS_TEXT } from '../../shared/floor-chat.js';
import { UPLOAD_MAX_BYTES } from '../../shared/decor.js';
import { SEARCH_MAX, SEARCH_MIN, searchKey } from '../../shared/search.js';
import type { SearchResults } from '../../shared/protocol.js';
import { loopbackHost } from '../lan.js';
import { DROP_IMAGE_ID } from '../thread-images.js';
import { isPrivateMachinePath, ThreadWorkspace } from '../thread-workspace.js';
import { openTerminalFile, TerminalPaths } from '../terminal-paths.js';
import type { createWhiteboardRuntime } from './whiteboard.js';
import { imageIds, readBody, readBytes, readUpload, repoOf, send, sendSandboxed, str } from './http-utils.js';
const SEARCH_TERMINAL_HITS = 25;
const FLOOR_EXACT = new Set([CHAT_ATTACHMENT_PATH, '/api/term/drop', '/api/term/paths', '/api/term/path/open', '/api/term/file', '/api/prompt/image', '/api/decor/picture', '/api/changes/file']);
const FLOOR_GET = new Set(['/api/thread/image', '/api/thread/files', '/api/thread/file', '/api/jira/ticket', '/api/search']);
export const isFloorHttpPath = (p: string, method: string | undefined): boolean =>
  FLOOR_EXACT.has(p) || p.startsWith('/api/factory/') || p.startsWith('/api/docs') || p.startsWith('/api/whiteboard/') || (method === 'GET' && (FLOOR_GET.has(p) || p.startsWith('/api/gh/')));
type FloorHttpContext = {
  floors: Map<string, Floor>;
  orchestrator: Orchestrator;
  workerFloor(id: string): Floor | undefined;
  workerThreads: WorkerThreadReader;
  factory: ReturnType<typeof mountFactory>;
  whiteboardRequest: ReturnType<typeof createWhiteboardRuntime>['whiteboardRequest'];
  openFile?: typeof openTerminalFile;
};
export function createFloorHttp({ floors, orchestrator, workerFloor, workerThreads, factory, whiteboardRequest, openFile = openTerminalFile }: FloorHttpContext) {
  const threadWorkspace = new ThreadWorkspace();
  const terminalPaths = new TerminalPaths();
  const resolveThreadCwd = (workerId: string, floor: Floor | undefined) =>
    !workerId ? undefined : workerId === ORCHESTRATOR_ID ? orchestrator.cwd : (floor?.workers.agentFolder(workerId) ?? workerFloor(workerId)?.workers.agentFolder(workerId));
  const search = (q: string, floor: Floor | undefined): SearchResults => {
    q = q.slice(0, SEARCH_MAX);
    const needle = searchKey(q);
    if (needle.length < SEARCH_MIN) return { q, terminals: [], more: false };
    const shown = floor?.workers.search(needle, SEARCH_TERMINAL_HITS) ?? { hits: [], more: false };
    return { q, terminals: shown.hits, more: shown.more };
  };
  return async (req: http.IncomingMessage, res: http.ServerResponse, p: string, url: URL, ownRequest: () => boolean, ownPage: () => boolean = () => false, isOwner = false) => {
    const floor = floors.get(url.searchParams.get('floor') ?? '');
    if (p === CHAT_ATTACHMENT_PATH) {
      if (!floor) return send(res, 404, { error: 'No such floor' });
      if (req.method === 'POST') {
        if (!ownRequest()) return send(res, 403, { error: 'Forbidden' });
        const contentType = req.headers['content-type'] ?? '';
        const multipart = contentType.toLowerCase().startsWith('multipart/form-data;');
        const limit = multipart ? CHAT_BATCH_BYTES + 16 * 1024 : CHAT_FILE_BYTES;
        if (Number(req.headers['content-length']) > limit) return send(res, 413, { error: CHAT_LIMITS_TEXT });
        try {
          const result = await floor.chat.upload(async () => {
            const bytes = await readBytes(req, limit);
            if (!multipart) return floor.chat.stage([{ name: str(url.searchParams.get('name'), 256), bytes }]).attachments[0];
            const form = await new Request('http://localhost', { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(bytes) }).formData();
            const files = form.getAll('file').filter((item): item is File => item instanceof File);
            if (!files.length || files.length !== [...form].length) return null;
            if (files.length > CHAT_BATCH_MAX || files.some((f) => f.size > CHAT_FILE_BYTES) || files.reduce((n, f) => n + f.size, 0) > CHAT_BATCH_BYTES) return false;
            return floor.chat.stage(await Promise.all(files.map(async (file) => ({ name: str(file.name, 256), bytes: Buffer.from(await file.arrayBuffer()) }))));
          });
          if (result === undefined) return send(res, 429, { error: 'This floor is uploading other attachments. Try sending again.' });
          return result === null ? send(res, 400, { error: 'Choose at least one attachment.' }) : result === false ? send(res, 413, { error: CHAT_LIMITS_TEXT }) : send(res, 200, result);
        } catch {
          return send(res, 400, { error: 'Could not read the attachments.' });
        }
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'Use GET or POST' });
      const file = floor.chat.attachment(url.searchParams.get('id') ?? '');
      if (!file) return send(res, 404, { error: 'This attachment is no longer available.' });
      res.writeHead(200, {
        'content-type': file.type,
        'content-disposition': `${file.meta.image ? 'inline' : 'attachment'}; filename="${file.meta.name}"`,
        'content-length': file.bytes.length,
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
      });
      return res.end(file.bytes);
    }
    if (p === '/api/term/paths' || p === '/api/term/path/open' || p === '/api/term/file') {
      const preview = p === '/api/term/file';
      if (req.method !== (preview ? 'GET' : 'POST')) return send(res, 405, { error: preview ? 'Use GET' : 'Use POST' });
      if (!preview && !ownRequest()) return send(res, 403, { error: 'Forbidden' });
      const fetchSite = req.headers['sec-fetch-site'];
      if (preview && fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return send(res, 403, { error: 'Forbidden' });
      const workerId = str(url.searchParams.get('worker'), 32);
      const owner = workerId === ORCHESTRATOR_ID ? orchestrator.workers : (workerFloor(workerId)?.workers ?? floor?.workers);
      const base = workerId === OFFICE_SHELL_ID ? floor?.shell.terminalContext() : owner?.terminalContext(workerId);
      if (!base) return send(res, 404, { error: 'No local terminal workspace.' });
      const context = { ...base, root: workerId === ORCHESTRATOR_ID ? base.cwd : (workerFloor(workerId)?.def.dir ?? floor?.def.dir ?? base.cwd) };
      let candidates: string[];
      let cwdHint: unknown = url.searchParams.get('cwdHint');
      if (preview) candidates = [str(url.searchParams.get('path'), 4096)];
      else {
        let body: { paths?: unknown; cwdHint?: unknown };
        try {
          body = JSON.parse(await readBody(req, 64 * 1024));
        } catch (err) {
          return (err as Error).message === 'too large' ? send(res, 413, { error: 'That request is too large.' }) : send(res, 400, { error: 'Send JSON with paths.' });
        }
        if (!body || !Array.isArray(body.paths) || !body.paths.length || body.paths.length > 64 || body.paths.some((e) => typeof e !== 'string' || e.length > 4096)) return send(res, 400, { error: 'Send 1 to 64 file paths.' });
        void ((candidates = body.paths), (cwdHint = body.cwdHint));
      }
      if (p === '/api/term/path/open' && candidates.length !== 1) return send(res, 400, { error: 'Send exactly one file path to open.' });
      const ownerPage = ownPage() && loopbackHost(req.headers.host);
      const local = ownerPage && process.platform === 'darwin';
      if (p === '/api/term/path/open' && !local) return send(res, 403, { error: 'Host applications can be opened only from the office on its own Mac.' });
      const paths = await terminalPaths.resolve(context, candidates, { allowOutside: ownerPage, cwdHint: isOwner ? cwdHint : undefined });
      if (p === '/api/term/paths') return send(res, 200, { paths, local });
      const target = paths[0];
      if (!target) return send(res, 404, { error: 'File not found in the terminal workspace.' });
      if (p === '/api/term/path/open')
        try {
          const { revealed } = await openFile(target.path);
          return send(res, 200, revealed ? { ok: true, revealed: true } : { ok: true });
        } catch {
          return send(res, 500, { error: 'The default application could not open that file.' });
        }
      if (isPrivateMachinePath(target.path)) return send(res, 403, { error: 'Private files cannot be previewed.' });
      const [cwd, filename] = [path.dirname(target.path), path.basename(target.path)];
      if (url.searchParams.get('raw') === 'image') {
        const image = await threadWorkspace.readImage(cwd, filename);
        return 'error' in image ? send(res, image.status, { error: image.error }) : sendSandboxed(res, image.type, image.body);
      }
      const result = await threadWorkspace.readPreview(cwd, filename);
      return 'error' in result ? send(res, result.status, result) : send(res, 200, { ...result, path: target.displayPath ?? target.path });
    }
    if (p === '/api/thread/image' && req.method === 'GET') {
      const workerId = str(url.searchParams.get('worker'), 32);
      const id = str(url.searchParams.get('image'), 160);
      const owner = workerId === ORCHESTRATOR_ID ? orchestrator.workers : (floor?.workers ?? workerFloor(workerId)?.workers);
      const source = owner?.threadSession(workerId);
      const drop = DROP_IMAGE_ID.exec(id)?.[1];
      const image = !source ? undefined : drop ? owner?.dropPicture(workerId, drop) : await workerThreads.image(source, id);
      return image ? sendSandboxed(res, image.type, image.body, 'private, max-age=86400, immutable', false) : send(res, 404, { error: 'That picture is no longer in the conversation.' });
    }
    if ((p === '/api/thread/files' || p === '/api/thread/file') && req.method === 'GET') {
      const cwd = url.searchParams.has('worker') ? resolveThreadCwd(str(url.searchParams.get('worker'), 32), floor) : p === '/api/thread/files' ? floor?.dir : undefined;
      if (!cwd) return send(res, 404, { error: 'Workspace files are available only for local Droid workers.' });
      if (p === '/api/thread/files') {
        const r = await threadWorkspace.listFiles(cwd, str(url.searchParams.get('q'), 256));
        return 'error' in r ? send(res, r.status, { error: r.error }) : send(res, 200, r);
      }
      const relPath = str(url.searchParams.get('path'), 4096);
      if (url.searchParams.get('raw') === 'image') {
        const image = await threadWorkspace.readImage(cwd, relPath, { allowOutside: isOwner });
        return 'error' in image ? send(res, image.status, { error: image.error }) : sendSandboxed(res, image.type, image.body);
      }
      const r = await threadWorkspace.readPreview(cwd, relPath, { allowOutside: isOwner });
      return 'error' in r ? send(res, r.status, { error: r.error, ...(r.binary ? { binary: true } : {}) }) : send(res, 200, r);
    }
    if (p === '/api/term/drop') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
      if (!ownRequest()) return send(res, 403, { error: 'Forbidden' });
      const workerId = str(url.searchParams.get('worker'), 32);
      const mission = workerId === ORCHESTRATOR_ID;
      if (!floor && !mission) return send(res, 404, { error: 'No such floor' });
      const shellDrop = workerId === OFFICE_SHELL_ID;
      const target = mission ? orchestrator.workers : floor?.workers;
      if (!shellDrop && !target?.get(workerId)) return send(res, 404, { error: 'No such worker' });
      const body = await readUpload(req, res, DROP_MAX_BYTES, `That file is too big to drop into a terminal (${DROP_MAX_BYTES / 1024 / 1024} MB at most)`);
      if (!body) return;
      if (!mission && floor && floors.get(floor.id) !== floor) return send(res, 404, { error: 'The floor closed' });
      const [name, type] = [str(url.searchParams.get('name'), 256), str(req.headers['content-type'], 128)];
      try {
        const file = shellDrop ? floor?.shell.drop(name, type, body) : await target?.drop(workerId, name, type, body);
        return file ? send(res, 200, { path: file }) : send(res, 500, { error: 'The office could not keep that file' });
      } catch {
        return send(res, 502, { error: 'The office could not transfer that file to the SSH worker' });
      }
    }
    if (p === '/api/prompt/image') {
      if (req.method !== 'POST' && req.method !== 'DELETE') return send(res, 405, { error: 'Method not allowed' });
      if (!ownRequest()) return send(res, 403, { error: 'Forbidden' });
      const stage = url.searchParams.get('worker') === ORCHESTRATOR_ID ? orchestrator.workers : floor?.workers;
      if (!stage) return send(res, 404, { error: 'No such floor' });
      if (req.method === 'DELETE') return stage.unstage(imageIds([url.searchParams.get('id')])), send(res, 200, {});
      const body = await readUpload(req, res, DROP_MAX_BYTES, `That picture is too big to send with a prompt (${DROP_MAX_BYTES / 1024 / 1024} MB at most)`);
      if (!body) return;
      if (floor && stage === floor.workers && floors.get(floor.id) !== floor) return send(res, 404, { error: 'The floor closed' });
      const id = stage.stageImage(str(url.searchParams.get('name'), 256), body);
      return id ? send(res, 200, { id }) : send(res, 415, { error: 'Only PNG, JPEG, GIF and WebP pictures can be sent with a prompt' });
    }
    if (p === '/api/decor/picture') {
      if (!floor) return send(res, 404, { error: 'No such floor' });
      if (req.method === 'GET') {
        const r = await floor.decor.pictures.read(str(url.searchParams.get('name'), 128));
        return r ? sendSandboxed(res, r.type, r.body, 'private, max-age=31536000, immutable') : send(res, 404, { error: 'That picture is no longer kept on this floor' });
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'GET or POST' }, { allow: 'GET, POST' });
      if (!ownRequest()) return send(res, 403, { error: 'Forbidden' });
      const body = await readUpload(req, res, UPLOAD_MAX_BYTES, `That file is over ${UPLOAD_MAX_BYTES / 1024 / 1024} MB. Try a smaller copy of it.`);
      if (!body) return;
      const r = await floor.decor.pictures.save(body, str(url.searchParams.get('name'), 256));
      return 'error' in r ? send(res, r.status, { error: r.error }) : send(res, 200, r);
    }
    if (p === '/api/changes/file') {
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      const [workerId, file, side] = [str(url.searchParams.get('worker'), 32), str(url.searchParams.get('path'), 4096), url.searchParams.get('side')];
      if (!workerId || !file || (side !== 'old' && side !== 'new')) return send(res, 400, { error: 'Bad request' });
      if (!floor) return send(res, 404, { error: 'No such floor' });
      if (!floor.workers.get(workerId)) return send(res, 404, { error: 'No such worker' });
      const r = await floor.changes.file(workerId, file, side, repoOf(url.searchParams.get('repo')));
      return 'error' in r ? send(res, r.status, { error: r.error }) : sendSandboxed(res, r.type, r.body);
    }
    if (p.startsWith('/api/factory/')) {
      const r = await factory.registry.http(req.method ?? 'GET', p.slice('/api/factory'.length), url.searchParams, (limit) => readBody(req, limit), { trusted: ownRequest(), by: str(req.headers['x-droid-office-name'], 24) });
      return r.download ? sendDownload(res, r.download) : send(res, r.status, r.body);
    }
    if (p === '/api/jira/ticket' && req.method === 'GET') {
      if (!floor) return send(res, 404, { error: 'No such floor' });
      try {
        return send(res, 200, await floor.jira.detail(url.searchParams.get('key') ?? ''));
      } catch (err) {
        const status = (err as { status?: number }).status;
        return send(res, status === 400 || status === 403 || status === 404 ? status : 502, { error: (err as Error).message });
      }
    }
    if (p.startsWith('/api/docs')) {
      if (!floor) return send(res, 404, { error: 'No such floor' });
      if (p === '/api/docs/file' && req.method === 'PUT') {
        if (!ownRequest()) return send(res, 403, { error: 'Forbidden' });
        let body: { path?: unknown; text?: unknown; baseMtime?: unknown };
        try {
          body = JSON.parse(await readBody(req, 3 * 1024 * 1024));
        } catch (err) {
          return (err as Error).message === 'too large' ? send(res, 413, { error: 'That file is over 2 MB' }) : send(res, 400, { error: 'Bad JSON' });
        }
        const file = typeof body?.path === 'string' ? str(body.path, 4096) : '';
        const text = typeof body?.text === 'string' ? body.text : undefined;
        const baseMtime = typeof body?.baseMtime === 'number' && Number.isFinite(body.baseMtime) ? body.baseMtime : undefined;
        if (!file || text === undefined) return send(res, 400, { error: 'Bad request' });
        const r = await floor.docs.write(file, text, baseMtime);
        return 'error' in r ? send(res, r.status, { error: r.error, ...(r.mtime !== undefined ? { mtime: r.mtime } : {}) }) : send(res, 200, r);
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      if (p === '/api/docs') return send(res, 200, await floor.docs.list(url.searchParams.get('all') === '1'));
      if (p === '/api/docs/search') return send(res, 200, await floor.docs.search(str(url.searchParams.get('q'), 256), url.searchParams.get('all') !== '0'));
      const file = str(url.searchParams.get('path'), 4096);
      if (!file) return send(res, 400, { error: 'Bad request' });
      if (p === '/api/docs/file') {
        const r = await floor.docs.read(file);
        return 'error' in r ? send(res, r.status, { error: r.error }) : send(res, 200, r);
      }
      if (p === '/api/docs/picture') {
        const r = await floor.docs.picture(file);
        return 'error' in r ? send(res, r.status, { error: r.error }) : sendSandboxed(res, r.type, r.body);
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (p.startsWith('/api/whiteboard/')) return whiteboardRequest(req, res, p, url, floor, ownRequest());
    if (p === '/api/search' && req.method === 'GET') return send(res, 200, search(url.searchParams.get('q') ?? '', floor));
    if (p.startsWith('/api/gh/') && req.method === 'GET') {
      const n = Number(url.searchParams.get('number'));
      if (p !== '/api/gh/labels' && (!Number.isSafeInteger(n) || n <= 0)) return send(res, 400, { error: 'Bad number' });
      if (!floor) return send(res, 404, { error: 'No such floor' });
      try {
        if (p === '/api/gh/labels') return send(res, 200, await floor.board.repoLabels());
        if (p === '/api/gh/pull') return send(res, 200, await floor.board.pullDetail(n));
        if (p === '/api/gh/issue') return send(res, 200, await floor.board.issueDetail(n));
        if (p === '/api/gh/pull/diff') return res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }), res.end(await floor.board.pullDiff(n));
      } catch (err) {
        return send(res, 502, { error: (err as Error).message });
      }
      return send(res, 404, { error: 'Not found' });
    }
  };
}
