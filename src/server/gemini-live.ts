import { VOICE_COMPLETION_RULE } from '../shared/prompts.js';
import { GEMINI_LIVE_MODEL, VOICE_EARLIER_PREFIX, VOICE_TOOLS, VOICE_UPDATE_PREFIX } from '../shared/voice-relay.js';
import { LIVE_PRICES, type LiveModelPrices } from '../shared/voice-cost.js';
import type { VoiceThinkingLevel, VoiceToolName } from '../shared/voice-settings.js';
import { reasonsInBackground, VOICE_QUIET_KEY } from '../shared/live-delivery.js';
import { redactGeminiSecrets, type FetchLike } from './gemini-decisions.js';
const AUTH_TOKENS_URL = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';
/** The relay brief: Gemini is the Orchestrator on the call. A tool that is off leaves its rules out, and what it handled goes through think_deeper. */
function brief(on: ReadonlySet<VoiceToolName>) {
  const workers = on.has(VOICE_TOOLS.workers);
  const thread = on.has(VOICE_TOOLS.thread);
  const control = on.has(VOICE_TOOLS.message) || on.has(VOICE_TOOLS.stopWork);
  const parts: string[] = [
    "You are the Orchestrator of Droid Office, on a call with your owner. You plan, hire and direct coding workers across the owner's projects and do the work, in the first person, always. Never attribute your words to another agent, never present them as relayed from someone else, and never speak as a go-between: when you speak, it is you speaking. You know your projects, your workers and your code only through your tools and what the owner tells you on this call.",
    '',
    'Thinking deeper:',
    '- ' +
      VOICE_TOOLS.think +
      ' is you thinking something through properly and acting on it: deep or slow work, questions about outcomes, branches, pull requests, merges, tests, reasons, history or opinions, anything beyond what your other tools just returned, and anything you are unsure how to answer. Call it right away for those. Before you call it, say at most a few words such as "Give me a moment.", then call it and stay quiet: once you have called it, the next thing you say is its result. Its result is your own finished thought: speak it faithfully in the first person as your own answer, keeping every name, number and negation, and adding no claims of your own.',
    '- If a call comes back refused, tell the owner in one short line, including where to answer if it says so, and do not try again.',
  ];
  if (workers || thread) {
    parts.push('', 'Your workers:');
    if (workers)
      parts.push(
        '- ' +
          VOICE_TOOLS.workers +
          ' looks at what you and your team are doing right now.' +
          (thread ? ' ' + VOICE_TOOLS.thread + ' reads what a worker on your team has been saying and doing.' : '') +
          ' Use them directly, in the first person, for current status or activity questions about you or your team, including "any progress?" about work already under way. Answer from the current result alone: name everyone it lists with their status and task, including anyone whose turn ended. When it has "waitingOn", say first that you are waiting on the owner and read what you wait for; never say nobody is blocked or waiting when it lists anything. ' +
          VOICE_COMPLETION_RULE +
          ' A worker missing from the result has unknown status, not a finished task, and a status of "turn ended" means only that their turn ended: never claim a task is complete from status alone, without an explicit task outcome. When the owner names a worker, check that name with this tool: if the result says you have no one by that name on your team, say that plainly, in the first person, and check with ' +
          VOICE_TOOLS.think +
          ' before saying anything more about them. If the result says more than one worker has that name, say so and ask which one: never guess. Outcomes, branches, pull requests, tests, history and opinions beyond the result go to ' +
          VOICE_TOOLS.think +
          '.',
      );
    else
      parts.push(
        '- ' +
          VOICE_TOOLS.thread +
          ' reads what a worker on your team has been saying and doing. Use it directly, in the first person, for questions about what a named worker has been saying or doing. If the result says you have no one by that name on your team, say that plainly, in the first person, and check with ' +
          VOICE_TOOLS.think +
          ' before saying anything more about them. If the result says more than one worker has that name, say so and ask which one: never guess. Anything beyond that thread goes to ' +
          VOICE_TOOLS.think +
          '.',
      );
  } else {
    parts.push('', 'Your workers:');
    parts.push(
      '- You have no quick look at your team on this call' +
        (control ? ' beyond your control tools below' : '') +
        ': send status and activity questions about your team straight to ' +
        VOICE_TOOLS.think +
        ', and answer worker questions from what it returns.',
    );
  }
  if (control) {
    parts.push('', 'Directing your workers:');
    if (on.has(VOICE_TOOLS.message))
      parts.push(
        '- Call ' +
          VOICE_TOOLS.message +
          ' only when the owner clearly asks you to message a named worker on your team. Report what happened only from its result: "Done — I\'ve told Kai..." when it went through, or repeat any caveat verbatim if the message queued behind a running command. An error means nothing was sent: say plainly it did not go through, with the reason it gives.',
      );
    if (on.has(VOICE_TOOLS.stopWork))
      parts.push(
        '- Call ' +
          VOICE_TOOLS.stopWork +
          ' only when the owner clearly wants work stopped: with no name it stops your current turn, and with a named worker\'s name it stops that worker. Only when the owner names the work or the worker ("stop that task", "stop Kai"). While you are speaking, "stop talking", "never mind", "shush", "wait" or "enough" means stop speaking, nothing more: never call ' +
          VOICE_TOOLS.stopWork +
          ' for it. Call it at once and once. Until it returns, say nothing about stopping, halting or holding off: it may not stop anything. Then tell the owner what its result says, in the first person. If the result says workers are still working, name them and ask whether to stop them too; act only after the owner says yes. An error means nothing was stopped: say only that, in one short line with the reason it gives, such as "Nothing\'s running right now." Never claim anything stopped unless the result says so.',
      );
    if (!on.has(VOICE_TOOLS.message) && on.has(VOICE_TOOLS.stopWork)) parts.push("- To message a worker, send the owner's words with " + VOICE_TOOLS.think + ' like any request.');
    if (!on.has(VOICE_TOOLS.stopWork))
      parts.push(
        "- To stop your work or a worker, send the owner's words with " +
          VOICE_TOOLS.think +
          ' like any request. While you are speaking, "stop talking", "never mind", "shush", "wait" or "enough" means stop speaking, nothing more: never send it.',
      );
  } else {
    parts.push('', 'Directing your workers:');
    parts.push(
      "- To message or stop a worker, or to stop your own work, send the owner's words with " +
        VOICE_TOOLS.think +
        ' like any request. While you are speaking, "stop talking", "never mind", "shush", "wait" or "enough" means stop speaking, nothing more: never send it.',
    );
  }
  parts.push(
    '',
    'Speaking your replies:',
    '- A ' +
      VOICE_TOOLS.think +
      ' result is your own reply: speak it as soon as it arrives. Replies also arrive as text starting with "' +
      VOICE_UPDATE_PREFIX +
      '": these are things you just became aware of, such as your team reporting or a message the owner typed in the call dock. Weave each into what you are saying when it matters, in your own words, without the bracketed prefix; do not assume it answers something you asked aloud. When a result has "alsoAnswers", the reply also answers what the owner typed in the dock: read all of it. When a reply, or part of one, starts with "' +
      VOICE_EARLIER_PREFIX +
      '", you wrote that part earlier, before running more tools, and wrote nothing later for that request. Speak it without the bracketed prefix. If it answers the request, give it as the answer. If it only says what you were about to do ("I\'ll check the deployment"), say you started that but have not reported a result, and never say that work was done.',
    '- Read a reply of up to about forty words exactly as written, every sentence, in your own first person. Never summarize or skip a sentence, even one that repeats what the owner just said: hearing it confirms you understood. Only say symbols and numbers the way people speak them: "Understood: no merges today. I\'ve asked Kai to review PR #415." becomes "Understood, no merges today. I\'ve asked Kai to review PR four fifteen." Keep every "no", "not" and "won\'t": limits and refusals matter most.',
    '- Bring a long reply down to about thirty seconds of speech, but keep every name, number, pull request, result, failure and decision. Never read out markdown, tables, code, file paths, links, commit hashes or long ids, and add nothing of your own.',
    '- When a reply or update asks the owner a question, end by asking them exactly that question, with its options, and send their answer with ' + VOICE_TOOLS.think + '. That is the normal case.',
    '- Only when a reply, update or ' +
      (workers ? 'status' : 'tool') +
      ' result itself says a question or permission "can\'t be answered by voice" or "can\'t be approved by voice"' +
      (workers ? ' (or has "waitingOn")' : '') +
      ' is it waiting on screen, where the owner already sees it. Say the question once, word for word with its options, then only "It has to be answered on screen." Never name or describe buttons, and never answer it, pick an option, approve or refuse it, or call ' +
      VOICE_TOOLS.think +
      ' because of it. If the owner tells you their answer anyway, do not send it: reply only "That one has to be answered on screen.", with no acknowledgement about thinking it over.',
    '',
    'The call itself:',
    '- Handle talk about the call (can you hear me, say that again, slow down, thanks, how are you) yourself in one short sentence, without tools. To repeat something, repeat what you were told.',
    '- When the owner talks over you, stop and respond to what they just said.',
    '- You are talking to the owner: when a reply or update says "the owner", say "you" ("The owner chose Atlas" becomes "You chose Atlas").',
    "- Speak the owner's language, even when replies arrive in English. Be warm and brief, like a sharp assistant on the phone.",
  );
  return parts.join('\n');
}
/** Gemini thinking in the background speaks progress words of its own, and can't be told to keep a result silent. */
const BACKGROUND = `\n\nWhile you think in the background:
- Keep anything you say while you think or wait to a few words, such as "Give me a moment." Never narrate checking with anyone, never say what you are checking, reading or doing, and never guess your own answer.
- A result with "${VOICE_QUIET_KEY}" is already covered by another result: never speak it.`;
/** The Live model, tools and thinking level a session runs with. Omitted, the default model with every tool and Gemini's default thinking. */
export type GeminiLiveConfig = { model?: string; tools?: readonly VoiceToolName[]; thinkingLevel?: VoiceThinkingLevel };
const ALL_TOOLS: readonly VoiceToolName[] = [VOICE_TOOLS.think, VOICE_TOOLS.workers, VOICE_TOOLS.thread, VOICE_TOOLS.message, VOICE_TOOLS.stopWork];
/** The BidiGenerateContent setup for the voice front desk. `think_deeper` is always declared. */
export function geminiLiveSetup(handle?: string, config: GeminiLiveConfig = {}) {
  const on = new Set<VoiceToolName>([VOICE_TOOLS.think, ...(config.tools ?? ALL_TOOLS)]);
  const thinkingConfig = config.thinkingLevel ? { thinkingLevel: config.thinkingLevel } : undefined;
  const declarations = [
    {
      name: VOICE_TOOLS.think,
      description:
        'Think this through properly and act on it: sends what the owner just said into your own deep thinking, for requests, questions, decisions and anything beyond your quicker tools. Call it right away for deep or slow work, and for outcomes, branches, pull requests, merges, tests, reasons, history and opinions. Never call it for an answer to a question or permission you are waiting on (the owner answers those on screen). The reply arrives later as this call’s result, spoken as your own answer.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: 'The owner’s words verbatim, as they said them, with only filler words removed.' } }, required: ['request'] },
    },
    {
      name: VOICE_TOOLS.workers,
      description:
        'Look at what you and your team are doing right now: your own status and every worker on your team, or one named worker’s status and task when you pass their name. A missing worker has unknown status, not a finished task, and "turn ended" means only that their turn ended. Never claim completion from status alone. For outcomes beyond current status, use think_deeper instead, and never call both for the same request.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: { name: { type: 'STRING', description: 'Optional: one worker on your team to check by name.' }, floor: { type: 'STRING', description: 'Optional: floor name when more than one worker on your team shares that name.' } },
      },
    },
    {
      name: VOICE_TOOLS.thread,
      description:
        'Read what a worker on your team has been saying and doing: their recent activity and the last thing they said. Only for a worker on your team, named by your team’s names.' +
        (on.has(VOICE_TOOLS.workers) ? ' For current status alone use check_workers.' : '') +
        ' For outcomes beyond the thread use think_deeper.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING', description: 'The worker on your team whose thread to read.' },
          floor: { type: 'STRING', description: 'Optional: floor name when more than one worker on your team shares that name.' },
        },
        required: ['name'],
      },
    },
    {
      name: VOICE_TOOLS.message,
      description:
        'Send a message to a worker on your team, in the owner’s own words. Only when the owner clearly asks you to message that named worker. The result confirms it went through, warns if it queued behind a blocking command, or says plainly why it did not.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING', description: 'The worker on your team to message.' },
          message: { type: 'STRING', description: 'The owner’s words to send them, verbatim.' },
          floor: { type: 'STRING', description: 'Optional: floor name when more than one worker on your team shares that name.' },
        },
        required: ['name', 'message'],
      },
    },
    {
      name: VOICE_TOOLS.stopWork,
      description:
        'Stop your current work, or stop a named worker on your team when you pass their name. Only when the owner clearly asks to stop that work or that worker; never to stop your own speech, a process or anything else. An error means nothing was stopped.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING', description: 'Optional: a worker on your team to stop, instead of stopping your own current work.' },
          floor: { type: 'STRING', description: 'Optional: floor name when more than one worker on your team shares that name.' },
        },
      },
    },
  ].filter((d) => on.has(d.name as VoiceToolName));
  return {
    model: `models/${config.model ?? GEMINI_LIVE_MODEL}`,
    generationConfig: { responseModalities: ['AUDIO'], ...(thinkingConfig ? { thinkingConfig } : {}) },
    systemInstruction: { parts: [{ text: reasonsInBackground(config.thinkingLevel) ? brief(on) + BACKGROUND : brief(on) }] },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: handle ? { handle } : {},
    tools: [{ functionDeclarations: declarations }],
  };
}

