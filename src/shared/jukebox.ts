import { soundCloudStationUrl, soundCloudUrl } from './soundcloud.js';
export type JukeboxTune = { id: string; title: string; mood: string };
export const JUKEBOX_TUNES: readonly JukeboxTune[] = [
  { id: 'rainy-window', title: 'Rainy Window', mood: 'slow and dreamy' },
  { id: 'coffee-break', title: 'Coffee Break', mood: 'jazzy, easy swing' },
  { id: 'late-commit', title: 'Late Commit', mood: 'minor key, 2 a.m.' },
  { id: 'green-build', title: 'Green Build', mood: 'bright and bouncy' },
];
export const STREAM = 'stream';
export type JukeboxState = { on: boolean; track: string; url?: string; by?: string; startedAt: number; elapsed: number };
export const tuneById = (id: string): JukeboxTune | undefined => JUKEBOX_TUNES.find((t) => t.id === id);
export function trackTitle(s: Pick<JukeboxState, 'track' | 'url'>): string {
  if (s.track !== STREAM) return tuneById(s.track)?.title ?? 'A tune';
  try {
    const u = new URL(s.url ?? '');
    if (soundCloudStationUrl(u.href)) return `SoundCloud · ${u.pathname.includes('artist-stations:') ? 'Artist station' : 'Track station'}`;
    const file = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    return file ? `${u.hostname} · ${file}` : u.hostname;
  } catch {
    return 'A stream';
  }
}
export function checkStreamUrl(raw: unknown): { url: string } | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { error: 'Paste a link to a stream or an audio file' };
  if (s.length > 2048) return { error: 'That link is too long' };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: "That isn't a web link. Paste an address that starts with https://" };
  }
  return u.protocol !== 'https:' && u.protocol !== 'http:' ? { error: 'Only http and https links can play on the jukebox' } : { url: soundCloudUrl(u.href) ?? u.href };
}
