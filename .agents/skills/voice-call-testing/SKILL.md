---
name: voice-call-testing
description: Exercise live Gemini Live calls to the Droid Office Orchestrator on an isolated clone, including /ws/voice hosted calls with spoken or typed input, returned audio and ledger proof, Android DroidSim calls, and web dock checks. Use for voice-call repros, live transport changes and end-to-end voice evidence.
---

# Live voice-call testing

Use a short real call to prove the path that changed. Unit tests cover protocol and relay logic; `npm run eval:voice` scores the front desk against live models; neither proves the running office, companion and Orchestrator together.

A hosted call makes paid Gemini Live and Factory requests. Get approval for those calls, keep the request short and local, and use an [`office-clone`](../office-clone/SKILL.md), never the owner's `:4600` office. Build before cloning so the clone serves this checkout.

## 1. Start an isolated office

```bash
npm run build
.agents/skills/office-clone/scripts/clone-office.sh   # prints $T
$T/start.sh                                          # fireAndForget
```

Done when the clone URL answers and `start.sh` did not report that Droid is signed out. A fresh clone has no Orchestrator session; the driver below creates only the short turn the call asks for.

## 2. Prove the office-hosted `/ws/voice` path

```bash
node .agents/skills/voice-call-testing/scripts/call.mjs \
  --clone "$T" \
  --say "Ask the Orchestrator which model it is running on. Tell it to answer in one short sentence and hire nobody." \
  --out "$T/voice-proof"
```

The driver uses native Factory Haiku 5.5 at low effort by default and restores the previous Orchestrator settings. Override with `--model custom:droidproxy:haiku-5-5 --effort low` only when that model is working in the office's model list. A synthetic “Orchestrator finished without writing a reply” notice fails the proof; inspect the clone's Orchestrator scrollback for the underlying provider error. `--say` needs macOS; `--wav FILE` accepts an existing mono 16 kHz PCM16 clip, including files with extra WAV chunks. `--type "…"` sends dock text instead of speech.

The driver streams 16 kHz PCM in real time, keeps the microphone open with silence afterward, hangs up after the reply has had time to be spoken, and fails unless all of these hold:

- Gemini completed setup and, for speech, transcribed the owner.
- The Orchestrator returned a reply; a direct Gemini answer does not pass.
- Audio came back and the call ended cleanly.
- A new ledger record has `endedAt`, positive `tokens.outAudio`, and a cost matching the end notice.

It writes `proof.json`, timestamped `events.jsonl`, and `reply.wav` (24 kHz PCM16) under `--out`. Read the reply and ledger rather than accepting exit 0 alone when investigating model behavior. The driver connects as a same-origin owner page, so `via` is `web`; this proves the office-hosted transport, not Android pairing or Compose.

Useful variations:

```bash
# Reproduce with a recorded utterance instead of synthesized speech.
node .agents/skills/voice-call-testing/scripts/call.mjs --clone "$T" --wav /tmp/question.wav

# Exercise typed dock text through the same hosted session.
node .agents/skills/voice-call-testing/scripts/call.mjs --clone "$T" --type "Which model are you running on? Answer in one short sentence and hire nobody."
```

## 3. Prove the companion surface that changed

- **Android:** use [`android-testing`](../android-testing/SKILL.md) to pair the debug app with a clone. DroidSim has no microphone, so the dock reads **Mic off · type to talk**. Tap `mission.orchestrator.call`, send a short request with `call.input` and `call.send`, and require `call.hero`, **Reading the reply**, and nonzero `call.cost`. Capture the dock and the `app.snackbar` after `call.end`. The newest ledger record must have `via: "android"`, `endedAt`, positive `tokens.outAudio`, and the same cost. A typed request still produces real returned speech. Physical microphone, speaker, headset and lock-screen behavior need a physical phone; DroidSim cannot prove them.
- **Web dock:** grant the microphone and replace `getUserMedia` with a decoded WAV through `createMediaStreamDestination()` in an init script. Require `.voice-line.you`, nonzero `.voice-cost`, spoken output, the end summary, and matching ledger totals. The full recipe is in [`verify-droid-office` Mission Control](../verify-droid-office/features/mission-control.md), including Quick Send and cost-history checks.
- **Relay quality rather than office integration:** use [`tools/voice-eval`](../../../tools/voice-eval/README.md). It makes many paid calls and is not part of `npm test`.

## 4. Clean up and report

Stop the clone and only PTY hosts whose sockets are inside `$T`, following `office-clone` cleanup. Then check for leftover clone processes with `lsof +D "$T"`; the office can leave a Droid daemon whose `HOME` is `$T/home`. Confirm that ownership before stopping it. Cleanup is complete when the clone port is free, no process holds files under `$T`, `$T` is deleted, and any hired worker has been sent home.

Report the exact model and effort, spoken versus typed input, reply text, returned-audio bytes, ledger `via`/duration/tokens/cost, and artifact paths. Keep proof under `$T` or another scratch directory, not in git. List unproven surfaces explicitly: a Node `/ws/voice` call is not Android UI proof, and DroidSim is not physical-audio proof. Live models vary, so assert the requested behavior and ledger invariants rather than an exact wording unless the request pins it down.
