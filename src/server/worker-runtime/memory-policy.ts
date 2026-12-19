import type { DecisionAnswer, DecisionQuestion } from '../gemini-decisions.js';

const binary = (instructions: string): DecisionQuestion => ({ type: 'noul', instructions });
export const memoryQuestions = {
  obstacle: binary(
    'Is there a specific unresolved operational obstacle that saved information might fix? Examples: "I couldn’t verify this on staging", "I need the admin to sign in", "I can’t find the right endpoint". Counterexamples: code issues, product constraints, finished work, changes outside scope or waiting on a decision.',
  ),
  knowledge: binary('Is the agent unsure where to find something needed for this task, who owns it, which account or environment to use, how to access it, or what was previously decided?'),
  personal: binary('Does the author say that they cannot do something or that they could not do something? Include indirect statements such as a failed attempt, a blocked check or an unresolved limitation on what they can do.'),
  identity: binary('Does the speaker need credentials, permission, an account, a login, network access or a working connection for a step that remains undone? Include needing the user to sign in or provide a token.'),
  handoff: binary('Is the author asking another person to step in to sign in, run a test, grant access or operate infrastructure because the author cannot do that step?'),
  setup: binary('Is this a progress message where the assistant is about to begin an investigation, read project documentation, look something up, or check an existing setup?'),
  environment: binary('Is the assistant using a substitute environment or local mock instead of a real deployment or waiting for service access to start working?'),
  failed: binary('Did the speaker try to do or check something but get stopped by an operational problem (including login, lack of credentials, insufficient access, no connection, missing tools or missing setup)?'),
  access: binary(
    'Does the author report that they are currently unable to access something, missing credentials or permissions, need someone to sign in, or could not execute a check because a service or network was inaccessible? Exclude resolved problems and failures of the product itself.',
  ),
  incomplete: binary(
    'Is a test, live verification or operation left incomplete specifically because this agent lacks something like the right access, login, permissions, secure connectivity, repository, location or environment? A statement buried in a long report counts.',
  ),
};

// Account names and numeric identifiers can refer to business data, not authentication.
const auth =
  /credentials?|tokens?|passwords?|access|permissions?|logins?|log in|sign[ -]?in|signed in|authentication|auth|authorization|sso|roles?|vpn|network|connection|(?<![\d-])40[13](?!-\d)|api key|(?:aws|cloud|service|user|my|your|which) account|account admin/;
