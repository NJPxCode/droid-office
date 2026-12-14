import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { buildWebhookPayload, compareSemver, hasOpenUpgradePr, readCurrentWtermVersion, runWatch } from '../.github/scripts/wterm-release-watch.mjs';
const WEBHOOK_FILTER = /"event":\s*"wterm_release"[\s\S]*"latest_version":\s*"[0-9]+\.[0-9]+\.[0-9]+/;
function makeFixture(t: TestContext, { vendoredVersion, rootVersion }: { vendoredVersion?: string; rootVersion?: string }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'wterm-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'droid-office', devDependencies: { '@wterm/dom': rootVersion ?? 'file:vendor/wterm-dom' } }));
  if (vendoredVersion) void (mkdirSync(path.join(dir, 'vendor/wterm-dom'), { recursive: true }), writeFileSync(path.join(dir, 'vendor/wterm-dom/package.json'), JSON.stringify({ name: '@wterm/dom', version: vendoredVersion })));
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
