import type { AgentChoice } from '../../shared/protocol';
import { droidReady, needsWelcome, type DroidCliState, type SetupState } from '../../shared/setup';
import { cannotRun, durationWords, isSubscriptionModel, providerName, type SubscriptionAccount, type SubscriptionProvider, type SubscriptionProviderKey, type SubscriptionsState, type UsageWindow } from '../../shared/subscriptions';
export type WelcomeStepId = 'droid' | 'factory' | 'subscriptions' | 'ready';
export const FEATURED_PROVIDERS: readonly SubscriptionProviderKey[] = ['claude', 'codex'];
export const PROVIDER_PLAN: Partial<Record<SubscriptionProviderKey, string>> = { claude: 'Claude Pro or Max', codex: 'ChatGPT Plus or Pro' };
export type DroidPhase = 'checking' | 'installing' | 'missing' | 'manual' | 'installed';
export type FactoryPhase = 'needs-droid' | 'checking' | 'starting' | 'code' | 'signed-out' | 'unknown' | 'signed-in';
export type SubscriptionsPhase = 'idle' | 'setting-up' | 'connecting' | 'connected';
export type WelcomeAction =
  | { kind: 'install'; label: string }
  | { kind: 'check'; label: string }
  | { kind: 'signIn'; label: string }
  | { kind: 'openSignIn'; label: string; url: string }
  | { kind: 'busy'; label: string }
  | { kind: 'blocked'; label: string; why: string }
  | { kind: 'next'; label: string }
  | { kind: 'start'; label: string };
export type WelcomeSecondary = { kind: 'cancelSignIn' | 'skip'; label: string };
export type StepPlan = { primary: WelcomeAction | null; secondary: WelcomeSecondary | null };
const usableAccount = (a: SubscriptionAccount): boolean => !a.expired && !a.disabled;
export const providerConnected = (p: SubscriptionProvider): boolean => p.accounts.some(usableAccount);
const connectingNow = (p: SubscriptionProvider): boolean => !!p.connecting && !p.connecting.error;
export const welcomeSteps = (subs: SubscriptionsState): WelcomeStepId[] => (subs.proxy.phase === 'unsupported' ? ['droid', 'factory', 'ready'] : ['droid', 'factory', 'subscriptions', 'ready']);
export const droidPhase = (d: DroidCliState): DroidPhase => (d.busy === 'installing' ? 'installing' : d.path ? 'installed' : d.busy === 'checking' ? 'checking' : d.canInstall ? 'missing' : 'manual');
export function factoryPhase(s: SetupState): FactoryPhase {
  const d = s.droid;
  if (d.signedIn === true) return 'signed-in';
  return !d.path ? 'needs-droid' : d.busy === 'signing-in' ? (d.signIn?.code || d.signIn?.url ? 'code' : 'starting') : d.busy === 'checking' ? 'checking' : d.signedIn === false ? 'signed-out' : 'unknown';
}
export function subscriptionsPhase(subs: SubscriptionsState): SubscriptionsPhase {
  if (subs.providers.some(providerConnected)) return 'connected';
  return subs.providers.some(connectingNow) ? 'connecting' : subs.proxy.phase === 'installing' || subs.proxy.phase === 'starting' ? 'setting-up' : 'idle';
}
export function stepDone(id: WelcomeStepId, setup: SetupState, subs: SubscriptionsState): boolean {
  switch (id) {
    case 'droid':
      return !!setup.droid.path;
    case 'factory':
      return setup.droid.signedIn === true;
    case 'subscriptions':
      return subscriptionsPhase(subs) === 'connected';
    case 'ready':
      return setup.onboarded;
  }
}
export const currentStep = (setup: SetupState, subs: SubscriptionsState, skipped: ReadonlySet<WelcomeStepId> = new Set()): WelcomeStepId =>
  welcomeSteps(subs).find((id) => id !== 'ready' && !skipped.has(id) && !stepDone(id, setup, subs)) ?? 'ready';
