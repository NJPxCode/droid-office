import type { ClientMsg, WorkerInfo } from '../../shared/protocol';
import type { Net } from '../net';
import type { PaneView } from '../dashboard-workspace';

import type { MissionControlState } from '../../shared/mission-control';
import type { SettingsPane } from '../../shared/settings-nav';
export type PaneMode = 'empty' | 'terminal' | 'thread' | 'info' | 'whiteboard';

/** What a pane needs from the page around it. */
export interface PaneHost {
  net: Net;
  live(): boolean;
  floor(): string;
  busy(id: string): boolean;
  action(msg: ClientMsg, id: string, intendedFloor: string, done?: string): Promise<string | undefined>;
  usable(id: string, intendedFloor: string): boolean;
  read(key: string): string;
  remember(key: string, value: string): void;
  terminal(): Promise<typeof import('../ui/terminal')>;
  whiteboard?(): Promise<typeof import('../ui/whiteboard')>;
  setView(id: string, view: PaneView): void;
  focus(index: number): void;
  close(index: number): void;
  toggleMax(index: number): void;
  assign(index: number, id: string): void;
  swap(from: number, to: number): void;
  /** Opens a teammate beside this pane. */
  openBeside(id: string): void;
  sendHome(w: WorkerInfo): void;
  hire(index: number): void;
  /** A worker on this floor, or a building agent (the Orchestrator, an external bot). */
  worker(id: string): WorkerInfo | undefined;
  /** Mission Control as the office last sent it. */
  mission(): MissionControlState | undefined;
  /** Opens a worker on its own floor: here at once, or once the page has gone there. */
  openAcross(id: string, floor: string): void;
  /** Asks, then starts the Orchestrator's conversation over. */
  resetOrchestrator(): void;
  settings(pane?: SettingsPane): void;
  /** Opens a worker's Changes window. */
  changes?(id: string): void;
  /** Puts a file from a worker's workspace on this floor's Whiteboard. */
  toWhiteboard?(workerId: string, path: string, intendedFloor: string): void;
  /** Opens the full Whiteboard window, optionally directly on a card. */
  openWhiteboardWindow?(card?: string): void;
  /** Called when the owner leaves a presented card via the Board pane. */
  onBoardLeavePresented?(card: string): void;
  /** Rechecks blockers after a lazy Board mount before presenting the pending card. */
  onBoardLazyPresent?(card: string): boolean;
  /** False on a view-only share link: the pane only watches. Absent means true. */
  work?(): boolean;
  /** False on a share link: Settings and other owner-only surfaces are left out. Absent means true. */
  owner?(): boolean;
  /** True on a single-worker share link: the pane can't be closed, swapped or pointed at a teammate. */
  pinned?(): boolean;
  /** False on a share link: workers open in their Thread, with no terminal. Absent means true. */
  tty?(): boolean;
}

export interface PaneState {
  worker?: WorkerInfo;
  /** Show the floor's Whiteboard inline in this pane. */
  whiteboard?: boolean;
  view: PaneView;
  focused: boolean;
  maximized: boolean;
  canMaximize: boolean;
  /** Covered by another pane that is maximized. */
  covered: boolean;
  /** Workers on the floor not open in any pane, for an empty one to offer. */
  candidates: readonly WorkerInfo[];
  /** Whether the floor has anyone at all. */
  anyone: boolean;
  /** Whether a terminal opened now takes the keyboard. */
  takeFocus: boolean;
}

export interface Pane {
  readonly index: number;
  move(index: number): void;
  readonly el: HTMLElement;
  workerId(): string;
  mode(): PaneMode;
  update(state: PaneState): void;
  paintQuestion(review?: boolean): void;
  paintPreview(): void;
  /** After a reconnect: ask for this pane's terminal again. */
  reattach(): void;
  /** Puts the keyboard in the terminal or thread. */
  focusContent(): void;
  /** A Board pane on a card goes back to its grid; false when there was no card to leave. */
  showBoardGrid(): boolean;
  /** Current card id displayed by a Board pane, or null on the grid / non-board pane. */
  boardCard(): string | null;
  /** True when this Board pane is currently showing a presented card that hasn't been engaged yet. */
  boardPresented(): boolean;
  /** Opens a card on behalf of a worker present; returns true when queued for a lazy mount. */
  presentBoardCard(cardId: string): boolean;
  /** Restores a card or grid without sending a show op or stealing focus. */
  restoreBoardCard(cardId: string | null): void;
  dispose(): void;
}
