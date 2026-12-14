export const MAX_FLOORS = 16;
export type FloorPalette = { name: string; wall: string; trim: string; floor: string; floorAlt: string; seam: string };
export const FLOOR_PALETTES: FloorPalette[] = [
  { name: 'Graphite', wall: '#878787', trim: '#ee6018', floor: '#6a6a6a', floorAlt: '#727272', seam: '#a2a2a2' },
  { name: 'Steel', wall: '#84898e', trim: '#5c636b', floor: '#686c72', floorAlt: '#707478', seam: '#a0a6ac' },
  { name: 'Concrete', wall: '#8c8a87', trim: '#75716a', floor: '#72706c', floorAlt: '#787774', seam: '#a9a8a2' },
  { name: 'Carbon', wall: '#7b7b7b', trim: '#3a3a3a', floor: '#5c5c5c', floorAlt: '#626262', seam: '#8e8e8e' },
  { name: 'Oxide', wall: '#8a817d', trim: '#a2481a', floor: '#70665e', floorAlt: '#776e64', seam: '#a99a8e' },
  { name: 'Gunmetal', wall: '#83868e', trim: '#484c55', floor: '#666a72', floorAlt: '#6e7278', seam: '#9ea4ae' },
  { name: 'Ash', wall: '#969696', trim: '#7a7a7a', floor: '#787878', floorAlt: '#7e7e7e', seam: '#b2b2b2' },
  { name: 'Ember', wall: '#8a807b', trim: '#d15010', floor: '#6e6461', floorAlt: '#756c68', seam: '#a89890' },
  { name: 'Iron', wall: '#818181', trim: '#565656', floor: '#646464', floorAlt: '#6c6c6c', seam: '#9a9a9a' },
  { name: 'Signal', wall: '#878481', trim: '#b8541c', floor: '#6c6866', floorAlt: '#74706e', seam: '#a6a09c' },
];
export const floorPalette = (i: number): FloorPalette => FLOOR_PALETTES[((i % FLOOR_PALETTES.length) + FLOOR_PALETTES.length) % FLOOR_PALETTES.length];
export type Forge = 'github' | 'gitlab';
const DEFAULT_GITLAB_HOST = 'gitlab.com';
const GH_OWNER = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const GH_NAME = /^[a-zA-Z0-9_.-]{1,100}$/;
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const GL_SEGMENT = /^[a-zA-Z0-9_](?:[a-zA-Z0-9_.-]{0,253}[a-zA-Z0-9_-])?$/;
const GL_MAX_SEGMENTS = 21;
export function normalizeRepo(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let s = value.trim().replace(/^(https?:\/\/)[^/@\s]+@/i, '$1');
  if (s.length > 400) return undefined;
  let host: string | undefined;
  const url = /^(?:(?:https?|ssh|git):\/\/)?(?:[\w.~%-]+@)?([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?::\d+)?[/:](.*)$/.exec(s);
  if (url) void ((host = url[1].toLowerCase()), (s = url[2]));
  else if (/^[a-z]+:\/\//i.test(s) || s.includes('@')) return undefined;
  s = s.replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '');
  if (host && host !== 'github.com') return gitlabRepo(host, s);
  if (!host && s.split('/').length >= 3) return gitlabRepo(DEFAULT_GITLAB_HOST, s);
  const parts = s.replace(/\.git$/i, '').split('/');
  if (parts.length < 2) return undefined;
  const [owner, repo] = parts;
  return !GH_OWNER.test(owner) ? undefined : !GH_NAME.test(repo) || repo === '.' || repo === '..' ? undefined : `${owner}/${repo}`;
}
function gitlabRepo(host: string, rest: string): string | undefined {
  if (!HOST.test(host)) return undefined;
  const parts = rest
    .replace(/\/-(?:\/.*)?$/, '')
    .replace(/\.git$/i, '')
    .split('/');
  return parts.length < 2 || parts.length > GL_MAX_SEGMENTS ? undefined : !parts.every((p) => GL_SEGMENT.test(p) && !/\.(?:git|atom)$/i.test(p)) ? undefined : `${host}/${parts.join('/')}`;
}
export type CloneUrl = { forge: Forge; host: string; repo: string; name: string; path: string; cloneUrl: string; ssh: boolean };
export function isGitlabDomain(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'gitlab.com' || /(^|\.)gitlab\./.test(h);
}
export function parseCloneUrl(value: unknown, extraGitlabHost?: (host: string) => boolean): CloneUrl | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 400 || /\s/.test(trimmed)) return undefined;
  const match = /^(?:(https?|ssh|git):\/\/)?(?:([\w.~%-]+(?::[^/@\s]*)?)@)?([a-z0-9.-]+\.[a-z]{2,})(?::(\d+))?([/:])(.+)$/i.exec(trimmed);
  if (!match) return undefined;
  const scheme = match[1]?.toLowerCase();
  const userInfo = match[2];
  const rawHost = match[3].toLowerCase();
  const port = match[4];
  const sep = match[5];
  if (sep === ':' && (scheme === 'http' || scheme === 'https' || (!scheme && !userInfo))) return undefined;
  if (port && !scheme) return undefined;
  const rest = match[6].replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '');
  const ssh = scheme === 'ssh' || (!scheme && Boolean(userInfo) && sep === ':');
  const host = rawHost === 'www.github.com' ? 'github.com' : rawHost === 'www.gitlab.com' ? 'gitlab.com' : rawHost;
  if (host === 'github.com') {
    const parts = rest.split('/');
    if (parts.length < 2) return undefined;
    const owner = parts[0];
    const name = parts[1].replace(/\.git$/i, '');
    if (!GH_OWNER.test(owner)) return undefined;
    if (!GH_NAME.test(name) || name === '.' || name === '..') return undefined;
    const repo = `${owner}/${name}`;
    return {
      forge: 'github',
      host,
      repo,
      name,
      path: repo,
      cloneUrl: ssh ? `git@github.com:${repo}.git` : `https://github.com/${repo}.git`,
      ssh,
    };
  }
  const hasGitlabMarker = rest.includes('/-/');
  if (!isGitlabDomain(host) && !hasGitlabMarker && !extraGitlabHost?.(host)) return undefined;
  const gl = gitlabRepo(host, rest);
  if (!gl) return undefined;
  const pathOnHost = gl.slice(host.length + 1);
  const name = pathOnHost.split('/').pop()!;
  const httpScheme = scheme === 'http' && host !== 'gitlab.com' ? 'http' : 'https';
  const cloneUrl = ssh ? (port ? `ssh://git@${host}:${port}/${pathOnHost}.git` : `git@${host}:${pathOnHost}.git`) : `${httpScheme}://${host}${port ? `:${port}` : ''}/${pathOnHost}.git`;
  return { forge: 'gitlab', host, repo: gl, name, path: pathOnHost, cloneUrl, ssh };
}
export const forgeOf = (repo: string | undefined): Forge | undefined => (!repo ? undefined : repo.split('/')[0].includes('.') ? 'gitlab' : 'github');
export function gitlabParts(repo: string): { host: string; path: string } {
  const i = repo.indexOf('/');
  return { host: repo.slice(0, i), path: repo.slice(i + 1) };
}
export const repoPath = (repo: string): string => (forgeOf(repo) === 'gitlab' ? gitlabParts(repo).path : repo);
export function repoWebUrl(repo: string): string {
  return forgeOf(repo) === 'gitlab' ? `https://${repo}` : `https://github.com/${repo}`;
}
export type ForgeWords = { site: 'GitHub' | 'GitLab'; cli: 'gh' | 'glab'; pr: string; pull: string; ref(n: number): string };
const WORDS: Record<Forge, ForgeWords> = { github: { site: 'GitHub', cli: 'gh', pr: 'PR', pull: 'pull request', ref: (n) => `#${n}` }, gitlab: { site: 'GitLab', cli: 'glab', pr: 'MR', pull: 'merge request', ref: (n) => `!${n}` } };
export const forgeWords = (forge: Forge | undefined): ForgeWords => WORDS[forge ?? 'github'];
export const repoChoices = (floors: readonly { id: string; name: string; branch?: string; plain?: boolean }[], current: string | null | undefined): { id: string; name: string }[] =>
  floors.filter((f) => f.id !== current && f.branch && !f.plain).map((f) => ({ id: f.id, name: f.name }));
export function returnLanding(wanted: string | null, floorIds: readonly string[], roofId: string): { onRoof: boolean; floorId: string | undefined; back: boolean; gone: boolean } {
  const known = wanted !== null && floorIds.includes(wanted);
  const gone = wanted !== null && wanted !== roofId && !known;
  const onRoof = (wanted === roofId || gone) && floorIds.length > 0;
  const floorId = onRoof ? undefined : known ? wanted : floorIds[0];
  const back = !gone && wanted !== null && (onRoof || floorId === wanted);
  return { onRoof, floorId, back, gone };
}
