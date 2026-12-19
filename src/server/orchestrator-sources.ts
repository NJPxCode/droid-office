import { showsAs } from '../shared/droid-queue.js';
import { splitImages } from '../shared/drops.js';
import { OFFICE_SAYS, withoutReminders } from '../shared/prompts.js';
type Accepted = { text: string; at: number; queued: boolean; images: boolean; interruption?: string };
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
 * Droid can join several prompts into one hook event. Keep the interruption notice on the accepted prompt it
 * belongs to, never on an unrelated submission.
 */
export class SubmissionLog {
  private accepted: Accepted[] = [];
  constructor(private readonly now: () => number = Date.now) {}
  accept(text: string, opts: { queued?: boolean; images?: boolean; interruption?: string } = {}) {
    const clean = promptLines(text);
    if (!clean) return;
    this.accepted.push({ text: clean, at: this.now(), queued: opts.queued === true, images: opts.images === true, interruption: opts.interruption?.trim() });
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
  match(prompt: string): string[] {
    const now = this.now();
    this.accepted = this.accepted.filter((a) => now - a.at < ACCEPTED_TTL_MS);
    let rest = promptLines(withoutReminders(prompt) || prompt);
    const contexts: string[] = [];
    while (rest) {
      const fits = this.accepted.filter((a) => rest === a.text || rest.startsWith(`${a.text}\n`));
      if (!fits.length) {
        // Office notices ride after the owner's words.
        if (rest.startsWith(OFFICE_SAYS)) break;
        rest = afterLine(rest);
        continue;
      }
      // The longest fit, and the oldest of equal ones, so a repeated message is counted once per occurrence.
      const took = fits.reduce((best, a) => (a.text.length > best.text.length ? a : best));
      this.accepted.splice(this.accepted.indexOf(took), 1);
      if (took.interruption) contexts.push(took.interruption);
      rest = rest.slice(took.text.length).replace(/^\n+/, '');
      if (took.images) while (IMAGE_LINE.test(rest.split('\n', 1)[0])) rest = afterLine(rest);
    }
    return contexts;
  }
}
