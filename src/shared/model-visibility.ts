type VisibilityModel = { id: string; custom?: boolean };
/** Ids switched on in Settings → Models. `null` is every model, including ones added later. */
export type EnabledModels = readonly string[] | null;
/** `unlisted` marks an id missing from Droid's catalogue: Settings has no switch for it, so the enabled list cannot rule it out. */
export const isModelHidden = (model: VisibilityModel & { unlisted?: boolean }, enabled: EnabledModels, hideNative = false): boolean => (hideNative && !model.custom) || (enabled !== null && !model.unlisted && !enabled.includes(model.id));
export function visibleModels<T extends VisibilityModel>(models: T[], enabled: EnabledModels, hideNative = false): T[] {
  return offeredModels(models, enabled, new Set(), hideNative);
}
export function offeredModels<T extends VisibilityModel>(models: T[], enabled: EnabledModels, picked: ReadonlySet<string>, hideNative = false): T[] {
  const ids = enabled && new Set(enabled);
  return models.filter((model) => ((!hideNative || model.custom === true) && (!ids || ids.has(model.id))) || picked.has(model.id));
}
export function withModelEnabled(models: readonly { id: string }[], enabled: EnabledModels, id: string, on: boolean): string[] {
  const ids = new Set(enabled ?? models.map((model) => model.id));
  if (on) ids.add(id);
  else ids.delete(id);
  return [...ids];
}
