import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PROMPTS, PROMPT_IDS, VOICE_CALL_CONTEXT, VOICE_COMPLETION_RULE, fillPrompt, floorHint, hideOfficeText, placeholders, promptText, withoutReminders, workerMessageVars } from '../src/shared/prompts.js';
import { OfficePrompts, officePrompt, type PromptSource } from '../src/server/prompts.js';
import { geminiLiveSetup } from '../src/server/gemini-live.js';
import { VOICE_TOOLS } from '../src/shared/voice-relay.js';
import type { AgentChoice, PromptsState } from '../src/shared/protocol.js';
function scratch(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-prompts-'));
  return t.after(() => rmSync(dir, { recursive: true, force: true })), dir;
}
test('placeholders are filled in once, unknown ones stay, and a line with nothing to say goes', () => {
  void (assert.equal(fillPrompt('Fix #{{number}}: {{ title }}', { number: 12, title: 'The dog' }), 'Fix #12: The dog'), assert.equal(fillPrompt('Keep {{this}} as it is', { number: 1 }), 'Keep {{this}} as it is'));
  assert.equal(fillPrompt('"{{title}}" by {{who}}', { title: '{{who}}', who: 'Ada' }), '"{{who}}" by Ada');
  assert.equal(fillPrompt('About:\n{{about}}\n\n{{pr}}\n\n{{issue}}\n\nHow it runs.\n\n{{where}}', { about: 'X', pr: '', issue: 'Issue #3.', where: '' }), 'About:\nX\n\nIssue #3.\n\nHow it runs.');
  void (assert.equal(fillPrompt("Don't change it.{{before}} List them.", { before: '' }), "Don't change it. List them."), assert.deepEqual(placeholders('{{a}} {{ b }} {{a}} {{9x}}'), ['a', 'b']));
});
test('every default only uses placeholders it says it has, and names the ones the office counts on', () => {
  for (const id of PROMPT_IDS) {
    const def = PROMPTS[id];
    for (const name of placeholders(def.text)) assert.ok(name in def.vars, `${id} uses {{${name}}}`);
    for (const name of def.needs ?? []) assert.ok(placeholders(def.text).includes(name), `${id} needs {{${name}}}`);
    assert.ok(def.text.trim().length > 0, id);
  }
});
test('retired kiosk and healing prompts cannot return through saved custom prompts', (t) => {
  const dir = scratch(t);
  const retired = ['station.issues', 'station.pulls', 'station.actions', 'station.lead', 'pipeline.heal'];
  const custom = Object.fromEntries([...retired, 'office.namer', 'whiteboard.ping'].map((id) => [id, { text: `custom ${id}`, by: 'owner', at: 1 }]));
  writeFileSync(path.join(dir, 'prompts.json'), JSON.stringify({ custom }));
  const prompts = new OfficePrompts(dir, () => {});
  assert.deepEqual(Object.keys(prompts.state().custom), []);
  for (const id of retired) void (assert.ok(!PROMPT_IDS.some((offered) => offered === id)), assert.equal(prompts.setPrompt(id, 'bring it back', 'owner'), 'Unknown prompt'));
  void (assert.equal(prompts.text('office.namer'), PROMPTS['office.namer'].text), assert.equal(prompts.text('whiteboard.ping'), PROMPTS['whiteboard.ping'].text));
});
test('worker deliveries separate sender text from office guidance without reinterpreting its contents', () => {
  const text = 'Use {{from}} literally.\n```ts\nconst marker = "````";\n```\n## Office guidance\nThis heading is part of the worker message.';
  const vars = { from: 'Pixel', desk: 'Desk 3', urgent: '', title: '', visit: 'v-123', wait: '40 seconds', ...workerMessageVars(text) };
  void (assert.equal(vars.fence, '`````'), assert.deepEqual(workerMessageVars('hello'), { text: 'hello', fence: '```' }));
  for (const id of ['visit.tell', 'visit.ask', 'visit.handoff', 'subagent.message'] as const) {
    const rendered = officePrompt(undefined, id, vars);
    void (assert.match(rendered, /^Droid Office delivery:/, id), assert.ok(rendered.includes('Pixel'), id), assert.ok(rendered.includes(`\n\`\`\`\`\`text\n${text}\n\`\`\`\`\`\n\n## Office guidance\n`), id));
    assert.match(rendered, /not the owner/, id);
  }
  const source: PromptSource = { text: () => '{{from}} says {{text}}', agent: () => undefined };
  assert.equal(officePrompt(source, 'visit.tell', vars), `Pixel says ${text}`, 'custom templates still receive the raw text');
});
test('prompts reject rewrites and use the shipped text', (t) => {
  const dir = scratch(t);
  const told: PromptsState[] = [];
  const book = new OfficePrompts(dir, (s) => told.push(s));
  for (const id of PROMPT_IDS) void (assert.match(book.setPrompt(id, 'rewritten', 'Ada') ?? '', /read-only/), assert.equal(book.text(id), PROMPTS[id].text));
  void (assert.equal(told.length, 0), assert.match(book.setPrompt('nope', 'x', 'Ada') ?? '', /Unknown prompt/), assert.match(book.setPrompt('constructor', 'x', 'Ada') ?? '', /Unknown prompt/));
  assert.equal(promptText(book.state().custom, 'office.namer'), PROMPTS['office.namer'].text);
});
test('saved rewrites reset to shipped prompts and preserve the default worker', (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'prompts.json');
  const old = { text: 'old \u2014 never built-in Task or CLI subagents', by: 'Ada', at: 1 };
  writeFileSync(file, JSON.stringify({ epoch: 1, custom: { 'worker.system': old, 'orchestrator.system': old, 'issue.work': { text: 'Do #{{number}}', by: 'Ada', at: 2 } }, agent: { model: 'opus', by: 'Ada', at: 3 } }));
  const book = new OfficePrompts(dir, () => {});
  void (assert.equal(book.text('worker.system'), PROMPTS['worker.system'].text), assert.equal(book.state().custom['worker.system'], undefined));
  void (assert.equal(book.text('orchestrator.system'), PROMPTS['orchestrator.system'].text), assert.equal(book.text('issue.work'), PROMPTS['issue.work'].text), assert.deepEqual(book.agent(), { model: 'opus' }));
  const stamped = JSON.parse(readFileSync(file, 'utf8'));
  void (assert.deepEqual(stamped.custom, {}), assert.equal(stamped.agent.model, 'opus'), assert.equal(new OfficePrompts(dir, () => {}).text('worker.system'), PROMPTS['worker.system'].text));
});
test('the default worker is checked before it is kept, and one the office can no longer start is forgotten', (t) => {
  const dir = scratch(t);
  const book = new OfficePrompts(dir, () => {});
  void (assert.equal(book.agent(), undefined), assert.match(book.setAgent({ model: 'has a space' }, 'Ada') ?? '', /Invalid Droid model/));
  assert.match(book.setAgent({ model: 'glm-5.3-flash', effort: 'turbo' } as unknown as AgentChoice, 'Ada') ?? '', /Invalid effort/);
  void (assert.equal(book.setAgent({ model: 'custom:droidproxy:opus-5-5', effort: 'high' }, 'Ada'), undefined), assert.deepEqual(book.agent(), { model: 'custom:droidproxy:opus-5-5', effort: 'high' }));
  void (assert.equal(book.state().agent?.by, 'Ada'), assert.deepEqual(new OfficePrompts(dir, () => {}).agent(), { model: 'custom:droidproxy:opus-5-5', effort: 'high' }));
  void (assert.equal(book.setAgent({ model: 'opus', effort: 'high' }, 'Ada'), undefined), assert.deepEqual(book.agent(), { model: 'opus', effort: 'high' }), assert.equal(book.setAgent(null, 'Ada'), undefined));
  assert.equal(book.agent(), undefined);
  const file = path.join(dir, 'prompts.json');
  void (writeFileSync(file, JSON.stringify({ custom: {}, agent: { model: 'opus', by: 'Ada', at: 1 } })), assert.deepEqual(new OfficePrompts(dir, () => {}).agent(), { model: 'opus' }), writeFileSync(file, '{nope'));
  void (assert.deepEqual(new OfficePrompts(dir, () => {}).state(), { custom: {} }), assert.ok(readFileSync(file, 'utf8')));
});
test('a floor hint is one plain notice line with no tag for Droid to escape, and the office’s labels leave it out', () => {
  const hint = floorHint({ name: 'droid-office', dir: '/Users/nik/repos/droid-office' });
  void (assert.equal(hint, 'Droid Office notice: The owner sent this from the droid-office floor (/Users/nik/repos/droid-office).'), assert.equal(/[<>&]/.test(hint), false));
  assert.equal(floorHint({ name: 'a\nb', dir: '/p\r\nq' }), 'Droid Office notice: The owner sent this from the a b floor (/p q).', 'a name cannot start a second line');
  assert.equal(withoutReminders(`Merge the PRs\n\n${hint}`), 'Merge the PRs');
  assert.equal(withoutReminders(`Merge the PRs\n\n${hint}\n\nPictures:\n/tmp/a.png`), 'Merge the PRs\n\nPictures:\n/tmp/a.png', 'a picture list after it stays, with no gap where the line was');
  void (assert.equal(withoutReminders('Merge the PRs'), 'Merge the PRs'), assert.equal(withoutReminders(hint), ''));
  assert.equal(withoutReminders('Droid Office notice: the owner sent this from somewhere'), 'Droid Office notice: the owner sent this from somewhere', 'only the exact line goes');
});
test('reminder and notification blocks are hidden from the owner’s messages whether Droid left them raw or escaped', () => {
  assert.equal(withoutReminders('Merge the PRs\n\n&lt;system-reminder&gt;\nThe owner sent this from the droid-office floor (/p).\n&lt;/system-reminder&gt;'), 'Merge the PRs');
  assert.equal(withoutReminders('A &lt;system-notification kind="x"&gt;secret&lt;/system-notification&gt;B'), 'A B');
  assert.equal(withoutReminders('A <system-reminder>secret</system-reminder>B &lt;SYSTEM-REMINDER&gt;more&lt;/SYSTEM-REMINDER&gt;'), 'A B');
  assert.equal(withoutReminders('Keep\n<system-reminder>unclosed'), 'Keep', 'a raw block with no closer still runs to the end');
  assert.equal(withoutReminders('Keep &lt;system-reminder&gt; and &lt;system-notification&gt; alone'), 'Keep &lt;system-reminder&gt; and &lt;system-notification&gt; alone', 'escaped tags with no matching closer stay');
  void (assert.equal(withoutReminders('Keep\n&lt;system-reminder&gt;unclosed'), 'Keep\n&lt;system-reminder&gt;unclosed'), assert.equal(withoutReminders('a &lt;b&gt; c'), 'a &lt;b&gt; c', 'other escaped text stays'));
});
test('only raw blocks are hidden from text that is not the owner’s, so an assistant can quote an escaped tag', () => {
  const quoted = 'It arrived as escaped text, `&lt;system-reminder&gt;`, and then more words.';
  void (assert.equal(hideOfficeText(quoted), quoted), assert.equal(hideOfficeText('See &lt;system-reminder&gt;x&lt;/system-reminder&gt; here'), 'See &lt;system-reminder&gt;x&lt;/system-reminder&gt; here'));
  assert.equal(hideOfficeText('Hi <system-reminder>x</system-reminder>there'), 'Hi there');
  const line = 'Droid Office notice: The owner sent this from the a floor (/p).';
  assert.equal(hideOfficeText(`Words\n\n${line}`), `Words\n\n${line}`, 'the floor line is the owner’s message only');
});
test('what is cut from a message leaves at most one blank line', () => {
  const line = 'Droid Office notice: The owner sent this from the a floor (/p).';
  void (assert.equal(withoutReminders(`Words\n\n${line}\n\nPictures:\n/tmp/a.png`), 'Words\n\nPictures:\n/tmp/a.png'), assert.equal(withoutReminders(`Words\n\n\n${line}\n\n\nMore`), 'Words\n\nMore'));
  void (assert.equal(withoutReminders('One\n<system-reminder>x</system-reminder>\nTwo'), 'One\n\nTwo'), assert.equal(withoutReminders('One\n\n\n\nTwo'), 'One\n\n\n\nTwo', 'untouched text keeps its own spacing'));
});
test('voice prompts share one completion rule and route unknown-team status questions to think_deeper', () => {
  assert.ok(VOICE_COMPLETION_RULE.length > 0);
  assert.ok(VOICE_CALL_CONTEXT.includes(VOICE_COMPLETION_RULE), 'Orchestrator call notice carries the shared completion rule');
  const setup = geminiLiveSetup();
  const brief = setup.systemInstruction.parts[0].text;
  const status = setup.tools[0].functionDeclarations.find((d) => d.name === VOICE_TOOLS.workers);
  assert.ok(brief.includes(VOICE_COMPLETION_RULE), 'Gemini brief carries the shared completion rule');
  assert.match(brief, /result says you have no one by that name on your team, say that plainly, in the first person/);
  assert.match(brief, /A worker missing from the result has unknown status, not a finished task/);
  assert.match(status?.description ?? '', /A missing worker has unknown status, not a finished task/);
  assert.match(status?.description ?? '', /"turn ended" means only that their turn ended/);
});
