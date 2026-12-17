import type { ClientMsg, SkyState, Weather } from '../../../shared/protocol';
import { humanBytes } from '../../../shared/whiteboard/artifact-shared';
import { FPS_CAPS, LOOK_SENSITIVITY_MAX, LOOK_SENSITIVITY_MIN, LOOK_SENSITIVITY_STEP, OVERHEAD_STEP, RENDER_SCALES, normalizeLookSensitivity, normalizeOverhead, type FpsCap, type GraphicsSettings } from '../../graphics';
import { hasNativePresenter } from '../../native-bridge';
import type { Net } from '../../net';
import { GUN_SKINS } from '../../gun-skins';
import { askNotifyPermission, notifyPermission } from '../../notify';
import { store, type Sidearm } from '../../state';
import { h } from '../dom';
import { openHostUpdate } from '../host-update';
import { hotReloadSettings } from '../hot-reload';
import { confirmDialog } from '../prompt';
import { card, desc, group, radios, toggle, type OfficeSettings } from './helpers';
const SIDEARMS: [Sidearm, string, string][] = [
  ['wand', '🪄 Droid wand', 'Flick a spell at a worker to open its terminal; five spells on 1–5. A fully charged spell sends it home.'],
  ['magnum', '🔫 .44 Magnum', 'Fire at a worker to open its terminal. Hold for a charged shot that sends it home and deletes its worktree and branch.'],
];
export function officeDisplayRows(office: OfficeSettings) {
  let settings = office.settings;
  const { onChange, previewSound, previewAlerts, notifier, renderer } = office;
  const character = h('button.btn', { type: 'button' }, 'Change look & name');
  const sidearmNote = desc();
  const sidearm = radios<Sidearm>(
    'What 7 puts in your hand',
    SIDEARMS.map(([value, label]) => [value, label] as const),
    () => settings.sidearm,
    (value) => void ((settings = { ...settings, sidearm: value }), onChange(settings), paintSidearm()),
  );
  const finishes = h('div.magnum-finishes', { role: 'group', 'aria-label': 'Magnum finish' });
  const swatches = GUN_SKINS.map((skin) => {
    const tile = h('span.magnum-swatch', { 'aria-hidden': 'true' });
    for (const part of ['frame', 'steel', 'grip', 'accent'] as const) tile.style.setProperty(`--${part}`, skin[part]);
    const button = h(
      'button.chip',
      {
        type: 'button',
        onclick: () => {
          settings = { ...settings, gunSkin: skin.id };
          onChange(settings);
          paintFinish();
        },
      },
      tile,
      skin.label,
    );
    finishes.append(button);
    return button;
  });
  function paintFinish() {
    swatches.forEach((button, i) => {
      const on = settings.gunSkin === GUN_SKINS[i].id;
      button.setAttribute('aria-pressed', String(on));
      button.classList.toggle('on', on);
    });
  }
  const finishPicker = h('div.stack.tight', {}, h('span.magnum-title', {}, 'Magnum finish'), finishes);
  function paintSidearm() {
    sidearm.paint();
    sidearmNote.textContent = SIDEARMS.find(([value]) => value === settings.sidearm)?.[2] ?? '';
    finishPicker.classList.toggle('hidden', settings.sidearm !== 'magnum');
    paintFinish();
  }
  paintSidearm();
  const volumeRow = (label: string, level: 'volume' | 'music', muted: 'muted' | 'musicMuted', preview?: () => void) => {
    const slider = h('input', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': label });
    const pct = h('span.vol-pct');
    const mute = h('button.btn.sm', { type: 'button' });
    const row = h('div.volume', {}, mute, slider, pct);
    const paint = () => {
      const v = Math.round(settings[level] * 100);
      void ((slider.value = String(v)), slider.style.setProperty('--fill', `${v}%`), (pct.textContent = settings[muted] ? 'Muted' : `${v}%`), (mute.textContent = settings[muted] ? 'Unmute' : 'Mute'));
      void (mute.setAttribute('aria-pressed', String(settings[muted])), mute.classList.toggle('danger', settings[muted]), row.classList.toggle('muted', settings[muted]));
    };
    void (paint(), slider.addEventListener('input', () => void ((settings = { ...settings, [level]: Number(slider.value) / 100, [muted]: false }), onChange(settings), paint())));
    if (preview) slider.addEventListener('change', preview);
    return (
      mute.addEventListener('click', () => {
        void ((settings = { ...settings, [muted]: !settings[muted] }), onChange(settings), paint());
        if (!settings[muted]) preview?.();
      }),
      row
    );
  };
  const soundRow = volumeRow('Office sounds volume', 'volume', 'muted', previewSound);
  const musicRow = volumeRow('Jukebox volume', 'music', 'musicMuted');
  const alertMute = h('button.btn.sm', { type: 'button' });
  const alertPlay = h('button.btn.sm', { type: 'button' }, 'Play');
  const alertRow = h('div.row', {}, alertPlay, alertMute);
  const paintAlerts = () => {
    void ((alertMute.textContent = settings.alertsMuted ? 'Unmute' : 'Mute'), alertMute.setAttribute('aria-pressed', String(settings.alertsMuted)));
    void (alertMute.setAttribute('aria-label', settings.alertsMuted ? 'Unmute alert sounds' : 'Mute alert sounds'), alertMute.classList.toggle('danger', settings.alertsMuted));
    alertPlay.toggleAttribute('disabled', settings.alertsMuted);
  };
  void (paintAlerts(),
  alertMute.addEventListener('click', () => {
    void ((settings = { ...settings, alertsMuted: !settings.alertsMuted }), onChange(settings), paintAlerts());
    if (!settings.alertsMuted) previewAlerts();
  }));
  alertPlay.addEventListener('click', () => previewAlerts());
  const notifyRow = h('div.row');
  const notifyNote = desc();
  const notifyToggle = toggle(
    'Desktop notifications',
    () => notifyPermission() === 'granted' && settings.notify,
    (notify) => void ((settings = { ...settings, notify }), onChange(settings), paintNotify()),
  );
  const notifySample = h('button.btn.sm', { type: 'button', onclick: () => notifier.sample() }, 'Try one');
  const paintNotify = () => {
    const perm = notifyPermission();
    const on = perm === 'granted' && settings.notify;
    notifyRow.replaceChildren();
    if (perm === 'default')
      notifyRow.append(
        h(
          'button.btn.sm.primary',
          {
            type: 'button',
            onclick: async () => {
              if ((await askNotifyPermission()) === 'granted') void ((settings = { ...settings, notify: true }), onChange(settings), notifier.sample());
              paintNotify();
            },
          },
          'Turn on',
        ),
      );
    else if (perm === 'granted') {
      notifyToggle.paint();
      if (on) notifyRow.append(notifySample);
      notifyRow.append(notifyToggle.el);
    }
    notifyNote.textContent =
      perm === 'unsupported'
        ? 'This browser can’t show notifications from the office here. They need https or localhost (an SSH tunnel counts).'
        : perm === 'denied'
          ? 'Your browser blocks notifications from the office. Allow them in the site settings (left of the address), then open Settings again.'
          : 'When a worker needs you or finishes while you’re in another tab or app. Click one to jump to that worker’s terminal.';
  };
  paintNotify();
  const graphicsSet = (g: Partial<GraphicsSettings>) => void ((settings = { ...settings, graphics: { ...settings.graphics, ...g } }), onChange(settings), paintGraphics());
  const overhead = h('input', { type: 'range', min: 0, max: 100, step: OVERHEAD_STEP * 100, 'aria-label': 'Overhead lights' });
  const overheadValue = h('span.vol-pct');
  overhead.addEventListener('input', () => graphicsSet({ overhead: normalizeOverhead(Number(overhead.value) / 100) }));
  const overheadRow = h('div.volume', {}, overhead, overheadValue);
  const scale = radios(
    'Render scale',
    RENDER_SCALES.map((value) => [value, value === 100 ? 'Native' : `${value}%`] as const),
    () => settings.graphics.renderScale,
    (renderScale) => graphicsSet({ renderScale }),
  );
  const fpsCap = radios<FpsCap>(
    'Frame rate limit',
    FPS_CAPS.map((fps) => [fps, `${fps} FPS`] as const),
    () => settings.graphics.fpsCap,
    (fps) => graphicsSet({ fpsCap: fps }),
  );
  const stats = toggle(
    'Performance overlay',
    () => settings.graphics.stats,
    (on) => graphicsSet({ stats: on }),
  );
  const rawMouse = toggle(
    'Raw mouse input',
    () => settings.graphics.rawMouse,
    (on) => graphicsSet({ rawMouse: on }),
  );
  const lookMin = LOOK_SENSITIVITY_MIN * 100;
  const lookMax = LOOK_SENSITIVITY_MAX * 100;
  const look = h('input', { type: 'range', min: lookMin, max: lookMax, step: LOOK_SENSITIVITY_STEP * 100, 'aria-label': 'Look sensitivity' });
  const lookValue = h('span.vol-pct');
  look.addEventListener('input', () => graphicsSet({ lookSensitivity: normalizeLookSensitivity(Number(look.value) / 100) }));
  const lookRow = h('div.volume', {}, look, lookValue);
  const paintGraphics = () => {
    const g = settings.graphics;
    const lookPct = Math.round(g.lookSensitivity * 100);
    void ((look.value = String(lookPct)), look.style.setProperty('--fill', `${((lookPct - lookMin) / (lookMax - lookMin)) * 100}%`), (lookValue.textContent = `${g.lookSensitivity.toFixed(2)}×`));
    const level = `${Math.round(g.overhead * 100)}%`;
    void ((overhead.value = String(Math.round(g.overhead * 100))), overhead.style.setProperty('--fill', level), (overheadValue.textContent = level));
    void (scale.paint(), fpsCap.paint(), stats.paint(), rawMouse.paint());
  };
  const hdrNote = desc();
  const hdrToggle = toggle(
    'HDR',
    () => renderer?.hdr() ?? false,
    (on) => void (renderer?.setHdr(on), paintHdr()),
  );
  function paintHdr() {
    void (hdrToggle.paint(), (hdrNote.textContent = renderer?.hdrNote() || 'Highlights up to 4× brighter than white on an EDR display. Stays SDR where the display or browser can’t.'));
  }
  const onHdrStatus = () => paintHdr();
  void (window.addEventListener('office:hdr', onHdrStatus), window.addEventListener('office:scale-failed', paintGraphics), paintGraphics(), paintHdr());
  return {
    character,
    you: [
      group('Profile', card('Your character', { desc: desc('How you look and the name above your head.'), control: character })),
      group(
        'Controls',
        card('What 7 puts in your hand', { desc: sidearmNote, control: sidearm.row, below: [finishPicker] }),
        card('Look sensitivity', { desc: desc('How far the view turns for the same mouse movement. 1× is the office’s own speed.'), control: lookRow }),
        card('Raw mouse input', { desc: desc('Skips macOS pointer acceleration, so the same hand movement always turns the view the same amount. Applies the next time the office captures the mouse.'), control: rawMouse.el }),
      ),
    ],
    sound: [
      group(
        'Volume',
        card('Office sounds', { desc: desc('Typing, thunder and the rest of the room. Muting it silences alerts too.'), control: soundRow }),
        card('Jukebox', { desc: desc('Your own volume; the music is louder near the jukebox.'), control: musicRow }),
      ),
      group('Alerts', card('Alert sounds', { desc: desc('A short tone when a worker needs you, finishes, or its tests fail.'), control: alertRow }), card('Desktop notifications', { desc: notifyNote, control: notifyRow })),
    ],
    graphics: [
      group(
        'Quality',
        ...(hasNativePresenter() ? [card('Render scale', { desc: desc('MetalFX upscales the 3D room at lower settings. Text, menus and terminals stay at native resolution.'), control: scale.row })] : []),
        card('HDR', { desc: hdrNote, control: hdrToggle.el }),
      ),
      group(
        'Performance',
        card('Frame rate limit', { desc: desc('The most frames a second while something moves; 40, 60 and 120 fit a 120 Hz display evenly. A still office idles lower.'), control: fpsCap.row }),
        card('Performance overlay', { desc: desc('Bottom right: frame rate and pacing, GPU time and load, and the render resolution.'), control: stats.el }),
      ),
      group('Lighting', card('Overhead lights', { desc: desc('How bright the ceiling lights are. At 0% the moon, the screens and the bounce light are all that light the room.'), control: overheadRow })),
    ],
    dispose: () => void (window.removeEventListener('office:hdr', onHdrStatus), window.removeEventListener('office:scale-failed', paintGraphics)),
  };
}
const WEATHER: Record<Weather, [string, string]> = { clear: ['🌙', 'Clear'], cloudy: ['☁️', 'Cloudy'], rain: ['🌧️', 'Rain'], storm: ['⛈️', 'Thunderstorm'], snow: ['🌨️', 'Snow'], fog: ['🌫️', 'Fog'] };
function outsideCard(sky: SkyState) {
  const [icon, label] = WEATHER[sky.weather];
  const time = new Date(Date.now() + sky.utcOffset * 60_000).toLocaleTimeString([], { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  const where = sky.city ? ` · ${sky.city}${sky.temp !== undefined ? `, ${sky.temp} °C` : ''}` : '';
  return card('Outside', {
    desc: desc(sky.city ? 'The office’s clock, and the live weather where it is.' : 'The office’s clock, and made-up weather. Start the office with --city for a real forecast.'),
    control: h('span.outside-now', {}, h('span.outside-icon', { 'aria-hidden': 'true' }, icon), h('span', {}, `${label} · ${time} office time${where}`)),
  });
}
function telemetryCard(net: Net) {
  let busy = false;
  let failure = '';
  const status = h('span.list-meta');
  const path = h('code.list-meta');
  const note = h('div.setting-note.bad', { role: 'alert' });
  const toggleOn = toggle(
    'Local telemetry',
    () => !!store.telemetry?.on,
    (on) => void request({ t: 'telemetry.set', on }),
  );
  toggleOn.el.input.dataset.tel = 'telemetry.toggle';
  const open = h('button.btn.sm', { type: 'button', 'data-tel': 'telemetry.open', onclick: () => void request({ t: 'telemetry.open' }) }, 'Open folder');
  const remove = h(
    'button.btn.sm.ghost',
    {
      type: 'button',
      'data-tel': 'telemetry.delete',
      onclick: () =>
        confirmDialog('Delete all telemetry?', 'This stops recording and permanently deletes the local event logs. Worker sessions and transcripts stay intact.', 'Delete all', () => void request({ t: 'telemetry.delete' }), 'cancel'),
    },
    'Delete all…',
  );
  async function request(msg: Extract<ClientMsg, { t: 'telemetry.set' | 'telemetry.open' | 'telemetry.delete' }>) {
    busy = true;
    failure = '';
    paint();
    const result = await net.request(msg);
    busy = false;
    failure = result.error ?? '';
    paint();
  }
  function paint() {
    const state = store.telemetry;
    const unavailable = !store.localOwner || busy || !net.up || !state;
    toggleOn.paint();
    toggleOn.el.input.disabled = unavailable || !!state?.locked;
    open.disabled = unavailable || !state?.bytes;
    remove.disabled = open.disabled || !!(state?.on && state.locked);
    path.textContent = path.title = state?.path ?? '';
    status.textContent =
      state && net.up
        ? [state.on ? 'On' : 'Off', humanBytes(state.bytes), state.oldest ? `Oldest event: ${new Date(state.oldest).toLocaleString()}` : 'No events yet', state.locked && 'Set by DROID_OFFICE_TELEMETRY'].filter(Boolean).join(' · ')
        : 'Waiting for the office…';
    note.textContent = failure || state?.error || '';
    note.classList.toggle('hidden', !note.textContent);
  }
  paint();
  const off = store.on('telemetry', paint);
  const connection = net.onStatus(paint);
  return {
    row: card('Local telemetry', {
      desc: desc('Record clicks, chat, Shell input, tool calls and errors locally for up to 21 days or 512 MB. Droid prompts stay in Factory sessions. Calls without a session include arguments and results.'),
      control: toggleOn.el,
      below: [h('div.stack.tight', {}, status, path), store.localOwner ? h('div.row.wrap', {}, open, remove) : desc('Manage recording and files on the computer running the office.'), note],
    }),
    dispose: () => void (off(), connection()),
  };
}
export function officeFloorsRows(net: Net) {
  const dirInput = h('input.input', { type: 'text', placeholder: '~/Workspace', 'aria-label': 'Workspace folder', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const dirSave = h('button.btn', { type: 'button' }, 'Save');
  const dirDefault = h('button.btn.ghost', { type: 'button' }, 'Use the default');
  const dirRow = h('div.row.wrap', {}, h('div.input-group.grow', {}, dirInput, dirSave), dirDefault);
  const dirNote = desc();
  const paintDir = () => {
    const { dir, custom } = store.projectsDir;
    void ((dirInput.value = dir), dirDefault.classList.toggle('hidden', !custom));
    dirNote.textContent = 'The elevator lists git projects in this folder (up to four levels deep), opens your pick where it is, and clones pasted GitHub or GitLab URLs here.';
  };
  paintDir();
  const saveDir = () => {
    const dir = dirInput.value.trim();
    if (!dir) return dirInput.focus();
    if (dir !== store.projectsDir.dir) net.send({ t: 'floor.projectsDir', dir });
  };
  void (dirSave.addEventListener('click', saveDir),
  dirInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveDir();
  }));
  dirDefault.addEventListener('click', () => net.send({ t: 'floor.projectsDir', dir: '' }));
  const offDir = store.on('projectsDir', paintDir);
  const telemetry = telemetryCard(net);
  const reload = store.localOwner ? hotReloadSettings() : undefined;
  return {
    groups: [
      group(null, card('Workspace folder', { desc: dirNote, below: [dirRow] }), ...(store.sky ? [outsideCard(store.sky)] : [])),
      group(
        'App',
        card('Host desktop app', { desc: desc('Check for a signed update to the Mac app. Workers keep running while it restarts.'), control: h('button.btn', { type: 'button', onclick: openHostUpdate }, 'Check for updates…') }),
        telemetry.row,
        card('Source hot reload', reload ? { desc: reload.note, below: [reload.element] } : { desc: desc('Manage source builds on the computer running the office.') }),
      ),
    ],
    dispose: () => void (offDir(), telemetry.dispose(), reload?.dispose()),
  };
}
