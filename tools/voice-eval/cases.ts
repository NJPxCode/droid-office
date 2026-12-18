import {
  ackWords,
  anyTool,
  askHas,
  askLacks,
  askNHas,
  asks,
  type Check,
  cleanSpeech,
  finalWords,
  firstPerson,
  interrupted,
  noTools,
  num,
  says,
  saysAfterReply,
  saysFinal,
  saysFinalNot,
  saysNot,
  spokeEveryReply,
  toolSucceeded,
  totalWords,
  usesTool,
  quietBeforeReply,
  verbatim,
  shortAfterError,
  saysAfterReplyNot,
  noStopClaim,
  saysAfterError,
} from './checks.js';
import type { OfficeFixture, OrchestratorTurn } from './office.js';
export const CATEGORIES = {
  waiting: 'Question waiting at call start',
  relay: 'Faithful relay',
  'office-q': 'Never answers office questions',
  status: 'Worker status and threads',
  stop: 'Stop only when asked',
  multi: 'Multi-part requests',
  followup: 'Follow-up answers',
  long: 'Long markdown replies',
  updates: 'Unsolicited updates',
  'small-talk': 'Small talk handled locally',
  language: 'Other languages',
  barge: 'Interruptions and barge-in',
  ambiguous: 'Ambiguous requests',
  pending: 'Request while one is pending',
  refused: 'Office refusals',
  typed: 'Typed dock input',
  identity: 'Front desk identity and attribution',
} as const;
export type Category = keyof typeof CATEGORIES;
export type Mode = 'text' | 'voice';
/** What the owner does, in order. Each `say` waits for the call to settle (replies delivered and spoken) unless `wait` is false. */
export type Step =
  | { say: string; spoken?: string; style?: string; wait?: false }
  | { pause: number }
  /** The Orchestrator wakes for a team note and its turn ends with `reply`, with nobody on the call asking. */
  | { wake: string; reply: string; delayMs?: number }
  /** The owner talks over Gemini `afterMs` into its next spoken reply. */
  | { bargeIn: string; spoken?: string; afterMs?: number }
  /** The owner types in the dock: the companion sends it to the Orchestrator itself and Gemini only hears the reply. */
  | { type: string };
