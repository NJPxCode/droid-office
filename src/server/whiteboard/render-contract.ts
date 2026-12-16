import type { WhiteboardRenderInfo, WhiteboardRendererStatus } from '../../shared/protocol.js';
import type { Card, FileRef, Point } from '../../shared/whiteboard.js';
import type { CardRequest, CardResponse } from './http.js';
export type RenderKey = { card: string; content: number; state: number; marks: number; width: number };
export type PinnedCard = {
  readonly card: Card;
  readonly rev: number;
  readonly key: RenderKey;
  readonly files: Readonly<Record<string, FileRef>>;
  readonly entryUrl?: string;
  serve(rel: string, opts?: CardRequest): Promise<CardResponse>;
  blob(hash: string): Buffer | undefined;
  release(): void;
};
export type RenderImage = { key: RenderKey; rev: number; at: number; width: number; height: number; tiles: Buffer[]; tileHeight: number; capped?: { capPx: number }; thumb?: Buffer; origin?: Point; scale?: number; marks?: DrawnMark[] };
export type DrawnMark = { id: string; kind: 'thread' | 'sticky' | 'picture'; x: number; y: number; w?: number; h?: number; detached: boolean };
export type RenderOutcome = { ok: true; image: RenderImage } | { ok: false; error: string };
export type CardRenders = { image?: RenderImage; error?: { message: string; at: number; rev: number } };
export type WhiteboardRenderer = {
  status(): WhiteboardRendererStatus;
  render(card: PinnedCard, opts: { timeoutMs: number }): Promise<RenderOutcome>;
  changed(cardId: string, key: RenderKey, pin: () => PinnedCard | undefined): void;
  latest(cardId: string): CardRenders;
  forget(cardId: string): void;
  prune?(keepCardIds: ReadonlySet<string>): void;
  stop(): void;
};
export type RenderStatus = WhiteboardRendererStatus & {
  image?: { rev: number; at: number; ageMs: number; width: number; height: number; tiles: number; tileHeight: number; current: boolean; capped?: { capPx: number }; origin?: Point; scale?: number };
  error?: { message: string; at: number; rev: number };
};
const NO_RENDERER_REASON = 'Cards are not rendered to images in this office yet: it has no renderer (a headless Chromium) set up, so there are no PNGs, thumbnails or wall images. Everything else on the board works.';
export class NoRenderer implements WhiteboardRenderer {
  constructor(private reason = NO_RENDERER_REASON) {}
  status(): WhiteboardRendererStatus {
    return { available: false, reason: this.reason };
  }
  async render(): Promise<RenderOutcome> {
    return { ok: false, error: this.reason };
  }
  changed() {}
  latest(): CardRenders {
    return {};
  }
  forget() {}
  stop() {}
}
export const renderKey = (card: Card, width = 1280): RenderKey => ({ card: card.id, content: card.revs.content, state: card.revs.state, marks: card.revs.marks, width });
export const sameKey = (a: RenderKey, b: RenderKey): boolean => a.card === b.card && a.content === b.content && a.state === b.state && a.marks === b.marks && a.width === b.width;
export function renderStatus(renderer: WhiteboardRenderer, card: Card | undefined, cardId: string, now = Date.now()): RenderStatus {
  const s = renderer.status();
  const out: RenderStatus = { ...s };
  const last = renderer.latest(cardId);
  if (last.image) {
    const i = last.image;
    out.image = {
      rev: i.rev,
      at: i.at,
      ageMs: Math.max(0, now - i.at),
      width: i.width,
      height: i.height,
      tiles: i.tiles.length,
      tileHeight: i.tileHeight,
      current: !!card && sameKey(i.key, renderKey(card, i.key.width)),
      ...(i.capped ? { capped: i.capped } : {}),
      ...(i.origin ? { origin: i.origin } : {}),
      ...(i.scale !== undefined ? { scale: i.scale } : {}),
    };
  }
  if (last.error) out.error = last.error;
  return out;
}
export function renderInfo(renderer: WhiteboardRenderer, card: Card | undefined, cardId: string): WhiteboardRenderInfo | undefined {
  const { image, error } = renderer.latest(cardId);
  if (!image && !error) return undefined;
  return { ...(image ? { rev: image.rev, at: image.at } : {}), current: !!card && !!image && sameKey(image.key, renderKey(card, image.key.width)), ...(error ? { error: error.message } : {}) };
}
