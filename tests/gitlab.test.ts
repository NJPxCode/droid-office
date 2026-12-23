import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFakeNode } from './helpers/fake-node.js';
import { forgeOf, forgeWords, gitlabParts, normalizeRepo, repoPath, repoWebUrl } from '../src/shared/floors.js';
import { closesOf, GitLab, mergeState, splitDiscussions } from '../src/server/gitlab.js';
test('a missing GraphQL project only clears boards that REST confirms have no open items', { skip: process.platform === 'win32' }, async (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), 'gitlab-board-'));
  const oldPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = oldPath;
    rmSync(bin, { recursive: true, force: true });
  });
  process.env.PATH = `${bin}:${oldPath}`;
  writeFakeNode(
    path.join(bin, 'glab'),
    `
    const endpoint = process.argv.at(-1);
    if (endpoint === 'graphql' && !process.argv.includes('state=opened')) console.log('{"data":{"project":{"issues":{"nodes":[]},"mergeRequests":{"nodes":[]}}}}');
    else if (endpoint === 'graphql') console.log('{"data":{"project":null}}');
    else if (endpoint.startsWith('projects/g%2Fempty/')) console.log('[]');
    else if (endpoint === 'projects/g%2Fbusy/merge_requests?state=opened&per_page=1') console.log('[{"iid":3}]');
    else { console.error('glab: 404 Project Not Found (HTTP 404)'); process.exit(1); }
  `,
  );
  const board = (repo: string) =>
    new GitLab(
      bin,
      `gitlab.com/g/${repo}`,
      () => {},
      () => {},
    );
  const empty = board('empty');
  const busy = board('busy');
  await Promise.all([empty.refresh(), busy.refresh()]);
  for (const state of [empty.issues, empty.pulls]) {
    assert.equal(state.error, undefined);
    assert.deepEqual(state.items, []);
  }
  assert.match(busy.issues.error!, /can't find this project/);
  assert.match(busy.pulls.error!, /can't find this project/);
});
test('GitHub repositories stay owner/repo, however they are typed', () => {
  void (assert.equal(normalizeRepo('nikships/droidproxy'), 'nikships/droidproxy'), assert.equal(normalizeRepo('https://github.com/nikships/droidproxy.git'), 'nikships/droidproxy'));
  void (assert.equal(normalizeRepo('git@github.com:nikships/droidproxy.git'), 'nikships/droidproxy'), assert.equal(normalizeRepo('https://github.com/nikships/droidproxy/issues/12'), 'nikships/droidproxy'));
  const token = 'x'.repeat(400);
  void (assert.equal(normalizeRepo(`https://x-access-token:${token}@github.com/acme/api.git`), 'acme/api'), assert.equal(normalizeRepo('https://user:secret@github.com/acme/api/issues/12'), 'acme/api'));
  assert.equal(forgeOf('nikships/droidproxy'), 'github');
});
test('GitLab projects carry their host and every group they are nested in', () => {
  assert.equal(normalizeRepo('https://gitlab.com/EdmundsGovTech/core/mcsj'), 'gitlab.com/EdmundsGovTech/core/mcsj');
  assert.equal(normalizeRepo('https://gitlab.com/EdmundsGovTech/core/mcsj.git'), 'gitlab.com/EdmundsGovTech/core/mcsj');
  assert.equal(normalizeRepo('git@gitlab.com:EdmundsGovTech/core/mcsj.git'), 'gitlab.com/EdmundsGovTech/core/mcsj');
  assert.equal(normalizeRepo('ssh://git@gitlab.example.org:2222/team/app.git'), 'gitlab.example.org/team/app');
  assert.equal(normalizeRepo('https://gitlab.com/EdmundsGovTech/core/mcsj/-/merge_requests/18675'), 'gitlab.com/EdmundsGovTech/core/mcsj');
  void (assert.equal(normalizeRepo('https://gitlab.com/g/p/-/issues/3#note_1'), 'gitlab.com/g/p'), assert.equal(normalizeRepo('EdmundsGovTech/sabre/mcs-ng'), 'gitlab.com/EdmundsGovTech/sabre/mcs-ng'));
  assert.equal(normalizeRepo('gitlab.com/team/app'), 'gitlab.com/team/app');
  const repo = 'gitlab.com/EdmundsGovTech/core/mcsj';
  void (assert.equal(forgeOf(repo), 'gitlab'), assert.deepEqual(gitlabParts(repo), { host: 'gitlab.com', path: 'EdmundsGovTech/core/mcsj' }), assert.equal(repoPath(repo), 'EdmundsGovTech/core/mcsj'));
  assert.equal(repoWebUrl(repo), 'https://gitlab.com/EdmundsGovTech/core/mcsj');
});
test('nothing that could become an option, a path out or a strange host gets through', () => {
  for (const bad of ['', 'one', '--upload-pack=x/y', '../../etc/passwd', 'gitlab.com/../x', 'gitlab.com/g/..', 'file:///etc/passwd', 'https://gitlab.com/only', 'a/b/c/'.repeat(30), 'x@y/z']) assert.equal(normalizeRepo(bad), undefined, bad);
});
test('GitLab speaks of merge requests, !numbers and glab', () => {
  const w = forgeWords('gitlab');
  void (assert.equal(w.site, 'GitLab'), assert.equal(w.cli, 'glab'), assert.equal(w.pr, 'MR'), assert.equal(w.ref(12), '!12'), assert.equal(forgeWords(undefined).ref(12), '#12'));
});
test('the issues a merge request closes come from its description, as GitLab reads it', () => {
  const url = 'https://gitlab.com/g/p';
  void (assert.deepEqual(closesOf('Closes #12', url), [12]), assert.deepEqual(closesOf('This fixes #3 and #4, resolves https://gitlab.com/g/p/-/issues/9', url), [3, 4, 9]));
  void (assert.deepEqual(closesOf('Closes https://gitlab.com/other/p/-/issues/9', url), [], "another project's issue"), assert.deepEqual(closesOf('See #5 for context', url), []));
});
test("GitLab's merge checks become the PR window's words", () => {
  void (assert.deepEqual(mergeState('MERGEABLE', false), { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }), assert.equal(mergeState('MERGEABLE', true).mergeStateStatus, 'DIRTY'));
  void (assert.equal(mergeState('CONFLICT', false).mergeable, 'CONFLICTING'), assert.equal(mergeState('NEED_REBASE', false).mergeStateStatus, 'BEHIND'));
  void (assert.equal(mergeState('NOT_APPROVED', false).mergeStateStatus, 'BLOCKED'), assert.match(mergeState('DISCUSSIONS_NOT_RESOLVED', false).blocked ?? '', /thread/));
  assert.equal(mergeState('CHECKING', false).mergeable, 'UNKNOWN');
});
test('discussions split into comments, approvals and threads on lines of code', () => {
  const url = 'https://gitlab.com/g/p/-/merge_requests/7';
  const at = '2026-09-28T10:00:00Z';
  const d = splitDiscussions(
    [
      { notes: [{ id: 1, body: 'Looks good', author: { username: 'ada' }, created_at: at }] },
      { notes: [{ id: 2, body: 'approved this merge request', system: true, author: { username: 'grace' }, created_at: at }] },
      { notes: [{ id: 3, body: 'changed the description', system: true, author: { username: 'grace' }, created_at: at }] },
      {
        notes: [
          { id: 4, body: 'Off by one?', author: { username: 'ada' }, created_at: at, position: { new_path: 'src/a.ts', old_path: 'src/a.ts', new_line: 10, old_line: null } },
          { id: 5, body: 'Fixed', author: { username: 'nik' }, created_at: at, position: { new_path: 'src/a.ts', old_path: 'src/a.ts', new_line: 10, old_line: null } },
        ],
      },
      { notes: [{ id: 6, body: 'Removed?', author: { username: 'ada' }, created_at: at, position: { new_path: 'b.ts', old_path: 'b.ts', new_line: null, old_line: 4 } }] },
    ],
    url,
  );
  void (assert.deepEqual(
    d.comments.map((c) => [c.id, c.author, c.url]),
    [['1', 'ada', `${url}#note_1`]],
  ),
  assert.deepEqual(
    d.reviews.map((r) => [r.author, r.state]),
    [['grace', 'APPROVED']],
  ));
  assert.deepEqual(
    d.reviewComments.map((c) => [c.id, c.replyTo, c.path, c.line, c.side]),
    [
      [4, undefined, 'src/a.ts', 10, 'RIGHT'],
      [5, 4, 'src/a.ts', 10, 'RIGHT'],
      [6, undefined, 'b.ts', 4, 'LEFT'],
    ],
  );
});
