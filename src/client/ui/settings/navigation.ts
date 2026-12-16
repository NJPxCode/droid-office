import { resolveSettingsPane, SETTINGS_PANES, type SettingsPane } from '../../../shared/settings-nav';
import type { Net } from '../../net';
import { OPEN_SETTINGS_EVENT } from '../model-picker';

export function bindSettingsNavigation(net: Net, showSettings: (pane?: SettingsPane) => void) {
  window.addEventListener(OPEN_SETTINGS_EVENT, (e) => {
    const pane = resolveSettingsPane((e as CustomEvent<{ pane?: string }>).detail?.pane);
    const tab = pane && document.getElementById(`settings-tab-${pane}`);
    if (tab) tab.click();
    else showSettings(pane);
  });
  const target = SETTINGS_PANES.find((p) => location.hash === `#settings=${p.id}`);
  if (!target) return;
  history.replaceState(history.state, '', location.pathname + location.search);
  const off = net.onMessage((msg) => {
    if (msg.t !== 'welcome') return;
    off();
    // Let both entry points apply the welcome before building any controls.
    if (msg.localOwner) queueMicrotask(() => showSettings(target.id));
  });
}
