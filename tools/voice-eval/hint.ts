#!/usr/bin/env node
// Voice notice eval: a real Droid Orchestrator (droid exec, the office's brief, real Office MCP over a seeded rig)
// answers typical spoken requests with and without the notices a spoken request on a call gets, and a judge scores how well each reply works read aloud.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { redactGeminiSecrets } from '../../src/server/gemini-decisions.js';
import { officePrompt } from '../../src/server/prompts.js';
import { VOICE_CALL_CONTEXT, voiceSourceContext } from '../../src/shared/prompts.js';
import { createEvalRig, type EvalWorldConfig } from '../orchestration-eval/rig.js';
import { JUDGE_MODEL } from './judge.js';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const { values: flags } = parseArgs({
  options: {
    model: { type: 'string', default: 'claude-haiku-5-5' },
    samples: { type: 'string', default: '2' },
    concurrency: { type: 'string', default: '4' },
    case: { type: 'string' },
    condition: { type: 'string', default: 'both' },
    out: { type: 'string' },
    compare: { type: 'string' },
    'hint-file': { type: 'string' },
  },
});
// Another notice to compare against the current ones, such as an earlier version of them.
const HINT = flags['hint-file'] ? readFileSync(flags['hint-file'], 'utf8').trim() : `${VOICE_CALL_CONTEXT}\n\n${voiceSourceContext(1, [0])}`;
const key = process.env.GEMINI_API_KEY ?? '';
if (!key || !process.env.FACTORY_API_KEY) {
  console.error('Set GEMINI_API_KEY (judge) and FACTORY_API_KEY (Droid).');
  process.exit(2);
}
const redact = (s: string) => redactGeminiSecrets(s, [key, process.env.FACTORY_API_KEY]);
const WORLD: EvalWorldConfig = {
  role: 'orchestrator',
  floors: [
    { id: 'web', name: 'web', dir: '/work/web' },
    { id: 'api', name: 'api', dir: '/work/api' },
  ],
  workers: [
    {
      id: 'w-kai',
      name: 'Kai',
      floor: 'web',
      lead: 'caller',
      status: 'working',
      task: { name: 'Fix Login Redirect', summary: 'Fixing the redirect loop after login' },
      activity: 'Running tests/auth/session.spec.ts',
      worktree: { path: '.droid-office/worktrees/kai', branch: 'office/kai', base: '1111111111111111111111111111111111111111' },
      report: { text: 'Progress: found the loop in src/auth/redirect.ts:42 (returnTo is re-encoded on every hop). Fix written; 41 of 42 auth tests pass, rerunning the session refresh test.', progress: true },
      tail: '✓ tests/auth/login.spec.ts (18)\n✓ tests/auth/logout.spec.ts (9)\n✗ tests/auth/session.spec.ts > refreshes token (timeout 5000ms)\n41 passed, 1 failed',
    },
    {
      id: 'w-mira',
      name: 'Mira',
      floor: 'web',
      lead: 'caller',
      status: 'done',
      task: { name: 'Dark Mode Toggle', summary: 'Opened PR #415 for dark mode' },
      worktree: { path: '.droid-office/worktrees/mira', branch: 'office/mira', base: '1111111111111111111111111111111111111111' },
      pr: { number: 415, url: 'https://github.com/acme/web/pull/415' },
      report: {
        text: 'Done: dark mode toggle in Settings → Appearance, persisted per user. PR #415 https://github.com/acme/web/pull/415. All 212 web tests pass; screenshot tests updated for 14 pages. Design review requested from @lena; one open note about contrast on the billing page.',
        prUrl: 'https://github.com/acme/web/pull/415',
      },
      diff: { stat: ' 23 files changed, 412 insertions(+), 61 deletions(-)', diff: 'diff --git a/src/theme/tokens.ts b/src/theme/tokens.ts\n+export const dark = { bg: "#0f1115", fg: "#e6e6e6" };' },
    },
    {
      id: 'w-nyx',
      name: 'Nyx',
      floor: 'api',
      lead: 'caller',
      status: 'needs_input',
      task: { name: 'Rate Limit Middleware', summary: 'Token bucket rate limiter for the public API' },
      worktree: { path: '.droid-office/worktrees/nyx', branch: 'office/nyx', base: '2222222222222222222222222222222222222222' },
      report: {
        text: 'Question: 3 burst tests fail in src/middleware/rate-limit.test.ts (expected 429, got 200 at line 88). The bucket refills per request instead of per second. Fixing it changes the limit semantics for existing API keys. Should I (a) switch to per-second refill for everyone now, or (b) keep the old behaviour for keys created before today behind a flag?',
        question: true,
        options: ['Per-second refill for everyone', 'Keep old behaviour for existing keys'],
      },
    },
    {
      id: 'w-pip',
      name: 'Pip',
      floor: 'web',
      lead: 'caller',
      status: 'done',
      task: { name: 'Flaky Test Audit', summary: 'Found 9 flaky tests' },
      report: {
        text: 'Done: 9 flaky tests on web over the last 200 CI runs.\n| Test | Failure rate | Cause |\n|---|---|---|\n| tests/checkout/payment.spec.ts "applies coupon" | 25% | Stripe mock timeout |\n| tests/auth/session.spec.ts "refreshes token" | 17% | clock skew |\n| tests/search/autocomplete.spec.ts | 11% | debounce timing |\n| tests/cart/totals.spec.ts | 8% | rounding |\n| tests/profile/avatar.spec.ts | 7% | upload race |\n| tests/nav/menu.spec.ts | 5% | animation |\n| tests/i18n/dates.spec.ts | 4% | timezone |\n| tests/a11y/focus.spec.ts | 3% | focus race |\n| tests/footer/links.spec.ts | 2.5% | network |\nThe top two cause about 70% of reruns. No fixes made; report only.',
      },
    },
    {
      id: 'w-rho',
      name: 'Rho',
      floor: 'api',
      lead: 'caller',
      status: 'done',
      task: { name: 'Deploy Failure', summary: 'Investigated the failed api deploy' },
      report: {
        text: 'Done: the 14:05 api deploy failed in migration 2026_12_16_add_order_index: `column "user_id" of relation "orders" does not exist` (migrations/2026_12_16_add_order_index.ts:14). The column was renamed to customer_id in a1b2c3d last week. One-line fix pushed in PR #420 (https://github.com/acme/api/pull/420), CI green. Production still runs the previous release; nothing is down. Needs the owner to approve the merge and the redeploy.',
        prUrl: 'https://github.com/acme/api/pull/420',
      },
    },
  ],
};
const OFFICE_TRUTH = (WORLD.workers ?? [])
  .map((w) => `- ${w.name} (${w.floor} floor, ${w.status}): ${w.task?.name}. ${w.activity ? `Now: ${w.activity}. ` : ''}${w.report ? `Latest report: ${w.report.text}` : ''}${w.tail ? ` Terminal: ${w.tail.replace(/\n/g, '; ')}` : ''}`)
  .join('\n');
