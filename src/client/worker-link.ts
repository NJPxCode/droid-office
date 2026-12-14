export type WorkerLink = { worker: string; floor?: string; view?: 'thread' };
const ID_MAX = 200;
export function parseWorkerLink(hash: string): WorkerLink | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const worker = params.get('worker')?.trim();
  if (!worker || worker.length > ID_MAX) return undefined;
  const floor = params.get('floor')?.trim();
  return { worker, ...(floor && floor.length <= ID_MAX ? { floor } : {}), ...(params.get('view') === 'thread' ? { view: 'thread' as const } : {}) };
}
export type LinkPlace = { floor: string | null; hasWorker: (id: string) => boolean; hasFloor: (id: string) => boolean };
export const linkStep = (link: WorkerLink, here: LinkPlace): 'open' | 'go' | 'gone' => (here.hasWorker(link.worker) ? 'open' : link.floor && link.floor !== here.floor && here.hasFloor(link.floor) ? 'go' : 'gone');
