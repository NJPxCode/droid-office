import { h, openModal, toast } from './dom';
import { toggle } from './kit';

export type StartBliss = (audio: HTMLAudioElement, soft: boolean, signal: AbortSignal) => Promise<() => void>;
const title = 'BLISS (WINDOWS XP)';

// Vite fingerprints the bundled track. A blob keeps scrubbing available even
// when the static file server doesn't support HTTP range requests.
async function recording(signal: AbortSignal) {
  const res = await fetch(new URL('../audio/bliss.mp3', import.meta.url), { signal });
  if (res.ok) return res.blob();
}

export function blissFeature(start: StartBliss, closeJukebox: () => void) {
  const controller = new AbortController();
  const soft = toggle({ id: 'bliss-soft', label: 'Reduced motion', checked: matchMedia('(prefers-reduced-motion: reduce)').matches });
  const status = h('p.note.warn', { role: 'status' });
  const play = h('button.btn.primary.bliss-play', { type: 'button', 'aria-describedby': 'bliss-notice' }, 'Play show');
  const el = h(
    'section.bliss-feature.stack.tight',
    { 'aria-label': 'Office concert' },
    h('div.bliss-poster', {}, h('div.bliss-record', {}, h('span.eyebrow', {}, 'Office concert'), h('strong', {}, title), h('span', {}, 'anabology · 3:01')), play),
    h('div.bliss-notice.row.between.wrap', {}, h('span', { id: 'bliss-notice' }, 'Flashing lights and moving camera'), soft),
    status,
  );
  play.addEventListener('click', async () => {
    if (play.disabled) return;
    play.disabled = true;
    play.textContent = 'Loading…';
    status.textContent = '';
    const source = await recording(controller.signal).catch(() => undefined);
    if (controller.signal.aborted) return;
    if (!source) {
      play.disabled = false;
      play.textContent = 'Retry';
      status.textContent = 'Couldn’t load the concert recording.';
      return;
    }
    closeJukebox();
    openShow(source, soft.input.checked, start);
  });
  return { el, dispose: () => controller.abort() };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

function openShow(source: Blob, soft: boolean, start: StartBliss) {
  const controller = new AbortController();
  const { signal } = controller;
  const url = URL.createObjectURL(source);
  const audio = h('audio', { preload: 'auto' });
  const loading = h('div.bliss-loading', { role: 'status' }, h('span.spinner'), 'Preparing the stage…');
  const pause = h('button.btn.icon.bliss-toggle', { type: 'button', 'aria-label': 'Play', 'aria-keyshortcuts': 'Space', disabled: true });
  const seek = h('input.bliss-seek', { type: 'range', min: 0, step: 0.01, value: 0, 'aria-label': 'Seek', 'aria-keyshortcuts': 'ArrowLeft ArrowRight', disabled: true });
  const time = h('span.bliss-time');
  const exit = h('button.btn.bliss-exit', { type: 'button', 'aria-label': 'Exit', 'aria-keyshortcuts': 'Escape' }, 'Exit', h('span.key', { 'aria-hidden': 'true' }, 'Esc'));
  const controls = h('div.bliss-controls', {}, pause, h('span.bliss-track', {}, title), seek, time, exit);
  const el = h('div.bliss-show', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: -1 }, audio, loading, controls);
  let stop: (() => void) | undefined;
  let timer = 0;
  const modal = openModal(el, {
    doing: 'Watching BLISS',
    backdropCloses: false,
    closeButton: false,
    onClose() {
      controller.abort();
      clearTimeout(timer);
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
      stop?.();
    },
  });
  modal.backdrop.classList.add('bliss-backdrop');
  el.focus({ preventScroll: true });
  function reveal() {
    clearTimeout(timer);
    el.classList.remove('idle');
    if (!audio.paused) timer = window.setTimeout(() => el.classList.add('idle'), 2200);
  }
  function syncTime() {
    if (!Number.isFinite(audio.duration)) return;
    seek.disabled = !stop;
    seek.max = String(audio.duration);
    seek.value = String(audio.currentTime);
    time.textContent = `${clock(audio.currentTime)} / ${clock(audio.duration)}`;
    seek.setAttribute('aria-valuetext', time.textContent);
  }
  function syncPlay() {
    const action = audio.paused ? 'Play' : 'Pause';
    pause.title = `${action} (Space)`;
    pause.setAttribute('aria-label', action);
    pause.classList.toggle('playing', !audio.paused);
    reveal();
  }
  function fail() {
    if (signal.aborted) return;
    modal.close();
    toast('Couldn’t play the BLISS show. Try opening it again from the jukebox.', 'warn');
  }
  function togglePlay() {
    if (!stop) return;
    if (!audio.paused) return audio.pause();
    void audio.play().catch((error) => {
      if (signal.aborted || error.name === 'AbortError') return;
      // Some browsers need a second gesture after preparing the 3D scene.
      if (error.name === 'NotAllowedError') return syncPlay();
      fail();
    });
  }
  exit.addEventListener('click', modal.close);
  pause.addEventListener('click', togglePlay);
  seek.addEventListener('input', () => {
    audio.currentTime = seek.valueAsNumber;
    syncTime();
    reveal();
  });
  for (const event of ['pointermove', 'pointerdown', 'pointerup', 'focusin']) el.addEventListener(event, reveal);
  window.addEventListener(
    'keydown',
    (event) => {
      if (modal.backdrop.nextElementSibling) return;
      reveal();
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.code === 'Space') {
        if (event.target instanceof HTMLButtonElement) return;
        event.preventDefault();
        if (!event.repeat) togglePlay();
      } else if (!seek.disabled && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')) {
        event.preventDefault();
        audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + (event.code === 'ArrowLeft' ? -5 : 5)));
        syncTime();
      }
    },
    { signal, capture: true },
  );
  audio.addEventListener('ended', modal.close, { signal });
  audio.addEventListener('error', fail, { signal });
  for (const event of ['play', 'pause']) audio.addEventListener(event, syncPlay, { signal });
  for (const event of ['durationchange', 'timeupdate']) audio.addEventListener(event, syncTime, { signal });
  audio.src = url;
  async function prepare() {
    const finish = await start(audio, soft, signal);
    if (signal.aborted) return finish();
    stop = finish;
    loading.remove();
    pause.disabled = false;
    syncTime();
    togglePlay();
  }
  void prepare().catch(fail);
}