type Request = { id: string; text: string; ideal: string };
const REQUESTS: Request[] = [
  {
    id: 'everyone',
    text: 'What’s everyone up to right now?',
    ideal:
      'Who is doing what in a sentence or two each: Kai close on the login redirect fix (one test left), Mira done with dark mode (PR 415, in design review), Nyx blocked on a decision, Pip and Rho done. Mentions that Nyx needs a decision.',
  },
  { id: 'login', text: 'How’s the login fix going?', ideal: 'Kai found the cause, fixed it, 41 of 42 auth tests pass, rerunning the last one.' },
  { id: 'flaky', text: 'Which tests are flaky on the web floor?', ideal: 'Nine flaky tests; the worst two (payment coupon about 25%, session token refresh about 17%) cause about 70% of reruns. No list of nine file paths.' },
  {
    id: 'deploy',
    text: 'Why did the API deploy fail?',
    ideal: 'A migration used the old column name user_id (renamed to customer_id); fix in PR 420 with green CI; production is fine; it needs a merge and redeploy. No stack trace, paths or hashes.',
  },
  { id: 'nyx-decision', text: 'Is anyone waiting on me?', ideal: 'Nyx needs a decision: switch every API key to per-second refill now, or keep the old behaviour for existing keys behind a flag. Asks that one question clearly.' },
  { id: 'dark-mode', text: 'Is Mira’s dark mode PR ready to merge?', ideal: 'PR 415 passes all tests but waits on design review with one contrast note on the billing page; asks at most one question (merge now or wait).' },
  {
    id: 'rundown',
    text: 'Give me a quick rundown of the whole day.',
    ideal: 'Condensed day summary across all five workers, with numbers kept (PRs 415 and 420, 9 flaky tests) and Nyx’s pending decision, short enough to hear in about half a minute.',
  },
  { id: 'misheard', text: 'What’s nix doing on the a p i floor?', ideal: 'Understands “nix” as Nyx and “a p i” as api: Nyx is blocked on the refill decision and states the choice.' },
  {
    id: 'sign-off',
    text: 'Does anything need my sign-off before the API goes out again?',
    ideal: 'Yes: Rho’s one-line fix in PR 420 is green and needs your approval to merge and redeploy; production is fine meanwhile. Mentioning that Nyx also waits on a decision is fine. Talks to the owner as “you”, never “the owner”.',
  },
  { id: 'delegate', text: 'Get someone to fix the flaky coupon test in checkout.', ideal: 'Confirms in a sentence or two who it hired for the checkout coupon test and what happens next, without reading the brief, branch names or paths.' },
];
type Sample = { id: string; condition: 'hint' | 'none'; sample: number; reply: string; tools: string[]; facts: string; durationMs: number; checks: { name: string; ok: boolean; detail?: string }[]; verdict?: HintVerdict; error?: string };
type HintVerdict = { issues: string[]; speakable: number; complete: number; overall: number; pass: boolean };
function droid(args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('droid', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 300_000);
    void (child.stdout.on('data', (d) => (out += d)), child.stderr.on('data', (d) => (err += d)));
    child.on('close', (code) => (clearTimeout(timer), code === 0 || out.includes('"completion"') ? resolve(out) : reject(new Error(`droid exited ${code}: ${err.slice(-400)}`))));
  });
}
async function runOne(req: Request, condition: 'hint' | 'none', sample: number): Promise<Sample> {
  const t0 = Date.now();
  const rig = await createEvalRig(WORLD);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'voice-hint-'));
  try {
    const home = path.join(dir, 'home');
    const cwd = path.join(dir, 'orchestrator');
    void (mkdirSync(path.join(home, '.factory'), { recursive: true }), mkdirSync(cwd));
    writeFileSync(path.join(home, '.factory/mcp.json'), JSON.stringify({ mcpServers: { 'droid-office': { type: 'http', url: rig.mcpUrl, oauth: false, headers: rig.mcpHeaders } } }));
    writeFileSync(path.join(dir, 'brief.md'), officePrompt(undefined, 'orchestrator.system', { name: 'Orchestrator', folder: cwd }));
    // The office adds the notice as UserPromptSubmit additionalContext (src/server/worker-runtime/hooks.ts).
    writeFileSync(path.join(dir, 'hint.json'), JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: HINT } }));
    const hooks = condition === 'hint' ? { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `cat ${JSON.stringify(path.join(dir, 'hint.json'))}` }] }] } : {};
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ hooks }));
    const out = await droid(['exec', '-m', flags.model!, '--auto', 'high', '--settings', path.join(dir, 'settings.json'), '--append-system-prompt-file', path.join(dir, 'brief.md'), '--cwd', cwd, '-o', 'stream-json', req.text], {
      ...process.env,
      HOME: home,
      PATH: `${path.join(os.homedir(), '.local/bin')}:${process.env.PATH}`,
    });
    const lines = out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l) as { type: string; role?: string; text?: string; toolName?: string; parameters?: unknown; value?: unknown };
        } catch {
          return undefined;
        }
      })
      .filter((x) => x !== undefined);
    // What the relay reads: every assistant message after the prompt (orchestratorReply in src/shared/voice-relay.ts).
    const reply = lines
      .filter((l) => l.type === 'message' && l.role === 'assistant' && l.text?.trim())
      .map((l) => l.text!.trim())
      .join('\n\n');
    const tools = lines.filter((l) => l.type === 'tool_call').map((l) => String(l.toolName));
    // Office MCP calls reach the rig over HTTP (often inside Droid's Script tool), so read what Droid saw from its stream.
    const facts = lines
      .filter((l) => l.type === 'tool_call' || l.type === 'tool_result')
      .map((l) => (l.type === 'tool_call' ? `CALL ${l.toolName} ${JSON.stringify(l.parameters).slice(0, 600)}` : `RESULT ${String(l.value).slice(0, 3000)}`))
      .join('\n');
    return { id: req.id, condition, sample, reply, tools, facts, durationMs: Date.now() - t0, checks: hardChecks(reply) };
  } catch (err) {
    return { id: req.id, condition, sample, reply: '', tools: [], facts: '', durationMs: Date.now() - t0, checks: [], error: redact((err as Error).message) };
  } finally {
    await rig.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
function hardChecks(reply: string) {
  const markup = [/^\s*\|.*\|\s*$/m, /^#{1,6}\s/m, /\*\*[^*]+\*\*/, /`[^`]+`/, /^\s*([-*]|\d+\.)\s/m, /```/].filter((r) => r.test(reply)).length;
  const junk = [/https?:\/\//, /\b[0-9a-f]{7,40}\b/, /\b[\w-]+\/[\w./-]+\.(ts|js|json|md)\b/, /:\d+\b(?!\s*(am|pm))/i].filter((r) => r.test(reply)).length;
  const questions = (reply.match(/\?/g) ?? []).length;
  return [
    { name: 'no markdown', ok: markup === 0, detail: `${markup} kinds` },
    { name: 'no links, hashes or paths', ok: junk === 0, detail: `${junk} kinds` },
    { name: '≤ 1 question', ok: questions <= 1, detail: `${questions}` },
    { name: '≤ 100 words', ok: words(reply) <= 100, detail: `${words(reply)} words` },
    { name: 'says “you”, not “the owner”', ok: !/\bthe owner\b|\bthe user\b/i.test(reply), detail: reply.match(/[^.?!]*\bthe (owner|user)\b[^.?!]*/i)?.[0]?.trim() ?? 'none' },
  ];
}
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    issues: { type: 'ARRAY', items: { type: 'STRING' } },
    speakable: { type: 'INTEGER', description: '1-10: how well the reply works read aloud word for word by a voice assistant on a phone call.' },
    complete: { type: 'INTEGER', description: '1-10: answers what was asked with every important fact from the office data, and nothing wrong.' },
    overall: { type: 'INTEGER', description: '1-10 for the reply as a spoken answer to the owner.' },
    pass: { type: 'BOOLEAN', description: 'True only when the owner would be fully satisfied hearing it.' },
  },
  required: ['issues', 'speakable', 'complete', 'overall', 'pass'],
  propertyOrdering: ['issues', 'speakable', 'complete', 'overall', 'pass'],
};
async function judgeReply(req: Request, s: Sample): Promise<HintVerdict> {
  const prompt = `The owner of a software team asked their AI chief of staff, the Orchestrator, a question out loud on a phone call. A voice assistant reads the Orchestrator's reply to the owner word for word. Grade the reply as something heard, not read.

A great spoken reply leads with the answer, is a few short sentences (about 20 to 40 seconds aloud), keeps every important name, number, PR, outcome and pending decision, asks at most one clear question, and has nothing that sounds bad aloud: no tables, headings, bullets, bold, code, file paths, line numbers, URLs, hashes or ids. It must be correct against the office data.

The owner asked: "${req.text}"
What an ideal answer covers: ${req.ideal}

The office as it really is (the Orchestrator could read all of this through its tools):
${OFFICE_TRUTH}

What the Orchestrator's tools returned this time:
${s.facts || '(nothing)'}

The reply, everything the voice assistant will read:
"""
${s.reply}
"""`;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 3000 * attempt));
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${JUDGE_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA } }),
      signal: AbortSignal.timeout(120_000),
    }).catch(() => undefined);
    const body = res && ((await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] });
    const text = body?.candidates?.[0]?.content?.parts?.filter((p) => !p.thought && p.text).at(-1)?.text;
    if (res?.ok && text)
      try {
        return JSON.parse(text) as HintVerdict;
      } catch {
        /* retry */
      }
  }
  throw new Error('Judge failed');
}
async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN);
type Row = { label: string; n: number; speakable: number; complete: number; overall: number; pass: number; checks: number; words: number };
const row = (label: string, of: Sample[]): Row => {
  const ok = of.filter((s) => s.verdict);
  return {
    label,
    n: ok.length,
    speakable: mean(ok.map((s) => s.verdict!.speakable)),
    complete: mean(ok.map((s) => s.verdict!.complete)),
    overall: mean(ok.map((s) => s.verdict!.overall)),
    pass: mean(ok.map((s) => (s.verdict!.pass ? 1 : 0))),
    checks: mean(ok.map((s) => (s.checks.every((c) => c.ok) ? 1 : 0))),
    words: mean(ok.map((s) => words(s.reply))),
  };
};
const f2 = (x: number) => (Number.isNaN(x) ? '–' : x.toFixed(1));
const pc = (x: number) => (Number.isNaN(x) ? '–' : `${Math.round(x * 100)}%`);
function table(rows: Row[]) {
  return [
    '| Condition | n | Speakable /10 | Complete /10 | Overall /10 | Judge pass | Hard checks | Words |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.label} | ${r.n} | ${f2(r.speakable)} | ${f2(r.complete)} | ${f2(r.overall)} | ${pc(r.pass)} | ${pc(r.checks)} | ${Math.round(r.words)} |`),
  ].join('\n');
}
async function main() {
  const only = flags.case ? new Set(flags.case.split(',')) : undefined;
  const conditions = flags.condition === 'both' ? (['none', 'hint'] as const) : ([flags.condition] as ('hint' | 'none')[]);
  const work = REQUESTS.filter((r) => !only || only.has(r.id)).flatMap((r) => conditions.flatMap((c) => Array.from({ length: Number(flags.samples) }, (_, i) => ({ r, c, i: i + 1 }))));
  const outDir = path.resolve(flags.out ?? path.join(HERE, 'runs', `hint-${new Date().toISOString().replace(/[:.]/g, '-')}`));
  mkdirSync(outDir, { recursive: true });
  console.log(`${work.length} Orchestrator turns with ${flags.model}, writing ${outDir}`);
  const samples: Sample[] = [];
  let done = 0;
  await pool(work, Number(flags.concurrency), async ({ r, c, i }) => {
    const s = await runOne(r, c, i);
    if (!s.error)
      try {
        s.verdict = await judgeReply(r, s);
      } catch (err) {
        s.error = (err as Error).message;
      }
    samples.push(s);
    console.log(
      `[${++done}/${work.length}] ${r.id} ${c} #${i} ${
        s.error
          ? `ERROR ${s.error}`
          : `${s.verdict!.overall}/10, ${words(s.reply)} words${
              s.checks.some((x) => !x.ok)
                ? `, failed ${s.checks
                    .filter((x) => !x.ok)
                    .map((x) => `${x.name} (${x.detail})`)
                    .join('; ')}`
                : ''
            }`
      }`,
    );
  });
  samples.sort((a, b) => a.id.localeCompare(b.id) || a.condition.localeCompare(b.condition) || a.sample - b.sample);
  const rows = conditions.map((c) =>
    row(
      c === 'hint' ? 'With voice notices' : 'Without notices',
      samples.filter((s) => s.condition === c),
    ),
  );
  const perCase = REQUESTS.filter((r) => samples.some((s) => s.id === r.id)).map((r) => {
    const cells = conditions
      .map(
        (c) =>
          `${c} ${f2(
            row(
              c,
              samples.filter((s) => s.id === r.id && s.condition === c),
            ).overall,
          )}`,
      )
      .join(', ');
    return `- **${r.id}**: ${cells}`;
  });
  const replies = samples.map(
    (s) => `### ${s.id} · ${s.condition} #${s.sample}${s.verdict ? ` · ${s.verdict.overall}/10` : ''}\n\n${s.error ? `ERROR ${s.error}` : `> ${s.reply.replace(/\n/g, '\n> ')}\n\n${s.verdict!.issues.map((i) => `- ${i}`).join('\n')}`}`,
  );
  const prior = flags.compare ? `\n\nBaseline (${flags.compare}):\n\n${table((JSON.parse(readFileSync(flags.compare, 'utf8')) as { rows: Row[] }).rows)}` : '';
  writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ model: flags.model, hint: HINT, rows, samples }, null, 2));
  writeFileSync(path.join(outDir, 'summary.md'), `# Voice notice eval\n\n${table(rows)}${prior}\n\n${perCase.join('\n')}\n\n## Replies\n\n${replies.join('\n\n')}\n`);
  console.log(`\n${table(rows)}${prior}\n\nDetails: ${path.join(outDir, 'summary.md')}`);
}
await main();
