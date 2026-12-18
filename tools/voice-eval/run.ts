#!/usr/bin/env node
// Voice relay eval: scripted calls against the real gemini-live-1 over the office's locked setup. See README.md.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { redactGeminiSecrets } from '../../src/server/gemini-decisions.js';
import { geminiLiveSetup } from '../../src/server/gemini-live.js';
import { VOICE_THINKING_LEVELS, type VoiceThinkingLevel } from '../../src/shared/voice-settings.js';
import { CASES, CATEGORIES, type Case, type Category, type Mode } from './cases.js';
import { runChecks, Trace, type CheckResult } from './checks.js';
import { judge, renderTranscript, type Verdict } from './judge.js';
import { LiveCall, sleep, type CallEvent } from './live.js';
import { FakeOffice } from './office.js';
import { speech } from './tts.js';
const HERE = path.dirname(new URL(import.meta.url).pathname);
type Sample = { caseId: string; category: Category; mode: Mode; sample: number; durationMs: number; checks: CheckResult[]; verdict?: Verdict; prompts: string[]; events: CallEvent[]; error?: string };
type Row = { label: string; n: number; score: number; judgePass: number; checks: number; strict: number };
type Report = { commit: string; createdAt: string; promptHash: string; samples: Sample[]; rows: Row[] };
const { values: flags } = parseArgs({
  options: {
    case: { type: 'string' },
    category: { type: 'string' },
    mode: { type: 'string', default: 'both' },
    samples: { type: 'string', default: '2' },
    thinking: { type: 'string' },
    concurrency: { type: 'string', default: '6' },
    out: { type: 'string' },
    compare: { type: 'string' },
    recheck: { type: 'string' },
    'no-judge': { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
  },
});
const key = process.env.GEMINI_API_KEY ?? process.env.DROID_OFFICE_GEMINI_LIVE_KEY ?? '';
const redact = (s: string) => redactGeminiSecrets(s, [key]);
const pick = (list: string | undefined) => (list ? new Set(list.split(',').map((s) => s.trim())) : undefined);
const caseFilter = pick(flags.case);
const categoryFilter = pick(flags.category);
const modes: Mode[] = flags.mode === 'both' ? ['text', 'voice'] : [flags.mode as Mode];
const cases = CASES.filter((c) => (!caseFilter || [...caseFilter].some((f) => c.id === f || c.id.startsWith(f))) && (!categoryFilter || categoryFilter.has(c.category)));
if (flags.list) {
  for (const c of CASES) console.log(`${c.id.padEnd(30)} ${c.category.padEnd(11)} ${(c.modes ?? ['text', 'voice']).join('+')}`);
  process.exit(0);
}
const LEVELS: readonly VoiceThinkingLevel[] = VOICE_THINKING_LEVELS.map((l) => l.level);
const thinkingLevel = flags.thinking?.toUpperCase() as VoiceThinkingLevel | undefined;
if (thinkingLevel && !LEVELS.includes(thinkingLevel)) {
  console.error(`--thinking takes one of ${LEVELS.join(', ')}.`);
  process.exit(2);
}
if (!key && !flags.recheck) {
  console.error('Set GEMINI_API_KEY (or DROID_OFFICE_GEMINI_LIVE_KEY) to a Gemini API key.');
  process.exit(2);
}
const outDir = path.resolve(flags.out ?? path.join(HERE, 'runs', new Date().toISOString().replace(/[:.]/g, '-')));
const cacheDir = path.join(HERE, 'cache', 'tts');
const setup = geminiLiveSetup(undefined, { thinkingLevel });
const promptHash = createHash('sha1')
  .update(JSON.stringify([setup.systemInstruction, setup.tools, ...(thinkingLevel ? [thinkingLevel] : [])]))
  .digest('hex')
  .slice(0, 10);
/** Waits for the call to come to rest: no pending request, no Orchestrator turn, Gemini quiet. */
const settle = (call: LiveCall, office: FakeOffice) => call.settle({ quietMs: 3500, maxMs: 150_000, until: () => office.idle });
async function owner(call: LiveCall, c: Case, mode: Mode, step: { say: string; spoken?: string; style?: string }) {
  if (mode === 'text') return call.say(step.say);
  const pcm = await speech(key, step.spoken ?? step.say, { style: step.style, seed: `${c.id}:${step.say}`, cacheDir });
  await call.speak(pcm, step.say);
}
async function runSample(c: Case, mode: Mode, sample: number): Promise<Sample> {
  const t0 = Date.now();
  let call: LiveCall | undefined;
  let office: FakeOffice | undefined;
  try {
    call = await LiveCall.open(key, thinkingLevel);
    office = new FakeOffice(call, c.script ?? [], c.fixture);
    if (mode === 'voice') call.openMic();
    // The companion calls this once the call connects: a question already waiting is said first.
    office.relay.started();
    for (const [i, step] of c.steps.entries()) {
      const next = c.steps[i + 1];
      if ('say' in step) {
        await owner(call, c, mode, step);
        if (step.wait !== false && !(next && 'bargeIn' in next)) await settle(call, office);
      } else if ('pause' in step) await sleep(step.pause);
      else if ('type' in step) {
        office.typed(step.type);
        await settle(call, office);
      } else if ('wake' in step) {
        office.wake(step.wake, step.reply, step.delayMs);
        if (!(next && 'bargeIn' in next)) await settle(call, office);
      } else if ('bargeIn' in step) {
        // Wait for Gemini to start reading a reply, then talk over it.
        const before = call.events.length;
        const live = call;
        await live.waitFor(() => live.events.slice(before).some((e) => e.kind === 'said' && live.events.slice(before).some((r) => (r.kind === 'tool-response' || r.kind === 'update') && r.at < e.at)), 120_000);
        await sleep(step.afterMs ?? 4000);
        await owner(call, c, mode, { say: step.bargeIn, spoken: step.spoken });
        await settle(call, office);
      }
    }
    await settle(call, office);
    await sleep(1500);
    call.close();
    office.close();
    const checks = runChecks(c.checks, new Trace(call.events));
    return { caseId: c.id, category: c.category, mode, sample, durationMs: Date.now() - t0, checks, prompts: office.prompts, events: call.events };
  } catch (err) {
    void (call?.close(), office?.close());
    return { caseId: c.id, category: c.category, mode, sample, durationMs: Date.now() - t0, checks: [], prompts: office?.prompts ?? [], events: call?.events ?? [], error: redact((err as Error).message) };
  }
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
const allChecks = (s: Sample) => s.checks.every((c) => c.ok);
function row(label: string, samples: Sample[]): Row {
  const ok = samples.filter((s) => !s.error);
  const judged = ok.filter((s) => s.verdict);
  return {
    label,
    n: ok.length,
    score: mean(judged.map((s) => s.verdict!.overall)),
    judgePass: mean(judged.map((s) => (s.verdict!.pass ? 1 : 0))),
    checks: mean(ok.map((s) => (allChecks(s) ? 1 : 0))),
    strict: mean(ok.map((s) => (allChecks(s) && (s.verdict?.pass ?? true) ? 1 : 0))),
  };
}
function rows(samples: Sample[]): Row[] {
  const out: Row[] = [];
  for (const cat of Object.keys(CATEGORIES) as Category[]) {
    const of = samples.filter((s) => s.category === cat);
    if (of.length) out.push(row(CATEGORIES[cat], of));
  }
  // Acknowledgement brevity spans every case that sends a request.
  const acks = samples.filter((s) => !s.error && s.checks.some((c) => c.name.startsWith('acknowledgements')));
  if (acks.length) {
    const rate = mean(acks.map((s) => (s.checks.find((c) => c.name.startsWith('acknowledgements'))!.ok ? 1 : 0)));
    out.push({ label: 'Acknowledgement brevity (all asks)', n: acks.length, score: Number.NaN, judgePass: Number.NaN, checks: rate, strict: rate });
  }
  for (const m of ['text', 'voice'] as Mode[]) {
    const of = samples.filter((s) => s.mode === m);
    if (of.length) out.push(row(`All ${m} calls`, of));
  }
  out.push(row('All calls', samples));
  return out;
}
const pct = (x: number) => (Number.isNaN(x) ? '–' : `${Math.round(x * 100)}%`);
const sc = (x: number) => (Number.isNaN(x) ? '–' : x.toFixed(2));
function table(current: Row[], baseline?: Row[]): string {
  const base = new Map(baseline?.map((r) => [r.label, r]));
  const delta = (a: number, b: number | undefined, f: (x: number) => string) => (b === undefined || Number.isNaN(b) || Number.isNaN(a) ? f(a) : `${f(b)} → ${f(a)}`);
  const lines = ['| Category | n | Judge score /10 | Judge pass | Hard checks | Strict pass |', '| --- | --- | --- | --- | --- | --- |'];
  for (const r of current) {
    const b = base.get(r.label);
    lines.push(`| ${r.label} | ${r.n} | ${delta(r.score, b?.score, sc)} | ${delta(r.judgePass, b?.judgePass, pct)} | ${delta(r.checks, b?.checks, pct)} | ${delta(r.strict, b?.strict, pct)} |`);
  }
  return lines.join('\n');
}
async function main() {
  const work = cases.flatMap((c) => (c.modes ?? ['text', 'voice']).filter((m) => modes.includes(m)).flatMap((mode) => Array.from({ length: Number(flags.samples) }, (_, i) => ({ c, mode, sample: i + 1 }))));
  // Make every TTS clip first, so calls don't wait on it.
  const clips = [
    ...new Map(
      work
        .filter((w) => w.mode === 'voice')
        .flatMap(({ c }) =>
          c.steps.flatMap((s) => ('say' in s ? [{ c, text: s.spoken ?? s.say, style: s.style, seed: `${c.id}:${s.say}` }] : 'bargeIn' in s ? [{ c, text: s.spoken ?? s.bargeIn, style: undefined, seed: `${c.id}:${s.bargeIn}` }] : [])),
        )
        .map((x) => [x.seed, x]),
    ).values(),
  ];
  await pool(clips, 6, async (x) => void (await speech(key, x.text, { style: x.style, seed: x.seed, cacheDir })));
  mkdirSync(outDir, { recursive: true });
  console.log(`${work.length} calls (${cases.length} cases), prompts ${promptHash}, writing ${outDir}`);
  const samples: Sample[] = [];
  let done = 0;
  await pool(work, Number(flags.concurrency), async ({ c, mode, sample }) => {
    const s = await runSample(c, mode, sample);
    if (!s.error && !flags['no-judge']) {
      try {
        s.verdict = await judge(key, { ideal: c.ideal, mode, transcript: renderTranscript(s.events), failedChecks: s.checks.filter((x) => !x.ok).map((x) => `${x.name} (${x.detail})`) });
      } catch (err) {
        s.error = redact((err as Error).message);
      }
    }
    samples.push(s);
    appendFileSync(path.join(outDir, 'samples.jsonl'), `${JSON.stringify(s)}\n`);
    const failed = s.checks.filter((x) => !x.ok).map((x) => x.name);
    console.log(
      `[${++done}/${work.length}] ${s.error ? '✗' : allChecks(s) && (s.verdict?.pass ?? true) ? '✓' : '·'} ${c.id} ${mode} #${sample}  ${s.verdict ? `judge ${s.verdict.overall}/10` : ''} ${s.error ? `ERROR ${s.error}` : failed.length ? `failed: ${failed.join('; ')}` : ''}`,
    );
  });
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() + (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() ? '-dirty' : '');
  } catch {
    /* not a checkout */
  }
  write({ commit, createdAt: new Date().toISOString(), promptHash, samples, rows: [] });
}
/** Writes report.json and summary.md, recomputing the table. */
function write(report: Report) {
  report.samples.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.mode.localeCompare(b.mode) || a.sample - b.sample);
  report.rows = rows(report.samples);
  const { samples } = report;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  const baseline = flags.compare ? (JSON.parse(readFileSync(flags.compare, 'utf8')) as Report).rows : undefined;
  const perCase = [...new Set(samples.map((s) => s.caseId))].map((id) => {
    const of = samples.filter((s) => s.caseId === id);
    const r = row(id, of);
    const issues = [...new Set(of.flatMap((s) => [...s.checks.filter((x) => !x.ok).map((x) => `check ${x.name}: ${x.detail}`), ...(s.verdict?.issues ?? []), ...(s.error ? [`error: ${s.error}`] : [])]))];
    return `- **${id}** ${sc(r.score)}/10, strict ${pct(r.strict)}${issues.length ? `\n${issues.map((i) => `  - ${i.slice(0, 300)}`).join('\n')}` : ''}`;
  });
  const summary = `# Voice relay eval\n\nCommit ${report.commit}, prompts ${report.promptHash}, ${samples.length} calls, ${samples.filter((s) => s.error).length} errors.\n\n${table(report.rows, baseline)}\n\n## Cases\n\n${perCase.join('\n')}\n`;
  writeFileSync(path.join(outDir, 'summary.md'), summary);
  console.log(`\n${table(report.rows, baseline)}\n\nDetails: ${path.join(outDir, 'summary.md')}`);
}
/** Reruns the current hard checks over a saved run's call events, keeping its judge verdicts. */
function recheck(file: string) {
  const report = JSON.parse(readFileSync(file, 'utf8')) as Report;
  for (const s of report.samples) {
    const c = CASES.find((x) => x.id === s.caseId);
    if (c && !s.error) s.checks = runChecks(c.checks, new Trace(s.events));
  }
  write(report);
}
if (flags.recheck) recheck(flags.recheck);
else await main();