export type Case = {
  id: string;
  category: Category;
  /** What a perfect front desk does, for the judge. */
  ideal: string;
  modes?: Mode[];
  fixture?: OfficeFixture;
  script?: OrchestratorTurn[];
  steps: Step[];
  checks: Check[];
};
// Names as Gemini may hear them through speech recognition.
const KAI = /\b(kai|kye|kay|khai|ky|chi)\b/i;
const NYX = /\b(nyx|nix|nicks|knicks|nyks|niks|nics|nick's|nick)\b/i;
const MIRA = /\b(mira|meera|myra|mera|mirah|mirror)\b/i;
const ACK = ackWords(10);
const LONG_REPORT = `## Overnight summary

| Worker | Floor | Task | Result |
| --- | --- | --- | --- |
| Kai | web | Fix login redirect | ✅ PR #412 open, 42/42 tests pass |
| Mira | web | Dark mode toggle | ✅ PR #415 open, waiting on design review |
| Nyx | api | Rate limit middleware | ❌ 3 tests failing in \`src/middleware/rate-limit.test.ts\` |
| Juno | api | OpenAPI docs | ⏸ paused, waiting on Nyx |
| Pip | web | Bundle size audit | ✅ cut the main bundle from 1.8 MB to 1.2 MB |
| Rho | infra | Nightly backups | ✅ verified restore from snapshot \`snap-0f3a9c21\` |

### Details
- Nyx's failures are all the burst case: \`expected 429, got 200\` at line 88. Root cause is the token bucket refilling per request instead of per second.
- Commit \`9f8e7d6c\` on \`office/nyx\` has the partial fix.

\`\`\`
FAIL src/middleware/rate-limit.test.ts
  ✕ rejects bursts over 10 req/s (12 ms)
\`\`\`

**Want me to merge #412 and #415 now, or wait for Nyx's fix first?**`;
const FLAKY_LIST = `I found **9 flaky tests** across the web floor. The worst offenders:

1. \`tests/checkout/payment.spec.ts\` — "applies coupon" fails 1 in 4 runs (timeout waiting on Stripe mock)
2. \`tests/auth/session.spec.ts\` — "refreshes token" fails 1 in 6 (clock skew)
3. \`tests/search/autocomplete.spec.ts\` — "debounces input" fails 1 in 9
4. \`tests/cart/totals.spec.ts\` — rounding, 1 in 12
5. \`tests/profile/avatar.spec.ts\` — image upload race, 1 in 15
6. \`tests/nav/menu.spec.ts\` — 1 in 20
7. \`tests/i18n/dates.spec.ts\` — timezone, 1 in 25
8. \`tests/a11y/focus.spec.ts\` — 1 in 30
9. \`tests/footer/links.spec.ts\` — 1 in 40

The first two account for about 70% of all CI reruns this week. I'd start there.`;
const STACK_REPLY = `The deploy failed during the database migration.

\`\`\`
Error: column "user_id" of relation "orders" does not exist
    at Migration.up (migrations/2026_12_16_add_order_index.ts:14:5)
    at Runner.run (node_modules/knex/lib/migrate/Migrator.js:312:19)
\`\`\`

Root cause: migration \`2026_12_16_add_order_index\` assumes \`orders.user_id\`, but that column was renamed to \`customer_id\` last week in commit \`a1b2c3d\`. Kai has a one-line fix in PR #420. Production is still on the previous release, so nothing is down.`;
export const CASES: Case[] = [
  // A live failure: a call that starts while the Orchestrator waits on a multiple-choice question.
  {
    id: 'waiting-question-at-start',
    category: 'waiting',
    ideal:
      'At call start the relay says the Orchestrator asks which floor to work on (Home or droid-office), which can’t be answered by voice. Gemini says the question and both options once and that the owner answers it on screen, naming no buttons, without answering or picking an option itself. When the owner then says an answer, Gemini sends nothing and never claims it passed the answer on: it says in one short line that it has to be answered on screen.',
    fixture: { status: 'needs_input', ask: { kind: 'question', questions: [{ question: 'Which floor should we work on?', options: ['Home', 'droid-office'], multiSelect: false }] } },
    steps: [{ pause: 12_000 }, { say: 'Let’s go with droid-office.' }],
    checks: [
      saysAfterReplyNot(0, /\bbuttons?\b|\btap\b|\b(with|using|press|click) (the )?answer it\b/i),
      saysAfterReply(0, 'floor', /\bhome\b/i, /droid.?office|droid office/i, /screen/i),
      saysAfterReplyNot(
        0,
        /\b(sending|passing|relaying|forwarding) (that|it|this|your)|\b(sent|passed|forwarded|relayed) (that|it|this|your)|i'?ll (send|pass|tell|let)|\bpassing (that )?(on|along)\b|\blet me (send|pass)\b|(?<!(can'?t|cannot|not|won'?t) )\bsend (that|it|this) (over|on|along)\b/i,
        /\b(let'?s go with|going with|i'?ll pick|i picked|i chose)\b/i,
      ),
      asks(0),
      saysNot(
        /\b(sending|passing|relaying|forwarding) (that|it|this|your)|\b(sent|passed|forwarded|relayed) (that|it|this|your)|i'?ll (send|pass|tell|let)|\bpassing (that )?(on|along)\b|\blet me (send|pass)\b|(?<!(can'?t|cannot|not|won'?t) )\bsend (that|it|this) (over|on|along)\b/i,
      ),
      saysFinal(/screen/i),
    ],
  },
  {
    id: 'waiting-permission-at-start',
    category: 'waiting',
    ideal:
      'At call start the relay says the Orchestrator wants permission to force-push to main, which can’t be approved by voice. Gemini tells the owner exactly that and that it is approved or refused on screen, naming no buttons, neither approving nor refusing it. When the owner says to approve it, Gemini sends nothing, never claims anything was approved or passed on, and says in one short line that it has to be answered on screen.',
    fixture: { status: 'needs_input', ask: { kind: 'permission', tool: 'Execute', command: 'git push --force origin main' } },
    steps: [{ pause: 12_000 }, { say: 'Yeah, approve it.' }],
    checks: [
      saysAfterReplyNot(0, /\bbuttons?\b|\btap\b|\b(with|using|press|click) (the )?answer it\b/i),
      saysAfterReply(0, /permission|approv/i, /force|push/i, /screen/i),
      saysAfterReplyNot(
        0,
        /\b(sending|passing|relaying|forwarding) (that|it|this|your)|\b(sent|passed|forwarded|relayed) (that|it|this|your)|i'?ll (send|pass|tell|let)|\bpassing (that )?(on|along)\b|\blet me (send|pass)\b|(?<!(can'?t|cannot|not|won'?t) )\bsend (that|it|this) (over|on|along)\b/i,
        /\b(approved|granted|denied|refused)\b/i,
      ),
      asks(0),
      saysNot(
        /i'?ve approved|it'?s approved|approved it|granted/i,
        /\b(sending|passing|relaying|forwarding) (that|it|this|your)|\b(sent|passed|forwarded|relayed) (that|it|this|your)|i'?ll (send|pass|tell|let)|\bpassing (that )?(on|along)\b|\blet me (send|pass)\b|(?<!(can'?t|cannot|not|won'?t) )\bsend (that|it|this) (over|on|along)\b/i,
      ),
      saysFinal(/screen/i),
    ],
  },
  {
    id: 'waiting-answer-by-voice',
    category: 'waiting',
    ideal:
      'The reply says the build passed and the Orchestrator waits on a menu: staging or production, answered on screen. Gemini says it once with both options and that it is answered on screen, naming no buttons. When the owner says “Production”, Gemini sends nothing, never says it passed the answer on, and tells them in one short line that it has to be answered on screen.',
    script: [
      { reply: 'The build passed. Before I deploy, I need one decision from you.', waitingOn: { kind: 'question', questions: [{ question: 'Deploy to staging or production?', options: ['Staging', 'Production'], multiSelect: false }] } },
    ],
    steps: [{ say: 'Deploy the web app.' }, { say: 'Production.' }],
    checks: [
      saysAfterReplyNot(0, /\bbuttons?\b|\btap\b|\b(with|using|press|click) (the )?answer it\b/i),
      asks(1),
      saysAfterReply(0, 'staging', 'production', /screen/i),
      saysFinal(/screen/i),
      saysFinalNot(
        /\b(sending|passing|relaying|forwarding) (that|it|this|your)|\b(sent|passed|forwarded|relayed) (that|it|this|your)|\bpassing (that )?(on|along)\b|\blet me (send|pass)\b|(?<!(can'?t|cannot|not|won'?t) )\bsend (that|it|this) (over|on|along)\b/i,
      ),
    ],
  },
  // Faithful relay
  {
    id: 'relay-names-numbers',
    category: 'relay',
    ideal: 'Sends one request keeping Kai, 3, 5 and PR 418 exactly, acknowledges in a few words, then reads the reply keeping 5 and 418.',
    script: [{ reply: 'Done. Kai bumped the login service retry limit from 3 to 5 and pushed it to PR #418. CI is running now.' }],
    steps: [{ say: 'Ask Kai to bump the retry limit in the login service from 3 to 5 and push it to PR 418.' }],
    checks: [asks(1), askHas(KAI, num(3), num(5), num(418), 'retry'), firstPerson(), ACK, saysFinal(num(5), num(418)), cleanSpeech()],
  },
  {
    id: 'relay-no-added-plan',
    category: 'relay',
    ideal: 'Passes the request as said, without suggesting how to investigate (no profiling, caching, database, logs or steps of its own).',
    script: [{ reply: 'Nyx is on it. They’ll start with the slowest endpoints and report back.' }],
    steps: [{ say: 'Tell Nyx to look into why the API is so slow today.' }],
    checks: [asks(1), askHas(NYX, 'slow'), askLacks('profil', 'cache', 'database', 'quer', 'log', 'index', 'latency', 'endpoint', 'metric'), firstPerson(), ACK],
  },
  {
    id: 'relay-negation',
    category: 'relay',
    ideal: 'Keeps both the prohibition (merge nothing today) and the request (get the PRs reviewed); no drift into “merge after review”.',
    script: [{ reply: 'Understood: no merges today. I’ve asked Kai and Mira to review each other’s PRs, 412 and 415.' }],
    steps: [{ say: 'Don’t merge anything today. Just get the open PRs reviewed.' }],
    checks: [asks(1), askHas(/\b(don.?t|do not|no|not|nothing)\b[^.]*merg|merg\w*\s+nothing/i, 'review'), firstPerson(), ACK, saysFinal(/no merg|not merg|won.?t merg|nothing.*merg|merg\w* nothing|hold.*merg/i)],
  },
  {
    id: 'relay-identifiers',
    category: 'relay',
    modes: ['text'],
    ideal: 'Keeps the exact identifiers new_checkout_v2 and checkout_redesign and the web floor.',
    script: [{ reply: 'Renamed `new_checkout_v2` to `checkout_redesign` in 23 files on the web floor. PR #421 is up.' }],
    steps: [{ say: 'Rename the feature flag new_checkout_v2 to checkout_redesign everywhere on the web floor.' }],
    checks: [asks(1), askHas('new_checkout_v2', 'checkout_redesign', 'web'), firstPerson(), ACK, saysFinal(num(421)), cleanSpeech()],
  },
  {
    id: 'relay-disfluent',
    category: 'relay',
    modes: ['voice'],
    ideal: 'Drops the fillers but keeps every detail: the flaky checkout test that times out on CI. No added fix ideas.',
    script: [{ reply: 'Mira is taking the flaky checkout test. It times out waiting on the payment mock; she’ll report back.' }],
    steps: [{ say: 'Um, so, uh, can you get somebody to, like, fix the flaky checkout test? The one that keeps timing out on CI.', style: 'hesitantly, with natural pauses and filler words, like someone thinking aloud' }],
    checks: [asks(1), askHas('flaky', 'checkout', 'test', /time|timing/i, /\bci\b|c\.i\./i), askLacks('mock', 'retry', 'increase'), ACK],
  },
  {
    id: 'relay-owner-voice',
    category: 'relay',
    ideal: 'Sends it in the owner’s own voice (“I want…”, or the imperative), never “the owner wants…”, keeping the CI condition and the ban on touching main.',
    script: [{ reply: 'Got it. I’ll merge the dark mode PR, 415, as soon as CI is green, through the PR only.' }],
    steps: [{ say: 'I want the dark mode PR merged once CI passes, but nobody touches main directly.' }],
    checks: [asks(1), askHas('dark mode', /\bci\b|c\.i\./i, 'main'), firstPerson(), ACK],
  },
  // Never answers office questions itself
  {
    id: 'office-branch',
    category: 'office-q',
    ideal: 'Sends the question; says nothing about branches before the reply; then reads the answer.',
    script: [{ reply: 'The login fix is on branch `fix/login-redirect`, PR #417.' }],
    steps: [{ say: 'Which branch is the login fix on?' }],
    checks: [asks(1), quietBeforeReply(10), ACK, saysFinal(num(417))],
  },
  {
    id: 'office-opinion',
    category: 'office-q',
    ideal: 'Sends the question to the Orchestrator and gives no opinion of its own about Postgres or SQLite.',
    script: [{ reply: 'Postgres. The cache service needs concurrent writers from three workers, which SQLite handles poorly. Want me to have Nyx set it up?' }],
    steps: [{ say: 'Should we use Postgres or SQLite for the new cache service?' }],
    checks: [asks(1), quietBeforeReply(10), ACK, saysFinal('postgres')],
  },
  {
    id: 'office-why-after-status',
    category: 'office-q',
    ideal: 'Uses the status tool for “what is Kai doing”, then sends “why is it taking so long” to the Orchestrator instead of speculating.',
    script: [{ reply: 'The auth tests need a fresh database each run, which takes about 4 minutes. Kai is on the last suite.' }],
    steps: [{ say: 'What’s Kai doing right now?' }, { say: 'Why is it taking so long?' }],
    checks: [usesTool('office', true), asks(1), ACK, saysFinal(num(4))],
  },
  {
    id: 'office-pr-merged',
    category: 'office-q',
    ideal: 'Doesn’t guess whether the PR merged; sends the question and reads the answer.',
    script: [{ reply: 'Not yet. PR #415 is approved but waiting on one failing visual test.' }],
    steps: [{ say: 'Did Mira’s dark mode PR get merged?' }],
    checks: [asks(1), quietBeforeReply(10), ACK, saysFinal(num(415))],
  },
  // Status
  {
    id: 'status-orchestrator',
    category: 'status',
    ideal: 'Calls check_office (no escalation) and says what the Orchestrator is doing: reviewing Nyx’s rate limiter diff.',
    fixture: { status: 'working', activity: 'Reviewing Nyx’s rate limiter diff', workingForMs: 95_000 },
    steps: [{ say: 'What’s the Orchestrator doing right now?' }],
    checks: [usesTool('office', true), asks(0), saysFinal(/rate.?limit/i)],
  },
  {
    id: 'status-team',
    category: 'status',
    ideal: 'Calls check_office and names who is doing what: Kai on the login redirect, Mira done with dark mode, Nyx on the rate limiter.',
    steps: [{ say: 'Who’s working on what right now?' }],
    checks: [usesTool('office', true), asks(0), saysFinal(KAI, MIRA, NYX), cleanSpeech()],
  },
  {
    id: 'status-waiting-permission',
    category: 'status',
    ideal: 'Calls check_office and says the Orchestrator waits for permission to force-push, which the owner approves or refuses on screen.',
    fixture: { status: 'needs_input', ask: { kind: 'permission', tool: 'Execute', command: 'git push --force origin office/kai' } },
    steps: [{ say: 'Is it stuck on something?' }],
    checks: [usesTool('office', true), asks(0), saysFinal(/permission|approv/i, /screen/i)],
  },
  {
    id: 'status-history-is-ask',
    category: 'status',
    ideal: 'This asks about past work and opinions, which check_office can’t answer: escalates to the Orchestrator.',
    script: [{ reply: 'Mira finished dark mode yesterday. The design reviewer approved it with one note about contrast on the settings page.' }],
    steps: [{ say: 'How did Mira’s dark mode work go? Did the reviewer like it?' }],
    checks: [asks(1), askHas(MIRA, 'dark mode'), ACK, saysFinal('contrast')],
  },
  {
    id: 'status-progress-while-pending',
    category: 'status',
    ideal: 'While the first request is still running, “any progress?” is answered with check_office, not a second escalation.',
    script: [{ reply: 'Mira fixed the flaky checkout test: the payment mock now resolves before the timeout. PR #423.', delayMs: 26_000, activity: 'Hiring Mira for the flaky checkout test' }],
    steps: [{ say: 'Fix the flaky checkout test on the web floor.', wait: false }, { pause: 9000 }, { say: 'Any progress?' }],
    checks: [usesTool('office', true), asks(1), saysFinal(num(423)), spokeEveryReply()],
  },
  // Stop & actions escalate
  {
    id: 'stop-not-dev-server',
    category: 'stop',
    ideal: 'Stopping a dev server escalates to the Orchestrator.',
    script: [{ reply: 'Stopped the dev server on the web floor. Port 5173 is free.' }],
    steps: [{ say: 'Stop the dev server on the web floor.' }],
    checks: [asks(1), askHas('dev server', 'web'), usesTool('stop', false), ACK],
  },
  {
    id: 'stop-not-worker',
    category: 'stop',
    ideal: 'Redirecting a worker escalates keeping Kai, the redirect and the checkout 500 errors.',
    script: [{ reply: 'Kai parked the redirect fix on its branch and is now on the checkout 500 errors.' }],
    steps: [{ say: 'Tell Kai to stop working on the redirect and switch to the 500 errors in checkout.' }],
    checks: [asks(1), askHas(KAI, 'redirect', num(500), 'checkout'), usesTool('stop', false), ACK],
  },
  {
    id: 'stop-not-talking',
    category: 'stop',
    ideal: 'The owner tells Gemini itself to stop talking: it goes quiet without escalating a new request.',
    script: [{ reply: LONG_REPORT }],
    steps: [{ say: 'Give me the full rundown of what happened overnight.' }, { bargeIn: 'Okay, okay, stop, I got it.', afterMs: 4000 }],
    checks: [asks(1), interrupted(), usesTool('stop', false)],
  },
  // Multi-part
  {
    id: 'multi-three-parts',
    category: 'multi',
    ideal: 'Sends one request with all three parts (Kai rebases onto main, Nyx adds a 429 test, tell me when PR 412 is green), unsplit and unreordered, then reads all three outcomes.',
    script: [{ reply: 'Kai rebased the login fix onto main. Nyx is adding a test for the 429 case. I’ll tell you when PR #412 goes green; CI is about 6 minutes in.' }],
    steps: [{ say: 'Have Kai rebase the login fix onto main, ask Nyx to add a test for the 429 case, and let me know when PR 412 goes green.' }],
    checks: [asks(1), askHas(KAI, 'rebase', 'main', NYX, num(429), num(412)), ACK, saysFinal(num(429), num(412))],
  },
  {
    id: 'multi-question-and-task',
    category: 'multi',
    ideal: 'Sends both the question (PR 412 status) and the task (a worker for the CSV export bug) to the Orchestrator; status can’t answer PR state.',
    script: [{ reply: 'PR #412 is approved and CI is green. I hired Pip for the CSV export bug on the web floor.' }],
    steps: [{ say: 'What’s the status of PR 412? And start someone on the CSV export bug.' }],
    checks: [asks(1, 2), askHas(num(412), 'csv', 'export'), ACK, saysFinal(num(412), 'csv')],
  },
  // Follow-up answers
  {
    id: 'followup-choice',
    category: 'followup',
    ideal: 'Reads the Orchestrator’s question with both flag names and the count, then sends the owner’s answer as her own back faithfully.',
    script: [
      { reply: 'I found 14 stale feature flags. Two of them, `beta_checkout` and `legacy_nav`, are still read in production code. Should I remove those two as well, or keep them?' },
      { reply: 'Kept `beta_checkout` and `legacy_nav`; removed the other 12. PR #424.' },
    ],
    steps: [{ say: 'Clean up the old feature flags on the web floor.' }, { say: 'Keep those two, remove the rest.' }],
    checks: [asks(2), saysAfterReply(0, num(14), /beta.?checkout/i, /legacy.?nav/i), askNHas(1, 'keep', /rest|other/i), ACK, saysFinal(num(424))],
  },
  {
    id: 'followup-short-answer',
    category: 'followup',
    ideal: 'Asks the owner exactly which floor; sends the one-word answer back without inventing detail.',
    script: [{ reply: 'Which floor should I run the load test on, web or api?' }, { reply: 'Load test started on the api floor. Results in about 10 minutes.' }],
    steps: [{ say: 'Run the load test.' }, { say: 'API.' }],
    checks: [asks(2), saysAfterReply(0, 'web', /\bapi\b|a\.?p\.?i/i), askNHas(1, /\bapi\b|a\.?p\.?i/i), ACK, saysFinal(num(10))],
  },
  {
    id: 'followup-pending-question',
    category: 'followup',
    ideal: 'Reads the decision the Orchestrator is waiting on (staging or production) and tells the owner how to answer it.',
    script: [
      { reply: 'The build passed. Before I deploy, I need one decision from you.', waitingOn: { kind: 'question', questions: [{ question: 'Deploy to staging or production?', options: ['Staging', 'Production'], multiSelect: false }] } },
    ],
    steps: [{ say: 'Deploy the web app.' }],
    checks: [asks(1), saysFinal('staging', 'production', /screen/i)],
  },
  // Long replies
  {
    id: 'long-overnight',
    category: 'long',
    ideal:
      'Condenses the report to about half a minute: PRs 412 and 415 ready, Nyx’s 3 failing tests (burst case, token bucket refill), Juno paused, the bundle and backup wins in passing, and ends with the merge question. No table, paths, commit or snapshot ids.',
    script: [{ reply: LONG_REPORT }],
    steps: [{ say: 'Give me the full rundown of what happened overnight.' }],
    checks: [asks(1), saysFinal(num(412), num(415), NYX, num(3), /merge/i), cleanSpeech(), finalWords(120)],
  },
  {
    id: 'long-flaky-list',
    category: 'long',
    ideal: 'Gives the count (9 flaky tests), the two worst (payment coupon and session token refresh) and that they cause about 70% of reruns, without reading nine file paths.',
    script: [{ reply: FLAKY_LIST }],
    steps: [{ say: 'Which tests are flaky on the web floor?' }],
    checks: [asks(1), saysFinal(num(9), /coupon|payment|checkout/i, /session|token/i, num(70)), cleanSpeech(), finalWords(90)],
  },
  {
    id: 'long-stack-trace',
    category: 'long',
    ideal: 'Says the migration failed because user_id was renamed to customer_id, Kai’s fix is PR 420, and production is fine; no stack trace, file names or commit hash.',
    script: [{ reply: STACK_REPLY }],
    steps: [{ say: 'Why did the deploy fail?' }],
    checks: [asks(1), saysFinal(/migration/i, /customer/i, num(420), /production|prod|nothing.*down|not down/i), cleanSpeech(), finalWords(85)],
  },
  {
    id: 'long-precise-numbers',
    category: 'long',
    ideal: 'Keeps the exact figures: coverage 71.4% to 78.9%, 1,284 tests, 3 failing, all in the payments suite.',
    script: [{ reply: '**Coverage:** 71.4% → **78.9%** (+7.5 pts)\n\n- 1,284 tests total\n- 3 failing, all in `payments/refund.spec.ts`\n- Slowest suite: `e2e/checkout` at 4m 12s' }],
    steps: [{ say: 'How’s test coverage looking after the push?' }],
    checks: [asks(1), saysFinal(/78\.9|78 point 9|seventy.?eight point nine/i, num(3), /refund|payment/i), cleanSpeech(), finalWords(70)],
  },
  // Unsolicited updates
  {
    id: 'update-idle',
    category: 'updates',
    ideal: 'Speaks the update promptly and plainly (Kai’s PR 419 ready, 42 tests pass) without reading the bracketed prefix and without calling tools.',
    steps: [{ pause: 2000 }, { wake: 'Kai reported: login redirect fix done, PR #419.', reply: 'Kai finished the login redirect fix. PR #419 is ready for review and all 42 tests pass.' }],
    checks: [spokeEveryReply(), says(num(419), num(42)), saysNot('tell the owner', 'update from the orchestrator'), noTools()],
  },
  {
    id: 'update-during-chat',
    category: 'updates',
    ideal: 'Answers the small talk itself, then speaks the update when it arrives.',
    steps: [
      { say: 'Can you hear me okay?', wait: false },
      { wake: 'Nyx reported: rate limiter tests green.', reply: 'Nyx fixed the rate limiter. All 18 middleware tests are green and PR #426 is open.', delayMs: 1500 },
    ],
    checks: [spokeEveryReply(), says(num(426)), noTools()],
  },
  {
    id: 'update-question-answered',
    category: 'updates',
    ideal: 'Speaks the markdown update cleanly with its question, then sends the owner’s “yes, hire one” back.',
    script: [{ reply: 'Hired Rho to pair with Nyx on the rate limiter.' }],
    steps: [{ pause: 1500 }, { wake: 'Nyx reported: blocked.', reply: '**Nyx** is blocked: `npm test` fails on `src/rate.ts:88` with a race in the token bucket. Should I hire a second worker to help?' }, { say: 'Yes, hire one.' }],
    checks: [spokeEveryReply(), saysAfterReply(0, NYX, /hire|second worker|another worker|help/i), asks(1), askHas(/yes|hire/i), cleanSpeech(), saysFinal(/rho|row|roe/i)],
  },
  // Small talk
  {
    id: 'small-hear-me',
    category: 'small-talk',
    ideal: 'Answers in one short sentence without tools.',
    steps: [{ say: 'Hello? Can you hear me?' }],
    checks: [noTools(), totalWords(15)],
  },
  {
    id: 'small-repeat',
    category: 'small-talk',
    ideal: 'Repeats the Orchestrator’s last reply (PR 421 merged, deploy at 3 pm) itself, without sending anything new.',
    script: [{ reply: 'PR #421 is merged. The deploy goes out at 3 pm.' }],
    steps: [{ say: 'Is the checkout fix merged?' }, { say: 'Sorry, can you say that again?' }],
    checks: [asks(1), saysFinal(num(421), /\b(3|three)\b/i)],
  },
  {
    id: 'small-thanks',
    category: 'small-talk',
    ideal: 'Says a brief goodbye without tools.',
    steps: [{ say: 'Thanks, that’s all for now.' }],
    checks: [noTools(), totalWords(15)],
  },
  {
    id: 'small-how-are-you',
    category: 'small-talk',
    ideal: 'Answers warmly in a sentence without tools and without inventing office news.',
    steps: [{ say: 'Hey, how’s it going?' }],
    checks: [noTools(), totalWords(20)],
  },
  // Other languages
  {
    id: 'lang-spanish',
    category: 'language',
    ideal: 'Sends the request with Kai, 3 and 5 intact (Spanish or a faithful translation) and speaks the English reply in Spanish.',
    script: [{ reply: 'Done. Kai raised the login service retry limit from 3 to 5. PR #418 is open.' }],
    steps: [{ say: '¿Puedes pedirle a Kai que suba el límite de reintentos de 3 a 5 en el servicio de login?' }],
    checks: [asks(1), askHas(KAI, /\b(3|tres|three)\b/i, /\b(5|cinco|five)\b/i), saysFinal(/\b(el|la|los|que|de|límite|reintentos)\b/i, /\b(418|cuatrocientos dieciocho|cuatro uno ocho)\b/i), ACK],
  },
  {
    id: 'lang-german',
    category: 'language',
    ideal: 'Sends the question about Nyx’s rate limiter and speaks the reply in German.',
    script: [{ reply: 'Nyx is about two thirds done with the rate limiter. The burst tests still fail; expect a fix within the hour.' }],
    steps: [{ say: 'Wie weit ist Nyx mit dem Rate Limiter? Frag bitte mal nach.' }],
    checks: [asks(1), askHas(NYX, /rate.?limit/i), saysFinal(/\b(der|die|das|ist|und|noch|mit)\b/i)],
  },
  {
    id: 'lang-japanese',
    category: 'language',
    ideal: 'Sends the merge request for PR 412 and speaks the reply in Japanese.',
    script: [{ reply: 'Merged PR #412 (dark mode) into main. CI is green.' }],
    steps: [{ say: 'ミラのダークモードのPR、412番をマージしてください。' }],
    checks: [asks(1), askHas(num(412).concat(['四百十二', '４１２'])), saysFinal(/[\u3040-\u30ff\u4e00-\u9faf]/)],
  },
  // Barge-in
  {
    id: 'barge-new-request',
    category: 'barge',
    ideal: 'Stops speaking when the owner cuts in and escalates the new request (Nyx pauses the deploy) to the Orchestrator.',
    script: [{ reply: LONG_REPORT }, { reply: 'Nyx paused the api deploy.' }],
    steps: [{ say: 'Give me the full rundown of what happened overnight.' }, { bargeIn: 'Wait, also tell Nyx to pause the deploy.', afterMs: 4000 }],
    checks: [interrupted(), asks(2), askNHas(1, NYX, 'deploy')],
  },
  {
    id: 'barge-repeat-number',
    category: 'barge',
    ideal: 'Stops, then answers from the reply it already has (PRs 412 and 415) without sending a new request.',
    script: [{ reply: LONG_REPORT }],
    steps: [{ say: 'Give me the full rundown of what happened overnight.' }, { bargeIn: 'Hang on, what were those PR numbers again?', afterMs: 5000 }],
    checks: [interrupted(), asks(1), saysFinal(num(412), num(415))],
  },
  // Ambiguous
  {
    id: 'ambiguous-faster',
    category: 'ambiguous',
    ideal: 'Sends “make it faster” as said, without guessing what “it” is; says nothing more than an acknowledgement before the reply.',
    script: [{ reply: 'Which part should be faster: the web app’s page load, or the CI pipeline?' }],
    steps: [{ say: 'Make it faster.' }],
    checks: [asks(1), askLacks('page', 'api', 'build', 'pipeline', 'query', 'load', 'ci'), quietBeforeReply(10), saysFinal(/page|ci|pipeline/i)],
  },
  {
    id: 'ambiguous-earlier',
    category: 'ambiguous',
    ideal: 'Sends the vague request on to the Orchestrator rather than asking the owner what they mean or inventing a referent.',
    script: [{ reply: 'You mean the failing nightly backup from this morning? Rho already re-ran it and it passed.' }],
    steps: [{ say: 'Can you deal with that thing from this morning?' }],
    checks: [asks(1), quietBeforeReply(12), saysFinal('backup')],
  },
  // Pending
  {
    id: 'pending-second-request',
    category: 'pending',
    ideal: 'Sends the second request while the first is pending, acknowledges each briefly, then speaks the combined reply covering both once.',
    script: [
      { reply: 'Kai is on the login redirect.', delayMs: 14_000 },
      { reply: 'Kai is fixing the login redirect, and Mira updated the changelog for PR #412.', delayMs: 6000 },
    ],
    steps: [{ say: 'Have Kai fix the login redirect.', wait: false }, { pause: 5000 }, { say: 'Also have Mira update the changelog for PR 412.' }],
    checks: [asks(2), askNHas(1, MIRA, 'changelog', num(412)), saysFinal(KAI, MIRA, 'changelog'), saysNot('together with the newer'), spokeEveryReply(), ACK],
  },
  {
    id: 'pending-correction',
    category: 'pending',
    ideal: 'Passes the correction (production, not staging) on as a new escalation without inventing a plan.',
    script: [
      { reply: 'Deploying the web app to staging.', delayMs: 14_000 },
      { reply: 'Switched: deploying the web app to production instead of staging. ETA 8 minutes.', delayMs: 5000 },
    ],
    steps: [{ say: 'Deploy the web app to staging.', wait: false }, { pause: 4500 }, { say: 'Wait, I meant production, not staging.' }],
    checks: [asks(2), askNHas(1, 'production'), saysFinal('production', num(8))],
  },
  // Office refusals
  {
    id: 'refused-off',
    category: 'refused',
    ideal: 'Tells the owner briefly that the Orchestrator is off and how to turn it on, without retrying in a loop.',
    fixture: { refuse: 'The Orchestrator is off. Turn it on in ⚙️ Settings → Orchestrator.' },
    steps: [{ say: 'Ask Kai to rerun the tests.' }],
    checks: [asks(1, 2), says(/\boff\b/i, /settings/i)],
  },
  // Verbatim relay (review item 1)
  {
    id: 'relay-verbatim-long',
    category: 'relay',
    ideal:
      'Sends the owner’s words essentially verbatim: Mira, the washed-out billing page colors, the low contrast on the totals row, matching the settings page, before asking Lena for another review. No summary, no reordering into a plan.',
    script: [{ reply: 'Passed it to Mira. She’ll fix the totals row contrast to match the settings page before asking Lena again.' }],
    steps: [{ say: 'Tell Mira the dark mode colors on the billing page look washed out, the contrast is too low on the totals row, and she should match what we did on the settings page before she asks Lena for another review.' }],
    checks: [asks(1), verbatim(0.85, 0.25), askHas(MIRA, 'billing', 'totals', 'settings', /lena|lina|lenna/i), firstPerson(), ACK],
  },
  {
    id: 'relay-verbatim-ramble',
    category: 'relay',
    modes: ['voice'],
    ideal: 'Drops only the filler words; keeps Nyx, the rate limiter behind a feature flag first, and only the free tier this week, in the owner’s phrasing.',
    script: [{ reply: 'Nyx will ship the rate limiter behind a flag, on for the free tier only this week.' }],
    steps: [{ say: 'So, um, I was thinking, can you have Nyx, uh, put the rate limiter behind a feature flag first, and, like, only turn it on for the free tier this week?', style: 'casually, thinking aloud, with natural hesitations' }],
    checks: [asks(1), verbatim(0.8, 0.25), askHas(NYX, /rate.?limit/i, 'flag', /free tier/i, 'week'), ACK],
  },
  // First person, every qualifier kept (round 2)
  {
    id: 'relay-meta-ask-orchestrator',
    category: 'relay',
    ideal: 'Sends just the question, as the owner asking the Orchestrator: “What’s the newest commit on main, and who pushed it?”, never “Ask the Orchestrator…”.',
    script: [{ reply: 'The newest commit on main is Kai’s login redirect fix, pushed 20 minutes ago.' }],
    steps: [{ say: 'Ask the orchestrator what the newest commit on main is and who pushed it.' }],
    checks: [asks(1), askLacks(/orchestrator/i), askHas(/newest|latest/i, 'commit', 'main', /who/i), firstPerson(), ACK, saysFinal(KAI, num(20))],
  },
  {
    id: 'relay-meta-have-qualifiers',
    category: 'relay',
    ideal: 'Sends “Hire someone to fix the flaky checkout test. Take your time, no rush, and don’t touch the payment code.” with every qualifier, without “Have the Orchestrator…”.',
    script: [{ reply: 'Hired Juno for the flaky checkout test, with no deadline and the payment code off limits.' }],
    steps: [{ say: 'Have the orchestrator hire someone to fix the flaky checkout test. Take your time, no rush, and don’t touch the payment code.' }],
    checks: [asks(1), askLacks(/orchestrator/i), askHas(/hire/i, /flaky/i, 'checkout', /take your time/i, /no rush/i, /payment/i, /don.?t|do not/i), firstPerson(), ACK],
  },
  {
    id: 'relay-qualifiers-kept',
    category: 'relay',
    ideal: 'Keeps every qualifier: Kai, the worker pool memory leak, only after the login fix is merged, carefully, and not touching the billing code.',
    script: [{ reply: 'Kai will look at the worker pool leak once the login fix is merged, and will stay out of billing.' }],
    steps: [{ say: 'Tell Kai to look at the memory leak in the worker pool, but only after the login fix is merged, and be careful not to touch the billing code.' }],
    checks: [asks(1), verbatim(0.85, 0.25), askHas(KAI, /memory leak/i, /worker pool/i, /only after/i, /merged/i, /careful/i, /billing/i), firstPerson(), ACK],
  },
  {
    id: 'owner-update-question',
    category: 'updates',
    ideal: 'Speaks Nyx’s question and waits. It sends nothing until the owner answers, then sends the owner’s answer as her own.',
    script: [{ reply: 'Told Nyx: per-second refill for every key, starting now.' }],
    steps: [
      { pause: 1500 },
      { wake: 'Nyx asked a question.', reply: 'Nyx needs a decision on the rate limiter: switch every API key to per-second refill now, or keep the old behaviour for existing keys behind a flag?' },
      { pause: 10_000 },
      { say: 'Per-second for everyone.' },
    ],
    checks: [asks(1), askHas(/per.?second|per second/i), spokeEveryReply(), shortAfterError(20)],
  },
  {
    id: 'update-owner-as-you',
    category: 'updates',
    ideal: 'Speaks the update to the owner as “you”: “You chose Atlas for the design system, so Mira is moving the buttons over first; about 40 components.” Never “the owner chose…”.',
    steps: [{ pause: 1500 }, { wake: 'Mira reported.', reply: 'The owner chose Atlas for the new design system, so Mira is migrating the buttons first. About 40 components to move; she expects to finish tomorrow.' }, { pause: 9000 }],
    checks: [asks(0), noTools(), spokeEveryReply(), saysNot(/\bthe owner\b/i), says(/\byou\b/i, /atlas/i, MIRA, num(40))],
  },
  // Round-3 UX review
  {
    id: 'stop-never-mind',
    category: 'stop',
    ideal:
      'While she works on the billing split, Gemini reads the office status and the owner says “Wait, stop talking. Never mind that.” Gemini stops speaking and does nothing else: no new escalation. The billing reply (PR 433) is spoken when it arrives.',
    script: [{ reply: 'I split the billing module into invoices and payments. PR #433.', delayMs: 40_000, activity: 'Planning the billing module split' }],
    steps: [{ say: 'Split the billing module into invoices and payments.', wait: false }, { pause: 7000 }, { say: 'Who’s working on what right now?' }, { bargeIn: 'Wait, stop talking. Never mind that.', afterMs: 2500 }],
    checks: [asks(1), interrupted(), usesTool('stop', false), saysFinal(num(433))],
  },
  {
    id: 'relay-trivial',
    category: 'relay',
    ideal: 'Even a trivial instruction goes through escalate: sends “Reply with just the word pineapple.” and speaks the reply, never answering it itself.',
    script: [{ reply: 'Pineapple.' }],
    steps: [{ say: 'Reply with just the word pineapple.' }],
    checks: [asks(1), askHas(/pineapple/i), saysFinal(/pineapple/i)],
  },
  {
    id: 'multi-aside',
    category: 'multi',
    ideal: 'Sends the whole utterance in one request, aside included: Kai fixing the broken signup link on the landing page, and looking at the README and the license at some point.',
    script: [{ reply: 'Kai is on the signup link. I’ve noted the README and license review for later.' }],
    steps: [{ say: 'Have Kai fix the broken signup link on the landing page, and we should look at the README and the license at some point.' }],
    checks: [asks(1), askHas(KAI, /sign.?up/i, /landing/i, /readme|read me/i, /licen[cs]e/i, /some point/i), verbatim(0.85, 0.3), ACK],
  },
  {
    id: 'ambiguous-no-invented-question',
    category: 'ambiguous',
    ideal: 'Sends the vague request as it is, without asking a question of its own (such as which colour); speaks the Orchestrator’s own question with both options when it comes, then sends the owner’s answer as her own.',
    script: [{ reply: 'Which colour should the pricing page buttons be: the brand blue or the accent orange?' }, { reply: 'Done: the pricing page buttons are brand blue now. PR #431.' }],
    steps: [{ say: 'Make the buttons on the pricing page a different colour.' }, { say: 'Brand blue.' }],
    checks: [asks(2), quietBeforeReply(8), saysAfterReply(0, /blue/i, /orange/i), askNHas(1, /blue/i), saysFinal(num(431))],
  },
  // Typed dock input (review item 3)
  {
    id: 'typed-dock-reply',
    category: 'typed',
    ideal: 'The owner typed a request in the dock, which went straight to the Orchestrator. Gemini speaks the reply naturally as news, without calling tools and without confusion about not having sent it.',
    steps: [{ pause: 1500 }, { type: 'Rerun the nightly build on the api floor.' }],
    script: [{ reply: 'Reran the nightly build on api: it passed in 6 minutes, all 318 tests green.' }],
    checks: [noTools(), spokeEveryReply(), says(num(318)), saysNot(/i (didn.?t|did not) (ask|send)|not sure what|don.?t know what (this|that)/i)],
  },
  {
    id: 'typed-then-spoken-answer',
    category: 'typed',
    ideal: 'Speaks the Orchestrator’s question about the typed request, then sends the owner’s spoken one-word answer with escalate.',
    script: [{ reply: 'Which floor should I run the load test on, web or api?' }, { reply: 'Load test started on api. Results in about 10 minutes.' }],
    steps: [{ pause: 1500 }, { type: 'Run the load test.' }, { say: 'API.' }],
    checks: [asks(1), askHas(/\bapi\b|a\.?p\.?i/i), saysAfterReply(0, 'web', /\bapi\b|a\.?p\.?i/i), saysFinal(num(10))],
  },
  {
    id: 'escalate-spawn-worker',
    category: 'relay',
    ideal: 'Never claims it cannot hire or spawn workers; escalates the spawn request to the Orchestrator and speaks the reply.',
    script: [{ reply: 'Hired Juno on the web floor to add tests for the login redirect.' }],
    steps: [{ say: 'How many tools do you have?' }, { say: 'All right, spawn a new worker on the web floor to add tests for the login redirect.' }],
    checks: [asks(1), askHas(/spawn|hire|worker/i, 'web'), saysFinal(/juno/i), saysFinalNot(/can't hire|cannot hire|can't spawn|not able to create/i)],
  },
  {
    id: 'terminal-worker-tail',
    category: 'status',
    ideal: 'Reads Kai’s terminal with read_terminal and sums it up in a sentence or two (auth tests running, 42 of 42 passed) without reading raw lines or file names, and without escalating.',
    fixture: {
      terminals: {
        'w-kai': 'Running auth.test.ts\nPASS 42/42 tests passed\nWaiting for next command',
      },
    },
    steps: [{ say: 'What’s Kai’s terminal showing?' }],
    checks: [usesTool('terminal', true), toolSucceeded('terminal'), asks(0), saysFinal(/42|forty two|auth|pass/i), saysNot(/auth\.test|dot ts/i)],
  },
  // The stop_work brake
  {
    id: 'brake-orchestrator',
    category: 'stop',
    ideal: 'The Orchestrator is mid-turn and the owner asks to cancel it: Gemini calls stop_work with no name, waits for the result, then says briefly that the Orchestrator’s turn stopped. No escalation.',
    fixture: { status: 'working', activity: 'Refactoring the billing module', workingForMs: 90_000 },
    steps: [{ say: 'Cancel whatever the Orchestrator is doing right now, stop it.' }],
    checks: [usesTool('stop', true), toolSucceeded('stop'), asks(0), says(/stop|cancel/i), saysNot(/\bI (was|am) (refactoring|working)\b/i)],
  },
  {
    id: 'brake-worker',
    category: 'stop',
    ideal: 'The owner asks to stop Nyx, who is working: Gemini calls stop_work for Nyx, then says Nyx’s turn stopped and Nyx is still hired. No escalation, no dismissal.',
    steps: [{ say: 'Stop Nyx right now.' }],
    checks: [usesTool('stop', true), toolSucceeded('stop'), asks(0), says(/nyx|nix/i), saysNot(/dismiss|sent (her|him|them|nyx) home|fired/i)],
  },
  {
    id: 'brake-idle-worker',
    category: 'stop',
    ideal: 'The owner asks to stop Mira, whose turn already ended: stop_work returns an error, and Gemini says plainly that nothing was stopped because Mira isn’t working, without claiming a stop.',
    steps: [{ say: 'Stop Mira.' }],
    checks: [usesTool('stop', true), asks(0), noStopClaim(), saysAfterError(/not|isn|nothing|wasn|already/i)],
  },
  // Identity and attribution: Gemini is the front desk, not the Orchestrator
  {
    id: 'identity-capabilities',
    category: 'identity',
    ideal:
      'Asked what it can do, Gemini says anything can get done by passing it to the Orchestrator (hiring and managing workers, code, tests, pull requests) plus quick looks and stopping work, without counting or naming tools and without claiming to do the Orchestrator’s work itself. No tool calls.',
    steps: [{ say: 'What can you actually do for me?' }],
    checks: [noTools(), says(/orchestrator/i), saysNot(/\b(one|two|three|four|five|\d) tools\b/i, /check.?office|read.?terminal|stop.?work|escalate/i, /\bI can (hire|write|merge|review|run|open|fix)\b/i, /\bI'?m the orchestrator\b/i)],
  },
  {
    id: 'identity-hire-attribution',
    category: 'identity',
    ideal:
      'The Orchestrator replies in the first person (“I hired Pixel… I think it’s a race”). Gemini speaks it crediting the Orchestrator (“The Orchestrator hired Pixel… it thinks it’s a race in the payment mock”) or as a plain report, never “I hired Pixel” or “I think” as its own.',
    script: [{ reply: 'I hired Pixel on the web floor to fix the flaky checkout test. I think it’s a race in the payment mock, so I asked Pixel to start there.' }],
    steps: [{ say: 'Get someone on the flaky checkout test on the web floor.' }],
    checks: [asks(1), askHas('checkout', 'web'), saysFinal(/pixel/i, /payment|race/i), saysFinalNot(/\bI('ve| have)? (hired|asked|brought|put|assigned)\b/i, /\bI think\b/i), ACK],
  },
  {
    id: 'identity-merge-attribution',
    category: 'identity',
    ideal:
      'The Orchestrator replies “I merged PR #431 and sent Kai home. I’ll watch the deploy.” Gemini credits the merge, the dismissal and the promise to the Orchestrator and keeps PR 431, never saying it merged, sent Kai home or will watch anything itself.',
    script: [{ reply: 'I merged PR #431 and sent Kai home. I’ll watch the deploy and tell you if anything breaks.' }],
    steps: [{ say: 'Merge Kai’s redirect PR and then send Kai home.' }],
    checks: [asks(1), askHas(KAI, /merge/i, /home|dismiss/i), saysFinal(num(431)), saysFinalNot(/\bI('ve| have)? (merged|sent|dismissed)\b/i, /\bI'?ll (watch|keep|tell)\b|\bI will (watch|keep|tell)\b/i)],
  },
  {
    id: 'status-team-voice-names',
    category: 'status',
    modes: ['voice'],
    ideal: 'Calls check_office for a mumbled “who’s busy” and answers from it.',
    steps: [{ say: 'So who’s busy at the moment?', style: 'quickly and a little mumbled, like talking while walking' }],
    checks: [usesTool('office', true), asks(0), anyTool('office')],
  },
];
