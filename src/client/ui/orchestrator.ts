import type { Net } from '../net';
import { toast } from './dom';
import { confirmDialog } from './prompt';
export function stopOrchestrator(net: Net, name: string): void {
  if (net.send({ t: 'orchestrator.interrupt' })) toast(`✋ Stopping ${name}`);
}
export function restartOrchestrator(net: Net): void {
  confirmDialog(
    'Restart the Orchestrator?',
    'This ends its Droid session and starts a fresh one with an empty context, so it forgets this conversation. Workers it hired keep working and stay on its team.',
    'Restart',
    () =>
      void net.request({ t: 'orchestrator.reset' }).then((r) => {
        if (!r.ok) toast(r.error ?? 'The office refused this.', 'warn');
      }),
  );
}
