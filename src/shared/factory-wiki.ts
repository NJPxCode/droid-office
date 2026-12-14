import { forgeOf, normalizeRepo, repoWebUrl } from './floors.js';
export type FactoryWikiNode = { pageId: string; title: string; path: string; order: number; children: FactoryWikiNode[] };
export type FactoryWikiPrivacy = 'private' | 'organization';
export const WIKI_PRIVACY: readonly FactoryWikiPrivacy[] = ['private', 'organization'];
export type FactoryWikiRun = {
  id: string;
  repoUrl: string;
  repo?: string;
  createdAt: number;
  commitHash?: string;
  branch?: string;
  hasLocalChanges?: boolean;
  hasNonRemoteCommits?: boolean;
  pageCount: number;
  privacyLevel?: FactoryWikiPrivacy;
  canUpdatePrivacy?: boolean;
  model?: string;
  droidVersion?: string;
  sessionId?: string;
};
export type FactoryWikiRunDetail = FactoryWikiRun & { pageTree: FactoryWikiNode[] };
export type FactoryWikiPage = { pageId: string; path: string; title: string; content: string; order: number };
export type FactoryWikiHit = { pageId: string; title: string; path: string; snippet: string; matchCount: number };
export type FactoryWikiJobState = 'starting' | 'running' | 'done' | 'failed' | 'cancelled' | 'lost';
export type FactoryWikiJob = { state: FactoryWikiJobState; by: string; startedAt: number; endedAt?: number; lines: string[]; error?: string; sessionId?: string; runId?: string; commit?: string; model?: string; modelName?: string };
export type DroidModel = { id: string; name: string; custom?: boolean; efforts?: string[]; defaultEffort?: string };
export const WIKI_DEFAULT_MODEL = 'glm-5.3-flash';
export const isModelId = (v: unknown): v is string => typeof v === 'string' && /^\w[\w.:/@-]{0,119}$/.test(v);
export type FactoryWikiFloor = { repoUrl?: string; why?: string; latest?: FactoryWikiRun; history: FactoryWikiRun[]; fetchedAt: number; noAccess?: string; job?: FactoryWikiJob };
export type FactoryWikiState = { runs: FactoryWikiRun[]; floors: Record<string, FactoryWikiFloor>; fetchedAt: number; error?: string };
export const emptyWiki = (): FactoryWikiState => ({ runs: [], floors: {}, fetchedAt: 0 });
export const WIKI_HISTORY_MAX = 20;
export const WIKI_JOB_LINES = 6;
export const WIKI_JOB_ERROR_LINES = 20;
export const WIKI_SEARCH_LIMIT = 30;
export function wikiRepoOf(repo: string | undefined): { repoUrl: string } | { why: string } {
  if (!repo) return { why: 'This floor’s checkout has no origin remote on GitHub or GitLab, so Factory can’t keep a wiki for it.' };
  return !forgeOf(repo) ? { why: 'AutoWiki needs a repository on GitHub or GitLab.' } : { repoUrl: repoWebUrl(repo) };
}
export function sameRepo(a: string | undefined, b: string | undefined): boolean {
  const x = normalizeRepo(a);
  const y = normalizeRepo(b);
  return !!x && !!y && x.toLowerCase() === y.toLowerCase();
}
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const timeOf = (v: unknown) => {
  const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isFinite(t) ? t : undefined;
};
const intOf = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
export function wikiNodeOf(raw: unknown, depth = 0): FactoryWikiNode | undefined {
  if (!raw || typeof raw !== 'object' || depth > 8) return undefined;
  const r = raw as Record<string, unknown>;
  const pageId = str(r.pageId);
  const path = str(r.path) ?? '';
  if (!pageId) return undefined;
  const children = Array.isArray(r.children) ? r.children.map((c) => wikiNodeOf(c, depth + 1)).filter((c): c is FactoryWikiNode => !!c) : [];
  return children.sort((a, b) => a.order - b.order), { pageId, title: str(r.title) ?? (path.split('/').pop() || pageId), path, order: intOf(r.order), children };
}
export function wikiRunOf(raw: unknown): FactoryWikiRun | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const id = str(r.wikiRunId) ?? str(r.id);
  if (!id) return undefined;
  const repoUrl = str(r.repoUrl) ?? '';
  const model = r.modelUsed && typeof r.modelUsed === 'object' ? str((r.modelUsed as { id?: unknown }).id) : str(r.modelUsed);
  const privacy = WIKI_PRIVACY.find((p) => p === r.privacyLevel);
  const run: FactoryWikiRun = { id, repoUrl, createdAt: timeOf(r.createdAt) ?? 0, pageCount: intOf(r.pageCount) };
  const repo = normalizeRepo(repoUrl);
  if (repo) run.repo = repo;
  if (str(r.commitHash)) run.commitHash = str(r.commitHash);
  if (str(r.branch)) run.branch = str(r.branch);
  if (bool(r.hasLocalChanges) !== undefined) run.hasLocalChanges = bool(r.hasLocalChanges);
  if (bool(r.hasNonRemoteCommits) !== undefined) run.hasNonRemoteCommits = bool(r.hasNonRemoteCommits);
  if (privacy) run.privacyLevel = privacy;
  if (bool(r.canUpdatePrivacy) !== undefined) run.canUpdatePrivacy = bool(r.canUpdatePrivacy);
  if (model) run.model = model;
  if (str(r.droidVersion)) run.droidVersion = str(r.droidVersion);
  if (str(r.sourceSessionId)) run.sessionId = str(r.sourceSessionId);
  return run;
}
export function wikiRunDetailOf(raw: unknown): FactoryWikiRunDetail | undefined {
  const run = wikiRunOf(raw);
  if (!run) return undefined;
  const tree = (raw as { pageTree?: unknown }).pageTree;
  const pageTree = Array.isArray(tree) ? tree.map((n) => wikiNodeOf(n)).filter((n): n is FactoryWikiNode => !!n) : [];
  return pageTree.sort((a, b) => a.order - b.order), { ...run, pageTree };
}
export function wikiPageOf(raw: unknown): FactoryWikiPage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const pageId = str(r.pageId);
  if (!pageId) return undefined;
  const path = str(r.path) ?? '';
  return { pageId, path, title: str(r.title) ?? (path || pageId), content: typeof r.content === 'string' ? r.content : '', order: intOf(r.order) };
}
export function wikiHitOf(raw: unknown): FactoryWikiHit | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const pageId = str(r.pageId);
  return !pageId ? undefined : { pageId, title: str(r.title) ?? pageId, path: str(r.path) ?? '', snippet: typeof r.snippet === 'string' ? r.snippet : '', matchCount: intOf(r.matchCount) };
}
export function flattenWiki(tree: readonly FactoryWikiNode[], depth = 0, out: { node: FactoryWikiNode; depth: number }[] = []): { node: FactoryWikiNode; depth: number }[] {
  for (const node of tree) void (out.push({ node, depth }), flattenWiki(node.children, depth + 1, out));
  return out;
}
const pagePath = (p: string): string =>
  p
    .replace(/^\.?\/+/, '')
    .replace(/\.(md|markdown)$/i, '')
    .replace(/(^|\/)index$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
export function resolveWikiLink(tree: readonly FactoryWikiNode[], from: string, href: string): { pageId: string; hash: string } | undefined {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return undefined;
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt + 1) : '';
  let rel = (hashAt >= 0 ? href.slice(0, hashAt) : href).replace(/\?.*$/, '');
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return undefined;
  }
  const pages = flattenWiki(tree).map((x) => x.node);
  if (!rel) {
    const self = pages.find((p) => p.path === from);
    return self ? { pageId: self.pageId, hash } : undefined;
  }
  const byId = pages.find((p) => p.pageId === rel);
  if (byId) return { pageId: byId.pageId, hash };
  const candidates: string[] = [];
  if (rel.startsWith('/')) candidates.push(rel);
  else {
    const self = pages.find((p) => p.path === from);
    const folder = from.split('/').slice(0, -1);
    const own = from.split('/');
    for (const base of self?.children.length ? [own, folder] : [folder, own]) {
      const parts = [...base];
      let ok = true;
      for (const seg of rel.split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
          if (!parts.length) ok = false;
          parts.pop();
        } else parts.push(seg);
      }
      if (ok) candidates.push(parts.join('/'));
    }
    candidates.push(rel);
  }
  for (const c of candidates) {
    const want = pagePath(c);
    const hit = pages.find((p) => pagePath(p.path) === want);
    if (hit) return { pageId: hit.pageId, hash };
  }
  return undefined;
}
export function wikiShelfLine(floor: FactoryWikiFloor | undefined): string {
  const job = floor?.job;
  if (job && (job.state === 'starting' || job.state === 'running')) return 'AutoWiki: writing…';
  return floor?.latest ? `AutoWiki: ${floor.latest.pageCount} page${floor.latest.pageCount === 1 ? '' : 's'}` : floor?.why ? '' : 'Generate AutoWiki';
}
