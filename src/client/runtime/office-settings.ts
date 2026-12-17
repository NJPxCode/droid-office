import type { Net } from '../net';
import { saveSettings, type Profile, type Settings } from '../state';
import { setGunSkin } from '../world/gun-finish';
import type { OfficeSound } from '../sound';
import type { DesktopNotifier } from '../notify';
import { openCharacter } from '../ui/character';
import { openSettings, type SettingsPane } from '../ui/settings';
import { toast } from '../ui/dom';
import { bindSettingsNavigation } from '../ui/settings/navigation';
export type OfficeSettingsHost = {
  net: Net;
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
  const { net, settings, sound, notifier, hireForWorktreeSetup, showMyProfile, applyGraphics, invalidateHint } = host;
  setGunSkin(settings.gunSkin);
  window.addEventListener('office:scale-failed', () => {
    settings.graphics.renderScale = 100;
    saveSettings(settings);
    applyGraphics();
    toast('MetalFX unavailable at this size. Restored native resolution.');
  });
  bindSettingsNavigation(net, showSettings);
  function showSettings(pane?: SettingsPane) {
    openSettings(net, {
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
        renderer: host.rendererSettings,
      },
    });
  }
  function editProfile() {
    openCharacter(false, (p) => void (showMyProfile(p), net.send({ t: 'profile', name: p.name, color: p.color, look: p.look })));
  }
  return showSettings;
}