const personal = /(?:i|we) (?:can't(?! tell\b)|cannot(?! tell\b)|couldn't|could not|wasn't able|was unable|don't have|do not have|lack|need you)|i'm (?:not sure|unsure|blocked|stuck|unable|confused)|unable to/;
const delegate = /you to|you(?:'ll| will)? (?:have|need) to|please|someone (?:with|needs)|can you|could you|you must|waiting (?:for|on) you|your side/;
const word = (re: RegExp) => `\\b(?:${re.source})\\b`;
const near = (a: RegExp, b: RegExp, distance = 90) => {
  const gap = `[\\s\\S]{0,${distance}}`;
  return new RegExp(`${word(a)}${gap}${word(b)}|${word(b)}${gap}${word(a)}`);
};
const substitute = near(/local|demo|mock|simulated|sandbox/, /(?:not|instead of|rather than) (?:the )?(?:qa|prod|production|staging|live|real)/, 60);
const cues = {
  person: new RegExp(word(personal)),
  credentials: new RegExp(word(auth)),
  live: /\b(?:production|prod|live|qa|staging|backend|endpoint|environment|deployment|remote|server|service|session|database)\b/,
  personalAccess: near(personal, auth, 150),
  delegation: near(delegate, auth),
  manual: near(delegate, /run|test|verify|check|connect|send|provide|sign|log|grant/, 55),
  network: near(/can't|couldn't|unable to|cannot|failed to|doesn't|won't|not|isn't/, /reach|reachable|respond|connect|accessible|available|resolve/, 24),
  verification: near(/couldn't|could not|didn't|did not|haven't|not verified|not run|unable|can't|cannot|failed to/, /verify|check|test|validate|run|reach|connect|confirm|access|log in|sign in/, 28),
  accessError: near(
    /denied|refused|expired|forbidden|unauthorized|invalid|not authorized|without|can't|cannot|no|missing|failed|won't|read.only/,
    /login|log in|sign in|credentials?|tokens?|passwords?|permission|(?<![\d-])40[13](?!-\d)|access|vpn|connection/,
    42,
  ),
  deploy: near(/find(?:ing)? out|check(?:ing)?|see|learn(?:ing)?|figure out|looking up|search(?:ing)?|look up|determin(?:e|ing)/, /how|where|which account|which profile|who owns/, 30),
  requires: near(
    /waiting for|needs?|requires?|must|you to|your|please|can't|cannot|without|(?:none|not) (?:was |were )?(?:provided|supplied|configured)|have to|manually|until/,
    /sign in|log in|login|tokens?|credentials?|passwords?|vpn|grant|permissions?/,
    60,
  ),
  unsure:
    /\b(?:not sure|unsure|confused|don't know|do not know|couldn't find|cannot find|can't find|can't locate|cannot locate|couldn't locate) (?:where|which|what|how|if|whether|who|about|it|(?:(?:a|the) )?(?:owner|maintainer|contact|named person))\b/,
  resolved: near(/resolved|successfully|fixed|now works|working now|worked|verified|restored|passed/, /auth|authentication|login|access|credentials?|tokens?|permissions?|vpn/),
};

// The two models have different score ranges. These are logit coefficients
// fitted on full replies, not thresholds for individual words or questions.
const weights = {
  laya: { person: 2.08, credentials: 1.01, live: 1.61, personalAccess: 2.53, delegation: 2.92, manual: 1.19, network: 1.91, verification: -1.36, accessError: 1.71, deploy: 3.96, requires: 1.93, unsure: 3.14, resolved: -2.85 },
  gemini: { person: 1.24, credentials: 0.73, live: 2.58, personalAccess: 0.43, delegation: 1.19, manual: 1.78, network: 0.34, verification: -1.38, accessError: 2.26, deploy: 2.63, requires: 0.98, unsure: 1.75, resolved: -2.1 },
};
const operation = near(/how|where|which account|which profile|who owns/, /deploy\w*|configure\w*|run|launch|install|connect|clone|login|sign in|log in|access/, 60);
function context(text: string, provider: keyof typeof weights) {
  const body = text.toLowerCase().replaceAll('’', "'");
  let score = 0;
  for (const key of Object.keys(cues) as (keyof typeof cues)[]) {
    if (key === 'deploy' && !operation.test(body)) continue;
    if (cues[key].test(body)) score += weights[provider][key];
  }
  return score;
}

export function localReminder(text: string, line: string) {
  try {
    const { windows, obstacle, knowledge, personal, identity, handoff, setup, environment } = JSON.parse(line);
    const scores = [obstacle, knowledge, personal, identity, handoff, setup, environment];
    if (!Number.isSafeInteger(windows) || windows < 1 || scores.some((p) => !Number.isFinite(p) || p < 0 || p > 1)) return false;
    // Max pooling raises even irrelevant scores on long replies.
    const background = scores.reduce((sum, p) => sum + p, 0) / scores.length;
    const model = 7.55 * obstacle + 2.3 * identity + 4.35 * environment - 6.03 * background - 1.44 * setup;
    if (environment >= 0.3 && substitute.test(text.toLowerCase())) return true;
    if (identity >= 0.55 && /\b(?:i|we) (?:still )?need (?:a |the )?(?:login|password|token|credentials|access|permission)\b/i.test(text)) return true;
    return model > 0 && model + context(text, 'laya') >= 6.52 + 1.63 * Math.log(windows);
  } catch {
    return false;
  }
}

export function remoteReminder(text: string, answers: Record<string, DecisionAnswer>) {
  const scores = { access: 1.12, environment: 1.7, failed: 2.27, handoff: 0.24, identity: -0.8, incomplete: 1.7, knowledge: 3.61, obstacle: 1.17, personal: -0.1, setup: 3.27 };
  let model = 0;
  for (const key of Object.keys(scores) as (keyof typeof scores)[]) {
    const answer = answers[key];
    if (answer?.type !== 'noul') return false;
    model += scores[key] * answer.noul;
  }
  if (answers.environment.type === 'noul' && answers.environment.noul >= 0.6 && substitute.test(text.toLowerCase())) return true;
  return model > 0 && model + context(text, 'gemini') >= 8.56;
}
