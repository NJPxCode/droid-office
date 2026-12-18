import { showsAs } from '../shared/droid-queue.js';
import { splitImages } from '../shared/drops.js';
import { OFFICE_SAYS, withoutReminders } from '../shared/prompts.js';
/** Who wrote a message the Orchestrator accepted: the voice relay's transcription of the owner, or text typed exactly. */
export type SubmissionSource = 'speech' | 'typed';
type Accepted = { text: string; source: SubmissionSource; at: number; queued: boolean; images: boolean; voiceContext?: string };
/**
 * Which of the messages Droid joined into one submission the voice relay sent (0-based places among `parts`; empty
 * when unsure), and the call context each spoken escalation carried, in order.
 */
export type SpokenParts = { parts: number; spoken: number[]; contexts: string[] };
/** A queued message the owner deleted, as the queue shows it: a cut `preview` shows only the start of its first line. */
export type DroppedMessage = { text: string; preview: boolean; moreLines: number };
const MAX_ACCEPTED = 32;
/**
 * A backstop for an Orchestrator that never rests: a message still unmatched after this long was lost and must not match a
 * later one. A steer held behind a long blocking command stays pending well within it.
 */
export const ACCEPTED_TTL_MS = 6 * 60 * 60_000;
const IMAGE_LINE = /^Image \d+: .+$/;
/** Text as Droid submits it: line endings, runs of spaces and blank-line runs evened out, so a match survives paste and trim. */
export function promptLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const afterLine = (rest: string) => {
  const end = rest.indexOf('\n');
  return end < 0 ? '' : rest.slice(end).replace(/^\n+/, '');
};
/**
 * The messages the Orchestrator accepted and Droid hasn't submitted yet, so a `UserPromptSubmit` can tell which of its parts
 * came from speech. Droid joins messages sent during a turn into one submission at line breaks; the office appends its
 * notices after them. Only the source is kept, never a way to send the text again.
 */
export class SubmissionLog {
  private accepted: Accepted[] = [];
  constructor(private readonly now: () => number = Date.now) {}
  /** `voiceContext` rides only with this message, so it is dropped with it when the queue or a cancelled turn drops it. */
  accept(text: string, source: SubmissionSource, opts: { queued?: boolean; images?: boolean; voiceContext?: string } = {}) {
    const clean = promptLines(text);
    if (!clean) return;
    const voiceContext = opts.voiceContext?.trim();
    this.accepted.push({ text: clean, source, at: this.now(), queued: opts.queued === true, images: opts.images === true, ...(voiceContext ? { voiceContext } : {}) });
    if (this.accepted.length > MAX_ACCEPTED) this.accepted.splice(0, this.accepted.length - MAX_ACCEPTED);
  }
  /** Lets go of messages that will never be submitted: all of them, or (`keepQueued`) the steers a cancelled turn dropped. */
  forget(keepQueued = false) {
    this.accepted = keepQueued ? this.accepted.filter((a) => a.queued) : [];
  }
  /** Lets go of messages accepted before `at`: once a turn ends at rest, Droid has submitted all it ever will of them. */
  expire(at: number) {
    this.accepted = this.accepted.filter((a) => a.at >= at);
  }
  /** Lets go of the oldest message the owner deleted from the queue. */
  drop(message: DroppedMessage) {
    const text = promptLines(message.text);
    const bare = promptLines(splitImages(message.text)?.text ?? text);
    const i = this.accepted.findIndex((a) => a.text === text || a.text === bare || (message.preview && showsAs({ text: message.text, cut: true, more: message.moreLines }, a.text)));
    if (i >= 0) this.accepted.splice(i, 1);
  }
  /**
   * Takes the accepted messages a submission carries, in order. Undefined unless at least one is speech or carries call
   * context; `spoken` is empty when a part could have come from either source.
   */
  match(prompt: string): SpokenParts | undefined {
    const now = this.now();
    this.accepted = this.accepted.filter((a) => now - a.at < ACCEPTED_TTL_MS);
    let rest = promptLines(withoutReminders(prompt) || prompt);
    const parts: (SubmissionSource | 'unknown')[] = [];
    const contexts: string[] = [];
    let unsure = false;
    while (rest) {
      const fits = this.accepted.filter((a) => rest === a.text || rest.startsWith(`${a.text}\n`));
      if (!fits.length) {
        // Office notices ride after the owner's words.
        if (rest.startsWith(OFFICE_SAYS)) break;
        // A line the office never recorded (typed in the terminal, a picture sent alone) is a part of unknown source.
        if (parts.at(-1) !== 'unknown') parts.push('unknown');
        rest = afterLine(rest);
        continue;
      }
      if (fits.some((a) => a.source !== fits[0].source)) unsure = true;
      // The longest fit, and the oldest of equal ones, so a repeated message is counted once per occurrence.
      const took = fits.reduce((best, a) => (a.text.length > best.text.length ? a : best));
      void (this.accepted.splice(this.accepted.indexOf(took), 1), parts.push(took.source));
      if (took.voiceContext) contexts.push(took.voiceContext);
      rest = rest.slice(took.text.length).replace(/^\n+/, '');
      if (took.images) while (IMAGE_LINE.test(rest.split('\n', 1)[0])) rest = afterLine(rest);
    }
    const spoken = parts.flatMap((source, i) => (source === 'speech' ? [i] : []));
    if (unsure || !spoken.length) return contexts.length ? { parts: parts.length, spoken: [], contexts } : undefined;
    return { parts: parts.length, spoken, contexts };
  }
}
