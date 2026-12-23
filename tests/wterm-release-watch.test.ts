import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { buildWebhookPayload, compareSemver, formatUpstreamSummary, hasOpenUpgradePr, readCurrentWtermCommit, readCurrentWtermVersion, runWatch, summarizeUpstreamMain } from '../.github/scripts/wterm-release-watch.mjs';
const WEBHOOK_FILTER = /"event":\s*"wterm_release"[\s\S]*"latest_version":\s*"[0-9]+\.[0-9]+\.[0-9]+/;
function makeFixture(t: TestContext, { vendoredVersion, rootVersion, upstreamCommit }: { vendoredVersion?: string; rootVersion?: string; upstreamCommit?: string }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'wterm-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'droid-office', devDependencies: { '@wterm/dom': rootVersion ?? 'file:vendor/wterm-dom' } }));
  if (vendoredVersion) void (mkdirSync(path.join(dir, 'vendor/wterm-dom'), { recursive: true }), writeFileSync(path.join(dir, 'vendor/wterm-dom/package.json'), JSON.stringify({ name: '@wterm/dom', version: vendoredVersion })));
  if (upstreamCommit) void (mkdirSync(path.join(dir, 'tools'), { recursive: true }), writeFileSync(path.join(dir, 'tools/vendor-wterm-dom.mjs'), `export const UPSTREAM_COMMIT = '${upstreamCommit}';\n`));
  return dir;
}
test('compareSemver orders stable and prerelease versions', () => {
  void (assert.equal(compareSemver('0.6.1', '0.6.1'), 0), assert.equal(compareSemver('0.6.2', '0.6.1'), 1), assert.equal(compareSemver('0.6.10', '0.6.2'), 1), assert.equal(compareSemver('0.6.2-rc.1', '0.6.2'), -1));
  void (assert.equal(compareSemver('0.6.2-rc.2', '0.6.2-rc.1'), 1), assert.equal(compareSemver('0.6.1', '0.7.0'), -1));
});
test('readCurrentWtermVersion reads vendored package first and falls back to package.json', (t) =>
  void (assert.equal(readCurrentWtermVersion(makeFixture(t, { vendoredVersion: '0.6.1' })), '0.6.1'), assert.equal(readCurrentWtermVersion(makeFixture(t, { rootVersion: '^0.6.3' })), '0.6.3')));
