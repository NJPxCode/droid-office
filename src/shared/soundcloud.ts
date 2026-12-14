export function soundCloudUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port) return;
    if (!['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'].includes(u.hostname)) return;
    return (u.protocol = 'https:'), (u.hostname = 'soundcloud.com'), (u.hash = ''), u.href;
  } catch {
    return;
  }
}
export function soundCloudStationUrl(raw: string): string | undefined {
  const url = soundCloudUrl(raw);
  if (!url) return;
  const u = new URL(url);
  if (!/^\/discover\/sets\/(?:artist|track)-stations:\d+\/?$/.test(u.pathname)) return;
  return (u.pathname = u.pathname.replace(/\/$/, '')), (u.search = ''), u.href;
}
export const SOUNDCLOUD_STATION_MAX_TRACKS = 200;
export type SoundCloudStation = { title: string; tracks: string[] };
