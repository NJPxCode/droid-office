#!/usr/bin/env node
// Drives one worker's Thread in the web companion (/dashboard) of a verify-droid-office run
// (scripts/launch.sh --companion). There is no 3D scene and no shader warm-up, so a Thread check starts in seconds.
// Hires a Droid with a prompt (or opens a worker that already exists), applies Thread view settings,
// samples the Thread while the turn runs and screenshots every change, then the finished Thread at
// each size, and sends a worker it hired home.
//
//   node .agents/skills/verify-droid-office/scripts/thread.mjs <run-dir> [options]
//
//   --prompt TEXT   task for a new worker (default: three slow commands, a read and a listing; edits nothing;
//                   phrased to work whether Droid calls tools directly or only through Script)
//   --worker ID     open this worker instead of hiring one
//   --model IDS     models for a new worker, first one the picker offers (default: native Factory
//                   Haiku 5.5, then DroidProxy Haiku 5.5, then DroidProxy GPT 6 Luna)
//   --floor ID      floor to work on (default: the clone's droid-office floor, else its first checkout)
//   --view JSON     Thread settings merged into droid-office.thread-view, e.g. '{"work":"fold"}'
//   --sizes LIST    viewport sizes, the first used while the turn runs (default 1440x900,1024x700)
//   --interval S    seconds between samples (default 2)
//   --timeout S     longest the turn may run (default 300)
//   --out DIR       evidence folder (default $EVIDENCE/thread from verify.env)
//   --keep          leave a hired worker at its desk
//   --open-live     open a settled stretch's fold while the turn still runs (with "work":"fold")
//   --answer        answer each question the worker asks (AskUser) with its first choice, as the owner would
//   --actions       once done, open the first file's Preview, then Send to Whiteboard, shooting each
//   --stop-after S  press Stop once the turn has run S seconds
//   --reduced-motion  emulate prefers-reduced-motion: reduce
//   --local JSON    localStorage keys for this run, e.g. '{"droid-office.companion-appearance":"{\"theme\":\"neo-tokyo\"}"}'
//
// Writes <out>/live-NN.png each time what the Thread shows changes, <out>/done-<size>.png,
// <out>/samples.jsonl (one snapshot per sample: rows, fold labels, open state, live stream) and
// <out>/proof.json. Exits 1 with <out>/failure.png when a step fails.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { headlessShell } from '../../office-clone/scripts/office-run-options.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const DEFAULT_PROMPT =
  'This is a UI test. Run these three shell commands one after another, waiting for each to finish before starting the next, as separate tool calls (or separate statements if your tools run through a script): `sleep 6; echo one`, `sleep 6; echo two`, `sleep 6; echo three`. Then read package.json and list the src folder. Then reply with only the word done. Do not edit any files.';

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    prompt: { type: 'string', default: DEFAULT_PROMPT },
    worker: { type: 'string' },
    model: { type: 'string', default: 'claude-haiku-5-5,custom:droidproxy:haiku-5-5,custom:droidproxy:gpt-6-luna' },
    floor: { type: 'string' },
    view: { type: 'string', default: '{}' },
    sizes: { type: 'string', default: '1440x900,1024x700' },
    interval: { type: 'string', default: '2' },
    timeout: { type: 'string', default: '300' },
    out: { type: 'string' },
    keep: { type: 'boolean', default: false },
    'open-live': { type: 'boolean', default: false },
    answer: { type: 'boolean', default: false },
    actions: { type: 'boolean', default: false },
    'stop-after': { type: 'string' },
    'reduced-motion': { type: 'boolean', default: false },
    local: { type: 'string', default: '{}' },
    help: { type: 'boolean', short: 'h' },
  },
});
const dir = positionals[0] && path.resolve(positionals[0]);
if (o.help || !dir) {
  console.log(
    readFileSync(new URL(import.meta.url), 'utf8')
      .split('\n')
      .slice(1, 32)
      .map((l) => l.replace(/^\/\/ ?/, ''))
      .join('\n'),
  );
  process.exit(o.help ? 0 : 1);
}
if (!existsSync(path.join(dir, 'verify.env'))) throw new Error(`${dir} has no verify.env: start a run with scripts/launch.sh --companion`);
// launch.sh writes verify.env with printf %q: bash reads it back the way drive.sh sources it.
const [port, runPid, evidence] = execFileSync('bash', ['-c', 'source "$1" && printf "%s\\0" "$PORT" "$PID" "$EVIDENCE"', 'env', path.join(dir, 'verify.env')], { encoding: 'utf8' })
  .split('\0')
  .map((v, i) => (i < 2 ? Number(v) : v || undefined));
