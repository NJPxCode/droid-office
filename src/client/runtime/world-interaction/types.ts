import type * as THREE from 'three';
import type { Net } from '../../net';
import type { store, words } from '../../state';
import type { PlayerController } from '../../player';
import type { buildOffice, Interactable } from '../../world/office';
import type { Person } from '../../world/character';
import type { Hands } from '../../world/hands';
import type { Confetti } from '../../world/confetti';
import type { Hanger } from '../../hanging';
import type { OfficeSound } from '../../sound';
import type { mountWallBoards } from '../wall-boards';
import type { createSidearm } from '../sidearm';
import type { createWorkerScene } from '../worker-scene';
import type { createNavigation } from '../navigation';
import type { createOfficeWindows } from '../office-windows';
import type { createWorkerActions } from '../worker-actions';
export type WorldInteractionHost = {
  store: typeof store;
  words: typeof words;
  net: Net;
  player: PlayerController;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  office: ReturnType<typeof buildOffice>;
  hands: Hands;
  me: Person;
  confetti: Confetti;
  sound: OfficeSound;
  hanger: Hanger;
  sidearm: ReturnType<typeof createSidearm>;
  navigation: Pick<ReturnType<typeof createNavigation>, 'roof' | 'upTop' | 'climber' | 'floorThere' | 'usable' | 'grabLadder' | 'walking' | 'stopWalking'>;
  workers: Pick<
    ReturnType<typeof createWorkerActions>,
    | 'openShell'
    | 'promptAtDesk'
    | 'openWorkerTerminal'
    | 'hireAtDesk'
    | 'openWorkerChanges'
    | 'resumeWorker'
    | 'killWorker'
    | 'pullRequestFor'
    | 'showBot'
    | 'showOrchestrator'
    | 'openOrchestratorTerminal'
    | 'boardActions'
    | 'officeIsFull'
    | 'hire'
  >;
  workerScene: Pick<ReturnType<typeof createWorkerScene>, 'workerViews' | 'anyWorker' | 'focusTeam'>;
  wallBoards: Pick<ReturnType<typeof mountWallBoards>, 'issuesTex' | 'pipelinesTex' | 'computeWall' | 'renderIssuesBoard' | 'floorGithubRepo' | 'floorWhiteboard' | 'wallCard'>;
  windows: ReturnType<typeof createOfficeWindows>;
  readonly trip: boolean;
  showJukebox(): void;
  renderWake(): void;
};
export type AimedHit = { it: Interactable; near: boolean; hit: THREE.Intersection };
export type Hint = { k: string; parts: () => (HTMLElement | string)[] };
