import { STREAM } from '../../shared/jukebox';
import { JUKEBOX } from '../../shared/layout';
import { soundCloudUrl } from '../../shared/soundcloud';
import { TunePlayer } from '../music';
import { SoundCloudPlayer } from '../ui/soundcloud';
import type { JukeboxPlay, Listener } from './types';
export const [MUSIC_REF, MUSIC_ROLLOFF] = [2.5, 1.3];
export type JukeboxSlots = { jukebox: JukeboxPlay | null; tune: TunePlayer | null; stream: HTMLAudioElement | null; soundcloud: SoundCloudPlayer | null; musicTimer: number; musicCutoff: number };
const jukeboxDistance = (l: Listener) => Math.hypot(l.x - JUKEBOX.x, l.y - JUKEBOX.y, l.z - JUKEBOX.z);
const jukeboxAt = (play: JukeboxPlay | null) => (play ? Math.max(0, (performance.now() - play.since) / 1000) : 0);
export const seekJukeboxStream = (a: HTMLAudioElement, play: JukeboxPlay | null) => {
  if (Number.isFinite(a.duration) && a.duration > 0) a.currentTime = jukeboxAt(play) % a.duration;
};
export const jukeboxBeat = (s: JukeboxSlots): number => (s.tune ? s.tune.beat(jukeboxAt(s.jukebox)) : s.soundcloud?.playing || (s.stream && !s.stream.paused) ? 0.35 + 0.25 * Math.sin(performance.now() / 320) : 0);
export function updateStreamAttenuation(slots: JukeboxSlots, listener: Listener, gain: number) {
  if (!slots.stream && !slots.soundcloud) return;
  const d = Math.max(MUSIC_REF, jukeboxDistance(listener));
  const v = Math.min(1, gain * (MUSIC_REF / (MUSIC_REF + MUSIC_ROLLOFF * (d - MUSIC_REF))));
  if (slots.stream) slots.stream.volume = v;
  slots.soundcloud?.setVolume(v);
}
export function updateJukeboxSpatial(slots: JukeboxSlots, listener: Listener, musicTone: BiquadFilterNode, gain: number, now: number) {
  const d = jukeboxDistance(listener);
  const cutoff = d < 5 ? 16000 : Math.max(1600, 16000 * (5 / d) ** 1.5);
  if (Math.abs(cutoff - slots.musicCutoff) > slots.musicCutoff * 0.02) musicTone.frequency.setTargetAtTime((slots.musicCutoff = cutoff), now, 0.1);
  updateStreamAttenuation(slots, listener, gain);
}
export function applyJukeboxPlayback(ctx: AudioContext, musicIn: PannerNode, slots: JukeboxSlots, listener: Listener, gain: number, count: (what: string) => void, onError: (text: string) => void, changed = false) {
  if (!changed && (slots.tune || slots.stream || slots.soundcloud)) return;
  void (slots.tune?.stop(), slots.soundcloud?.dispose());
  if (slots.stream) void (slots.stream.pause(), slots.stream.removeAttribute('src'), slots.stream.load());
  void (([slots.tune, slots.soundcloud, slots.stream] = [null, null, null]), clearInterval(slots.musicTimer));
  const j = slots.jukebox;
  if (!j) return;
  if (j.track === STREAM && j.url) {
    const sc = soundCloudUrl(j.url);
    if (sc) return (slots.soundcloud = new SoundCloudPlayer(sc, onError)), updateStreamAttenuation(slots, listener, gain), count('soundcloud');
    const a = Object.assign(new Audio(), { preload: 'auto', loop: true, src: j.url });
    void (a.addEventListener('loadedmetadata', () => seekJukeboxStream(a, slots.jukebox)),
    a.addEventListener('error', () => {
      if (slots.stream === a) onError("📻 The jukebox can't play that stream in your browser");
    }));
    return (slots.stream = a), updateStreamAttenuation(slots, listener, gain), void a.play().catch(() => {}), count('stream');
  }
  const tune = (slots.tune = new TunePlayer(ctx, musicIn, j.track));
  count('tune');
  const tick = () => tune.tick(jukeboxAt(slots.jukebox));
  void (tick(), (slots.musicTimer = window.setInterval(tick, 150)));
}