if (!port || port === 4600 || !runPid) throw new Error(`refusing port ${port || '?'} (pid ${runPid || '?'}): this drives a verify run's clone, never the owner's office`);
// The same guard as drive.sh: the port's listener must be this run's office, not whoever took the port after it stopped.
try {
  execFileSync('bash', ['-c', 'source "$1" && owns_listener "$2" "$3"', 'owns', path.join(here, 'run-process.sh'), String(port), String(runPid)], { stdio: 'ignore' });
} catch {
  throw new Error(`:${port} is not owned by this run's office (pid ${runPid}): launch a new run`);
}
const base = `http://127.0.0.1:${port}`;
const out = path.resolve(o.out ?? path.join(evidence ?? dir, 'thread'));
mkdirSync(out, { recursive: true });
const sizes = o.sizes.split(',').map((s) => s.trim().split('x').map(Number));
if (!sizes.length || sizes.some(([w, h]) => !(w > 0 && h > 0))) throw new Error('--sizes is a comma list of WIDTHxHEIGHT');
const view = JSON.parse(o.view);
const interval = Number(o.interval) * 1000;
const timeout = Number(o.timeout) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

// The floor: --floor, else the checked-out droid-office floor, else the first checkout in the clone.
const floors = JSON.parse(readFileSync(path.join(dir, 'office/.droid-office/floors.json'), 'utf8'));
const checkedOut = floors.filter((f) => existsSync(path.join(f.dir, '.git')));
const floor = o.floor ?? (checkedOut.find((f) => f.id === 'droid-office') ?? checkedOut[0] ?? floors[0])?.id;
if (!floor) throw new Error('the clone has no floors');

