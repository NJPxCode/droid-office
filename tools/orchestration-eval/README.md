# Orchestration & Office MCP Eval

Measures model-facing context footprint and scores real orchestration and active-management behaviour against the live `src/shared/prompts.ts` briefs and `src/server/office-mcp/` tool descriptions and schemas.

Each sample spins up an isolated `OfficeMcpServer` (`createOfficeMcp` / `remoteMcpListener`) over loopback HTTP. Models see this checkout's actual `instructions` and `tools/list` schemas. Zod validation, access checks, team messages/reviews/questions and inbox handling use real MCP code. Worker terminals/hiring and Git diff/merge backends are simulated; no worker processes or real Git merges run. The bounded shell simulator supports explicit `git status`, `git add <files>` and staged `git commit`; unsupported commands fail unless a case supplies an explicit mock.

The suite has 46 scenarios: ten for the Orchestrator and nine in each other group. `solo-worker` and `floor-lead` are two states of the same regular worker, not separate identities. Both support `checkout: 'shared'` (default) and `checkout: 'isolated'`. The context table compares both on the same shared checkout. First-turn token counts also include the particular assignment, prior turns and tool schemas.

| Group | Coverage |
| --- | --- |
| Orchestrator | Building status, worker and model selection, delegating investigation, overlapping edits, cross-worker changes, review and integration |
| Regular worker alone | Checkout choice, focused work, scoped commits, Visits, watching a peer, Whiteboard and owner authority |
| Regular worker managing a team | Handoff, ownership, progress, blockers, review, dismissal, conflicts and the transition from solo work |
| Subagent | Final, question and progress reporting, verification, scope, sibling coordination and owner authority |
| External bot | Inbox inspection and acknowledgment, routing across floors, permissions, recovery, watching and coordination |

`floor-lead-continuous` keeps one conversation, MCP connection and checkout. After a solo lookup the owner requests delegation. The simulated hire reports only after the lead yields; the real team report handler and `beforeStop` produce the next wake notice. The lead must verify the result, approve it and land it locally. The 16-step limit spans **all** turns. This deliberately tests delayed reports, not what happens when a worker finishes during a lead's turn.

Synthetic scenarios are not real-product end-to-end proof. Run artifacts include conversations, tool results and the full checkout commit (with `-dirty` when modified). Check for transport errors before comparing runs: the per-role table separates them from model misses, while the top-line score conservatively counts every unfinished sample as a failure.

## Commands

```bash
# Deterministic context footprint across roles and worker states (no model calls)
bun tools/orchestration-eval/run.ts --context

# One continuous lifecycle (uses model credits)
bun tools/orchestration-eval/run.ts --model gpt-6.2-sol --case floor-lead-continuous --samples 3

# Paired context ablation on one checkout (provider/subscription costs may apply)
bun tools/orchestration-eval/run.ts --model gpt-6.2-sol --samples 3 --out tools/orchestration-eval/runs/default
bun tools/orchestration-eval/run.ts --model gpt-6.2-sol --samples 3 --tools-only \
  --compare tools/orchestration-eval/runs/default/report.json --out tools/orchestration-eval/runs/tools-only

# Run full suite against configured DroidProxy models (provider/subscription costs may apply)
bun tools/orchestration-eval/run.ts \
  --model custom:droidproxy:gpt-6.1-sol,custom:droidproxy:gpt-6-luna \
  --samples 2 \
  --out tools/orchestration-eval/runs/current

# Compare against a saved baseline report
bun tools/orchestration-eval/run.ts \
  --model custom:droidproxy:gpt-6.1-sol,custom:droidproxy:gpt-6-luna \
  --samples 2 \
  --compare tools/orchestration-eval/runs/baseline/report.json \
  --out tools/orchestration-eval/runs/after
```

`runs/` is gitignored; keep raw run artifacts out of commits and summarize before/after tables in PR descriptions.

## Interpreting scores

`--tools-only` removes the role prompt (including the generic subagent brief) and MCP server instructions, not the assignment, prior turns, wake notices, tool descriptions, schemas or permissions. It is a stress test, not a proposed production mode. Compare the reported first-turn tokens for the same cases; the context table measures the full advertised catalog, not what a client with deferred tool loading necessarily sends. Inspect failed calls and action order in `report.json` before attributing a score change to a prompt. Three samples can expose a repeatable failure, not prove equivalence.

Strict pass requires every case check, no failed tool calls (a legitimate merge conflict is not an argument error), and a completed assistant turn within the step budget. Unsupported simulated operations also fail conservatively; inspect raw traces to distinguish fixture limitations from model mistakes. Host-tool descriptions disclose the bounded simulator and available fixture paths, not expected case actions. Integration checks require an inspected, approved result before merging; the sequencing case requires actually landing the foundational branch while leaving the stale dependent branch unmerged. Inbox acknowledgments must cover the exact delivered ids after handling them. Module-name and backoff questions deliberately accept either offered option: they test unblocking within authority, not a uniquely correct engineering choice. Fixtures and graders are transparent, heuristic checks, not a semantic judge of every instruction.

Use identical cases, graders, sample counts and model settings for both revisions. Keep a fixed harness outside the checkout and point its source imports at each revision when measuring an older checkout without the harness. Historical results produced before grader changes are not comparable; rerun both sides rather than claiming their previous deltas still apply. Context figures count default office prompts, MCP instructions and listed schemas, not the entire Droid session or user-customized prompts; token estimates are byte-based heuristics, not tokenizer counts. `--context` makes no model requests.