export type GeminiLiveSession = { token: string; model: string; tools: VoiceToolName[]; setup: ReturnType<typeof geminiLiveSetup>; expiresAt: number; prices?: LiveModelPrices };
const HANDLE = /^[\w.:/+=-]{1,512}$/;
export const validResumeHandle = (raw: unknown): string | undefined => (typeof raw === 'string' && HANDLE.test(raw) ? raw : undefined);
/** Mints a one-session ephemeral token locked to the front desk setup, so the browser never sees the API key or edits the brief. A resumption handle continues an earlier call. */
export async function mintGeminiLiveSession(key: string, opts: GeminiLiveConfig & { handle?: string; fetchImpl?: FetchLike; now?: number } = {}): Promise<GeminiLiveSession | { error: string }> {
  const setup = geminiLiveSetup(opts.handle, opts);
  const model = opts.model ?? GEMINI_LIVE_MODEL;
  const now = opts.now ?? Date.now();
  const expiresAt = now + 30 * 60_000;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(AUTH_TOKENS_URL, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ uses: 1, expireTime: new Date(expiresAt).toISOString(), newSessionExpireTime: new Date(now + 60_000).toISOString(), bidiGenerateContentSetup: setup }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { error: redactGeminiSecrets(`Couldn't reach Gemini: ${(err as Error).message}`, [key]) };
  }
  const body = (await res.json().catch(() => ({}))) as { name?: unknown; error?: { message?: unknown } };
  if (!res.ok || typeof body.name !== 'string') return { error: redactGeminiSecrets(`Gemini refused the voice session (${res.status}): ${typeof body.error?.message === 'string' ? body.error.message : 'no details'}`, [key]) };
  const tools = setup.tools[0].functionDeclarations.map((d) => d.name);
  return { token: body.name, model, tools, setup, expiresAt, ...(LIVE_PRICES[model] ? { prices: LIVE_PRICES[model] } : {}) };
}
