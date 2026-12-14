import type { SubagentModel, SubagentSettings } from '../shared/protocol.js';
export const modelList = (settings: Pick<SubagentSettings, 'models'>): readonly SubagentModel[] | undefined => (settings.models?.length ? settings.models : undefined);
export const outsideModelList = (list: readonly SubagentModel[] | undefined, model: string | undefined): boolean => !!list && (!model || !list.some((m) => m.id === model));
export function outsideModelListMessage(shown: string | undefined, list: readonly SubagentModel[], named = true): string {
  const allowed = list.map((m) => m.id).join(', ');
  if (!named) {
    const which = shown ? `The default model (${shown}) isn't` : 'No default model is';
    return `${which} on this office's allowed list (⚙️ Settings → Subagents & visits): pass model explicitly using one of the allowed models (${allowed}) from team_models`;
  }
  return `${shown} isn't one of the models this office lets subagents use (⚙️ Settings → Subagents & visits): pick an allowed model from team_models (${allowed})`;
}
