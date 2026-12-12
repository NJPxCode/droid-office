// whiteboard_card { action: "init" } (docs/whiteboard.md, "App cards"): a card started from a template in
// the caller's card folder. `app` copies the Vite, React and TypeScript template and builds it after
// every settled save; `markdown` writes a Markdown file and links it like `create`.

import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';
import { AppError, initMarkdown } from '../whiteboard-apps.js';
import type { WhiteboardStore } from '../whiteboard.js';
import { workerAuthor } from '../whiteboard-agent.js';
import { ensureCardFolder } from '../whiteboard/card-files.js';
import { checkFileSource, sourceFields } from '../whiteboard/file-source.js';
import { officeError, officeResult, type OfficeMcpCaller } from './index.js';
import { printable } from './whiteboard-format.js';

export interface InitArgs {
  card: string;
  template?: 'app' | 'markdown';
  title?: string;
  name?: string;
  present?: boolean;
  show?: boolean;
}

export interface InitContext {
  floor: { id: string; name: string; whiteboard: WhiteboardStore };
  caller: OfficeMcpCaller;
  cwd: string;
  apply: (ops: Record<string, unknown>[], extra?: Record<string, unknown>) => ReturnType<typeof officeResult>;
  deepLink: (card: string) => string | undefined;
  /** Presents a created card at once when the call asked for it (`present: true`), adding its status line. */
  presented?: (result: ReturnType<typeof officeResult>) => Promise<ReturnType<typeof officeResult>>;
  /** Holds a present until the app's first good build; absent when presenting isn't wired. */
  queuePresent?: (floor: { id: string; name: string }, card: string, caller: { id: string; name: string; color: string }) => void;
}

/** Why this caller can't start a card from a template, or undefined. */
function initRefusal(caller: OfficeMcpCaller): string | undefined {
  if (caller.worker.ssh) return 'SSH workers can’t start template cards: the office writes and builds them on this machine. Send inline html or markdown instead.';
  if (caller.building && (caller.worker.id !== ORCHESTRATOR_ID || caller.worker.remote)) return 'External bots can’t start template cards.';
  return undefined;
}

export async function initCard(args: InitArgs, ctx: InitContext): Promise<ReturnType<typeof officeResult>> {
  const { caller, floor, cwd } = ctx;
  const refused = initRefusal(caller);
  if (refused) return officeError(refused);
  if (!args.template) return officeError('Init needs template: "app" (a Vite, React and TypeScript app the office builds) or "markdown".');
  const title = args.title?.trim();
  if (!title) return officeError('Init needs a nonempty title.');
  const folder = ensureCardFolder(cwd, caller.worker.id);
  const author = workerAuthor(caller.worker);
  if (args.template === 'markdown') {
    let file: string;
    try {
      file = initMarkdown(folder, title, args.name);
    } catch (e) {
      return officeError(printable(e instanceof AppError ? e.message : `Couldn't write the Markdown file: ${(e as Error).message}`));
    }
    const checked = checkFileSource({ path: file }, cwd);
    if (typeof checked === 'string') return officeError(printable(checked));
    const show = args.show ? [{ op: 'show', selection: { kind: 'card', id: args.card } }] : [];
    const result = ctx.apply([{ op: 'card.create', card: args.card, title, kind: 'html', content: { load: sourceFields(checked) } }, ...show], { card: args.card, path: file, ...(args.show ? { shown: true } : {}) });
    if (result.isError) return result;
    result.content.push({ type: 'text', text: printable(`File: ${file}. Edit it to update the card; the owner's views update in place.`) });
    return ctx.presented ? ctx.presented(result) : result;
  }
  let made: { dir: string; files: string[] };
  try {
    made = await floor.whiteboard.apps.init({ card: args.card, title, folder, name: args.name, author });
  } catch (e) {
    return officeError(printable(e instanceof AppError ? e.message : `Couldn't start the app card: ${(e as Error).message}`));
  }
  if (args.show) ctx.apply([{ op: 'show', selection: { kind: 'card', id: args.card } }]);
  let present: 'pending' | undefined;
  if (args.present && ctx.queuePresent) {
    ctx.queuePresent({ id: floor.id, name: floor.name }, args.card, { id: caller.worker.id, name: caller.worker.name, color: caller.worker.color });
    present = 'pending';
  }
  const deepLink = ctx.deepLink(args.card);
  const lines = [
    `Card: ${args.card}. App folder: ${made.dir}`,
    `Edit: ${made.files.join(', ')}`,
    'Build: installing. Read AGENTS.md first. Saves rebuild the card. Run npm run check in the app folder and confirm App build: ok with whiteboard_read.',
    `Playtest the private previewUrl from whiteboard_card { action: "preview", card: "${args.card}" } at 1280, 640 and 360 px. Click inside for keyboard focus.`,
    ...(present ? ['Present: pending. The office will request presentation after the first good build. This does not confirm the card opened.'] : []),
  ];
  return officeResult(printable(lines.join('\n')), {
    ok: true,
    card: args.card,
    dir: made.dir,
    files: made.files,
    build: 'installing',
    ...(present ? { present } : {}),
    ...(args.show ? { shown: true } : {}),
    ...(deepLink ? { deepLink } : {}),
  });
}
