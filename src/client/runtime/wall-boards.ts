import type * as THREE from 'three';
import { COMPUTE_WALL } from '../../shared/layout';
import { normalizeRepo } from '../../shared/floors';
import { isLive } from '../../shared/pipelines';
import type { CarriedIssue } from '../../shared/protocol';
import type { PlayerController } from '../player';
import type { store, Topic } from '../state';
import { watchFactory } from '../factory';
import { BoardTexture, PipelinesBoardTexture } from '../world/boards';
import { ComputeWallTextures, rackCubesOf } from '../world/factory-computers';
import { QuotaWallTexture } from '../world/droidproxy-wall';
import { setRackCubes } from '../world/factory-props';
import { CiBoardTexture } from '../world/factory-ci';
import { WhiteboardTexture, wallView } from '../world/whiteboard-wall';
import type { buildOffice } from '../world/office';
export type WallBoardsHost = { store: typeof store; office: ReturnType<typeof buildOffice>; readonly carrying: CarriedIssue | null; readonly upTop: boolean; readonly player: PlayerController };
export function mountWallBoards(host: WallBoardsHost) {
  const { store, office } = host;
  const BOARD_GLOW = 0.62;
  function mountBoard(mesh: THREE.Mesh, texture: THREE.Texture, render: () => void, topics: Topic[]) {
    const mat = mesh.material as THREE.MeshBasicMaterial;
    void ((mat.map = texture), mat.color.setScalar(BOARD_GLOW), (mat.needsUpdate = true));
    for (const topic of topics) store.on(topic, render);
    render();
  }
  const issuesTex = new BoardTexture('issues');
  const renderIssuesBoard = () => {
    const held = host.carrying?.issue;
    void (issuesTex.setJira(store.jiraBoard), issuesTex.render(held === undefined ? store.issues : { ...store.issues, items: store.issues.items.filter((i) => i.number !== held) }));
  };
  mountBoard(office.boardMeshes.issues, issuesTex.texture, renderIssuesBoard, ['issues', 'jiraBoard']);
  const pullsTex = new BoardTexture('pulls');
  const renderPullsBoard = () => pullsTex.render(store.pulls, store.workers);
  mountBoard(office.boardMeshes.pulls, pullsTex.texture, renderPullsBoard, ['pulls']);
  let deskLinks = '';
  store.on('workers', () => {
    const k = JSON.stringify([...store.workers.values()].filter((w) => w.worktree).map((w) => [w.worktree!.branch, w.pr?.number, w.name, w.color, w.deskId]));
    if (k === deskLinks) return;
    void ((deskLinks = k), renderPullsBoard());
  });
  const pipelinesTex = new PipelinesBoardTexture();
  const renderPipelinesBoard = () => pipelinesTex.render(store.pipelines, store.project?.forge, Date.now());
  mountBoard(office.boardMeshes.actions, pipelinesTex.texture, renderPipelinesBoard, ['pipelines', 'project']);
  void (setInterval(() => {
    if (store.pipelines.runs.some((r) => isLive(r.state))) renderPipelinesBoard();
  }, 1000),
  setInterval(renderPipelinesBoard, 60_000));
  const computeWall = new ComputeWallTextures();
  const quotaWall = new QuotaWallTexture();
  const renderQuotaBoard = (force = false) => quotaWall.render(store.subscriptions, Date.now(), force, store.factory);
  const renderMachineBoard = () => void (computeWall.render(store.machine, store.factory), setRackCubes(rackCubesOf(store.factory)));
  void (mountBoard(office.fleetScreen, computeWall.fleet, () => {}, []), mountBoard(office.machineScreen, computeWall.machine, renderMachineBoard, ['machine', 'factory']));
  void (mountBoard(office.proxyScreen, quotaWall.texture, () => renderQuotaBoard(), ['subscriptions', 'factory']), setInterval(() => renderQuotaBoard(), 10_000), setInterval(renderMachineBoard, 30_000));
  let stopWatchingWall: (() => void) | undefined;
  setInterval(() => {
    const near = !host.upTop && !!store.floor && Math.hypot(host.player.pos.x - COMPUTE_WALL.x, host.player.pos.z - COMPUTE_WALL.z) < 12;
    if (near && !stopWatchingWall) {
      const computers = watchFactory('computers');
      const limits = watchFactory('limits');
      stopWatchingWall = () => void (computers(), limits());
    } else if (!near && stopWatchingWall) void (stopWatchingWall(), (stopWatchingWall = undefined));
  }, 1000);
  const floorGithubRepo = () => {
    const repo = normalizeRepo(store.project?.remote);
    return repo && repo.split('/').length === 2 ? repo : undefined;
  };
  const ciTex = new CiBoardTexture();
  const renderCiBoard = (force = false) => ciTex.render({ connection: store.factory.connection, ci: store.factory.ci, floorRepo: floorGithubRepo(), now: Date.now() }, force);
  void (mountBoard(office.boardMeshes.ci, ciTex.texture, () => renderCiBoard(), ['factory', 'project']), setInterval(() => renderCiBoard(), 60_000));
  const whiteboardTex = new WhiteboardTexture(() => renderWhiteboardWall());
  const floorWhiteboard = () => (store.floor ? store.whiteboard.board(store.floor) : null);
  const wallCard = () => {
    const board = floorWhiteboard();
    const view = board && wallView(board);
    return view?.kind === 'card' ? view.card : undefined;
  };
  const renderWhiteboardWall = () => {
    const floor = store.floor;
    const f = floor ? store.whiteboard.floor(floor) : undefined;
    whiteboardTex.render({
      floor,
      board: floorWhiteboard(),
      renderer: f?.renderer ?? { available: false },
      renders: f?.renders ?? {},
      renderUrl: (card, opts) => (floor ? store.whiteboard.renderUrl(floor, card, opts) : undefined),
      now: Date.now(),
    });
  };
  void (mountBoard(office.boardMeshes.whiteboard, whiteboardTex.texture, renderWhiteboardWall, ['whiteboard', 'floor']), setInterval(renderWhiteboardWall, 30_000));
  function repaint() {
    void (renderIssuesBoard(), renderPullsBoard(), renderPipelinesBoard(), computeWall.repaint(), renderMachineBoard(), renderQuotaBoard(true), renderCiBoard(true));
  }
  return { issuesTex, pipelinesTex, computeWall, renderIssuesBoard, floorGithubRepo, floorWhiteboard, wallCard, repaint };
}
