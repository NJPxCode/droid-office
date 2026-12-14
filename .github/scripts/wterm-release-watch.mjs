import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const REQUEST_TIMEOUT_MS = 15_000;
export function parseSemver(raw) {
  const match = String(raw ?? '')
    .trim()
    .match(SEMVER_RE);
  return !match ? null : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ? match[4].split('.') : [] };
}
export function compareSemver(aRaw, bRaw) {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) throw new Error(`Invalid semver comparison: "${aRaw}" vs "${bRaw}"`);
  for (const key of ['major', 'minor', 'patch']) if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  for (let i = 0; i < Math.max(aPre.length, bPre.length); i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNum !== bNum) return aNum ? -1 : 1;
    else if (ai !== bi) return ai < bi ? -1 : 1;
  }
  return 0;
}
export function readCurrentWtermVersion(root) {
  const vendoredPkg = path.join(root, 'vendor/wterm-dom/package.json');
  if (existsSync(vendoredPkg)) {
    const { version } = JSON.parse(readFileSync(vendoredPkg, 'utf8'));
    if (version && parseSemver(version)) return version;
  }
  const rootPkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const raw = rootPkg.devDependencies?.['@wterm/dom'] ?? rootPkg.dependencies?.['@wterm/dom'] ?? '';
  const stripped = String(raw).replace(/^[\^~>=<\s]+/, '');
  if (!parseSemver(stripped)) throw new Error(`Unable to determine current @wterm/dom version from ${root} (saw "${raw}")`);
  return stripped;
}
export function hasOpenUpgradePr(pulls, version) {
  const expectedBranch = `chore/wterm-${version}`;
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versionToken = new RegExp(`(^|[^0-9.])v?${escaped}([^0-9.]|$)`);
  return (
    pulls.find((pr) => {
      if (pr?.head?.ref === expectedBranch) return true;
      const title = String(pr?.title ?? '');
      return /\bwterm\b/i.test(title) && versionToken.test(title);
    }) ?? null
  );
}
export const buildWebhookPayload = ({ currentVersion, latestVersion, coreLatestVersion, repo }) => ({
  event: 'wterm_release',
  package: '@wterm/dom',
  current_version: currentVersion,
  latest_version: latestVersion,
  core_latest_version: coreLatestVersion,
  repo,
  upstream_repo: 'vercel-labs/wterm',
  release_url: `https://github.com/vercel-labs/wterm/releases/tag/v${latestVersion}`,
});
async function fetchJson(fetchImpl, url, headers = {}) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${url} failed with HTTP ${res.status}`);
  return res.json();
}
export async function runWatch({ root, env = process.env, fetchImpl = fetch, log = console.log } = {}) {
  const repo = env.GITHUB_REPOSITORY || 'nikships/droid-office';
  const force = env.WTERM_WATCH_FORCE === 'true';
  const dryRun = env.WTERM_WATCH_DRY_RUN === 'true';
  const currentVersion = readCurrentWtermVersion(root);
  const [domLatest, coreLatest] = await Promise.all([fetchJson(fetchImpl, 'https://registry.npmjs.org/@wterm/dom/latest'), fetchJson(fetchImpl, 'https://registry.npmjs.org/@wterm/core/latest')]);
  const latestVersion = String(domLatest?.version ?? '').trim();
  const coreLatestVersion = String(coreLatest?.version ?? '').trim();
  if (!parseSemver(latestVersion)) throw new Error(`Unexpected @wterm/dom version from npm: "${latestVersion}"`);
  if (!force && compareSemver(latestVersion, currentVersion) <= 0) return log(`@wterm/dom is up to date (current=${currentVersion}, npm latest=${latestVersion}).`), { triggered: false, reason: 'up-to-date', currentVersion, latestVersion };
  const ghHeaders = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) };
  const pulls = await fetchJson(fetchImpl, `https://api.github.com/repos/${repo}/pulls?state=open&per_page=100`, ghHeaders);
  const existingPr = hasOpenUpgradePr(Array.isArray(pulls) ? pulls : [], latestVersion);
  if (!force && existingPr) return log(`Upgrade PR for @wterm/dom@${latestVersion} is already open: #${existingPr.number} (${existingPr.html_url}).`), { triggered: false, reason: 'pr-open', pr: existingPr, currentVersion, latestVersion };
  const payload = buildWebhookPayload({ currentVersion, latestVersion, coreLatestVersion, repo });
  if (dryRun) return log(`Dry run: would dispatch webhook for @wterm/dom ${currentVersion} -> ${latestVersion}.`), { triggered: true, dryRun: true, payload, currentVersion, latestVersion, coreLatestVersion };
  const webhookUrl = String(env.WTERM_AUTOMATION_WEBHOOK_URL ?? '').trim();
  const webhookSecret = String(env.WTERM_AUTOMATION_WEBHOOK_SECRET ?? '').trim();
  if (!webhookUrl || !webhookSecret) throw new Error('Missing WTERM_AUTOMATION_WEBHOOK_URL or WTERM_AUTOMATION_WEBHOOK_SECRET secret.');
  const res = await fetchImpl(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': webhookSecret }, body: JSON.stringify(payload), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Webhook dispatch failed with HTTP ${res.status}`);
  return log(`Dispatched Factory webhook for @wterm/dom ${currentVersion} -> ${latestVersion} (HTTP ${res.status}).`), { triggered: true, status: res.status, payload, currentVersion, latestVersion, coreLatestVersion };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  await runWatch({ root });
}
