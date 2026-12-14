import type { AgentEffort } from '../../shared/protocol';
import { h } from './dom';
import { modelBadgeNode } from './models';
import type { LiveSettings } from './thread-live-view';
export type ThreadSettings = { chips: HTMLElement[]; paint(settings: LiveSettings | undefined, model: string | undefined, effort: AgentEffort | undefined): void };
export function mountThreadSettings(): ThreadSettings {
  const modeChip = h('span.wt-setting.wt-mode', { hidden: true }, 'Spec');
  const modelSlot = h('span.wt-model', { hidden: true });
  let shown = '';
  return {
    chips: [modeChip, modelSlot],
    paint(settings, model, effort) {
      modeChip.hidden = settings?.interactionMode !== 'spec';
      const key = JSON.stringify([model, effort]);
      if (key === shown) return;
      shown = key;
      const badge = modelBadgeNode(model, effort);
      void ((modelSlot.hidden = !badge), modelSlot.replaceChildren(...(badge ? [badge] : [])));
    },
  };
}
