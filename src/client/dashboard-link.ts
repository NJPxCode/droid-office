import { findCard } from '../shared/whiteboard';
import type { WhiteboardSync } from './whiteboard-sync';
import { linkStep, parseWorkerLink, type LinkPlace, type WorkerLink } from './worker-link';
type CardLink = { card: string; floor?: string };
type Target = WorkerLink | CardLink | { quick: 'gemini' | 'answer' };
type Place = LinkPlace & { whiteboard: WhiteboardSync };
type LinkResult = { step: 'wait' } | { step: 'go' } | { step: 'failed' | 'open' | 'gone'; link: Target };
const ID = /^[A-Za-z0-9_:.-]{1,128}$/;
export function parseDashboardLink(hash: string, guest = false): Target | undefined {
  if (hash === '#quick=gemini') return { quick: 'gemini' };
  if (hash === '#quick=answer') return { quick: 'answer' };
  if (guest) return undefined;
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has('card')) return parseWorkerLink(hash);
  const cards = params.getAll('card');
  const floors = params.getAll('floor');
  if (params.has('worker') || cards.length !== 1 || !ID.test(cards[0]) || floors.length > 1 || (floors.length && !ID.test(floors[0]))) return undefined;
  return { card: cards[0], ...(floors.length ? { floor: floors[0] } : {}) };
}
function cardStep(link: CardLink, here: Place) {
  const floor = link.floor ?? here.floor;
  if (!floor || !here.hasFloor(floor)) return 'gone';
  if (floor !== here.floor) return 'go';
  if (here.whiteboard.state(floor) !== 'live') return 'wait';
  const board = here.whiteboard.board(floor);
  return board && findCard(board, link.card) ? 'open' : 'gone';
}
export class DashboardLink {
  private travelling = false;
  constructor(public pending?: Target) {}
  set(link: Target) {
    void ((this.pending = link), (this.travelling = false));
  }
  arrive() {
    this.travelling = false;
  }
  clear() {
    void ((this.pending = undefined), (this.travelling = false));
  }
  follow(here: Place, send: (floor: string) => boolean): LinkResult {
    const link = this.pending;
    if (!link || this.travelling) return { step: 'wait' };
    if ('quick' in link) return this.clear(), { step: 'open', link };
    const step = 'card' in link ? cardStep(link, here) : linkStep(link, here);
    if (step === 'wait') return { step };
    if (step === 'go') return (this.travelling = true), send(link.floor!) ? { step: 'go' } : (this.clear(), { step: 'failed', link });
    return this.clear(), { step, link };
  }
}
