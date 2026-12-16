import type { ClientMsg } from '../../shared/protocol.js';
import { GH_COMMENT_MAX, GH_LABEL_MAX } from '../../shared/protocol.js';
import { forgeWords } from '../../shared/floors.js';
import type { Floor } from '../floor.js';
import type { Client, SendTo, ToastLevel } from './client.js';
import { num, str } from './http-utils.js';
type BoardCommand = Extract<ClientMsg, { t: `gh.${string}` | `pipelines.${string}` }>;
const posInt = (v: unknown) => {
  const n = num(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
export const createBoardCommands =
  ({ floorOf, sendTo, toastFloor }: { floorOf(c: Client): Floor | undefined; sendTo: SendTo; toastFloor(floor: Floor | undefined, text: string, level?: ToastLevel): void }) =>
  (c: Client, msg: BoardCommand, here: () => Floor | undefined, settle: (error?: string) => void = () => {}, finishReadOrRefusal?: (error?: string) => void) => {
    const who = c.peer.name;
    const itemLabel = (floor: Floor, kind: 'issue' | 'pull', n: number) => {
      const w = forgeWords(floor.board.forge);
      return kind === 'pull' ? `${w.pr} ${w.ref(n)}` : `issue #${n}`;
    };
    switch (msg.t) {
      case 'gh.refresh':
      case 'pipelines.refresh': {
        const floor = msg.t === 'gh.refresh' ? floorOf(c) : here();
        if (!floor) return finishReadOrRefusal?.('No active floor');
        void (msg.t === 'gh.refresh' ? floor.board : floor.pipelines).refresh().then(() => finishReadOrRefusal?.());
        break;
      }
      case 'gh.merge': {
        const floor = here();
        const n = posInt(msg.number);
        const method = (['squash', 'merge', 'rebase'] as const).find((m) => m === msg.method);
        if (!floor || !n || !method) return finishReadOrRefusal?.('Invalid merge target or method');
        void floor.board.merge(n, method, msg.deleteBranch === true, msg.auto === true).then((error) => {
          void (sendTo(c, { t: 'gh.merged', number: n, error }), settle(error));
          if (error) return;
          toastFloor(floor, msg.auto ? `${who} set ${itemLabel(floor, 'pull', n)} to merge once its checks pass` : `🎉 ${who} merged ${itemLabel(floor, 'pull', n)}`);
          if (!msg.auto) floor.merged(n, who);
        });
        break;
      }
      case 'gh.comment': {
        const floor = here();
        const n = posInt(msg.number);
        const kind = msg.kind === 'pull' ? 'pull' : 'issue';
        if (!floor || !n) return finishReadOrRefusal?.('Invalid comment target');
        const body = typeof msg.body === 'string' ? msg.body : '';
        const invalid = !body.trim() ? 'The comment is empty' : body.length > GH_COMMENT_MAX ? `${forgeWords(floor.board.forge).site} takes comments of up to ${GH_COMMENT_MAX} characters` : '';
        if (invalid) return finishReadOrRefusal?.(invalid), sendTo(c, { t: 'gh.commented', kind, number: n, error: invalid });
        void floor.board.comment(kind, n, body).then((r) => {
          void (sendTo(c, { t: 'gh.commented', kind, number: n, ...r }), settle(r.comment ? undefined : (r.error ?? 'Not commented')));
          if (r.comment) toastFloor(floor, `💬 ${who} commented on ${itemLabel(floor, kind, n)}`);
        });
        break;
      }
      case 'gh.close': {
        const floor = here();
        const n = posInt(msg.number);
        const kind = msg.kind === 'issue' || msg.kind === 'pull' ? msg.kind : undefined;
        if (!floor || !n || !kind) return finishReadOrRefusal?.('Invalid close target');
        const reason = msg.reason === 'not planned' ? 'not planned' : 'completed';
        void floor.board.close(kind, n, { comment: str(msg.comment, 20000).trim() || undefined, reason, deleteBranch: msg.deleteBranch === true }).then((error) => {
          void (sendTo(c, { t: 'gh.closed', kind, number: n, error }), settle(error));
          if (error) return;
          toastFloor(floor, kind === 'pull' ? `${who} closed ${itemLabel(floor, 'pull', n)} without merging` : `${who} closed issue #${n}${reason === 'not planned' ? ' as not planned' : ''}`);
        });
        break;
      }
      case 'gh.labels': {
        const floor = here();
        const n = posInt(msg.number);
        const kind = msg.kind === 'issue' || msg.kind === 'pull' ? msg.kind : undefined;
        if (!floor || !n || !kind) return finishReadOrRefusal?.('Invalid label target');
        const names = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map((l) => str(l, GH_LABEL_MAX + 1)).filter((l) => l && l.length <= GH_LABEL_MAX))].slice(0, 100);
        const add = names(msg.add);
        const remove = names(msg.remove).filter((l) => !add.includes(l));
        if (!add.length && !remove.length) return finishReadOrRefusal?.('No labels to change'), sendTo(c, { t: 'gh.labeled', kind, number: n, error: 'No labels to change' });
        void floor.board.setLabels(kind, n, add, remove).then((r) => {
          void (sendTo(c, { t: 'gh.labeled', kind, number: n, ...r }), settle(r.labels ? undefined : (r.error ?? 'No labels changed')));
          if (r.labels) toastFloor(floor, `${who} labeled ${itemLabel(floor, kind, n)}: ${[...add.map((l) => `+${l}`), ...remove.map((l) => `−${l}`)].join(' ')}`);
        });
        break;
      }
      case 'pipelines.detail': {
        const floor = here();
        const id = posInt(msg.id);
        if (!floor || !id) return finishReadOrRefusal?.('Invalid run');
        void floor.pipelines.detail(id).then(
          (detail) => (finishReadOrRefusal?.(), sendTo(c, { t: 'pipelines.detail', id, detail })),
          (err: Error) => (finishReadOrRefusal?.(err.message), sendTo(c, { t: 'pipelines.detail', id, error: err.message })),
        );
        break;
      }
      case 'pipelines.rerun':
      case 'pipelines.cancel': {
        const floor = here();
        const id = posInt(msg.id);
        if (!floor || !id) return finishReadOrRefusal?.('Invalid run');
        const run = floor.pipelines.state.runs.find((r) => r.id === id);
        const action = msg.t === 'pipelines.rerun' ? 'rerun' : 'cancel';
        const failed = msg.t === 'pipelines.rerun' && 'failed' in msg && msg.failed === true;
        void (action === 'rerun' ? floor.pipelines.rerun(id, failed) : floor.pipelines.cancel(id)).then((error) => {
          void (sendTo(c, { t: 'pipelines.done', action, id, error }), settle(error));
          if (error || !run) return;
          const what = `${run.workflow} #${run.number}`;
          toastFloor(floor, action === 'cancel' ? `⏹️ ${who} cancelled ${what} on ${run.branch}` : `🔁 ${who} re-ran ${failed ? `the failed jobs of ${what}` : what} on ${run.branch}`);
        });
        break;
      }
      case 'pipelines.run': {
        const floor = here();
        if (!floor) return finishReadOrRefusal?.('No active floor');
        const workflow = str(msg.workflow, 200);
        const ref = str(msg.ref, 255);
        const inputs: Record<string, string> = {};
        if (msg.inputs && typeof msg.inputs === 'object' && !Array.isArray(msg.inputs)) for (const [k, v] of Object.entries(msg.inputs).slice(0, 50)) if (typeof v === 'string' && /^[\w.-]{1,100}$/.test(k)) inputs[k] = v.slice(0, 2000);
        void floor.pipelines.run(workflow, ref, inputs).then((error) => {
          void (sendTo(c, { t: 'pipelines.done', action: 'run', error }), settle(error));
          if (error) return;
          const name = floor.pipelines.state.workflows.find((w) => w.id === workflow)?.name ?? workflow;
          toastFloor(floor, `🚀 ${who} started ${name} on ${ref.trim() || floor.pipelines.state.defaultBranch}`);
        });
        break;
      }
    }
  };
