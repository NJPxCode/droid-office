import type { WindowMode } from './settings.js';
export type StatusWaiting = { id: string; name: string; status: 'needs_input' | 'done'; floor: string; floorName: string; task?: string; since: number };
export type OfficeStatus = { workers: number; working: number; needsInput: number; done: number; phones: number; browsers: number; floors: number; waiting: StatusWaiting[] };
export type TrayOfficeState = 'starting' | 'running' | 'stopped';
export type TrayView = { state: TrayOfficeState; status?: OfficeStatus; ownWindows: number; mode: WindowMode; external: boolean; notify: boolean; version: string };
export type TrayAction = 'open' | 'switch' | 'quickSend' | 'restart' | 'updates' | 'notify' | 'quit' | 'quitStoppingWorkers';
export type WorkerLink = { worker: string; floor: string; view?: 'thread' };
export type TrayItem = { type: 'separator' } | { label: string; enabled: boolean; sublabel?: string; action?: TrayAction; checked?: boolean };
const MODE_NAME: Record<WindowMode, string> = { office: '3D Office', companion: 'Office Companion' };
const NAME_MAX = 60;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const plain = (v: unknown, max: number) => (typeof v === 'string' ? clip(v.replace(/\s+/g, ' ').trim(), max) : '');
const natural = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const switchLabel = (mode: WindowMode) => `Switch to ${MODE_NAME[mode === 'office' ? 'companion' : 'office']}`;
export const listCut = (status: OfficeStatus) => status.needsInput + status.done > status.waiting.length;
export const trayTooltip = (v: TrayView) => ['Droid Office', ...statusLines(v)].join('\n');
export const trayTitle = (v: TrayView) => {
  const n = v.state === 'running' && v.status ? v.status.needsInput + v.status.done : 0;
  return n ? String(n) : '';
};
export const shouldNotifyWaiting = (s: { enabled: boolean; supported: boolean; mode: WindowMode; windowOpen: boolean; windowFocused: boolean }) => s.enabled && s.supported && (!s.windowOpen || (s.mode === 'companion' && !s.windowFocused));
export const waitingNotice = (w: StatusWaiting, floors: number) => ({
  title: `${w.name} ${w.status === 'needs_input' ? 'needs input' : 'is done'}`,
  body: [w.task, !w.floor ? 'Mission Control' : floors > 1 ? `${w.floorName} floor` : undefined].filter(Boolean).join('\n'),
});
export const workerHash = (link: WorkerLink) => `#${new URLSearchParams({ worker: link.worker, ...(link.floor ? { floor: link.floor } : {}), ...(link.view ? { view: link.view } : {}) }).toString()}`;
function parseWaiting(raw: unknown): StatusWaiting | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const id = plain(r.id, 200);
  if (!id || (r.status !== 'needs_input' && r.status !== 'done') || !natural(r.since)) return undefined;
  const task = plain(r.task, NAME_MAX);
  return { id, name: plain(r.name, NAME_MAX) || 'A worker', status: r.status, floor: plain(r.floor, 200), floorName: plain(r.floorName, NAME_MAX), ...(task ? { task } : {}), since: r.since };
}
export function parseStatus(raw: unknown): OfficeStatus | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!(['workers', 'working', 'needsInput', 'phones', 'browsers'] as const).every((k) => natural(r[k]))) return undefined;
  const waiting = Array.isArray(r.waiting) ? r.waiting.slice(0, 50).flatMap((w) => parseWaiting(w) ?? []) : [];
  return {
    workers: r.workers as number,
    working: r.working as number,
    needsInput: r.needsInput as number,
    done: natural(r.done) ? r.done : 0,
    phones: r.phones as number,
    browsers: r.browsers as number,
    floors: natural(r.floors) ? r.floors : 1,
    waiting,
  };
}
export function statusLines(v: TrayView): string[] {
  if (v.state === 'starting') return ['The office is starting…'];
  if (v.state === 'stopped') return ['The office is stopped'];
  const lines: string[] = [];
  const s = v.status;
  if (!s) lines.push('The office is running');
  else {
    const busy = [...(s.working ? [`${s.working} working`] : []), ...(s.needsInput ? [`${count(s.needsInput, 'needs', 'need')} input`] : []), ...(s.done ? [`${s.done} done`] : [])];
    lines.push(!s.workers ? 'No workers' : busy.length ? [count(s.workers, 'worker'), ...busy].join(' · ') : `${count(s.workers, 'worker')}, none busy`);
    const browsers = Math.max(0, s.browsers - v.ownWindows);
    const devices = [...(s.phones ? [count(s.phones, 'phone')] : []), ...(browsers ? [count(browsers, 'browser')] : [])];
    lines.push(devices.length ? `${devices.join(' · ')} connected` : 'No phones or browsers connected');
  }
  if (v.external) lines.push('Started outside the app');
  return lines;
}
export function trayMenu(v: TrayView): TrayItem[] {
  const running = v.state === 'running';
  return [
    ...statusLines(v).map((label): TrayItem => ({ label, enabled: false })),
    { type: 'separator' },
    { label: `Open ${MODE_NAME[v.mode]}`, enabled: v.state !== 'starting', action: 'open' },
    { label: switchLabel(v.mode), enabled: true, action: 'switch' },
    { label: 'Quick Send to Orchestrator…', enabled: running, action: 'quickSend' },
    { type: 'separator' },
    { label: v.state === 'stopped' ? 'Start Office' : 'Restart Office', enabled: v.state !== 'starting' && !v.external, action: 'restart' },
    { type: 'separator' },
    { label: 'Notify When Workers Wait on You', enabled: true, sublabel: 'When the window is closed or unfocused', checked: v.notify, action: 'notify' },
    { label: 'Check for Updates…', enabled: true, sublabel: `Version ${v.version}`, action: 'updates' },
    { type: 'separator' },
    { label: 'Quit Droid Office', enabled: true, action: 'quit' },
    { label: 'Quit and Stop Workers…', enabled: running && !v.external, action: 'quitStoppingWorkers' },
  ];
}
export class WaitingWatch {
  private seen: Map<string, number> | undefined;
  next(status: OfficeStatus | undefined): StatusWaiting[] {
    if (!status) return [];
    const before = this.seen;
    this.seen = new Map(status.waiting.map((w) => [w.id, w.since]));
    if (before && listCut(status)) for (const [id, since] of before) if (!this.seen.has(id)) this.seen.set(id, since);
    return before ? status.waiting.filter((w) => before.get(w.id) !== w.since) : [];
  }
  reset() {
    this.seen = undefined;
  }
}