test('hasOpenUpgradePr matches branch or exact version token without partial-number false positives', () => {
  const pulls = [
    { number: 610, title: 'feat: upgrade wterm to 0.6.20', head: { ref: 'chore/wterm-0.6.20' }, html_url: 'https://github.com/nikships/droid-office/pull/610' },
    { number: 611, title: 'fix: unrelated 0.6.2 bump', head: { ref: 'fix/other' }, html_url: 'https://github.com/nikships/droid-office/pull/611' },
  ];
  void (assert.equal(hasOpenUpgradePr(pulls, '0.6.2'), null), assert.equal(hasOpenUpgradePr(pulls, '0.6.20')?.number, 610));
});
test('buildWebhookPayload satisfies the Factory webhook payloadRegex filter', () => {
  const payload = buildWebhookPayload({ currentVersion: '0.6.1', latestVersion: '0.6.2', coreLatestVersion: '0.6.2', repo: 'nikships/droid-office' });
  assert.match(JSON.stringify(payload), WEBHOOK_FILTER);
});
test('runWatch skips when up to date, skips when PR is already open, and dispatches webhook on a new release', async (t) => {
  const root = makeFixture(t, { vendoredVersion: '0.6.1' });
  const logs: string[] = [];
  const mockFetch = (npmVersion: string, pulls: unknown[], posts: Array<{ url: string; init: RequestInit }>) => async (url: string | URL, init?: RequestInit) => {
    const target = String(url);
    if (target.startsWith('https://registry.npmjs.org/@wterm/')) return new Response(JSON.stringify({ version: npmVersion }), { status: 200 });
    if (target.includes('/pulls?state=open')) return new Response(JSON.stringify(pulls), { status: 200 });
    return posts.push({ url: target, init: init ?? {} }), new Response(JSON.stringify({ received: true }), { status: 200 });
  };
  const posts1: Array<{ url: string; init: RequestInit }> = [];
  const res1 = await runWatch({ root, env: {}, fetchImpl: mockFetch('0.6.1', [], posts1) as typeof fetch, log: (m: string) => logs.push(m) });
  void (assert.equal(res1.triggered, false), assert.equal(res1.reason, 'up-to-date'), assert.equal(posts1.length, 0));
  const posts2: Array<{ url: string; init: RequestInit }> = [];
  const openPr = { number: 700, title: 'feat: upgrade wterm to 0.6.2', head: { ref: 'chore/wterm-0.6.2' }, html_url: 'https://github.com/nikships/droid-office/pull/700' };
  const res2 = await runWatch({ root, env: {}, fetchImpl: mockFetch('0.6.2', [openPr], posts2) as typeof fetch, log: (m: string) => logs.push(m) });
  void (assert.equal(res2.triggered, false), assert.equal(res2.reason, 'pr-open'), assert.equal(posts2.length, 0));
  const posts3: Array<{ url: string; init: RequestInit }> = [];
  const res3 = await runWatch({
    root,
    env: { GITHUB_REPOSITORY: 'nikships/droid-office', WTERM_AUTOMATION_WEBHOOK_URL: 'https://api.factory.ai/api/webhooks/automations/test/id', WTERM_AUTOMATION_WEBHOOK_SECRET: 'test-secret' },
    fetchImpl: mockFetch('0.6.2', [], posts3) as typeof fetch,
    log: (m: string) => logs.push(m),
  });
  void (assert.equal(res3.triggered, true), assert.equal(posts3.length, 1), assert.equal(posts3[0].url, 'https://api.factory.ai/api/webhooks/automations/test/id'));
  void (assert.equal((posts3[0].init.headers as Record<string, string>)['X-Webhook-Secret'], 'test-secret'), assert.match(String(posts3[0].init.body), WEBHOOK_FILTER));
  await assert.rejects(runWatch({ root, env: {}, fetchImpl: mockFetch('0.6.2', [], []) as typeof fetch, log: () => {} }), /Missing WTERM_AUTOMATION_WEBHOOK_URL/);
});
test('readCurrentWtermCommit, summarizeUpstreamMain, and formatUpstreamSummary handle upstream main commits', (t) => {
  const base = '22ec25e74e2a3985864801df238f4033de572113';
  const head = '295bee5541295fe7dd1d95987a65682cb4d95a5e';
  const root = makeFixture(t, { vendoredVersion: '0.6.1', upstreamCommit: base });
  assert.equal(readCurrentWtermCommit(root), base);
  assert.equal(readCurrentWtermCommit(makeFixture(t, { vendoredVersion: '0.6.1' })), null);
  assert.equal(summarizeUpstreamMain({ ahead_by: 0, commits: [] }, base), null);
  const summary = summarizeUpstreamMain(
    {
      ahead_by: 1,
      html_url: `https://github.com/vercel-labs/wterm/compare/${base}...main`,
      commits: [{ sha: head, html_url: `https://github.com/vercel-labs/wterm/commit/${head}`, commit: { message: 'feat(dom): add hasSelection() (#342)\n\nbody' } }],
      files: [{ filename: 'packages/@wterm/dom/src/wterm.ts' }, { filename: 'apps/docs/content/docs/api-reference.mdx' }],
    },
    base,
  );
  assert.deepEqual(summary?.packages, ['@wterm/dom']);
  assert.equal(summary?.latestShort, '295bee55');
  const md = formatUpstreamSummary(summary!);
  assert.match(md, /<!-- wterm-upstream-watch -->/);
  assert.match(md, /`295bee55`/);
  assert.match(md, /`@wterm\/dom`/);
});
test('runWatch tracks upstream main commits via a single deduplicated issue and closes it once caught up', async (t) => {
  const base = '22ec25e74e2a3985864801df238f4033de572113';
  const head = '295bee5541295fe7dd1d95987a65682cb4d95a5e';
  const root = makeFixture(t, { vendoredVersion: '0.6.1', upstreamCommit: base });
  const compareAhead = { ahead_by: 1, commits: [{ sha: head, html_url: 'https://example.test/c1', commit: { message: 'feat(dom): add hasSelection()' } }], files: [{ filename: 'packages/@wterm/dom/src/wterm.ts' }] };
  const compareEqual = { ahead_by: 0, commits: [], files: [] };
  const run = async (compare: unknown, openIssues: unknown[], env: Record<string, string>) => {
    const writes: Array<{ url: string; method: string; body: string }> = [];
    const fetchImpl = async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.startsWith('https://registry.npmjs.org/@wterm/')) return new Response(JSON.stringify({ version: '0.6.1' }), { status: 200 });
      if (target.includes('/compare/')) return new Response(JSON.stringify(compare), { status: 200 });
      if (target.includes('/issues?state=open')) return new Response(JSON.stringify(openIssues), { status: 200 });
      writes.push({ url: target, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ number: 777 }), { status: 200 });
    };
    const res = await runWatch({ root, env, fetchImpl: fetchImpl as typeof fetch, log: () => {} });
    return { res, writes };
  };
  const env = { GITHUB_REPOSITORY: 'nikships/droid-office', GITHUB_TOKEN: 'gh-tok' };
  const created = await run(compareAhead, [], env);
  void (assert.equal(created.res.reason, 'upstream-main-ahead'), assert.equal(created.res.issue?.action, 'created'), assert.equal(created.writes[0].method, 'POST'));
  const issue = { number: 777, ...JSON.parse(created.writes[0].body) };
  const unchanged = await run(compareAhead, [issue], env);
  void (assert.equal(unchanged.res.issue?.action, 'unchanged'), assert.equal(unchanged.writes.length, 0));
  const updated = await run(compareAhead, [{ ...issue, body: issue.body.replace(base, 'older-base') }], env);
  assert.equal(updated.res.issue?.action, 'updated');
  const closed = await run(compareEqual, [{ number: 778, title: issue.title, body: 'Unrelated' }, issue], env);
  assert.equal(closed.writes[0].url, 'https://api.github.com/repos/nikships/droid-office/issues/777');
  void (assert.equal(closed.res.reason, 'up-to-date'), assert.equal(closed.res.issue?.action, 'closed'), assert.equal(closed.writes[0].method, 'PATCH'));
  const dry = await run(compareAhead, [], { ...env, WTERM_WATCH_DRY_RUN: 'true' });
  void (assert.equal(dry.res.reason, 'upstream-main-ahead'), assert.equal(dry.writes.length, 0));
});