const exe = headlessShell();
if (!exe) throw new Error('no headless shell: run `node bin/droid-office.js browser install` from the repository root');
const { chromium } = await import(pathToFileURL(path.join(repo, 'node_modules/playwright-core/index.mjs')).href);
const browser = await chromium.launch({ executablePath: exe, headless: true });
const [width, height] = sizes[0];
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(o['reduced-motion'] ? { reducedMotion: 'reduce' } : {}) });
const storagePath = path.join(dir, 'local-storage.json');
const storage = { ...(existsSync(storagePath) ? JSON.parse(readFileSync(storagePath, 'utf8')) : {}), ...JSON.parse(o.local) };
await context.addInitScript(
  ([d, v]) => {
    // Sandboxed frames (Whiteboard cards) have no storage: only the page itself takes the settings.
    if (window !== window.top) return;
    if (sessionStorage.getItem('thread-run.loaded')) return;
    for (const [k, val] of Object.entries(d)) localStorage.setItem(k, val);
    let prefs = {};
    try {
      prefs = JSON.parse(localStorage.getItem('droid-office.thread-view') ?? '{}') ?? {};
    } catch {}
    localStorage.setItem('droid-office.thread-view', JSON.stringify({ ...prefs, ...v }));
    sessionStorage.setItem('thread-run.loaded', '1');
  },
  [storage, view],
);
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text().slice(0, 300)}`));
page.on('dialog', (d) => d.accept().catch(() => undefined));
const shot = async (name) => {
  const file = path.join(out, `${name}.png`);
  await page.screenshot({ path: file });
  log(`shot ${file}`);
};

/** What the Thread shows now, in reading order: what a reviewer would see, not how it is built. */
let paneSelector = '';
const snapshot = () =>
  page.evaluate((pane) => {
    const root = document.querySelector(`${pane} .worker-thread`);
    if (!root) return null;
    const flat = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    // A closed <details> hides its content with content-visibility, which still has client rects.
    const shown = (el) => el.checkVisibility();
    const rows = [...root.querySelectorAll('.wt-list > .wt-entry:not(.wt-stream)')]
      .filter((e) => !e.hidden)
      .map((e) => {
        if (e.dataset.entry?.startsWith('activity:')) {
          // The turn line: a settled stretch's fold ("Worked for 23s"), or the running turn's "Working for 12s" over its steps.
          const fold = e.querySelector(':scope > details.wt-turn-fold');
          const head = e.querySelector(':scope > .wt-turn-head');
          return {
            kind: 'activity',
            fold: fold
              ? { label: flat(fold.querySelector(':scope > summary .wt-turn-label')), live: false, open: fold.open }
              : head
                ? { label: flat(head), live: !!head.querySelector('.wt-turn-clock') || flat(head) === 'Working', open: true }
                : null,
            lines: [...e.querySelectorAll('.wt-sg-trigger, .wt-tr-head, .wt-thinking > summary')].filter(shown).map(flat),
          };
        }
        return { kind: e.classList.contains('user') ? 'user' : e.classList.contains('assistant') ? 'assistant' : 'notice', text: flat(e) };
      });
    const stream = root.querySelector('.wt-stream:not([hidden])');
    const ask = document.querySelector(pane)?.querySelector('.dash-question-card');
    const phase = flat(stream?.querySelector('.wt-live-phase'));
    const context = flat(stream?.querySelector('.wt-live-context'));
    const team = [...root.querySelectorAll('.wt-live-teammate[data-worker]')].filter(shown).map(flat);
    return { rows, stream: stream ? { text: flat(stream), phase, context, open: [...stream.querySelectorAll('details')].map((d) => d.open) } : null, ...(team.length ? { team } : {}), ...(ask && shown(ask) ? { ask: flat(ask) } : {}) };
  }, paneSelector);

let hired;
let code = 0;
const proof = { base, floor, view, model: null, worker: null, samples: 0, live: [], done: null };
try {
  await page.goto(`${base}/dashboard`);
  // Floors past the tab strip's width fold under "+N more"; their chip is still the way to switch.
  const chip = page.locator(`button.dash-floor-chip[data-floor="${floor}"]`);
  await chip.waitFor({ state: 'attached', timeout: 30_000 });
  await chip.evaluate((el) => el.click());
  const rowOf = (id) => page.locator(`button.dash-row-open[data-worker="${id}"]`);
  let worker = o.worker;
  if (!worker) {
    const before = new Set(await page.locator('button.dash-row-open').evaluateAll((els) => els.map((e) => e.dataset.worker)));
    const models = (await (await fetch(`${base}/api/agents/droid/models`)).json()).models ?? [];
    const wanted = o.model.split(',').map((id) => id.trim());
    const candidates = wanted.map((id) => models.find((m) => m.id === id)).filter(Boolean);
    if (!candidates.length) throw new Error(`the office lists none of ${wanted.join(', ')}; it lists ${models.map((m) => m.id).join(', ')}`);
    await page.locator('.dash-hire-primary').click();
    const dialog = page
      .locator('[role=dialog]')
      .filter({ has: page.locator('textarea[aria-label=Prompt]') })
      .last();
    await dialog.waitFor({ timeout: 15_000 });
    // The first wanted model the picker offers: only models enabled in Settings → Models are listed, and a spent quota refuses a model.
    for (const model of candidates) {
      if (!(await page.locator('.mp-list').count())) await dialog.locator('.mp-trigger').first().click();
      // A custom model's row reads "Haiku 5.5 DroidProxy", not its display name "DroidProxy: Haiku 5.5": search by the name alone.
      const query = model.displayName.replace(/^[^:]+:\s*/, '');
      await page.getByRole('combobox', { name: /^Search/ }).fill(query);
      const option = page.locator('.mp-list [role=option]:not([aria-disabled=true])').filter({ hasText: query });
      if (
        !(await option
          .first()
          .waitFor({ timeout: 15_000 })
          .then(
            () => true,
            () => false,
          ))
      )
        continue;
      // Native and DroidProxy models can share a display name: try each row until the trigger's title ends with this id.
      const rows = await option.count();
      for (let i = 0; i < rows && !proof.model; i++) {
        if (i && !(await page.locator('.mp-list').count())) {
          await dialog.locator('.mp-trigger').first().click();
          await page.getByRole('combobox', { name: /^Search/ }).fill(query);
        }
        await option.nth(i).click();
        await sleep(300);
        const chosen = (await dialog.locator('.mp-trigger').first().getAttribute('title'))?.split(' · ').at(-1);
        if (chosen === model.id) proof.model = chosen;
        else log(`picker row ${i + 1} took ${chosen} for ${model.id}`);
      }
      if (proof.model) break;
    }
    if (!proof.model) throw new Error(`the hire picker offers none of ${candidates.map((m) => m.id).join(', ')} (read 00-hire.png)`);
    log(`model ${proof.model}`);
    await dialog.locator('textarea[aria-label=Prompt]').fill(o.prompt);
    await shot('00-hire');
    await dialog.locator('button[type=submit]').click();
    const deadline = Date.now() + 60_000;
    while (!worker && Date.now() < deadline) {
      const now = await page.locator('button.dash-row-open').evaluateAll((els) => els.map((e) => e.dataset.worker));
      worker = now.find((id) => !before.has(id));
      if (!worker) await sleep(500);
    }
    if (!worker) throw new Error('no new worker appeared within 60 s (read 00-hire.png and the office log)');
    hired = worker;
  }
  proof.worker = worker;
  // The companion's worker link opens the worker's floor and its Thread (worker-link.ts).
  await page.evaluate(
    ([w, f]) => {
      location.hash = new URLSearchParams({ worker: w, floor: f, view: 'thread' }).toString();
    },
    [worker, floor],
  );
  await rowOf(worker).waitFor({ state: 'attached', timeout: 30_000 });
  // The owner's saved layout can put other workers' panes beside it: everything below reads its own pane.
  const name = (await rowOf(worker).getAttribute('title'))?.split(' · ')[0] ?? '';
  paneSelector = `section.dash-pane[aria-label$=${JSON.stringify(`: ${name}`)}]`;
  await page.locator(`${paneSelector} .worker-thread`).first().waitFor({ timeout: 30_000 });
  log(`thread ${worker} (${name}) on ${floor} at ${base}/dashboard (view ${JSON.stringify(view)})`);

  // The roster row says "Open <name>, <status>: <what it's doing>" (STATUS_LABEL in ui/dom.ts).
  const status = async () => /, (starting|ready|working|needs input|done|exited|asleep):/.exec((await rowOf(worker).getAttribute('aria-label')) ?? '')?.[1] ?? 'unknown';
  // A new worker is starting, then ready, before its prompt runs: the turn is over once it has worked.
  let worked = false;
  let finished = false;
  let last = '';
  let shots = 0;
  const begin = Date.now();
  while (Date.now() - begin < timeout) {
    const s = { t: Math.round((Date.now() - begin) / 1000), status: await status(), ...(await snapshot()) };
    proof.samples++;
    appendFileSync(path.join(out, 'samples.jsonl'), `${JSON.stringify(s)}\n`);
    const busy = /working|starting|needs/i.test(s.status);
    // done is a finished turn even when it ended before the first sample saw it working; ready is not (a new hire is ready before its prompt runs).
    worked ||= /working|needs|done/i.test(s.status);
    const key = JSON.stringify([s.rows, s.stream?.open, s.stream?.phase, s.stream?.context, s.team]);
    if (key !== last) {
      last = key;
      const folds = (s.rows ?? []).filter((r) => r.fold).map((r) => r.fold);
      log(`t=${s.t}s ${s.status} rows=${s.rows?.length ?? 0} folds=${JSON.stringify(folds)} stream=${JSON.stringify(s.stream?.open ?? null)}`);
      if ((busy || s.team) && shots < 24) {
        await shot(`live-${String(++shots).padStart(2, '0')}`);
        proof.live.push({ t: s.t, folds, stream: s.stream, team: s.team, shot: `live-${String(shots).padStart(2, '0')}.png` });
      }
      // --open-live: open a settled stretch's fold mid-turn the way the owner would, once, to check it stays open as the turn finishes.
      if (o['open-live'] && proof.openedLive === undefined && busy && folds.some((f) => !f.live)) {
        await page.locator(`${paneSelector} .worker-thread details.wt-turn-fold > summary`).last().click();
        proof.openedLive = s.t;
        log(`opened the live fold at t=${s.t}s`);
      }
    }
    // --stop-after: the owner presses Stop mid-turn.
    if (o['stop-after'] && proof.stopped === undefined && busy && s.t >= Number(o['stop-after'])) {
      await page.locator(`${paneSelector} .wt-stop`).first().click();
      proof.stopped = s.t;
      log(`pressed Stop at t=${s.t}s`);
    }
    // --answer, terminal workers: the pane's question card and its Answer questions window.
    const card = page.locator(`${paneSelector} .dash-question-card button.btn.accent:enabled`).first();
    if (o.answer && /needs/.test(s.status) && (await card.count()) && /Answer questions|Review answers/.test(await card.innerText())) {
      const n = String((proof.asks ??= []).length + 1).padStart(2, '0');
      await shot(`ask-${n}-card`);
      await card.click();
      const dialog = page.locator('[role=dialog][aria-label="Answer questions"]').last();
      await dialog.waitFor({ timeout: 10_000 });
      // Each question in a questionnaire, then its review, until the window closes or stops moving on.
      for (let step = 0; step < 8 && (await dialog.isVisible()); step++) {
        await sleep(600);
        const question = (
          await dialog
            .locator('.qw-question')
            .innerText()
            .catch(() => '')
        ).trim();
        const choice = dialog.locator('label.qw-choice').first();
        const picked = (await choice.count()) ? (await choice.locator('.qw-choice-copy > span').first().innerText()).trim() : null;
        if (picked) await choice.click();
        await sleep(500);
        await shot(`ask-${n}-dialog-${step + 1}`);
        proof.asks.push({ t: s.t, question, answer: picked ?? 'Submit answers' });
        log(`answered "${question}" with "${picked ?? 'Submit answers'}"`);
        await dialog.locator('button[type=submit]').click();
        const moved = await page
          .waitForFunction(
            ([q]) => {
              const d = [...document.querySelectorAll('[role=dialog][aria-label="Answer questions"]')].at(-1);
              return !d || d.querySelector('.qw-question')?.textContent?.trim() !== q;
            },
            [question],
            { timeout: 20_000 },
          )
          .then(
            () => true,
            () => false,
          );
        if (!moved) break;
      }
      if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Back to thread' }).click();
      await shot(`ask-${n}-sent`);
    }
    if (/exited|asleep/.test(s.status) && !o.worker) throw new Error(`the worker went ${s.status} at t=${s.t}s (open its Raw TTY in the office; see samples.jsonl)`);
    if ((worked || (o.worker && s.t === 0)) && !busy && !s.stream && !s.team) {
      finished = true;
      break;
    }
    await sleep(interval);
  }
  if (!finished) throw new Error(`the turn had not finished after ${o.timeout} s (last status ${await status()}; see samples.jsonl)`);
  await sleep(1000);
  proof.done = await snapshot();
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(400);
    await shot(`done-${w}x${h}`);
    // A transcript taller than the pane gets a second shot from its top, where the prompt and the first turn are.
    const scroll = page.locator(`${paneSelector} .worker-thread .wt-scroll`).first();
    const end = await scroll.evaluate((el) => (el.scrollHeight > el.clientHeight + 4 ? el.scrollTop : null)).catch(() => null);
    if (end !== null) {
      await scroll.evaluate((el) => el.scrollTo({ top: 0 }));
      await sleep(400);
      await shot(`done-${w}x${h}-top`);
      await scroll.evaluate((el, top) => el.scrollTo({ top }), end);
      await sleep(200);
    }
  }
  // --actions: a deliverable's Preview, then Send to Whiteboard, as the owner would click them.
  if (o.actions) {
    const preview = page.locator(`${paneSelector} .worker-thread .wt-change-preview`).first();
    if (await preview.count()) {
      await preview.scrollIntoViewIfNeeded();
      await preview.click();
      await sleep(1200);
      proof.preview = await page.evaluate(() => [...document.querySelectorAll('[role=dialog]')].map((d) => d.getAttribute('aria-label') ?? d.querySelector('h2')?.textContent ?? '').filter(Boolean));
      log(`preview opened: ${JSON.stringify(proof.preview)}`);
      await shot('action-preview');
      await page.keyboard.press('Escape');
      await sleep(400);
    } else log('no deliverable to preview');
    const board = page.locator(`${paneSelector} .worker-thread .wt-change-board`).first();
    if (await board.count()) {
      await board.scrollIntoViewIfNeeded();
      await board.click();
      await sleep(2500);
      proof.whiteboard = await page.evaluate(() => ({
        dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => d.getAttribute('aria-label') ?? '').filter(Boolean),
        toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent?.trim()).filter(Boolean),
        boardPane: !!document.querySelector('[data-pane="whiteboard"], .dash-pane.whiteboard, .wb-root, .whiteboard'),
      }));
      log(`sent to the Whiteboard: ${JSON.stringify(proof.whiteboard)}`);
      await shot('action-whiteboard');
      await page.keyboard.press('Escape');
      await sleep(400);
    } else log('no deliverable to send to the Whiteboard');
  }
} catch (err) {
  code = 1;
  console.error(`thread: ${err.message}`);
  await shot('failure').catch(() => undefined);
} finally {
  if (hired && !o.keep) {
    try {
      // Its own pane's Send home: another worker's pane can sit beside it.
      const name = (await page.locator(`button.dash-row-open[data-worker="${hired}"]`).getAttribute('title'))?.split(' · ')[0];
      const pane = page.locator(`section.dash-pane[aria-label$=${JSON.stringify(`: ${name}`)}]`);
      await pane.locator('.dash-home').first().click({ timeout: 10_000 });
      const confirm = page.locator(`[role=alertdialog][aria-label="Send ${name} home?"], [role=dialog]:has-text("${name}")`).last();
      await confirm
        .getByRole('button', { name: /^Send home|^Keep|^Remove/i })
        .first()
        .click({ timeout: 10_000 });
      await page.locator(`button.dash-row-open[data-worker="${hired}"]`).waitFor({ state: 'detached', timeout: 30_000 });
      log(`sent ${hired} home`);
    } catch (err) {
      console.error(`thread: could not send ${hired} home (${err.message}); send it home from the office before cleanup`);
    }
  }
  writeFileSync(path.join(out, 'proof.json'), `${JSON.stringify(proof, null, 2)}\n`);
  log(`proof ${path.join(out, 'proof.json')}`);
  if (problems.length) log(`thread: the page reported:\n  ${[...new Set(problems)].slice(0, 20).join('\n  ')}`);
  await browser.close();
  process.exit(code);
}
