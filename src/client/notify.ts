import type { WorkerInfo } from '../shared/protocol';
import { alertDetail, needsOwnerAttention } from '../shared/status';
export type NotifyPermission = NotificationPermission | 'unsupported';
export const notifyPermission = (): NotifyPermission => (!('Notification' in window) || !window.isSecureContext ? 'unsupported' : Notification.permission);
export async function askNotifyPermission(): Promise<NotifyPermission> {
  if (notifyPermission() !== 'default') return notifyPermission();
  try {
    await Notification.requestPermission();
  } catch {
    // an old Safari that only takes a callback, or the prompt was blocked
  }
  return notifyPermission();
}
export const waitingOnSomeone = (w: WorkerInfo): w is WorkerInfo & { status: 'needs_input' | 'done' } => needsOwnerAttention(w);
export class DesktopNotifier {
  private shown = new Map<string, Notification>();
  constructor(
    private enabled: () => boolean,
    private openWorker: (workerId: string) => void,
  ) {
    window.addEventListener('focus', () => this.closeAll());
  }
  alert(w: WorkerInfo & { status: 'needs_input' | 'done' }) {
    if (!needsOwnerAttention(w) || !this.enabled() || notifyPermission() !== 'granted') return;
    if (!document.hidden && document.hasFocus()) return;
    const title = `${w.name} ${w.status === 'done' ? 'is done' : 'needs input'}`;
    const body = [w.task?.name, alertDetail(w)].filter(Boolean).join('\n');
    this.shown.get(w.id)?.close();
    const n = this.show(title, { body, tag: `worker-${w.id}`, requireInteraction: w.status === 'needs_input' });
    if (!n) return;
    void ((n.onclick = () => void (window.focus(), n.close(), this.openWorker(w.id))),
    (n.onclose = () => {
      if (this.shown.get(w.id) === n) this.shown.delete(w.id);
    }),
    this.shown.set(w.id, n));
  }
  sync(workers: ReadonlyMap<string, WorkerInfo>, building?: (id: string) => WorkerInfo | undefined) {
    for (const [id, n] of this.shown) {
      const w = workers.get(id) ?? building?.(id);
      if (w && waitingOnSomeone(w)) continue;
      void (n.close(), this.shown.delete(id));
    }
  }
  sample() {
    const n = this.show('🔔 Notifications are on', { body: 'This is how a worker that needs input or is done gets your attention while you are in another tab.' });
    if (!n) return;
    n.onclick = () => void (window.focus(), n.close());
  }
  private closeAll() {
    for (const n of this.shown.values()) n.close();
    this.shown.clear();
  }
  private show(title: string, opts: NotificationOptions): Notification | null {
    try {
      return new Notification(title, { icon: '/favicon.svg', ...opts });
    } catch {
      return null;
    }
  }
}
