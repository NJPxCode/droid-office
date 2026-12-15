import type { Net } from '../net';
import { type store, saveSettings, type Profile } from '../state';
import { describeSky } from '../world/sky';
import { setGunSkin } from '../world/gun-finish';
import type { OfficeSound } from '../sound';
import type { DesktopNotifier } from '../notify';
import { openCharacter } from '../ui/character';
import { openSettings, type SettingsPane } from '../ui/settings';
import { OPEN_SETTINGS_EVENT } from '../ui/model-picker';
import { resolveSettingsPane } from '../../shared/settings-nav';
import type { Settings } from '../state';
export type OfficeSettingsHost = {
  net: Net;
  store: typeof store;
  settings: Settings;
  sound: OfficeSound;
  notifier: DesktopNotifier;
  readonly rendererSettings: NonNullable<NonNullable<Parameters<typeof openSettings>[1]['office']>['renderer']>;
  hireForWorktreeSetup(): void;
  showMyProfile(profile: Profile): void;
  applyGraphics(): void;
  invalidateHint(): void;
};
export function createOfficeSettings(host: OfficeSettingsHost) {
  const { net, store, settings, sound, notifier, hireForWorktreeSetup, showMyProfile, applyGraphics, invalidateHint } = host;
  setGunSkin(settings.gunSkin);
  window.addEventListener(OPEN_SETTINGS_EVENT, (e) => {
    const want = (e as CustomEvent<{ pane?: string }>).detail?.pane;
    const pane = resolveSettingsPane(want);
    const tab = pane && document.getElementById(`settings-tab-${pane}`);
    if (tab) tab.click();
    else showSettings(pane);
  });
  function showSettings(pane?: SettingsPane) {
    openSettings(net, {
      surface: 'office',
      first: pane,
      hireForSetup: hireForWorktreeSetup,
      office: {
        settings,
        onChange: (s) => {
          void (Object.assign(settings, s), saveSettings(settings), sound.setVolume(settings.volume, settings.muted), sound.setAlertsMuted(settings.alertsMuted), sound.setMusicVolume(settings.music, settings.musicMuted));
          void (setGunSkin(settings.gunSkin), applyGraphics(), invalidateHint());
        },
        onCharacter: editProfile,
        previewSound: () => sound.floorChime(),
        previewAlerts: () => sound.previewAlerts(),
        notifier,
        outside: store.sky ? { now: describeSky(store.sky), live: !!store.sky.city } : undefined,
        renderer: host.rendererSettings,
      },
    });
  }
  function editProfile() {
    openCharacter(false, (p) => void (showMyProfile(p), net.send({ t: 'profile', name: p.name, color: p.color, look: p.look })));
  }
  return showSettings;
}
