import test from 'node:test';
import assert from 'node:assert/strict';
import { FactoryApi } from '../src/server/factory/api.js';
import type { FeatureHost } from '../src/server/factory/feature.js';
import { SessionsFeature } from '../src/server/factory/sessions.js';
import { WikiFeature } from '../src/server/factory/wiki.js';
import { computerOf, metricOf } from '../src/shared/factory-computers.js';
import { ciRunOf, workflowOf } from '../src/shared/factory-ci.js';
import { SESSION_TITLE_MAX, sessionOf } from '../src/shared/factory-sessions.js';
import { wikiRunOf } from '../src/shared/factory-wiki.js';
import { isFactoryFeature } from '../src/shared/factory.js';
const KEY = 'fk-test-features-1234';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;
function factory(routes: Record<string, Handler>) {
  const seen: string[] = [];
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push(url.pathname + url.search);
    const r = routes[url.pathname];
    return r ? r(url, init) : json(404, { detail: `no ${url.pathname}` });
  }) as typeof fetch;
  return { api: new FactoryApi(KEY, fn), fn, seen };
}
function host() {
  let changes = 0;
  const h: FeatureHost & { changes: () => number } = { changed: () => changes++, pollSoon: () => {}, api: () => undefined, toast: () => {}, changes: () => changes };
  return h;
}
test('sessions: the newest page, with titles cut, and the detail route with credits', async () => {
  const long = 'x'.repeat(500);
  const f = factory({
    '/api/v0/sessions': () =>
      json(200, {
        sessions: [
          {
            sessionId: 's1',
            title: long,
            status: 'running',
            messageCount: 3,
            createdAt: 1,
            updatedAt: 2,
            computerId: 'orb-id',
            sessionSettings: { model: 'opus', reasoningEffort: 'high' },
            artifacts: [{ id: 'pr', url: 'https://github.com/o/r/pull/1', kind: 'pull_request', action: 'create', externalId: 'o/r#1' }, {}],
          },
          { sessionId: 's2', title: 'Local', status: 'running', parent_session_id: 's1' },
          { title: 'no id' },
        ],
        pagination: { hasMore: true, nextCursor: 'c' },
      }),
    '/api/v0/sessions/s1': () => json(200, { sessionId: 's1', title: 'One', status: 'idle', factoryCredits: 841059 }),
    '/api/v0/sessions/nope': () => json(200, {}),
  });
  const feature = new SessionsFeature(host(), { now: () => 42 });
  void (await feature.poll(f.api), assert.match(f.seen[0], /limit=50/));
  const s = feature.state();
  void (assert.equal(s.items.length, 2), assert.equal(s.hasMore, true), assert.equal(s.fetchedAt, 42));
  const one = s.items.find((x) => x.id === 's1')!;
  void (assert.equal(one.title.length, SESSION_TITLE_MAX), assert.equal(one.model, 'opus'), assert.equal(one.effort, 'high'));
  assert.deepEqual(one.artifacts, [{ id: 'pr', kind: 'pull_request', url: 'https://github.com/o/r/pull/1', action: 'create', externalId: 'o/r#1' }]);
  void (assert.equal(one.credits, 841059, 'credits come from the session’s own read'), assert.equal(s.items.find((x) => x.id === 's2')?.parentId, 's1'));
  const detail = feature.routes.find((r) => r.method === 'GET' && r.path === '/:id')!;
  const answer = (await detail.handle({ api: f.api, params: { id: 's1' } } as never)) as { session: { id: string; credits?: number }; credits?: number };
  void (assert.equal(answer.session.id, 's1'), assert.equal(answer.credits, 841059), await assert.rejects(() => Promise.resolve(detail.handle({ api: f.api, params: { id: 'nope' } } as never)), /No such session/));
});
test('wiki: the runs, and whether a repository may get one', async () => {
  const f = factory({
    '/api/v0/wiki': () => json(200, { wikiRuns: [{ wikiRunId: 'w1', repoUrl: 'https://github.com/o/r', createdAt: '2026-10-01T00:00:00Z', pageCount: 5 }, { nope: 1 }] }),
    '/api/v0/wiki/upload-access': (url) => json(200, { allowed: url.searchParams.get('repoUrl') === 'https://github.com/o/r' }),
  });
  const feature = new WikiFeature(host(), { now: () => 3 });
  await feature.poll(f.api);
  const s = feature.state();
  void (assert.equal(s.runs.length, 1), assert.equal(s.runs[0].id, 'w1'), assert.equal(s.runs[0].createdAt, Date.parse('2026-10-01T00:00:00Z')), assert.equal(s.runs[0].pageCount, 5), assert.equal(s.fetchedAt, 3));
  const route = feature.routes[0];
  assert.deepEqual(await route.handle({ api: f.api, query: new URLSearchParams('repoUrl=https://github.com/o/r') } as never), { allowed: true });
  await assert.rejects(() => Promise.resolve(route.handle({ api: f.api, query: new URLSearchParams() } as never)), /Say which repository/);
});
test('the shared shapes skip what isn’t there', () => {
  void (assert.equal(computerOf(null), undefined), assert.equal(computerOf({ name: 'x' }), undefined));
  void (assert.deepEqual(computerOf({ id: 'a' }), { id: 'a', name: 'a', providerType: '', managed: true, status: 'active', createdAt: 0 }), assert.equal(metricOf({ timestamp: 'nope' }), undefined));
  void (assert.equal(metricOf(5), undefined), assert.equal(sessionOf(null), undefined), assert.equal(sessionOf({ sessionId: 'x' })?.status, 'idle'), assert.equal(workflowOf('x'), undefined));
  void (assert.equal(ciRunOf({ id: '' }), undefined), assert.equal(ciRunOf(null), undefined), assert.equal(ciRunOf({ runId: 'r', workflowName: 'w', createdAt: 'never' })?.createdAt, undefined));
  void (assert.equal(wikiRunOf(null), undefined), assert.equal(wikiRunOf({ id: 'w' })?.repoUrl, ''), assert.ok(isFactoryFeature('ci')), assert.ok(!isFactoryFeature('serviceAccounts')), assert.ok(!isFactoryFeature(3)));
});
