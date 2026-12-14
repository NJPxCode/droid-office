import type { Menu } from './asks.js';
import type { AskedQuestion, WorkerAsk } from './protocol.js';
import type { ThreadEntry } from './worker-thread.js';
export type { AskedQuestion };
export function parseQuestionnaire(text: string): AskedQuestion[] {
  const questions: AskedQuestion[] = [];
  let current: AskedQuestion | undefined;
  let continuing: 'question' | 'option' | undefined;
  for (const line of text.split('\n')) {
    const question = /^\s*(?:\d+[.)]\s*)?\[question]\s*(.+)$/.exec(line);
    const option = /^\s*\[option]\s*(.+)$/.exec(line);
    const topic = /^\s*\[topic]\s*(.*)$/.exec(line);
    if (question) void ((current = { question: question[1].replace(/\s*\(multi\)\s*$/i, '').trim(), options: [], multiSelect: /\(multi\)\s*$/i.test(question[1]) }), questions.push(current), (continuing = 'question'));
    else if (option && current) void (current.options.push(option[1].trim()), (continuing = 'option'));
    else if (topic) {
      if (current && topic[1].trim()) current.topic = topic[1].trim();
      continuing = undefined;
    } else if (current && continuing === 'option') current.options[current.options.length - 1] += `\n${line}`;
    else if (current && continuing === 'question') {
      if (/\(multi\)\s*$/i.test(line)) current.multiSelect = true;
      const continued = line.replace(/\s*\(multi\)\s*$/i, '').trim();
      current.question += `\n${continued}`;
    }
  }
  return questions.map((question) => ({ ...question, question: question.question.trim(), options: question.options.map((option) => option.trim()) }));
}
export function inputQuestions(args: Record<string, unknown>): AskedQuestion[] {
  if (typeof args.questionnaire === 'string') return parseQuestionnaire(args.questionnaire);
  if (!Array.isArray(args.questions)) return [];
  return args.questions.flatMap((value: unknown) => {
    if (!value || typeof value !== 'object') return [];
    const q = value as Record<string, unknown>;
    if (typeof q.question !== 'string' || !Array.isArray(q.options)) return [];
    const options = q.options.flatMap((option: unknown) => {
      const label = typeof option === 'string' ? option : option && typeof option === 'object' ? (option as Record<string, unknown>).label : undefined;
      return typeof label === 'string' && label.trim() ? [label.trim()] : [];
    });
    const topic = typeof q.header === 'string' ? q.header.trim() : typeof q.topic === 'string' ? q.topic.trim() : '';
    return [{ question: q.question.trim(), ...(topic ? { topic } : {}), options, multiSelect: q.multiSelect === true || q.multi_select === true }];
  });
}
export function askedQuestions(entries: readonly ThreadEntry[]): AskedQuestion[] {
  const call = [...entries].reverse().find((entry) => entry.kind === 'tool' && ['askuser', 'askuserquestion', 'request_user_input'].includes(entry.name?.split(/[.:/]/).at(-1)?.toLowerCase() ?? ''));
  if (!call || call.output !== undefined) return [];
  try {
    return inputQuestions(JSON.parse(call.input ?? '{}'));
  } catch {
    return [];
  }
}
export function permissionLine(ask: Extract<WorkerAsk, { kind: 'permission' }>): string {
  const risk = ask.risk && /^(low|medium|high)$/.test(ask.risk) ? `${ask.risk}-risk ` : '';
  const what = ask.tool === 'Execute' ? 'command' : ask.tool;
  const detail = ask.command ?? ask.file ?? ask.summary;
  return `Approve ${risk}${what}${detail ? `: ${detail}` : ''}`;
}
export const pendingQuestions = (entries: readonly ThreadEntry[], ask?: WorkerAsk): AskedQuestion[] => (ask?.kind === 'question' && ask.questions.length ? ask.questions : askedQuestions(entries));
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.…]+$/, '');
export type QuestionDisplay = { question: string; choices: Menu['choices']; position?: number; total?: number; complete: boolean };
export function questionPresentation(menu: Menu, entries: readonly ThreadEntry[], ask?: WorkerAsk): QuestionDisplay {
  if (menu.review) return { question: 'Review your answers', choices: menu.choices, complete: true };
  if (ask?.kind === 'permission') return { question: permissionLine(ask), choices: menu.choices, complete: true };
  const all = pendingQuestions(entries, ask);
  const matches = all.filter(
    (q) =>
      q.options.length === menu.choices.length &&
      q.multiSelect === !!menu.multiSelect &&
      menu.choices.every((choice, index) => {
        const label = normalize(choice.label);
        return label.length > 0 && normalize(q.options[index]).startsWith(label);
      }),
  );
  const byQuestion = matches.filter((question) => menu.question && normalize(question.question).endsWith(normalize(menu.question)));
  const full = matches.length === 1 ? matches[0] : byQuestion.length === 1 ? byQuestion[0] : undefined;
  return {
    question: full?.question || menu.question || 'Choose an answer',
    choices: menu.choices.map((choice, index) => ({ ...choice, ...(full ? { label: full.options[index], description: choice.label === full.options[index] ? choice.description : undefined } : {}) })),
    ...(full ? { position: all.indexOf(full) + 1, total: all.length } : {}),
    complete: !!full,
  };
}
export function reviewAnswers(review: readonly string[]): { question: string; answer: string }[] {
  const pairs: { question: string; answer: string }[] = [];
  let question: string[] = [];
  for (const raw of review) {
    const line = raw.trim();
    const answer = /^→\s*(.*)$/.exec(line);
    if (answer && !question.length && pairs.length) {
      const extra = answer[1]!.trim();
      if (extra) {
        const last = pairs[pairs.length - 1]!;
        last.answer = last.answer ? `${last.answer}, ${extra}` : extra;
      }
    } else if (answer) void (pairs.push({ question: question.join(' '), answer: answer[1]!.trim() }), (question = []));
    else if (line) question.push(line);
  }
  if (question.length) pairs.push({ question: question.join(' '), answer: '' });
  return pairs;
}
export type QuestionStepState = 'done' | 'current' | 'upcoming';
export type QuestionStep = { label: string; state: QuestionStepState; answer?: string; review?: true };
const STEP_LABEL = 28;
function stepLabel(question: AskedQuestion): string {
  if (question.topic?.trim()) return question.topic.trim();
  const first = question.question.split('\n')[0]!.trim();
  if (first.length <= STEP_LABEL) return first;
  const cut = first.slice(0, STEP_LABEL - 1);
  return `${cut.replace(/\s+\S*$/, '') || cut}…`;
}
export function questionSteps(menu: Menu, display: QuestionDisplay, all: readonly AskedQuestion[], answers: Readonly<Record<number, string>> = {}, hasReview = true): QuestionStep[] {
  if (!all.length || (all.length < 2 && !menu.review) || (!menu.review && !display.position)) return [];
  const reviewed = menu.review ? reviewAnswers(menu.review) : [];
  const at = menu.review ? all.length + 1 : display.position!;
  const steps: QuestionStep[] = all.map((question, index) => {
    const state: QuestionStepState = index + 1 < at ? 'done' : index + 1 === at ? 'current' : 'upcoming';
    const answer = state === 'done' ? (reviewed.length === all.length ? reviewed[index]!.answer : '') || answers[index + 1] : undefined;
    return { label: stepLabel(question), state, ...(answer ? { answer } : {}) };
  });
  if (hasReview || menu.review) steps.push({ label: 'Review', state: menu.review ? 'current' : 'upcoming', review: true });
  return steps;
}
export function replySummary(display: QuestionDisplay, reply: { choice?: number; choices?: number[]; text?: string }): string {
  const label = (number: number) => {
    const choice = display.choices.find((c) => c.number === number);
    return choice ? choice.label.split('\n')[0]!.trim() : String(number);
  };
  const text = reply.text?.replace(/\s+/g, ' ').trim();
  return reply.choices ? [reply.choices.map(label).join(', '), text].filter(Boolean).join(' + ') : text ? text : reply.choice !== undefined ? label(reply.choice) : '';
}
