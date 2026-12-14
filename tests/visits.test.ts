import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_REPLY_MS, TALK_MAX_MS, TALK_MIN_MS, URGENT_WAIT_MS, Visits, independent, type VisitWorkers } from '../src/server/visits.js';
import type { DroidScreen } from '../src/server/droid-screen.js';
import { Team, type TeamWorkers } from '../src/server/team.js';
import { SUBAGENT_DEFAULTS, type AgentChoice, type ServerMsg, type WorkerInfo, type WorkerStatus } from '../src/shared/protocol.js';
import { visitRoute, visitWalkMs, type Visit } from '../src/shared/visits.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const worker = (over: Partial<WorkerInfo> & { id: string; deskId: string }): WorkerInfo => ({
  kind: 'agent',
  name: over.id,
  color: '#fff',
  status: 'done',
  acked: true,
  createdBy: 'test',
  createdAt: 0,
  cols: 100,
  rows: 30,
  open: false,
  ...over,
});
class Fake implements VisitWorkers {
  ws = new Map<string, WorkerInfo>();
  typed: { id: string; text: string }[] = [];
  resumed: { id: string; text: string }[] = [];
  escapes: string[] = [];
  keys: { id: string; key: 'escape' | 'prompt'; at: number }[] = [];
  screens = new Map<string, DroidScreen | undefined>();
  tails = new Map<string, string>();
  refuse?: string;
  clock = () => 0;
  add(w: WorkerInfo) {
    return this.ws.set(w.id, w), w;
  }
  list() {
    return [...this.ws.values()];
  }
  get(id: string) {
    return this.ws.get(id);
  }
  tail(id: string, lines: number) {
    const t = this.tails.get(id);
    return t === undefined ? undefined : t.split('\n').slice(-lines).join('\n');
  }
  prompt(id: string, text: string) {
    if (this.refuse) return this.refuse;
    void (this.typed.push({ id, text }), this.keys.push({ id, key: 'prompt', at: this.clock() }));
    const w = this.ws.get(id);
    if (w) w.lastInputAt = this.clock();
    return undefined;
  }
  refuseResume?: string;
  resume(id: string, text: string) {
    return this.refuseResume ? this.refuseResume : (this.resumed.push({ id, text }), undefined);
  }
  turnScreen(id: string) {
    return this.screens.has(id) ? this.screens.get(id) : this.ws.get(id)?.status === 'working' ? 'busy' : 'idle';
  }
  cancelTurn(id: string) {
    return this.ws.get(id)?.status !== 'working' || this.turnScreen(id) !== 'busy' ? false : (this.escapes.push(id), this.keys.push({ id, key: 'escape', at: this.clock() }), true);
  }
}
type Reply = { status: number; body: Record<string, any> };
function rig(t: { after(fn: () => void): void }) {
  const fake = new Fake();
  let clock = 1_000_000;
  void ((fake.clock = () => clock), fake.add(worker({ id: 'pixel', deskId: 'desk-3', name: 'Pixel', createdAt: 1, task: { name: 'Fix Login', summary: 'Fixing it' }, activity: 'Editing auth.ts', status: 'working' })));
  void (fake.add(worker({ id: 'nibble', deskId: 'desk-9', name: 'Nibble', createdAt: 2 })), fake.add(worker({ id: 'byte', deskId: 'desk-4', name: 'Byte', createdAt: 3, lead: 'pixel' })));
  void (fake.add(worker({ id: 'dot', deskId: 'desk-10', name: 'Dot', createdAt: 4 })), fake.add(worker({ id: 'sh', deskId: 'desk-5', name: 'Shell 🐚', kind: 'shell', createdAt: 5 })));
  fake.tails.set('nibble', 'line 1\nline 2\n$ npm test\nok');
  const settings = { on: true };
  const emitted: ServerMsg[] = [];
  const toasts: string[] = [];
  const visits = new Visits(fake, { on: () => settings.on, emit: (m) => emitted.push(m), toast: (text) => toasts.push(text), now: () => clock });
  t.after(() => visits.stop());
  const r = {
    fake,
    visits,
    settings,
    emitted,
    toasts,
    get now() {
      return clock;
    },
    call(caller: string, body: Record<string, unknown>): Reply {
      const w = fake.get(caller);
      if (!w) throw new Error(`no ${caller}`);
      return visits.handle(w, body) as Reply;
    },
    advance(ms: number) {
      const end = clock + ms;
      while (clock < end) void ((clock = Math.min(end, clock + 250)), visits.tick(clock));
    },
    set(id: string, status: WorkerStatus) {
      const w = fake.get(id)!;
      void ((w.status = status), visits.onWorker({ ...w }));
    },
    lastList(): Visit[] {
      const m = [...emitted].reverse().find((x) => x.t === 'visits');
      return m && m.t === 'visits' ? m.visits : [];
    },
    says() {
      return emitted.filter((m) => m.t === 'visit_say');
    },
    status(caller: string, visit: string): Reply {
      const own = visits as unknown as { runs: Map<string, any>; ended: Map<string, any> };
      const run = own.runs.get(visit);
      if (run && run.visit.visitor === caller) return { status: 200, body: { visit, kind: run.visit.kind, phase: run.after === undefined ? run.visit.phase : 'pending', host: run.hostName, done: !!run.result, ...(run.result ?? {}) } };
      const gone = own.ended.get(visit);
      if (gone && gone.run.visit.visitor === caller)
        return { status: 200, body: { visit, kind: gone.run.visit.kind, phase: 'ended', host: gone.run.hostName, done: true, ...(gone.run.result ?? { ok: false, error: gone.why ?? 'The visit ended' }) } };
      return { status: 404, body: { error: `No visit ${visit} of ${caller}'s` } };
    },
  };
  return r;
}
const walk = (from: string, to: string, slot: number) => visitWalkMs(visitRoute(from, to, slot));
test('worker arrivals, status changes and departures never prompt independent workers automatically', (t) => {
  const r = rig(t);
  const newcomer = r.fake.add(worker({ id: 'newcomer', deskId: 'desk-11' }));
  void (r.visits.onWorker(newcomer), r.set('nibble', 'working'), r.set('nibble', 'done'), r.visits.onWorkerGone(newcomer.id), r.advance(60_000), assert.deepEqual(r.fake.typed, []), assert.deepEqual(r.fake.resumed, []));
  assert.deepEqual(r.emitted, []);
});
test('the roster lists only the independent workers on this floor: no subagents, no shells, none from other floors', (t) => {
  const r = rig(t);
  const res = r.call('pixel', { action: 'roster' });
  void (assert.equal(res.status, 200), assert.deepEqual(res.body.you, { id: 'pixel', name: 'Pixel', desk: 'Desk 3' }));
  assert.deepEqual(
    res.body.roster.map((w: { name: string }) => w.name),
    ['Pixel', 'Nibble', 'Dot'],
  );
  assert.deepEqual(res.body.roster[0], { id: 'pixel', name: 'Pixel', desk: 'Desk 3', status: 'working', busy: true, task: 'Fix Login', activity: 'Editing auth.ts', you: true });
  void (assert.deepEqual(res.body.roster[1], { id: 'nibble', name: 'Nibble', desk: 'Desk 9', status: 'done', busy: false }), assert.equal(independent(r.fake.get('pixel')!), true));
  void (assert.equal(independent(r.fake.get('byte')!), false), assert.equal(independent({ ...r.fake.get('byte')!, lead: undefined }), true));
  const other = new Fake();
  other.add(worker({ id: 'zed', deskId: 'desk-1', name: 'Zed' }));
  const upstairs = new Visits(other, { on: () => true, emit: () => undefined });
  const theirs = upstairs.handle(other.get('zed')!, { action: 'roster' }) as Reply;
  assert.deepEqual(
    theirs.body.roster.map((w: { name: string }) => w.name),
    ['Zed'],
  );
  assert.equal((upstairs.handle(other.get('zed')!, { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'hi' }) as Reply).status, 404);
  assert.equal(r.call('pixel', { action: 'visit', kind: 'tell', worker: 'zed', text: 'hi' }).status, 404);
});
test('subagents, other workers’ subagents and a turned-off office get a clear refusal', (t) => {
  const r = rig(t);
  for (const action of ['whoami', 'roster', 'visit', 'look', 'reply']) {
    const res = r.call('byte', { action, kind: 'tell', worker: 'Nibble', text: 'hi', visit: 'v-1' });
    void (assert.equal(res.status, 403, action), assert.match(res.body.error, /You're a subagent of Pixel: subagents don't visit other workers or see the roster/));
  }
  const target = r.call('nibble', { action: 'visit', kind: 'tell', worker: 'Byte', text: 'x' });
  void (assert.equal(target.status, 403), assert.match(target.body.error, /Byte is a subagent: subagents can't be visited/));
  assert.equal(r.call('nibble', { action: 'visit', kind: 'tell', worker: 'byte', text: 'x' }).status, 403, 'by id too');
  assert.match(r.call('nibble', { action: 'visit', kind: 'tell', worker: 'Shell 🐚', text: 'x' }).body.error, /isn't an agent at a desk here/);
  void (assert.match(r.call('sh', { action: 'roster' }).body.error, /Only agents at a desk/), assert.match(r.call('pixel', { action: 'visit', kind: 'tell', worker: 'pixel', text: 'x' }).body.error, /That's you/));
  assert.match(r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nobody', text: 'x' }).body.error, /No one called Nobody/);
  assert.match(r.call('pixel', { action: 'visit', kind: 'tell', text: 'x' }).body.error, /Name the worker/);
  assert.match(r.call('pixel', { action: 'visit', kind: 'dance', worker: 'Nibble' }).body.error, /A visit is one of tell, ask, handoff/);
  assert.match(r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: '  ' }).body.error, /Give the question in visit_message/);
  assert.match(r.call('pixel', { action: 'look', worker: 'Dot' }).body.error, /Dot has no terminal yet/);
  assert.match(r.call('pixel', { action: 'visit', kind: 'look', worker: 'Nibble' }).body.error, /A visit is one of/, 'a look reads the screen without walking over');
  void (assert.match(r.call('pixel', { action: 'nope' }).body.error, /Unknown action/), (r.settings.on = false));
  for (const action of ['whoami', 'roster', 'visit', 'look', 'reply']) {
    const res = r.call('pixel', { action, kind: 'tell', worker: 'Nibble', text: 'hi', visit: 'v-1' });
    void (assert.equal(res.status, 403, action), assert.match(res.body.error, /Visits between workers are turned off in this office \(⚙️ Settings → Subagents & visits → Visits\)/));
  }
  assert.equal(r.emitted.length, 0, 'nothing was shown');
});
test('a look reads the host screen at once, without a walk, a visit or anything typed in', (t) => {
  const r = rig(t);
  const res = r.call('pixel', { action: 'look', worker: 'nibble', lines: 2 });
  void (assert.equal(res.status, 200), assert.deepEqual(res.body, { host: 'Nibble', text: '$ npm test\nok' }), assert.deepEqual(r.emitted, [], 'no visit is shown'));
  void (assert.equal(r.fake.typed.length, 0, 'nothing is typed into the host'), assert.deepEqual(r.toasts, []));
});
test('a normal tell to a busy host goes in at once as a steer, with no Escape and no queueing for the turn to end', (t) => {
  const r = rig(t);
  r.set('nibble', 'working');
  const id = r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'I renamed auth.ts to session.ts' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0)), assert.equal(r.lastList()[0].phase, 'talking'), assert.deepEqual(r.says(), [{ t: 'visit_say', visit: id, worker: 'pixel', text: 'I renamed auth.ts to session.ts' }]));
  void (assert.equal(r.fake.typed.length, 1, 'in at once, while it still works'), assert.deepEqual(r.fake.escapes, [], 'a normal message never cancels a turn'));
  const { text } = r.fake.typed[0];
  assert.match(text, /^Droid Office delivery: message from Pixel \(Desk 3\), a worker, not the owner\n+## Worker message\n```text\nI renamed auth\.ts to session\.ts\n```\n\n## Office guidance\n/);
  void (assert.match(text, /`visit_message` \(name Pixel, kind "tell"\)/), assert.doesNotMatch(text, /urgent/i), r.advance(TALK_MIN_MS), assert.equal(r.lastList()[0].phase, 'returning'));
  assert.deepEqual(r.status('pixel', id).body, { visit: id, kind: 'tell', phase: 'returning', host: 'Nibble', done: true, ok: true, delivered: true });
});
test('a tell that cannot go in while the visitor stands there is left queued, and goes in as soon as the host can take it', (t) => {
  const r = rig(t);
  r.set('nibble', 'needs_input');
  const id = r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'I renamed auth.ts to session.ts' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0)), assert.equal(r.lastList()[0].phase, 'talking'), r.advance(TALK_MAX_MS), assert.equal(r.fake.typed.length, 0, 'not while it waits on the owner'));
  void (assert.equal(r.lastList()[0].phase, 'returning'), assert.deepEqual(r.status('pixel', id).body, { visit: id, kind: 'tell', phase: 'returning', host: 'Nibble', done: true, ok: true, queued: true }));
  void (r.set('nibble', 'done'), r.advance(250), assert.equal(r.fake.typed.length, 1), assert.match(r.fake.typed[0].text, /I renamed auth\.ts to session\.ts/));
});
test('a tell to a host at rest goes straight in, and a sleeping host is woken with it', (t) => {
  const r = rig(t);
  const id = r.call('pixel', { action: 'visit', kind: 'handoff', worker: 'Nibble', text: 'Write tests for session.ts', title: 'Session tests' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0)), assert.equal(r.fake.typed.length, 1));
  assert.match(r.fake.typed[0].text, /^Droid Office delivery: handoff from Pixel \(Desk 3\), a worker, not the owner\n+## Worker message\n```text\nTask: Session tests\nWrite tests for session\.ts\n```\n\n## Office guidance/);
  void (assert.equal(r.says()[0].text, 'Session tests: Write tests for session.ts'), r.advance(TALK_MIN_MS), assert.equal(r.status('pixel', id).body.delivered, true), r.set('dot', 'offline'));
  void (r.advance(walk('desk-3', 'desk-9', 0)), r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Dot', text: 'wake up' }), r.advance(walk('desk-3', 'desk-10', 0)), assert.equal(r.fake.resumed.length, 1));
  assert.match(r.fake.resumed[0].text, /wake up/);
});
test('an urgent message to a busy host: one Escape, then the message as a new prompt once the turn stops', (t) => {
  const r = rig(t);
  r.set('nibble', 'working');
  const id = r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'Stop: main is broken', urgent: true }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0)), assert.deepEqual(r.fake.escapes, ['nibble'], 'one Escape goes in at once'), assert.equal(r.fake.typed.length, 0, 'not while the turn is still on screen'), r.advance(1000));
  void (assert.equal(r.fake.typed.length, 0), r.fake.screens.set('nibble', 'idle'), r.advance(250), assert.equal(r.fake.typed.length, 1));
  void (assert.deepEqual(
    r.fake.keys.map((k) => [k.id, k.key]),
    [
      ['nibble', 'escape'],
      ['nibble', 'prompt'],
    ],
  ),
  assert.ok(r.fake.keys[1].at > r.fake.keys[0].at, 'the prompt goes in after the Escape'));
  void (assert.match(r.fake.typed[0].text, /Delivery: urgent\. The sender requested cancellation of your running turn\./), r.advance(TALK_MIN_MS), assert.equal(r.status('pixel', id).body.delivered, true));
  assert.match(r.toasts.join('\n'), /Pixel told Nibble \(urgent\)/);
});
test('an urgent message goes in once the status says the turn ended, or after 5 seconds anyway', (t) => {
  const r = rig(t);
  void (r.set('nibble', 'working'), r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'one', urgent: true }), r.advance(walk('desk-3', 'desk-9', 0)), assert.deepEqual(r.fake.escapes, ['nibble']));
  void (r.set('nibble', 'done'),
  r.advance(250),
  assert.deepEqual(
    r.fake.typed.map((x) => x.id),
    ['nibble'],
    'the status left working',
  ),
  r.set('dot', 'working'),
  r.advance(TALK_MIN_MS + walk('desk-3', 'desk-9', 0)));
  void (r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Dot', text: 'two', urgent: true }), r.advance(walk('desk-3', 'desk-10', 0)));
  assert.deepEqual(r.fake.escapes, ['nibble', 'dot'], 'one Escape each, never a second');
  const escaped = r.fake.keys.at(-1)!.at;
  void (r.advance(URGENT_WAIT_MS - 250), assert.equal(r.fake.typed.length, 1, 'not before 5 seconds'), r.advance(250), assert.equal(r.fake.typed.length, 2), assert.equal(r.fake.keys.at(-1)!.key, 'prompt'));
  void (assert.equal(r.fake.keys.at(-1)!.at - escaped, URGENT_WAIT_MS), assert.deepEqual(r.fake.escapes, ['nibble', 'dot']));
});
test('an urgent message to a host at rest goes straight in, with no Escape before it', (t) => {
  const r = rig(t);
  void (r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'now', urgent: true }), r.advance(walk('desk-3', 'desk-9', 0)), assert.equal(r.fake.typed.length, 1));
  void (assert.deepEqual(r.fake.escapes, []), r.set('dot', 'working'), r.fake.screens.set('dot', 'idle'), r.advance(TALK_MIN_MS + walk('desk-3', 'desk-9', 0)));
  void (r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Dot', text: 'now', urgent: true }), r.advance(walk('desk-3', 'desk-10', 0)), assert.equal(r.fake.typed.length, 2), assert.deepEqual(r.fake.escapes, []));
});
test('an urgent message waits for a permission prompt, even one the status has not caught', (t) => {
  const r = rig(t);
  void (r.set('nibble', 'needs_input'), r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'again', urgent: true }), r.advance(walk('desk-3', 'desk-9', 0) + URGENT_WAIT_MS + 1000));
  void (assert.equal(r.fake.typed.length, 0), assert.deepEqual(r.fake.escapes, []), r.set('nibble', 'working'), r.fake.screens.set('nibble', 'asking'), r.advance(URGENT_WAIT_MS + 1000));
  void (assert.equal(r.fake.typed.length, 0, 'Enter would answer the dialog'), assert.deepEqual(r.fake.escapes, []), r.fake.screens.set('nibble', 'busy'), r.advance(250));
  assert.deepEqual(r.fake.escapes, ['nibble'], 'answered, the turn goes on, and the Escape goes in');
});
test('a queued answer that later fails to go in reopens the question for the host', (t) => {
  const r = rig(t);
  const id = r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'Which port?' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0) + TALK_MIN_MS + walk('desk-3', 'desk-9', 0) + 250), assert.deepEqual(r.lastList(), [], 'the asker is home'), r.fake.screens.set('pixel', 'asking'));
  void (assert.equal(r.call('nibble', { action: 'reply', visit: id, text: '5173' }).body.queued, true, 'a dialog holds the answer back'), r.set('pixel', 'exited'), (r.fake.refuseResume = 'its worktree is missing'));
  void (r.fake.screens.set('pixel', 'idle'), r.advance(250), assert.match(r.toasts.at(-1) ?? '', /Couldn't get Nibble's answer to Pixel: its worktree is missing\. The question is open again/));
  r.fake.refuseResume = undefined;
  const again = r.call('nibble', { action: 'reply', visit: id, text: '5173' });
  void (assert.equal(again.status, 200, 'the host can answer again'), assert.equal(r.fake.resumed.at(-1)?.id, 'pixel'), assert.match(r.fake.resumed.at(-1)?.text ?? '', /answer from Nibble/));
});
test('asks expire 30 minutes after delivery, or before delivery if a blocked session never recovers', (t) => {
  const r = rig(t);
  r.set('nibble', 'working');
  const id = r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'Quick one?' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0) + 250), r.advance(ASK_REPLY_MS), assert.match(r.call('nibble', { action: 'reply', visit: id, text: 'late' }).body.error, /This ask expired/));
  assert.deepEqual(r.lastList(), []);
  const q = rig(t);
  q.set('nibble', 'needs_input');
  const queued = q.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'Still there?' }).body.visit;
  void (q.advance(ASK_REPLY_MS + 250), q.set('nibble', 'done'), q.advance(250), assert.deepEqual(q.fake.typed, [], 'an expired queued question never enters the recovered session'));
  void (assert.match(q.call('nibble', { action: 'reply', visit: queued, text: 'late' }).body.error, /This ask expired/), assert.equal(ASK_REPLY_MS, 30 * 60_000));
});
test('two visitors at one host stand side by side and are answered in turn, never mixed', (t) => {
  const r = rig(t);
  const a = r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'First?' }).body.visit;
  const b = r.call('dot', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'Second?' }).body.visit;
  const slots = Object.fromEntries(r.lastList().map((v) => [v.visitor, v.slot]));
  void (assert.deepEqual(slots, { pixel: 0, dot: 1 }),
  r.advance(Math.max(walk('desk-3', 'desk-9', 0), walk('desk-10', 'desk-9', 1))),
  assert.deepEqual(
    r.lastList().map((v) => v.phase),
    ['talking', 'talking'],
  ));
  void (assert.equal(r.fake.typed.length, 1, 'one message at a time'), assert.match(r.fake.typed[0].text, /Dot \(Desk 10\)[\s\S]*Second\?/), assert.ok(r.fake.typed[0].text.includes(b)));
  for (let i = 0; i < 5; i++) void (r.advance(1000), r.status('pixel', a));
  void (assert.equal(r.fake.typed.length, 1, 'the other waits for the turn the first started'), r.set('nibble', 'working'), r.advance(1000), r.call('nibble', { action: 'reply', visit: b, text: 'Yes' }));
  void (r.status('pixel', a), r.set('nibble', 'done'), r.advance(250));
  const questions = r.fake.typed.filter((note) => note.id === 'nibble');
  void (assert.equal(questions.length, 2), assert.match(questions[1].text, /Pixel \(Desk 3\)[\s\S]*First\?/), assert.ok(questions[1].text.includes(a)));
  const c = rig(t);
  void (c.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'one' }), c.call('dot', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'two' }), c.advance(walk('desk-10', 'desk-9', 1)));
  void (assert.equal(c.fake.typed.length, 1), c.advance(15_000), assert.equal(c.fake.typed.length, 2));
});
test('a host or visitor leaving mid-visit ends it cleanly', (t) => {
  const r = rig(t);
  r.set('nibble', 'working');
  const ask = r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'Hm?' }).body.visit;
  const tell = r.call('dot', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'fyi' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0)), r.fake.ws.delete('nibble'), r.visits.onWorkerGone('nibble'));
  const s = r.status('pixel', ask).body;
  void (assert.equal(s.ok, false),
  assert.match(s.error, /Nibble left the floor/),
  assert.deepEqual(
    r.lastList().map((v) => v.phase),
    ['returning', 'returning'],
    'both walk back',
  ));
  assert.match(r.status('dot', tell).body.error ?? '', /Nibble left the floor/);
  const q = rig(t);
  q.set('nibble', 'needs_input');
  const v = q.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'later' }).body.visit;
  void (q.advance(walk('desk-3', 'desk-9', 0)), q.fake.ws.delete('pixel'), q.visits.onWorkerGone('pixel'), assert.deepEqual(q.lastList(), []), q.set('nibble', 'done'), q.advance(1000));
  void (assert.equal(q.fake.typed.length, 0), assert.ok(v));
  const f = rig(t);
  f.fake.refuse = 'Worker is not running';
  const bad = f.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'x' }).body.visit;
  void (f.advance(walk('desk-3', 'desk-9', 0) + TALK_MIN_MS), assert.match(f.status('pixel', bad).body.error, /Couldn't get it to Nibble: Worker is not running/));
});
test('turning visits off ends the ones under way', (t) => {
  const r = rig(t);
  r.set('nibble', 'working');
  const id = r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Nibble', text: 'x' }).body.visit;
  void (r.advance(walk('desk-3', 'desk-9', 0)), (r.settings.on = false), r.advance(250), (r.settings.on = true), assert.match(r.status('pixel', id).body.error, /Visits were turned off/), r.set('nibble', 'done'));
  void (r.advance(1000), assert.equal(r.fake.typed.length, 1, 'the question went in as a steer on arrival, before visits were turned off; nothing more goes in'), assert.equal(r.status('pixel', 'v-nope').status, 404));
});
test('turning visits off mid-walk cancels delivery and a pending next visit', (t) => {
  for (const kind of ['tell', 'ask', 'handoff']) {
    const r = rig(t);
    const first = r.call('pixel', { action: 'visit', kind, worker: 'Nibble', text: 'never deliver' }).body.visit;
    void (r.advance(1000), (r.settings.on = false), r.advance(250), assert.equal(r.lastList()[0].phase, 'returning', kind), r.advance(20_000), (r.settings.on = true));
    void (assert.match(r.status('pixel', first).body.error, /Visits were turned off/, kind), assert.equal(r.fake.typed.length, 0, kind), assert.equal(r.says().length, 0, kind));
  }
  const r = rig(t);
  void (r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'first' }), r.advance(walk('desk-3', 'desk-9', 0) + TALK_MIN_MS + 250));
  const next = r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Dot', text: 'never set off' }).body.visit;
  void ((r.settings.on = false), r.advance(250), (r.settings.on = true), r.advance(30_000), assert.match(r.status('pixel', next).body.error, /Visits were turned off/));
  assert.deepEqual(
    r.fake.typed.map((n) => n.id),
    ['nibble'],
    'a cancelled pending visit never sets off after re-enabling visits',
  );
});
test('a dialog on screen blocks normal and urgent delivery even while the status still says done', (t) => {
  for (const urgent of [false, true]) {
    const r = rig(t);
    void (r.fake.screens.set('nibble', 'asking'), r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'wait for the owner', urgent }), r.advance(walk('desk-3', 'desk-9', 0) + 1000));
    void (assert.equal(r.fake.typed.length, 0), assert.deepEqual(r.fake.escapes, []), r.fake.screens.set('nibble', 'idle'), r.advance(250), assert.equal(r.fake.typed.length, 1));
  }
});
test('an ask queued behind a finished tell gets a delivery window when it sets off', (t) => {
  const r = rig(t);
  void (r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Nibble', text: 'first' }), r.advance(walk('desk-3', 'desk-9', 0) + TALK_MIN_MS + 250), r.set('dot', 'working'));
  const next = r.call('pixel', { action: 'visit', kind: 'ask', worker: 'Dot', text: 'Still time?' });
  void (assert.equal(next.body.queued, true), r.advance(walk('desk-3', 'desk-9', 0)), assert.equal(r.status('pixel', next.body.visit).body.phase, 'walking'), r.advance(walk('desk-3', 'desk-10', 0) + TALK_MIN_MS + 250));
  void (assert.equal(r.status('pixel', next.body.visit).body.delivered, true), assert.equal(r.call('dot', { action: 'reply', visit: next.body.visit, text: 'Yes' }).status, 200));
});
test('an unanswered delivered ask can queue another visit on its way home; an undelivered tell still talks', (t) => {
  for (const [kind, hostStatus] of [
    ['ask', 'working'],
    ['tell', 'needs_input'],
  ] as const) {
    const r = rig(t);
    void (r.set('nibble', hostStatus), r.call('pixel', { action: 'visit', kind, worker: 'Nibble', text: 'still waiting' }), r.advance(walk('desk-3', 'desk-9', 0) + TALK_MIN_MS + 250));
    const next = r.call('pixel', { action: 'visit', kind: 'tell', worker: 'Dot', text: 'not yet' });
    assert.equal(next.status, kind === 'ask' ? 200 : 409);
    if (kind === 'ask') assert.ok(next.body.after > 0);
    else assert.equal(next.body.after, undefined);
  }
});
test('team messages carry on as before beside visits: a lead reaches its subagent with no walk and no visit', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'droid-office-visits-team-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = rig(t);
  const sent: [string, string][] = [];
  const teamWorkers: TeamWorkers = {
    list: () => r.fake.list(),
    get: (id) => r.fake.get(id),
    deskOccupied: (id) => r.fake.list().some((w) => w.deskId === id),
    officeDefault: undefined as AgentChoice | undefined,
    hire: () => 'no',
    prompt: (id, text) => (sent.push([id, text]), undefined),
    resume: () => undefined,
    kill: async () => ({}),
    tail: (id) => r.fake.tail(id, 10),
    setTask: () => undefined,
  };
  const team = new Team(teamWorkers, { dataDir: dir, dir: '/proj', git: true, settings: () => SUBAGENT_DEFAULTS, toast: () => undefined });
  t.after(() => team.stop());
  const res = await team.handle(r.fake.get('pixel')!, { action: 'send', worker: 'Byte', text: 'Use v2' });
  void (assert.equal(res.status, 200), assert.equal(sent[0][0], 'byte'), assert.match(sent[0][1], /^Droid Office delivery: message from your lead Pixel \(a worker, not the owner\)/));
  void (assert.match(sent[0][1], /## Worker message\n```text\nUse v2\n```\n\n## Office guidance/), r.advance(5000), assert.deepEqual(r.emitted, [], 'nobody walked anywhere'));
  assert.equal(team.cannotHire(r.fake.get('nibble')!), undefined);
});
