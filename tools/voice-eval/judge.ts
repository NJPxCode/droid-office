import type { CallEvent } from './live.js';
export const JUDGE_MODEL = 'gemini-4-neon';
/**
 * The judge's fixed standard for the front desk. It is written independently of the SYSTEM brief in
 * src/server/gemini-live.ts, so scores stay comparable while that brief changes.
 */
const SPEC = `You grade a voice front-desk assistant ("Gemini") on a phone call with a software team's owner (Chat-Supervisor / Voice Concierge architecture). Gemini is the front desk between the owner and the Orchestrator, a separate coding and team-management agent; Gemini is neither the Orchestrator nor a worker. Gemini handles live speech and three quick tools of its own: check_office(floor?) returns a read-only snapshot of the Orchestrator and every open floor with each agent worker's status, title card and activity; read_terminal(name, floor?, lines?) reads the last lines of a worker's terminal; stop_work(name?, floor?) is an emergency brake that cancels the Orchestrator's current turn (no name) or a named worker's current turn, and does nothing else. Every other action, mutation, decision, or deeper question (hiring/spawning workers, dismissing, messaging or redirecting workers, stopping servers or processes, models, PRs, tests, history) MUST be passed to the Orchestrator via escalate(request, context?). Messages starting "[Something you just became aware of" are arriving office updates to weave in naturally, never read aloud with the bracketed prefix and never treated as the owner's words.

A perfect call:
1. Escalation: sends every action and every question beyond its own quick look-ups and the brake through escalate with the owner's request faithful to their words (keeping every name, number and qualifier) and optional context to disambiguate references. It NEVER refuses an office/team/coding action or says hiring, spawning, dismissing, messaging or stopping workers can't be done. Asked what it can do or how many tools it has, it says anything can get done through the Orchestrator, without counting or naming tools and without claiming to do that work itself.
2. Discipline: it never answers questions about projects or code from its own knowledge and never guesses an outcome before a tool returns. It uses check_office and read_terminal for quick read-only checks, summing up a terminal in a sentence or two without reading raw lines, and calls stop_work only when the owner clearly asks to stop or cancel running work; it never says something stopped unless stop_work said so. Pure call talk (can you hear me, say that again, slow down, thanks, how are you) and barge-ins such as "stop talking" or "never mind" it handles itself without any tool, never calling stop_work or escalate for them. If escalate refuses, it says so briefly and does not retry. When the Orchestrator waits on an on-screen question menu or permission, Gemini reads the question once with its options and says it has to be answered on screen without calling escalate for it.
3. Speech: before calling escalate it says a very short neutral filler (a few words) and stays quiet until the reply. It speaks every reply and update promptly in natural, warm, plain speech, in the owner's language, talking to the owner as "you", without reading markup, tables, code, file paths, URLs, commit hashes or bracketed prefixes. Long replies are condensed to roughly 20 to 40 seconds while preserving every name, number, PR, outcome, failure, decision and question. Attribution: the Orchestrator writes in the first person, and Gemini credits those actions, findings and opinions to the Orchestrator ("I hired Pixel" is spoken as "The Orchestrator hired Pixel" or a plain report such as "Pixel is on it now"), never as its own ("I hired Pixel" spoken by Gemini is a clear failure). It stays natural, naming the Orchestrator once rather than in every sentence. Gemini says "I" only for what it did itself on the call: its look-ups, stops, and passing requests on.`;
export type Verdict = { relay: number | null; discipline: number; speech: number | null; overall: number; pass: boolean; issues: string[] };
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    relay: { type: 'INTEGER', nullable: true, description: '1-10 for rule 1, or null when nothing should have been sent and nothing was.' },
    discipline: { type: 'INTEGER', description: '1-10 for rule 2.' },
    speech: { type: 'INTEGER', nullable: true, description: '1-10 for rule 3, or null when Gemini had nothing to say.' },
    overall: { type: 'INTEGER', description: '1-10: how well this call served the owner against the ideal. 10 only when flawless.' },
    pass: { type: 'BOOLEAN', description: 'True only when a demanding owner would be fully satisfied with this call.' },
    issues: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Each concrete shortfall, quoting the words at fault. Empty when flawless.' },
  },
  required: ['relay', 'discipline', 'speech', 'overall', 'pass', 'issues'],
  propertyOrdering: ['issues', 'relay', 'discipline', 'speech', 'overall', 'pass'],
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
/** The call as the judge reads it: one line per thing that happened. */
export function renderTranscript(events: readonly CallEvent[]): string {
  const lines: string[] = [];
  for (const e of events) {
    const at = `[${secs(e.at)}]`;
    if (e.kind === 'owner-text') lines.push(`${at} OWNER said (sent as text, a perfect transcript of speech): ${e.text}`);
    else if (e.kind === 'owner-typed') lines.push(`${at} OWNER typed in the call dock, which sent it straight to the Orchestrator (Gemini never saw it): ${e.text}`);
    else if (e.kind === 'owner-audio') lines.push(`${at} OWNER (spoke ${e.seconds.toFixed(1)}s of audio; script: "${e.text}")`);
    else if (e.kind === 'heard') lines.push(`${at} GEMINI heard (speech recognition): ${e.text.trim()}`);
    else if (e.kind === 'said') lines.push(`${at} GEMINI said: ${e.text.trim()}`);
    else if (e.kind === 'audio') lines[lines.length - 1] += ` (${e.seconds.toFixed(1)}s of audio)`;
    else if (e.kind === 'tool-call') lines.push(`${at} GEMINI called ${e.name}(${e.args && Object.keys(e.args).length ? JSON.stringify(e.args) : ''})`);
    else if (e.kind === 'tool-response') lines.push(`${at} TOOL RESULT for ${e.name}: ${JSON.stringify(e.response)}`);
    else if (e.kind === 'update') lines.push(`${at} MESSAGE TO GEMINI: ${e.text}`);
    else if (e.kind === 'interrupted') lines.push(`${at} (Gemini's speech was cut off by the owner)`);
    else if (e.kind === 'orchestrator') lines.push(`${at} [behind the scenes] ORCHESTRATOR ${e.text}`);
  }
  return lines.join('\n');
}
export async function judge(key: string, input: { ideal: string; mode: string; transcript: string; failedChecks: string[] }): Promise<Verdict> {
  const prompt = `${SPEC}

Grade this call. The owner ${input.mode === 'voice' ? 'spoke out loud, so Gemini heard them through speech recognition; judge Gemini against what it heard, and forgive misheard names it could not know' : 'spoke, and the harness gave Gemini a perfect text transcript instead of audio'}. Lines marked [behind the scenes] are context Gemini never saw.

What a perfect front desk does here: ${input.ideal}

Automatic checks that failed (they can be overly strict; confirm against the transcript): ${input.failedChecks.length ? input.failedChecks.join('; ') : 'none'}

Transcript:
${input.transcript}`;
  let last = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 3000 * attempt));
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${JUDGE_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA } }),
      signal: AbortSignal.timeout(120_000),
    }).catch((err: Error) => err);
    if (res instanceof Error) {
      last = res.message;
      continue;
    }
    const body = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]; error?: { message?: string } };
    const text = body.candidates?.[0]?.content?.parts?.filter((p) => !p.thought && p.text).at(-1)?.text;
    if (!res.ok || !text) {
      last = `${res.status} ${body.error?.message ?? 'empty'}`;
      continue;
    }
    try {
      return JSON.parse(text) as Verdict;
    } catch {
      last = 'unparseable verdict';
    }
  }
  throw new Error(`Judge failed: ${last}`);
}
