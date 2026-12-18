# Voice relay eval

Scores the voice front desk (`src/server/gemini-live.ts`) and the Orchestrator's voice notices (`VOICE_CALL_CONTEXT` and `voiceSourceContext` in `src/shared/prompts.ts`) against live models. It makes paid Gemini and Factory calls and is never part of `npm test`.

## Relay calls: `npm run eval:voice`

Each case is a scripted call against the real `gemini-live-1`. The harness mints a session with `mintGeminiLiveSession`, so every call uses the office's locked setup, brief and tools, and connects to the same constrained endpoint the companions use. A scripted Orchestrator (`office.ts`) answers through the real `VoiceRelay` (`src/shared/voice-relay.ts`): prompts start working turns, Thread entries and Mission Control state change the way the office changes them, and wake notes end in turns nobody on the call asked for.

Cases run in two modes:

- **text** sends the owner's words as text: a perfect transcript of speech.
- **voice** speaks them with Gemini TTS (`gemini-3.8-flash-tts`) as 16 kHz PCM in real time over an open, otherwise silent microphone, so speech recognition, voice activity detection and barge-in all run as they would on a call. Each clip is transcribed once before it's cached, and clips that don't say their line are regenerated.

Every sample gets hard checks (`checks.ts`: tool calls, request text, numbers and names in speech, acknowledgement length, markup read aloud) and a judge verdict from `gemini-4-neon` (`judge.ts`). The judge grades against a fixed spec of the ideal front desk that's written independently of the SYSTEM brief, so its scores stay comparable while the brief changes. A sample passes strictly when every hard check passes and the judge passes it.

```bash
export GEMINI_API_KEY=…                     # or DROID_OFFICE_GEMINI_LIVE_KEY
npm run eval:voice -- --list                  # cases, categories and modes
npm run eval:voice -- --samples 3             # every case in both modes
npm run eval:voice -- --category stop,barge --mode voice --samples 2
npm run eval:voice -- --case long- --samples 3 --compare tools/voice-eval/runs/<earlier>/report.json
npm run eval:voice -- --thinking HIGH --samples 3  # mint with a thinking level, for the background brief
```

`--thinking` (`MINIMAL`, `LOW`, `MEDIUM` or `HIGH`) mints each call with that level, so `LOW` and above get the background brief and delivery (replies go out unscheduled, a `SILENT` one marked quiet, and updates wait for the interaction to go idle), and the level joins the prompt hash. Without it the session keeps the API default, `MINIMAL`. `--concurrency` (default 6) sets how many calls run at once. A full run of 3 samples is about 300 calls and takes around 40 minutes at concurrency 8.

## Voice notices: `npm run eval:voice-hint`

A real Droid Orchestrator (`droid exec`, default `claude-haiku-5-5`, with the office's `orchestrator.system` brief) answers typical spoken requests in a seeded office: a fresh orchestration-eval rig (`tools/orchestration-eval/rig.ts`) per sample serves the real Office MCP with workers, reports, PRs and test output. With the hint, the call context and source context a spoken request on a call gets arrive as `UserPromptSubmit` `additionalContext`, as they do in the office. Without it, the hook adds nothing. The judge reads everything the relay would read aloud, plus the office data the Orchestrator saw, and scores speakability and completeness. Hard checks count markup, links and paths, questions, and words.

```bash
export GEMINI_API_KEY=… FACTORY_API_KEY=…   # Droid from https://app.factory.ai/cli
npm run eval:voice-hint -- --samples 3
npm run eval:voice-hint -- --case deploy,rundown --condition hint --samples 3
```

Runs write `report.json` (full call events) and `summary.md` (tables, per-case issues) under `runs/`, and TTS clips go to `cache/`. Keep both uncommitted. Live models vary from call to call, so compare runs of at least 3 samples, read the failing transcripts before you blame a prompt, and treat changes of a few points as noise.
