import { sameMenu, type Menu } from '../../shared/asks.js';
import type { AskedQuestion } from '../../shared/protocol.js';
import { record } from './cloud-stream-messages.js';
export const ANSWER_MAX = 20_000;
export type CloudAskQuestion = { index: number; topic?: string; question: string; options: string[]; descriptions?: (string | undefined)[]; multiSelect: boolean };
export type CloudAsk = { requestId: string; toolCallId: string; questions: CloudAskQuestion[] };
export type AskReply = { choice?: number; choices?: number[]; text?: string };
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export function cloudAsk(requestId: unknown, params: unknown): CloudAsk | undefined {
  const p = record(params);
  if (p.blocking === false || typeof requestId !== 'string' || !requestId || !Array.isArray(p.questions)) return undefined;
  const questions: CloudAskQuestion[] = [];
  for (const raw of p.questions.slice(0, 20)) {
    const q = record(raw);
    const question = text(q.question, 4000);
    const options = Array.isArray(q.options) ? q.options.slice(0, 20).map((o) => text(o, 500)) : [];
    if (!question || options.some((o) => !o)) return undefined;
    const described = Array.isArray(q.optionDescriptions) ? options.map((_, i) => text((q.optionDescriptions as unknown[])[i], 4000) || undefined) : undefined;
    const topic = text(q.header, 500) || text(q.topic, 500);
    questions.push({
      index: Number.isInteger(q.index) ? (q.index as number) : questions.length + 1,
      ...(topic ? { topic } : {}),
      question,
      options,
      ...(described?.some(Boolean) ? { descriptions: described } : {}),
      multiSelect: q.multiSelect === true,
    });
  }
  return questions.length ? { requestId, toolCallId: typeof p.toolCallId === 'string' ? p.toolCallId : '', questions } : undefined;
}
export const askedQuestions = (ask: CloudAsk): AskedQuestion[] => ask.questions.map((q) => ({ question: q.question, ...(q.topic ? { topic: q.topic } : {}), options: q.options, multiSelect: q.multiSelect }));
export const askMenu = (q: CloudAskQuestion): Menu => ({
  question: q.question,
  choices: q.options.map((label, i) => ({ number: i + 1, label, ...(q.descriptions?.[i] ? { description: q.descriptions[i] } : {}) })),
  freeText: true,
  ...(q.multiSelect ? { multiSelect: true } : {}),
});
export function askAnswer(current: Menu | undefined, shown: Menu, reply: AskReply): { answer: string } | { error: string } {
  if (!current || !sameMenu(shown, current)) return { error: 'The question changed or was already answered. Your answer was not sent.' };
  const typed = reply.text?.trim().slice(0, ANSWER_MAX);
  if (reply.text !== undefined && !typed && !reply.choices?.length) return { error: 'Write an answer, or pick one.' };
  const label = (n: number) => current.choices.find((c) => c.number === n)?.label;
  if (current.multiSelect) {
    if (reply.choice !== undefined) return { error: 'Select the answers, then submit them together.' };
    const nums = reply.choices ?? [];
    if (new Set(nums).size !== nums.length || nums.some((n) => !Number.isInteger(n) || !label(n))) return { error: 'Those choices are no longer available.' };
    const picked = [...current.choices.filter((c) => nums.includes(c.number)).map((c) => c.label), ...(typed ? [typed] : [])];
    return picked.length ? { answer: picked.join(', ') } : { error: 'Select at least one answer.' };
  }
  if (reply.choices !== undefined) return { error: 'Pick one answer.' };
  if (typed) return { answer: typed };
  const picked = reply.choice !== undefined ? label(reply.choice) : undefined;
  return picked ? { answer: picked } : { error: 'That choice is no longer available.' };
}