export const stepTitle = (id: WelcomeStepId): string => ({ droid: 'Droid', factory: 'Factory account', subscriptions: 'Subscriptions', ready: 'Ready' })[id];
export function stepMeta(id: WelcomeStepId, setup: SetupState, subs: SubscriptionsState, skipped: ReadonlySet<WelcomeStepId> = new Set()): string {
  const d = setup.droid;
  switch (id) {
    case 'droid': {
      const phase = droidPhase(d);
      return phase === 'installing' ? 'Installing…' : phase === 'installed' ? (d.version ? `Droid ${d.version}` : 'Installed') : 'The coding agent your workers are';
    }
    case 'factory': {
      const phase = factoryPhase(setup);
      return phase === 'signed-in' ? (d.account ?? 'Signed in') : phase === 'code' || phase === 'starting' ? 'Signing in…' : 'The account Droid runs on';
    }
    case 'subscriptions': {
      const names = subs.providers.filter(providerConnected).map((p) => providerName(p.key));
      return names.length ? names.join(' · ') : subscriptionsPhase(subs) === 'connecting' ? 'Connecting…' : skipped.has('subscriptions') ? 'Skipped' : 'Use the plan you already pay for';
    }
    case 'ready':
      return 'The model workers start on';
  }
}
export function stepPlan(id: WelcomeStepId, setup: SetupState, subs: SubscriptionsState): StepPlan {
  const d = setup.droid;
  switch (id) {
    case 'droid': {
      const phase = droidPhase(d);
      if (phase === 'installed') return { primary: { kind: 'next', label: 'Continue' }, secondary: null };
      if (phase === 'installing') return { primary: { kind: 'busy', label: 'Installing…' }, secondary: null };
      if (phase === 'checking') return { primary: { kind: 'busy', label: 'Checking…' }, secondary: null };
      return phase === 'manual' ? { primary: { kind: 'check', label: 'Check again' }, secondary: null } : { primary: { kind: 'install', label: d.error ? 'Try again' : 'Install Droid' }, secondary: null };
    }
    case 'factory': {
      const phase = factoryPhase(setup);
      if (phase === 'signed-in') return { primary: { kind: 'next', label: 'Continue' }, secondary: null };
      if (phase === 'needs-droid') return { primary: { kind: 'blocked', label: 'Sign in', why: 'Install Droid first' }, secondary: null };
      if (phase === 'checking') return { primary: { kind: 'busy', label: 'Checking…' }, secondary: null };
      if (phase === 'unknown') return { primary: { kind: 'check', label: 'Check again' }, secondary: null };
      const cancel: WelcomeSecondary = { kind: 'cancelSignIn', label: 'Cancel' };
      if (phase === 'starting') return { primary: { kind: 'busy', label: 'Starting…' }, secondary: cancel };
      if (phase === 'code') {
        const url = d.signIn?.url;
        return { primary: url ? { kind: 'openSignIn', label: 'Open sign-in page', url } : { kind: 'busy', label: 'Waiting…' }, secondary: cancel };
      }
      return { primary: { kind: 'signIn', label: d.error ? 'Try again' : 'Sign in' }, secondary: null };
    }
    case 'subscriptions':
      return subscriptionsPhase(subs) === 'connected' ? { primary: { kind: 'next', label: 'Continue' }, secondary: null } : { primary: null, secondary: { kind: 'skip', label: 'Skip' } };
    case 'ready':
      return droidReady(setup) ? { primary: { kind: 'start', label: 'Start' }, secondary: null } : { primary: { kind: 'blocked', label: 'Start', why: 'Droid needs to be installed and signed in first' }, secondary: null };
  }
}
export const shouldAutoOpen = (setup: SetupState, closedHere: boolean, open: boolean): boolean => !open && !closedHere && needsWelcome(setup);
export function justConnected(subs: SubscriptionsState, pressed: readonly SubscriptionProviderKey[]): SubscriptionProviderKey | undefined {
  for (let i = pressed.length - 1; i >= 0; i--) {
    const p = subs.providers.find((x) => x.key === pressed[i]);
    if (p && providerConnected(p)) return p.key;
  }
  return undefined;
}
export function readyModel(subs: SubscriptionsState, models: readonly string[], officeDefault: string | undefined, connected?: SubscriptionProviderKey): string {
  const fresh = models.filter((id) => isSubscriptionModel(id) && subs.availability[id]?.state === 'ok');
  const of = (key: SubscriptionProviderKey) => fresh.find((id) => subs.modelProviders?.[id] === key);
  if (connected) {
    const own = subs.modelProviders ? of(connected) : fresh[0];
    if (own) return own;
  }
  return officeDefault && !cannotRun(subs.availability[officeDefault]) ? officeDefault : (FEATURED_PROVIDERS.map(of).find((id) => id !== undefined) ?? fresh[0] ?? '');
}
export const defaultWorkerChange = (picked: string, current: AgentChoice): AgentChoice | null | undefined => (picked === (current.model ?? '') ? undefined : picked ? { model: picked } : null);
export const percentLeft = (w: UsageWindow): number => Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)));
export function usageTone(w: UsageWindow): 'bad' | 'warn' | 'good' {
  const left = percentLeft(w);
  return left <= 0 ? 'bad' : left < 20 ? 'warn' : 'good';
}
export function usageWords(w: UsageWindow, now: number): string {
  const resets = w.resetsAt !== null && w.resetsAt > now ? ` · resets in ${durationWords(w.resetsAt - now)}` : '';
  return `${percentLeft(w)}% left${resets}`;
}
