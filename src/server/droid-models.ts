import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { isAgentEffort, type AgentEffort } from '../shared/protocol.js';
import { DROID_MODEL_MAX, isValidDroidModel } from './agents.js';
import { askDroid, DROID_LIST } from './droid-rpc.js';
import { isLabelEffort, type LabelEffort } from '../shared/worker-labels.js';
export const DROID_SETTINGS_PATH = path.join(homedir(), '.factory', 'settings.json');
const DROID_CATALOGUE_TTL_MS = 60_000;
export type DroidModelOption = {
  id: string;
  displayName: string;
  custom?: true;
  disabled?: true;
  disabledReason?: string;
  legacy?: true;
  defaultReasoningEffort?: AgentEffort;
  supportedReasoningEfforts?: AgentEffort[];
  labelReasoningEfforts?: LabelEffort[];
  provider?: string;
  tokenMultiplier?: number;
  noImages?: true;
  promo?: string;
};
/** `settingsOnly` marks a partial list read from local settings because Droid could not list its models. */
export type DroidModelCatalogue = { models: DroidModelOption[]; settingsOnly?: true; disabledModels?: DroidModelOption[]; defaultModel?: string; defaultReasoningEffort?: AgentEffort };
const effort = (value: unknown): AgentEffort | undefined => (isAgentEffort(value) ? value : undefined);
const efforts = (value: unknown): AgentEffort[] | undefined => (!Array.isArray(value) ? undefined : [...new Set(value.filter(isAgentEffort))]);
function displayName(value: unknown, id: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : id;
}
export function oneLine(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const flat = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return flat ? flat.slice(0, max) : undefined;
}
const multiplier = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000 ? value : undefined);
const settingsCache = new Map<string, { stamp: string; value: DroidModelCatalogue }>();
export function readDroidModels(settingsPath: string = DROID_SETTINGS_PATH): DroidModelCatalogue {
  let stamp = '';
  try {
    const st = statSync(settingsPath);
    stamp = `${st.ino}:${st.size}:${st.mtimeMs}`;
    const cached = settingsCache.get(settingsPath);
    if (cached?.stamp === stamp)
      return {
        models: cached.value.models.map((m) => ({ ...m, ...(m.supportedReasoningEfforts ? { supportedReasoningEfforts: [...m.supportedReasoningEfforts] } : {}) })),
        ...(cached.value.defaultModel ? { defaultModel: cached.value.defaultModel } : {}),
        ...(cached.value.defaultReasoningEffort ? { defaultReasoningEffort: cached.value.defaultReasoningEffort } : {}),
      };
  } catch {
    return settingsCache.delete(settingsPath), { models: [] };
  }
  const models: DroidModelOption[] = [];
  const seen = new Set<string>();
  const add = (id: unknown, name?: unknown, fallback?: AgentEffort, supported?: AgentEffort[], custom = false) => {
    if (!isValidDroidModel(id) || id.length > DROID_MODEL_MAX || seen.has(id)) return;
    seen.add(id);
    models.push({ id, displayName: displayName(name, id), ...(custom ? { custom: true as const } : {}), ...(fallback ? { defaultReasoningEffort: fallback } : {}), ...(supported ? { supportedReasoningEfforts: supported } : {}) });
  };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return { models };
  }
  if (!raw || typeof raw !== 'object') return { models };
  const custom = Array.isArray(raw.customModels) ? raw.customModels : [];
  for (const entry of custom) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    add(e.id, e.displayName, effort(e.defaultReasoningEffort) ?? effort(e.reasoningEffort), efforts(e.supportedReasoningEfforts), true);
  }
  const session = raw.sessionDefaultSettings as Record<string, unknown> | undefined;
  const rawDefault = isValidDroidModel(session?.model) ? (session.model as string) : undefined;
  const defaultModel = rawDefault && (!rawDefault.startsWith('custom:') || seen.has(rawDefault)) ? rawDefault : undefined;
  const defaultReasoningEffort = effort(session?.reasoningEffort);
  if (defaultModel) add(defaultModel);
  const favorites = Array.isArray(raw.modelFavorites) ? raw.modelFavorites : [];
  for (const fav of favorites) {
    if (typeof fav === 'string' && fav.startsWith('custom:')) continue;
    add(fav);
  }
  const result: DroidModelCatalogue = { models, ...(defaultModel ? { defaultModel } : {}), ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}) };
  if (stamp) {
    if (settingsCache.size >= 16) {
      const oldest = settingsCache.keys().next().value;
      if (oldest !== undefined) settingsCache.delete(oldest);
    }
    settingsCache.set(settingsPath, { stamp, value: result });
  }
  return result;
}
export function parseDroidModelList(list: unknown[], includeDisabled = false): DroidModelOption[] {
  const groups: [DroidModelOption[], DroidModelOption[], DroidModelOption[]] = [[], [], []];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    if (!isValidDroidModel(e.id) || seen.has(e.id) || (e.disabled === true && !includeDisabled)) continue;
    seen.add(e.id);
    const custom = e.isCustom === true;
    const legacy = !custom && (e.legacy === true || e.deprecated === true);
    const fallback = effort(e.defaultReasoningEffort);
    const supported = efforts(e.supportedReasoningEfforts);
    const provider = oneLine(e.modelProvider, 40);
    const tokenMultiplier = multiplier(e.tokenMultiplier);
    const promo = oneLine(e.promoLabel, 80);
    const disabledReason = e.disabled === true ? oneLine(e.disabledReason, 200) : undefined;
    groups[custom ? 0 : legacy ? 2 : 1].push({
      id: e.id,
      displayName: displayName(e.displayName, e.id),
      ...(custom ? { custom: true as const } : {}),
      ...(e.disabled === true ? { disabled: true as const } : {}),
      ...(disabledReason ? { disabledReason } : {}),
      ...(legacy ? { legacy: true as const } : {}),
      ...(fallback ? { defaultReasoningEffort: fallback } : {}),
      ...(supported ? { supportedReasoningEfforts: supported } : {}),
      ...(Array.isArray(e.supportedReasoningEfforts) ? { labelReasoningEfforts: [...new Set(e.supportedReasoningEfforts.filter(isLabelEffort))] } : {}),
      ...(provider ? { provider } : {}),
      ...(tokenMultiplier !== undefined ? { tokenMultiplier } : {}),
      ...(e.noImageSupport === true ? { noImages: true as const } : {}),
      ...(promo ? { promo } : {}),
    });
  }
  return groups.flat();
}
export type DroidModelLister = (command: string, cwd: string) => Promise<unknown[]>;
export const listDroidModels: DroidModelLister = async (command, cwd) => {
  const [result] = await askDroid(command, cwd, [DROID_LIST.models]);
  const models = (result as { models?: unknown } | undefined)?.models;
  if (!Array.isArray(models)) throw new Error('droid refused to list its models');
  return models;
};
export type DroidCatalogueOptions = { command?: string | (() => string); cwd?: string; settingsPath?: string; lister?: DroidModelLister; now?: () => number };
export type DroidCatalogue = { get(): Promise<DroidModelCatalogue>; peek(): DroidModelCatalogue | undefined; forget(): void };
export function createDroidModelCatalogue(options: DroidCatalogueOptions = {}): DroidCatalogue {
  const { command = 'droid', cwd = homedir(), settingsPath = DROID_SETTINGS_PATH, lister = listDroidModels, now = Date.now } = options;
  let cached: { catalogue: DroidModelCatalogue; expiresAt: number } | undefined;
  let pending: Promise<DroidModelCatalogue> | undefined;
  const load = async (): Promise<DroidModelCatalogue> => {
    // A same-size rewrite can share the previous mtime. Bound stale settings by the catalogue TTL too.
    settingsCache.delete(settingsPath);
    const settings = readDroidModels(settingsPath);
    let listed: DroidModelOption[] = [];
    let disabled: DroidModelOption[] = [];
    let selectable = new Set<string>();
    try {
      const raw = await lister(typeof command === 'function' ? command() : command, cwd);
      void ((listed = parseDroidModelList(raw)), (selectable = new Set(listed.map((m) => m.id))), (disabled = parseDroidModelList(raw, true).filter((m) => m.disabled && !selectable.has(m.id))));
    } catch {
      // Settings alone are still a usable list.
    }
    const discovery = disabled.length ? { disabledModels: disabled } : {};
    if (!listed.length && !disabled.length) return { ...settings, settingsOnly: true };
    const defaultModel = settings.defaultModel && selectable.has(settings.defaultModel) ? settings.defaultModel : undefined;
    return { models: listed, ...(defaultModel ? { defaultModel } : {}), ...(settings.defaultReasoningEffort ? { defaultReasoningEffort: settings.defaultReasoningEffort } : {}), ...discovery };
  };
  return {
    peek: () => cached?.catalogue,
    get() {
      if (cached && now() < cached.expiresAt) return Promise.resolve(cached.catalogue);
      return pending
        ? pending
        : ((pending = load()
            .then((catalogue) => ((cached = { catalogue, expiresAt: now() + DROID_CATALOGUE_TTL_MS }), catalogue))
            .finally(() => void (pending = undefined))),
          pending);
    },
    forget() {
      cached = undefined;
    },
  };
}
