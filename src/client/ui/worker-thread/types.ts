import type { ClientMsg, WorkerInfo } from '../../../shared/protocol';
import type { ThreadRow } from '../../../shared/thread-presentation';
import type { ThreadQueue } from '../../../shared/thread-queue';
import type { ThreadEntry } from '../../../shared/worker-thread';
import type { ThreadHistory } from '../../thread-history';
import type { ActiveTeammate } from '../../team-thread';
import type { LiveTool, LiveView } from '../thread-live-view';
import type { WorkspacePathRef } from '../thread-markdown';
import type { SHARED_THREAD_LEVELS, ThreadViewPrefs } from '../thread-view-prefs';
export type WorkerThread = {
  element: HTMLElement;
  entries(): readonly ThreadEntry[];
  update(worker: WorkerInfo, connected: boolean): void;
  activate(active: boolean): void;
  dropZone(zone: HTMLElement, mark?: HTMLElement): void;
  dispose(): void;
};
export type ThreadOptions = {
  worker: WorkerInfo;
  question: HTMLElement;
  queueKey: string;
  draft: string;
  onDraft(text: string): void;
  send(msg: ClientMsg): Promise<string | undefined>;
  raw?(): void;
  cloudErrorShown?: boolean;
  screen?(): readonly string[] | undefined;
  onEntries?(): void;
  team?(): readonly WorkerInfo[];
  openWorker?(id: string): void;
  sendToWhiteboard?(workerId: string, path: string): void;
  floor?: string;
  intro?(): HTMLElement | undefined;
  blocked?(): string | undefined;
  blockedAction?: HTMLElement;
  interrupt?: boolean;
  promptWakes?: boolean;
  readOnly?: boolean;
  noTerminal?: boolean;
  contextInHeader?: boolean;
  sharedView?: boolean;
};
export type ThreadRenderOptions = { author?: WorkerInfo; expanded?: Set<string>; toggles?: Map<string, boolean>; diffs?: Set<string>; isLastRow?: boolean; turnEnd?: boolean };
export type PendingRead = { request: string; before?: number; at: number };
export type ThreadContext = {
  opts: ThreadOptions;
  cloud: boolean;
  readOnly: boolean;
  orFallback: string;
  history: ThreadHistory;
  liveTools: Map<string, LiveTool>;
  activeTeam: ActiveTeammate[];
  worker: () => WorkerInfo;
  connected: () => boolean;
  active: () => boolean;
  disposed: () => boolean;
  received: () => boolean;
  error: () => string;
  setError: (next: string) => void;
  told: () => string;
  setTold: (next: string) => void;
  pending: () => PendingRead | undefined;
  liveView: () => LiveView | undefined;
  sharedLevel: () => (typeof SHARED_THREAD_LEVELS)[number] | undefined;
  viewPrefs: () => ThreadViewPrefs;
  viewRowKey: () => string;
  resolveFloorDir: () => string | undefined;
  canOpenFiles: (author: WorkerInfo) => boolean;
  onOpenPathFor: (author: WorkerInfo) => ((ref: WorkspacePathRef) => void) | undefined;
  introNow: () => HTMLElement | undefined;
};
export const RECONCILE_INTERVAL_MS = 15_000;
export const STARTUP_RETRY_MS = 1_500;
export const EARLIER_SCROLL_PX = 120;
const digests = new WeakMap<ThreadEntry, string>();
export function entryDigest(entry: ThreadEntry | undefined): string {
  if (!entry) return '';
  let digest = digests.get(entry);
  if (digest === undefined) {
    let hash = 2166136261;
    for (const field of [entry.text, entry.input, entry.output, entry.images?.map((image) => image.id).join()]) {
      if (field === undefined) continue;
      for (let at = 0; at < field.length; at++) hash = Math.imul(hash ^ field.charCodeAt(at), 16777619);
    }
    void ((digest = `${hash}:${entry.error ? 1 : 0}`), digests.set(entry, digest));
  }
  return digest;
}
export const rowContent = (row: ThreadRow, loaded: ReadonlyMap<string, ThreadEntry>) =>
  (row.kind === 'activity' ? row.blocks.flatMap((block) => (block.kind === 'thought' ? [block.id] : block.actions.map((item) => item.id))) : [row.id]).map((id) => entryDigest(loaded.get(id)));
export const hasDelegateCard = (row: ThreadRow) => row.kind === 'activity' && row.blocks.some((b) => b.kind === 'tools' && b.card === 'delegate');
export const localQueues = new Map<string, ThreadQueue>();
