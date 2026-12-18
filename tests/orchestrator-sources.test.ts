import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCEPTED_TTL_MS, SubmissionLog, promptLines } from '../src/server/orchestrator-sources.js';
import { floorHint, voiceSourceContext } from '../src/shared/prompts.js';
const clock = () => {
  let now = 1_000;
  return { now: () => now, tick: (ms: number) => void (now += ms) };
};
test('a submission is matched whole, however Droid evened out its spaces and line endings', () => {
  const log = new SubmissionLog();
  log.accept('  Merge PR  twelve\r\n\r\n\r\nthen   tell Kai ', 'speech');
  assert.equal(promptLines('  Merge PR  twelve\r\n\r\n\r\nthen   tell Kai '), 'Merge PR twelve\n\nthen tell Kai');
  assert.deepEqual(log.match('Merge PR twelve\n\nthen tell Kai'), { parts: 1, spoken: [0], contexts: [] });
  assert.equal(log.match('Merge PR twelve\n\nthen tell Kai'), undefined, 'a matched message is taken and matches nothing again');
});
test('messages Droid joined at line breaks are told apart, typed and spoken, in order', () => {
  const log = new SubmissionLog();
  void (log.accept('Merge PR 12', 'speech'), log.accept('Also run the tests', 'typed'), log.accept('No, PR 13 instead', 'speech'));
  assert.deepEqual(log.match('Merge PR 12\n\nAlso run the tests\nNo, PR 13 instead'), { parts: 3, spoken: [0, 2], contexts: [] });
  void (log.accept('Merge PR 12', 'speech'), log.accept('No, PR 13 instead', 'speech'));
  assert.deepEqual(log.match('Merge PR 12\n\nNo, PR 13 instead'), { parts: 2, spoken: [0, 1], contexts: [] }, 'a spoken correction rides with the request it corrects');
  void (log.accept('Check CI', 'typed'), log.accept('Deploy it', 'typed'));
  assert.equal(log.match('Check CI\n\nDeploy it'), undefined, 'typed text gets no source guidance');
});
test('a message only matches up to a line break, never mid-line', () => {
  const log = new SubmissionLog();
  log.accept('Merge', 'speech');
  assert.equal(log.match('Merge the PR'), undefined);
  assert.deepEqual(log.match('Merge'), { parts: 1, spoken: [0], contexts: [] }, 'the spoken message still waited for its own submission');
});
test('repeated messages are counted once per occurrence', () => {
  const log = new SubmissionLog();
  void (log.accept('Yes', 'speech'), log.accept('Yes', 'speech'));
  assert.deepEqual(log.match('Yes'), { parts: 1, spoken: [0], contexts: [] });
  assert.deepEqual(log.match('Yes'), { parts: 1, spoken: [0], contexts: [] });
  assert.equal(log.match('Yes'), undefined, 'a third "Yes" was never sent by voice');
  void (log.accept('Yes', 'speech'), log.accept('Yes', 'speech'));
  assert.deepEqual(log.match('Yes\n\nYes'), { parts: 2, spoken: [0, 1], contexts: [] });
  assert.equal(log.match('Yes'), undefined);
});
test('when the same words were both spoken and typed, the source is left out', () => {
  const log = new SubmissionLog();
  void (log.accept('Yes', 'typed'), log.accept('Yes', 'speech'));
  assert.equal(log.match('Yes'), undefined);
  void (log.accept('Stop the deploy', 'speech'), log.accept('Stop the deploy', 'typed'));
  assert.equal(log.match('Stop the deploy\n\nStop the deploy'), undefined);
});
test('office notices, a floor line and picture lists ride after the owner’s words without counting as messages', () => {
  const log = new SubmissionLog();
  log.accept('Check beta', 'speech', { queued: true });
  assert.deepEqual(log.match(`Check beta\n\n${floorHint({ name: 'beta', dir: '/p/beta' })}`), { parts: 1, spoken: [0], contexts: [] });
  log.accept('Read the report', 'speech');
  assert.deepEqual(log.match('Read the report\n\nDroid Office notice: team update\nByte reported back.'), { parts: 1, spoken: [0], contexts: [] });
  void (log.accept('What is on this mock-up?', 'typed', { images: true }), log.accept('And make it blue', 'speech'));
  assert.deepEqual(log.match('What is on this mock-up?\n\nImage 1: /tmp/a.png\nImage 2: /tmp/b.png\n\nAnd make it blue'), { parts: 2, spoken: [1], contexts: [] });
  assert.equal(log.match('Droid Office notice: team update\nByte reported back.'), undefined, 'a wake note alone has no owner words');
  log.accept('Droid Office notice board: put it on the Whiteboard', 'speech');
  assert.deepEqual(log.match('Droid Office notice board: put it on the Whiteboard'), { parts: 1, spoken: [0], contexts: [] }, 'the owner’s words come first, even when they start like a notice');
});
test('text the office never recorded counts as one part of unknown source, before or after the spoken ones', () => {
  const log = new SubmissionLog();
  log.accept('Merge it', 'speech');
  assert.deepEqual(log.match('Merge it\n\nsomething typed\nin the terminal'), { parts: 2, spoken: [0], contexts: [] });
  assert.equal(log.match('something typed in the terminal'), undefined);
  log.accept('Make it blue', 'speech');
  assert.deepEqual(log.match('Image 1: /tmp/a.png\n\nMake it blue'), { parts: 2, spoken: [1], contexts: [] }, 'a picture sent alone, then a spoken steer');
});
test('cancelled steers, messages left over at rest, stale messages and a reset are let go; Ctrl+Enter queued turns survive a cancel', () => {
  const c = clock();
  const log = new SubmissionLog(c.now);
  void (log.accept('Steer this', 'speech'), log.accept('Queue this', 'speech', { queued: true }), log.forget(true));
  assert.equal(log.match('Steer this'), undefined, 'a steer the cancelled turn dropped');
  assert.deepEqual(log.match('Queue this'), { parts: 1, spoken: [0], contexts: [] });
  log.accept('Lost before the rest', 'speech');
  c.tick(20_000);
  void (log.accept('Just sent', 'speech'), log.expire(c.now() - 15_000));
  assert.equal(log.match('Lost before the rest'), undefined, 'the turn ended without it');
  assert.deepEqual(log.match('Just sent'), { parts: 1, spoken: [0], contexts: [] }, 'one sent moments before the rest may still arrive');
  log.accept('Held behind a long watch', 'speech');
  c.tick(2 * 60 * 60_000);
  assert.deepEqual(log.match('Held behind a long watch'), { parts: 1, spoken: [0], contexts: [] }, 'a steer held for hours keeps its source');
  log.accept('Old request', 'speech');
  c.tick(ACCEPTED_TTL_MS);
  assert.equal(log.match('Old request'), undefined, 'the backstop lets go of one that never arrived');
  void (log.accept('Before the reset', 'speech', { queued: true }), log.forget());
  assert.equal(log.match('Before the reset'), undefined);
  for (let i = 0; i < 40; i++) log.accept(`Request ${i}`, 'speech');
  assert.equal(log.match('Request 0'), undefined, 'the log is bounded: the oldest fell off');
  assert.deepEqual(log.match('Request 8'), { parts: 1, spoken: [0], contexts: [] });
});
test('a message deleted from the queue is let go, matched by its text, its picture list or its cut preview', () => {
  const log = new SubmissionLog();
  void (log.accept('Deploy staging', 'speech'), log.accept('Fix the login page', 'speech'), log.accept('Deploy staging', 'typed'));
  log.drop({ text: 'Deploy staging', preview: false, moreLines: 0 });
  assert.equal(log.match('Deploy staging'), undefined, 'only the typed copy is left, so nothing is spoken');
  void (log.accept('Look at this', 'speech', { images: true }), log.drop({ text: 'Look at this\n\nImage 1: /tmp/a.png', preview: false, moreLines: 0 }));
  assert.equal(log.match('Look at this\n\nImage 1: /tmp/a.png'), undefined);
  void (log.accept('Review every open pull request on the website floor\nthen merge the green ones', 'speech'), log.drop({ text: 'Review every open pull request', preview: true, moreLines: 1 }));
  assert.equal(log.match('Review every open pull request on the website floor\nthen merge the green ones'), undefined);
  log.drop({ text: 'Never sent', preview: false, moreLines: 0 });
  assert.deepEqual(log.match('Fix the login page'), { parts: 1, spoken: [0], contexts: [] }, 'a message nobody deleted is still there to be taken');
});
test('source guidance names the spoken parts but never repeats a message', () => {
  const whole = voiceSourceContext(1, [0]);
  assert.match(whole, /^Droid Office notice: This message came through the voice relay\./);
  assert.match(voiceSourceContext(3, [0, 2]), /of the 3 messages joined in it, messages 1 and 3 came from speech and the rest are exact text/);
  assert.match(voiceSourceContext(2, [1]), /message 2 came from speech/);
});
test('a spoken escalation’s call context rides only with its own submission and is dropped with it', () => {
  const log = new SubmissionLog();
  void (log.accept('Hire a worker for the login bug', 'speech', { voiceContext: 'ctx-hire' }), log.accept('Also check CI', 'typed'));
  assert.deepEqual(log.match('Hire a worker for the login bug\n\nAlso check CI'), { parts: 2, spoken: [0], contexts: ['ctx-hire'] });
  void (log.accept('Steer one', 'speech', { voiceContext: 'ctx-steer' }), log.accept('Queued one', 'speech', { queued: true, voiceContext: 'ctx-queued' }), log.forget(true));
  assert.equal(log.match('Steer one'), undefined, 'a cancelled steer takes its context with it');
  assert.deepEqual(log.match('Queued one'), { parts: 1, spoken: [0], contexts: ['ctx-queued'] });
  void (log.accept('Deploy staging', 'speech', { voiceContext: 'ctx-deploy' }), log.drop({ text: 'Deploy staging', preview: false, moreLines: 0 }));
  assert.equal(log.match('Deploy staging'), undefined, 'a message deleted from the queue leaves no context behind');
  void (log.accept('Yes', 'typed'), log.accept('Yes', 'speech', { voiceContext: 'ctx-yes' }));
  assert.equal(log.match('Yes'), undefined, 'the older typed copy is taken first');
  assert.deepEqual(log.match('Yes'), { parts: 1, spoken: [0], contexts: ['ctx-yes'] }, 'the spoken copy keeps its context for its own submission');
});
