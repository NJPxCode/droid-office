import { z } from 'zod';
import { benchmarkWords } from '../../../shared/benchmarks.js';
import { isSubscriptionModel, paceWords, type UsagePace } from '../../../shared/subscriptions.js';
import type { TeamModel } from '../../team.js';
import { formatProviderQuotas, modelPlanName, shortIso, type ProviderQuotaSummary } from '../../worker-status.js';
import { officeAccess, officeError, officeResult, type OfficeMcpCaller, type OfficeMcpDeps, type OfficeMcpServer } from '../index.js';
import { readOnly, reply } from './shared.js';
const MODEL_GUIDE_POINTER = 'See MCP instructions for model-selection rules; use worker_model to switch an existing worker.';
const BENCHMARK_ATTRIBUTION = 'Benchmark source: Artificial Analysis (artificialanalysis.ai)';
function prunePace(pace: UsagePace | undefined): UsagePace | undefined {
  if (pace?.state !== 'measured') return undefined;
  const windows = pace.windows.filter((w) => w.hoursLeft !== null);
  return windows.length ? { ...pace, windows } : undefined;
}
const pruneQuotaPace = (quotas: readonly ProviderQuotaSummary[]): ProviderQuotaSummary[] =>
  quotas.map((q) => {
    if (!q.pace) return q;
    const pace = prunePace(q.pace);
    if (pace) return { ...q, pace };
    const { pace: _dropped, ...rest } = q;
    return rest;
  });
function effortWords(efforts: readonly string[] | undefined, defaultEffort: string | undefined): string | undefined {
  if (!efforts?.length) return defaultEffort ? `default effort ${defaultEffort}` : undefined;
  const list = `effort ${efforts.map((e) => (e === defaultEffort ? `${e}*` : e)).join('/')}`;
  return defaultEffort && !efforts.includes(defaultEffort) ? `${list}, default effort ${defaultEffort}` : list;
}
function modelText(model: TeamModel): string {
  const plan = modelPlanName(model);
  const facts = [
    model.provider,
    model.custom ? 'custom, no Factory credits' : model.multiplier !== undefined ? `x${model.multiplier} credits` : 'credit cost unknown',
    ...(plan ? [`plan: ${plan}`] : []),
    ...(model.noImages ? ['no images'] : []),
    effortWords(model.efforts, model.defaultEffort),
    ...(model.unlisted ? ['not currently listed by Droid'] : []),
    model.promo,
  ]
    .filter(Boolean)
    .join(', ');
  const modelPace = model.usage?.pace?.state === 'measured' && model.usage.pace.basis === 'model' ? prunePace(model.usage.pace) : undefined;
  return [
    `${model.id}${model.default ? ' (default)' : ''}${model.name && model.name !== model.id ? `: ${model.name}` : ''} · ${facts}`,
    ...(modelPace && model.usage ? [`Pace on this model: ${paceWords(modelPace, model.usage.provider)}`] : []),
    ...(model.benchmarks ? [`Benchmarks: ${benchmarkWords(model.benchmarks, model.efforts, model.defaultEffort)}`] : []),
    ...(model.note ? [`Owner's note: ${model.note}`] : []),
    ...(model.cannotRun ? [`Cannot run: ${model.cannotRun}`] : []),
    ...(model.cooldown?.until ? [`Cooldown resets at: ${shortIso(model.cooldown.until)} (${model.cooldown.window})`] : []),
  ].join('\n');
}
const modelsTeam = (deps: OfficeMcpDeps, caller: OfficeMcpCaller) => caller.floor?.team ?? deps.remote?.floors()[0]?.team;
export function registerModelsList(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  server.tool(
    {
      name: 'models_list',
      description: 'Read the full model catalogue including disabled or disallowed models (enabled: false), quota, and restrictions. To choose a subagent model, call team_models instead.',
      inputSchema: z.strictObject({}),
      annotations: readOnly,
    },
    officeAccess.mayHire,
    async (_args, caller) => {
      const team = modelsTeam(deps, caller);
      if (!team) return officeError('No floor is open, so the office cannot list models yet.');
      return reply(await team.handle(caller.worker, { action: 'models_list' }), (body) => {
        const quotas = body.quotas as ProviderQuotaSummary[] | undefined;
        const listed = body.models as TeamModel[];
        return [
          ...(quotas?.length ? [formatProviderQuotas(pruneQuotaPace(quotas))] : []),
          ...(listed.some((m) => m.benchmarks) ? [BENCHMARK_ATTRIBUTION] : []),
          ...listed.map((model) => `${model.enabled === false ? (model.cannotRun ? 'Unavailable: ' : 'Not allowed: ') : ''}${modelText(model)}`),
        ].join('\n\n');
      });
    },
  );
}
export function registerTeamModels(server: OfficeMcpServer, deps: OfficeMcpDeps): void {
  server.tool(
    {
      name: 'team_models',
      description: 'List runnable models, benchmarks, and quotas (Factory Standard/Droid Core, Extra Usage, DroidProxy, cooldowns). Filter with only: "quotas" | "subscriptions" | "available".',
      inputSchema: z.strictObject({
        only: z
          .enum(['all', 'subscriptions', 'available', 'quotas'])
          .optional()
          .describe('Filter output: quotas (compact provider summary only), subscriptions (subscription models only), available (runnable models only), or all (default).'),
      }),
      annotations: readOnly,
    },
    officeAccess.mayHire,
    async ({ only }, caller) => {
      const team = modelsTeam(deps, caller);
      if (!team) return officeError('No floor is open, so the office cannot list models yet.');
      const res = await team.handle(caller.worker, { action: 'models' });
      if (res.status >= 400) return reply(res, () => '');
      const allModels = res.body.models as TeamModel[];
      const quotas = res.body.quotas as ProviderQuotaSummary[] | undefined;
      const defaultLine = `Default: ${res.body.defaultModel ?? (res.body.restricted ? 'none on the allowed list (pass model explicitly)' : "Droid's own default")}.`;
      const mode = only ?? 'all';
      if (mode === 'quotas') {
        const text = [quotas?.length ? formatProviderQuotas(pruneQuotaPace(quotas)) : 'Subscription quotas: no subscription providers configured.', defaultLine].join('\n\n');
        return officeResult(text, {
          restricted: res.body.restricted,
          models: [],
          quotas: quotas ?? [],
          only: mode,
          ...(res.body.defaultModel ? { defaultModel: res.body.defaultModel } : {}),
          ...(res.body.unavailable ? { unavailable: true } : {}),
        });
      }
      let filtered = allModels;
      if (mode === 'subscriptions') filtered = allModels.filter((m) => Boolean(m.factoryUsage || m.subscriptionProvider || m.usage || isSubscriptionModel(m.id)));
      else if (mode === 'available') filtered = allModels.filter((m) => !m.cannotRun);
      const body = mode === 'all' ? res.body : { ...res.body, models: filtered, only: mode };
      return officeResult(
        [
          ...(quotas?.length ? [formatProviderQuotas(pruneQuotaPace(quotas))] : []),
          body.restricted ? 'Settings restrict subagent models to the listed picks.' : 'Subagents may use any current Droid model.',
          ...(body.unavailable ? ['Droid could not list its models; costs and providers may be missing.'] : []),
          ...(filtered.some((m) => m.benchmarks) ? [BENCHMARK_ATTRIBUTION] : []),
          ...filtered.map(modelText),
          defaultLine,
          MODEL_GUIDE_POINTER,
        ].join('\n\n'),
        body,
      );
    },
  );
}
