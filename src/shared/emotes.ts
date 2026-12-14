export const EMOTES = [
  { id: 'wave', emoji: '👋', label: 'Wave', seconds: 2.2 },
  { id: 'thumbs', emoji: '👍', label: 'Thumbs up', seconds: 1.8 },
  { id: 'clap', emoji: '👏', label: 'Clap', seconds: 2.2 },
  { id: 'dance', emoji: '🕺', label: 'Dance', seconds: 4 },
  { id: 'point', emoji: '👉', label: 'Point', seconds: 2 },
  { id: 'facepalm', emoji: '🤦', label: 'Facepalm', seconds: 2.4 },
] as const;
export type Emote = (typeof EMOTES)[number];
export type EmoteId = Emote['id'];
export const EMOTE_BY_ID = new Map<string, Emote>(EMOTES.map((e) => [e.id, e]));
export const isEmote = (x: unknown): x is EmoteId => typeof x === 'string' && EMOTE_BY_ID.has(x);
export const EMOTE_BURST = 3;
export const EMOTE_EVERY = 2000;
export class EmoteBucket {
  private tokens = EMOTE_BURST;
  private at = 0;
  constructor(private every = EMOTE_EVERY) {}
  take(now: number): boolean {
    return void ((this.tokens = Math.min(EMOTE_BURST, this.tokens + (now - this.at) / this.every)), (this.at = now)), this.tokens < 1 ? false : ((this.tokens -= 1), true);
  }
}
