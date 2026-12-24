import { buildEffortOptions, selectEffort } from '../../shared/effort-picker';
import { isModelHidden } from '../../shared/model-visibility';
import type { AgentChoice, AgentEffort } from '../../shared/protocol';
import { isLabelEffort, type LabelEffort } from '../../shared/worker-labels';
import { AGENT_EFFORTS } from '../../shared/protocol';
import { withoutGlyph } from '../world/glyph';
import { rememberDeskModels, store } from '../state';
import { withToken } from '../token';
import { h } from './dom';
import { effortDial } from './svg/dom';
import { EFFORT_LABEL } from './effort-label';
import { effortPicker } from './effort-picker';
import { modelLogo } from './model-logo';
import { modelPicker, type NoneOption } from './model-picker';
import { availabilityOf, multiplierLabel, type PickerModel } from './model-search';
export { EFFORT_LABEL };
export type DroidModelOption = {
  id: string;
  displayName: string;
  custom?: boolean;
  legacy?: boolean;
  defaultReasoningEffort?: AgentEffort;
  supportedReasoningEfforts?: AgentEffort[];
  labelReasoningEfforts?: LabelEffort[];
  provider?: string;
  tokenMultiplier?: number;
  noImages?: boolean;
  promo?: string;
};
export { multiplierLabel };
const PROVIDER_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', xai: 'xAI', factory: 'Other' };
const titleCase = (word: string) => word.replace(/^./, (c) => c.toUpperCase());
function gatewayOf(id: string): string {
  const seg = /^custom:([^:]+):/.exec(id)?.[1];
  return !seg ? 'Your models' : /^droidproxy/i.test(seg) ? 'DroidProxy' : /^openrouter$/i.test(seg) ? 'OpenRouter' : titleCase(seg.replace(/-\d+$/, ''));
}
function effortRange(efforts: AgentEffort[]): string {
  if (!efforts.length) return 'no effort setting';
  const first = EFFORT_LABEL[efforts[0]];
  return efforts.length === 1 ? `${first} effort only` : `effort ${first} to ${EFFORT_LABEL[efforts[efforts.length - 1]]}`;
}
function effortsLine(m: DroidModelOption): string {
  if (!m.supportedReasoningEfforts) return '';
  const range = effortRange(m.supportedReasoningEfforts);
  return m.defaultReasoningEffort ? `${range}, default ${EFFORT_LABEL[m.defaultReasoningEffort]}` : range;
}
function groupAndScope(m: DroidModelOption, gateway: string | undefined, provider: string | undefined): { group: string; scope: string } {
  if (gateway) return { group: gateway, scope: 'Yours' };
  if (m.legacy) return { group: 'Legacy', scope: 'Legacy' };
  const group = provider ?? 'Other';
  return { group, scope: group };
}
export function pickerModel(m: DroidModelOption): PickerModel {
  const provider = m.provider ? (PROVIDER_LABEL[m.provider] ?? titleCase(m.provider)) : undefined;
  const gateway = m.custom ? gatewayOf(m.id) : undefined;
  const name = m.displayName.replace(/\s*\[Deprecated\]$/i, '');
  const stripped = gateway ? name.replace(new RegExp(`^${gateway.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\w.-]*:\\s*`, 'i'), '') : name;
  const isDroidProxy = gateway === 'DroidProxy';
  return {
    id: m.id,
    ...(m.custom ? { custom: true } : {}),
    name: isDroidProxy ? withoutGlyph(stripped) : stripped,
    ...groupAndScope(m, gateway, provider),
    ...(provider ? { provider } : {}),
    ...(m.custom || m.tokenMultiplier === undefined ? {} : { cost: m.tokenMultiplier }),
    ...(isDroidProxy ? { glyph: true } : {}),
    tags: [m.promo, m.noImages ? 'no images' : ''].filter((t): t is string => !!t),
    detail: [m.custom ? 'your own key' : provider, effortsLine(m)].filter(Boolean).join(' · '),
  };
}
const unlisted = (id: string): PickerModel => ({ id, ...(id.startsWith('custom:') ? { custom: true } : {}), name: withoutGlyph(droidDisplayName(id)), scope: 'Not listed', group: 'Not listed', unavailable: true, unlisted: true });
const SETTINGS_DEFAULT: NoneOption = { label: 'Default', note: 'Droid settings' };
const LOADING_HINT = 'Loading Droid models…';
const OVERRIDE_HINT = 'Overrides the office default for this worker; pinned in its Droid settings overlay.';
function defaultOption(runs: string | undefined, models: DroidModelOption[]): NoneOption {
  if (!runs) return { ...SETTINGS_DEFAULT, detail: 'Droid’s own default model' };
  const m = models.find((x) => x.id === runs);
  const shown = m ? pickerModel(m) : undefined;
  const name = shown?.name ?? withoutGlyph(droidDisplayName(runs));
  return { label: 'Default', note: name, model: runs, ...(shown?.cost !== undefined ? { cost: shown.cost } : {}), detail: `Runs ${name}, as set in the office and Droid settings` };
}
const MODEL_MAX = 256;
export type Catalogue = { models: DroidModelOption[]; defaultModel?: string; defaultReasoningEffort?: AgentEffort };
let catalogue: Catalogue | null = null;
let catalogueAt = 0;
let request: Promise<Catalogue> | null = null;
const asEffort = (value: unknown): AgentEffort | undefined => (AGENT_EFFORTS.includes(value as AgentEffort) ? (value as AgentEffort) : undefined);
const asEfforts = (value: unknown): AgentEffort[] | undefined => (!Array.isArray(value) ? undefined : [...new Set(value.map(asEffort).filter((e): e is AgentEffort => !!e))]);
function fetchCatalogue(): Promise<Catalogue> {
  if (catalogue && Date.now() - catalogueAt < 60_000) return Promise.resolve(catalogue);
  if (request) return request;
  request = fetch(withToken('/api/agents/droid/models'), { credentials: 'same-origin', cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { models?: unknown; defaultModel?: unknown; defaultReasoningEffort?: unknown };
      const models = Array.isArray(body.models)
        ? body.models.flatMap((m): DroidModelOption[] => {
            if (!m || typeof m !== 'object') return [];
            const { id, displayName, custom, legacy, defaultReasoningEffort, supportedReasoningEfforts, labelReasoningEfforts, provider, tokenMultiplier, noImages, promo } = m as Record<string, unknown>;
            if (typeof id !== 'string' || !id || id.length > MODEL_MAX || /[\s\p{Cc}\p{Cf}]/u.test(id)) return [];
            return [
              {
                id,
                displayName: typeof displayName === 'string' && displayName ? displayName : id,
                ...(custom === true ? { custom: true } : {}),
                ...(legacy === true ? { legacy: true } : {}),
                ...(defaultReasoningEffort ? { defaultReasoningEffort: asEffort(defaultReasoningEffort) } : {}),
                ...(supportedReasoningEfforts ? { supportedReasoningEfforts: asEfforts(supportedReasoningEfforts) } : {}),
                ...(Array.isArray(labelReasoningEfforts) ? { labelReasoningEfforts: labelReasoningEfforts.filter(isLabelEffort) } : {}),
                ...(typeof provider === 'string' && provider ? { provider } : {}),
                ...(typeof tokenMultiplier === 'number' && Number.isFinite(tokenMultiplier) ? { tokenMultiplier } : {}),
                ...(noImages === true ? { noImages: true } : {}),
                ...(typeof promo === 'string' && promo ? { promo } : {}),
              },
            ];
          })
        : [];
      catalogue = {
        models,
        ...(typeof body.defaultModel === 'string' && body.defaultModel ? { defaultModel: body.defaultModel } : {}),
        ...(body.defaultReasoningEffort ? { defaultReasoningEffort: asEffort(body.defaultReasoningEffort) } : {}),
      };
      return (catalogueAt = Date.now()), catalogue;
    })
    .finally(() => void (request = null));
  return request;
}
export const droidCatalogue = (): Promise<Catalogue> => fetchCatalogue();
export const factoryModels = (): Promise<DroidModelOption[]> => fetchCatalogue().then((c) => c.models.filter((m) => !m.custom && !m.legacy));
const DROIDPROXY_SEGMENT = /(?:^|:)droidproxy[\w.-]*:/i;
export function droidDisplayName(id: string): string {
  const known = catalogue?.models.find((m) => m.id === id)?.displayName;
  if (known) return known;
  const proxy = DROIDPROXY_SEGMENT.exec(id);
  const bare = proxy ? id.slice(proxy.index + proxy[0].length) : id.replace(/^custom:(?:[^:]+:)?/, '');
  const name = bare
    .replace(/^claude-/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/(\d) (?=\d)/g, '$1.')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bGpt\b/g, 'GPT');
  return proxy ? `DroidProxy: ${name}` : name;
}
export function modelBadge(model: string | undefined, effort: AgentEffort | undefined): string | undefined {
  const parts = [model ? droidDisplayName(model) : undefined, effort ? EFFORT_LABEL[effort] : undefined].filter((v): v is string => !!v);
  return parts.length ? parts.join(' · ') : undefined;
}
export function modelBadgeLabel(model: string | undefined, effort: AgentEffort | undefined): string | undefined {
  const parts = [model ? droidDisplayName(model) : undefined, effort ? `${EFFORT_LABEL[effort]} effort` : undefined].filter((v): v is string => !!v);
  return parts.length ? parts.join(' · ') : undefined;
}
function badgeLogo(model: string): HTMLElement {
  const box = h('span.model-badge-logo');
  const paint = () => {
    const known = catalogue?.models.find((m) => m.id === model);
    box.replaceChildren(
      modelLogo({ id: model, name: known?.displayName, provider: known?.provider }),
      ...(DROIDPROXY_SEGMENT.test(model) || /^droidproxy:/i.test(known?.displayName ?? '') ? [h('span.model-badge-via', {}, h('img.glyph', { src: '/factory-glyph.svg', alt: '', 'aria-hidden': 'true' }))] : []),
    );
  };
  paint();
  if (!catalogue) fetchCatalogue().then(paint, () => undefined);
  return box;
}
export function modelBadgeNode(model: string | undefined, effort: AgentEffort | undefined, { words = false } = {}): HTMLElement | undefined {
  const label = modelBadgeLabel(model, effort);
  if (!label) return undefined;
  const logo = model ? badgeLogo(model) : null;
  return h(
    'span.model-badge',
    { title: label, role: 'img', 'aria-label': label },
    logo,
    model ? h('span.model-badge-name', { 'aria-hidden': 'true' }, withoutGlyph(droidDisplayName(model))) : null,
    effort ? effortDial(effort) : null,
    effort && words ? h('span.model-badge-effort', { 'aria-hidden': 'true' }, EFFORT_LABEL[effort]) : null,
  );
}
const choiceKey = (kind: 'model' | 'effort', key: string) => `droid-office.droid-${kind}.${key}`;
function rememberedAllowed(id: string): boolean {
  const known = catalogue?.models.find((m) => m.id === id);
  const custom = known ? Boolean(known.custom) : id.startsWith('custom:');
  return !isModelHidden({ id, custom, unlisted: !!catalogue && !known }, store.enabledModels, store.hideNativeModels);
}
function rememberedModel(key: string): string | undefined {
  if (key.startsWith('desk:') && !rememberDeskModels()) return undefined;
  try {
    const saved = localStorage.getItem(choiceKey('model', key));
    if (saved && !/[\s\p{Cc}\p{Cf}]/u.test(saved) && rememberedAllowed(saved)) return saved;
  } catch {
    // storage blocked
  }
  return undefined;
}
function rememberedEffort(key: string): AgentEffort | undefined {
  if (key.startsWith('desk:') && !rememberDeskModels()) return undefined;
  try {
    const saved = localStorage.getItem(choiceKey('effort', key));
    if (saved && (AGENT_EFFORTS as readonly string[]).includes(saved)) return saved as AgentEffort;
  } catch {
    // storage blocked
  }
  return undefined;
}
export function rememberedChoice(key: string): AgentChoice {
  const model = rememberedModel(key);
  const effort = rememberedEffort(key);
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}
export function officeChoice(): AgentChoice {
  const picked = store.prompts.agent;
  return { ...(picked?.model ? { model: picked.model } : {}), ...(picked?.effort ? { effort: picked.effort } : {}) };
}
export type AgentFields = { element: HTMLElement; model(): string | undefined; effort(): AgentEffort | undefined; set(choice: AgentChoice): void; choice(): AgentChoice; cannotRun(): string | undefined };
export const agentPicker = (id: string, key = id): AgentFields => buildFields(id, key, rememberedModel(key), rememberedEffort(key), officeChoice);
export const agentFields = (id: string, initial: AgentChoice): AgentFields => buildFields(id, undefined, initial.model, initial.effort, () => ({}));
function buildFields(id: string, key: string | undefined, initialModel: string | undefined, initialEffort: AgentEffort | undefined, fallback: () => AgentChoice): AgentFields {
  const picker = modelPicker({ id, label: 'Droid model', models: initialModel ? [unlisted(initialModel)] : [], value: initialModel, none: SETTINGS_DEFAULT });
  const effort = effortPicker({ id: `${id}-effort`, label: 'Effort' });
  const hint = h('small.model-hint', {}, LOADING_HINT);
  const selectedEffort = () => effort.value();
  const remember = (kind: 'model' | 'effort', value: string) => {
    if (key === undefined) return;
    if (key.startsWith('desk:') && !rememberDeskModels()) return;
    try {
      if (value) localStorage.setItem(choiceKey(kind, key), value);
      else localStorage.removeItem(choiceKey(kind, key));
    } catch {
      // storage blocked
    }
  };
  let wantedModel = initialModel;
  let wantedEffort = initialEffort;
  let hydrated = false;
  const defaultModel = () => fallback().model ?? catalogue?.defaultModel;
  const pickedModel = () => catalogue?.models.find((x) => x.id === (picker.value() || defaultModel()));
  const applyEfforts = (animate = true) => {
    const m = pickedModel();
    const inherited = picker.value() ? undefined : fallback();
    const effectiveModel = picker.value() || inherited?.model;
    const runs = inherited?.effort ?? (!effectiveModel || effectiveModel === catalogue?.defaultModel ? catalogue?.defaultReasoningEffort : undefined) ?? m?.defaultReasoningEffort;
    const built = buildEffortOptions(m?.supportedReasoningEfforts, EFFORT_LABEL);
    effort.set(built.options, selectEffort(built.options, wantedEffort, runs), built.disabled, animate);
  };
  const fill = () => {
    const selected = wantedModel;
    const readyHint = key === undefined ? '' : OVERRIDE_HINT;
    hint.textContent = catalogue ? readyHint : LOADING_HINT;
    void fetchCatalogue()
      .then(({ models }) => {
        const resolved = models.find((m) => m.id === selected);
        const hidden = key !== undefined && !!selected && isModelHidden({ id: selected, custom: resolved ? Boolean(resolved.custom) : selected.startsWith('custom:'), unlisted: !resolved }, store.enabledModels, store.hideNativeModels);
        const keep = !selected || hidden ? undefined : selected;
        const listed = models.map(pickerModel);
        void (picker.setModels(keep && !resolved ? [unlisted(keep), ...listed] : listed, defaultOption(defaultModel(), models)), picker.set(keep ?? ''));
        void ((hint.textContent = models.length ? readyHint : 'No Droid models found in the office settings — the worker runs the global default.'), applyEfforts(hydrated), (hydrated = true));
      })
      .catch(() => {
        void (picker.setModels(selected ? [unlisted(selected)] : [], SETTINGS_DEFAULT), picker.set(selected ?? ''), (hint.textContent = 'Model list unavailable; the worker runs the global default.'), applyEfforts(hydrated));
        hydrated = true;
      });
  };
  void (picker.element.addEventListener('change', () => void ((wantedModel = picker.value() || undefined), remember('model', picker.value()), applyEfforts(true))), picker.element.addEventListener('click', fill));
  void (effort.element.addEventListener('change', () => void ((wantedEffort = selectedEffort()), remember('effort', wantedEffort ?? ''))), applyEfforts(false), fill());
  return {
    element: h('div.model-choice', {}, h('div.model-field', {}, h('label.model-label', { for: id }, 'Model'), picker.element), h('div.effort-field', {}, effort.element), hint),
    model: () => picker.value() || undefined,
    effort: selectedEffort,
    set: (choice) => void ((wantedModel = choice.model), (wantedEffort = choice.effort), fill()),
    choice: () => ({ ...(picker.value() ? { model: picker.value() } : {}), ...(selectedEffort() ? { effort: selectedEffort() } : {}) }),
    cannotRun: () => {
      const id = picker.value() || defaultModel();
      return availabilityOf(id, store.subscriptions, Date.now(), store.factory, pickedModel()).reason;
    },
  };
}
