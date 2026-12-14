import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cachedLatestRelease, latestGitHubRelease, type GhRunner } from '../src/server/github-releases.js';
const RELEASE = {
  assets: [
    {
      browser_download_url: 'https://github.com/nikships/droid-office/releases/download/v0.1.1161/Droid-Office-0.1.1160.apk',
      digest: 'sha256:6834751605ac972c339e22437bf7e8a248df4cffb0cf4dca81fca96f8b4157ef',
      name: 'Droid-Office-0.1.1160.apk',
      size: 25262837,
      state: 'uploaded',
    },
    {
      browser_download_url: 'https://github.com/nikships/droid-office/releases/download/v0.1.1161/latest-mac.yml',
      digest: 'sha256:0b17811c6a4da3169e1b487cb31ec38b96b5038e439d2882a2ffd969424c1ff1',
      name: 'latest-mac.yml',
      size: 553,
      state: 'uploaded',
    },
  ],
  draft: false,
  prerelease: false,
  tag_name: 'v0.1.1161',
};
test('the latest release is read through gh api, trimmed by jq', async () => {
  const asked: string[][] = [];
  const run: GhRunner = async (args) => (asked.push(args), `${JSON.stringify(RELEASE)}\n`);
  void (assert.deepEqual(await latestGitHubRelease('nikships/droid-office', run), RELEASE), assert.equal(asked.length, 1));
  void (assert.deepEqual(asked[0].slice(0, 3), ['api', 'repos/nikships/droid-office/releases/latest', '--jq']), assert.match(asked[0][3], /browser_download_url, size, digest, state/));
  await assert.rejects(
    latestGitHubRelease('nikships/droid-office', async () => 'not json'),
    /something other than nikships\/droid-office's latest release/,
  );
  for (const out of ['null', '[]', '"v0.1.1161"'])
    await assert.rejects(
      latestGitHubRelease('nikships/droid-office', async () => out),
      /something other than/,
    );
});
test('a cached latest release is shared and coalesced, and a failure is not kept', async () => {
  let calls = 0;
  let fail = true;
  let clock = 0;
  let release!: () => void;
  const run: GhRunner = async () => {
    void (calls++, await new Promise<void>((resolve) => void (release = resolve)));
    if (fail) throw new Error('HTTP 502 from GitHub');
    return JSON.stringify(RELEASE);
  };
  const latest = cachedLatestRelease('nikships/droid-office', run, () => clock, 60_000);
  const first = latest();
  const second = latest();
  void (release(), await assert.rejects(first, /HTTP 502/), await assert.rejects(second, /HTTP 502/), assert.equal(calls, 1, 'concurrent asks share one gh call'), (fail = false));
  const third = latest();
  void (release(), assert.deepEqual(await third, RELEASE), assert.equal(calls, 2, 'a failure is asked again'), (clock = 59_999), assert.deepEqual(await latest(), RELEASE));
  void (assert.equal(calls, 2, 'a success is kept for the ttl'), (clock = 60_000));
  const fourth = latest();
  void (release(), await fourth, assert.equal(calls, 3));
});
