import { forgeOf, forgeWords, normalizeRepo, repoWebUrl } from '../../shared/floors';
import type { Net } from '../net';
import type { store } from '../state';
import type { buildOffice } from '../world/office';
import type { Person } from '../world/character';
import type * as THREE from 'three';
import { FactoryTvTexture } from '../world/factory-tv';
import type { DroidUsage } from '../../shared/droid-usage';
import { withToken } from '../token';
import type { Hands } from '../world/hands';
import { toast } from '../ui/dom';
import { openPipelines, type PipelinesOpen } from '../ui/pipelines';
import type { SettingsPane } from '../ui/settings';
import { openElevator } from '../ui/elevator';
import { openCiWindow } from '../ui/factory-ci';
import { openComputers } from '../ui/factory-computers';
import { openBookshelf, type ShelfTab } from '../ui/bookshelf';
import type { mountWallBoards } from './wall-boards';
export type OfficeWindowsHost = {
  store: typeof store;
  net: Net;
  office: ReturnType<typeof buildOffice>;
  me: Person;
  hands: Hands;
  floorGithubRepo: ReturnType<typeof mountWallBoards>['floorGithubRepo'];
  showSettings(pane?: SettingsPane): void;
  ride(floor: string): void;
};
export function createOfficeWindows(host: OfficeWindowsHost) {
  const { store, net, office, me, hands, floorGithubRepo, showSettings, ride } = host;
  const showComputers = (id?: string) => openComputers({ settings: () => showSettings('connections'), id });
  const showCi = (add = false) => openCiWindow({ floorRepo: floorGithubRepo(), add });
  function showElevator() {
    openElevator({ net, ride });
  }
  function showPipelines(open: PipelinesOpen = {}) {
    openPipelines(net, open);
  }
  function blobBase(): { url: string; site: string } | undefined {
    const repo = normalizeRepo(store.project?.remote);
    if (!repo) return undefined;
    const forge = forgeOf(repo);
    return { url: `${repoWebUrl(repo)}${forge === 'gitlab' ? '/-' : ''}/blob/HEAD`, site: forgeWords(forge).site };
  }
  function showBookshelf(tab?: ShelfTab) {
    if (!store.floor) return toast('Take the elevator to a floor first');
    openBookshelf({ floor: store.floor, project: store.project?.name, blob: blobBase(), onTurn: turnPage, tab, openFactorySettings: () => showSettings('connections') });
  }
  let shelfWiki = '';
  const paintShelfWiki = () => {
    const f = store.floor ? store.factory.wiki.floors[store.floor] : undefined;
    const job = f?.job?.state;
    const next = job === 'starting' || job === 'running' ? 'writing' : f?.latest ? 'wiki' : 'none';
    if (next === shelfWiki) return;
    void ((shelfWiki = next), office.setShelfWiki(next));
  };
  void (store.on('factory', paintShelfWiki), store.on('floor', paintShelfWiki));
  function turnPage() {
    void (me.turnPage(), hands.turnPage());
  }
  return { showComputers, showCi, showElevator, showPipelines, showBookshelf };
}
export function mountFactoryTv(state: typeof store, office: ReturnType<typeof buildOffice>, creditsChanged: () => void) {
  const tvTex = new FactoryTvTexture();
  let usage: DroidUsage | undefined;
  let failed = false;
  const renderTv = () => tvTex.render(usage, failed);
  async function refresh() {
    try {
      const response = await fetch(withToken('/api/droid-usage'), { cache: 'no-store', signal: AbortSignal.timeout(50_000) });
      if (!response.ok) throw new Error();
      usage = await response.json();
      failed = false;
    } catch {
      failed = true;
    }
    renderTv();
    setTimeout(refresh, failed ? 60_000 : 300_000);
  }
  const tvMat = office.tvScreen.material as THREE.MeshBasicMaterial;
  void (tvMat.color.set('#ffffff'), (tvMat.map = tvTex.texture), (tvMat.toneMapped = false), renderTv(), refresh());
  let workerCredits = '';
  return (
    state.on('factory', () => {
      const k = JSON.stringify(state.factory.sessions.office);
      if (k === workerCredits) return;
      void ((workerCredits = k), creditsChanged());
    }),
    renderTv
  );
}
