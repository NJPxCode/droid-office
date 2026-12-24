/** `unlisted` marks an id outside Droid's catalogue: Settings has no switch for it, so the enabled list cannot rule it out. */
type VisibilityModel = { id: string; custom?: boolean; unlisted?: boolean };
/** Ids switched on in Settings → Models. `null` is every model, including ones added later. */
export type EnabledModels = readonly string[] | null;
export const isModelHidden = (model: VisibilityModel, enabled: EnabledModels, hideNative = false): boolean => (hideNative && !model.custom) || (enabled !== null && !model.unlisted && !enabled.includes(model.id));
export function visibleModels<T extends VisibilityModel>(models: T[], enabled: EnabledModels, hideNative = false): T[] {
  return offeredModels(models, enabled, new Set(), hideNative);
}
export function offeredModels<T extends VisibilityModel>(models: T[], enabled: EnabledModels, picked: ReadonlySet<string>, hideNative = false): T[] {
  const ids = enabled && new Set(enabled);
  return models.filter((model) => ((!hideNative || model.custom === true) && (!ids || model.unlisted || ids.has(model.id))) || picked.has(model.id));
}
