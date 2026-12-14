export const isModelHidden = (model: { id: string; custom?: boolean }, hidden: readonly string[], hideNative = false): boolean => (hideNative && !model.custom) || hidden.includes(model.id);
export function visibleModels<T extends { id: string; custom?: boolean }>(models: T[], hidden: readonly string[], hideNative = false): T[] {
  const ids = new Set(hidden);
  return models.filter((model) => (!hideNative || model.custom === true) && !ids.has(model.id));
}
export function offeredModels<T extends { id: string; custom?: boolean }>(models: T[], hidden: readonly string[], picked: ReadonlySet<string>, hideNative = false): T[] {
  const ids = new Set(hidden);
  return models.filter((model) => ((!hideNative || model.custom === true) && !ids.has(model.id)) || picked.has(model.id));
}
export function countHiddenModels(models: readonly { id: string; custom?: boolean }[], hidden: readonly string[], hideNative = false): number {
  const ids = new Set(hidden);
  let count = 0;
  for (const model of models) if ((hideNative && !model.custom) || ids.has(model.id)) count++;
  return count;
}
