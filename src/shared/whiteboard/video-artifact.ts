import { FACTORY_ROTOR_INLINE_SVG } from '../svg/factory-rotor.js';
import { COLLAPSE_ICON_SVG, DOWNLOAD_ICON_SVG, EXPAND_ICON_SVG, PLAY_ICON_SVG } from '../svg/whiteboard-icons.js';
import type { DesignTheme } from '../whiteboard-design.js';
import { FACTORY_ARTIFACT_CSS } from './artifact-css.js';
import { escapeHtml, humanBytes, safeDownloadName, type TimecodePart, type VideoArtifactOptions } from './artifact-shared.js';

/** Formats a media position in seconds as a comment-ready `@MM:SS.T` (or `@H:MM:SS.T`) timestamp. */
export function formatMediaTimestamp(seconds: number): string {
  const totalTenths = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 10) : 0;
  const tenth = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `@${h}:${mm}:${ss}.${tenth}` : `@${mm}:${ss}.${tenth}`;
}

/**
 * Splits a comment message into plain text and video timecode tokens (`@12.5s`, `00:14`, `01:23.4`, `1:02:03`)
 * so comments on video cards get one-click timestamp seek chips without matching ratios like `16:9`.
 */
export function parseTimecodeTokens(text: string): TimecodePart[] {
  const re = /(^|[\s([{"'])(?:@(\d+(?:\.\d+)?)s\b|@?(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d(?:\.\d)?)\b)/g;
  const out: TimecodePart[] = [];
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const prefix = m[1] ?? '';
    const start = m.index + prefix.length;
    const token = m[0].slice(prefix.length);
    let seconds: number;
    if (m[2] !== undefined) seconds = Number(m[2]);
    else {
      const h = m[3] ? Number(m[3]) : 0;
      const min = Number(m[4]);
      const sec = Number(m[5]);
      seconds = h * 3600 + min * 60 + sec;
    }
    if (!Number.isFinite(seconds) || seconds < 0) continue;
    if (start > last) out.push({ kind: 'text', text: text.slice(last, start) });
    out.push({ kind: 'timecode', text: token, seconds });
    last = start + token.length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out.length ? out : [{ kind: 'text', text }];
}

/**
 * Renders a dedicated 1280px Factory Video artifact with frame-accurate scrubbing, speed controls,
 * built-in cinema full screen, timestamp pinning, comment-timestamp seek integration, and crash-free headless PNG rendering.
 */
export function renderVideoArtifact(opts: VideoArtifactOptions): string {
  const theme: DesignTheme = opts.theme === 'light' ? 'light' : 'dark';
  const ext = opts.videoMime.split('/')[1]?.toUpperCase().replace('QUICKTIME', 'MOV') || 'VIDEO';
  const fileExt = opts.videoSrc.split('.').pop()?.toLowerCase() || ext.toLowerCase();
  const dlName = safeDownloadName(opts.title, 'video', fileExt);
  const metaLabel = [ext, humanBytes(opts.sizeBytes)].filter(Boolean).join(' · ');
  const posterAttr = opts.posterSrc ? ` poster="${escapeHtml(opts.posterSrc)}"` : '';
  const captionHtml = opts.caption?.trim() ? `<p class="vid-caption" data-wb-id="caption">${escapeHtml(opts.caption.trim())}</p>` : '';

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(opts.title)}</title>
<style>
${FACTORY_ARTIFACT_CSS}
main { max-width: 1200px; width: 100%; margin: 0 auto; padding: 28px 40px 48px; display: flex; flex-direction: column; gap: 18px; }
.vid-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
h1 { margin: 0; font-size: 22px; font-weight: 500; letter-spacing: -0.015em; }
.vid-caption { margin: 0; color: var(--text-secondary); white-space: pre-wrap; max-width: 90ch; }
.vid-player { display: flex; flex-direction: column; gap: 12px; width: 100%; }
.vid-stage {
  position: relative;
  width: 100%;
  background: transparent;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  overflow: hidden;
  cursor: pointer;
}
[data-wb-mode="markup"] .vid-stage { cursor: inherit; }
video, .vid-poster-only {
  display: block;
  width: 100%;
  max-height: 720px;
  margin: 0 auto;
  background: #020202;
  object-fit: contain;
  outline: none;
}
video:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.vid-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  transition: opacity var(--dur) var(--ease);
}
.vid-overlay.hidden { opacity: 0; }
.vid-overlay-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: var(--radius);
  background: rgba(2, 2, 2, 0.86);
  color: #eeeeee;
  font: 600 11px/1 var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.vid-stage:hover .vid-overlay-pill { border-color: var(--accent); color: var(--accent-bright); }
.vid-slate {
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 460px;
  padding: 40px;
  color: #eeeeee;
  background: #060606;
  text-align: center;
  cursor: default;
}
.vid-slate .wb-rotor { width: 36px; height: 36px; }
.vid-slate-note { max-width: 52ch; color: #8c8c8c; font-size: 13px; }
.vid-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface);
  flex-wrap: wrap;
  transition: opacity var(--dur) var(--ease);
}
.vid-scrub-wrap {
  position: relative;
  flex: 1;
  min-width: 160px;
  display: flex;
  align-items: center;
}
.vid-scrub {
  width: 100%;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
.vid-hover-time {
  position: absolute;
  bottom: calc(100% + 8px);
  transform: translateX(-50%);
  padding: 3px 6px;
  border: 1px solid var(--border-strong);
  border-radius: 2px;
  background: var(--surface-raised);
  color: var(--text);
  font: 600 10px/1 var(--font-mono);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  opacity: 0;
  transition: opacity 100ms var(--ease);
  white-space: nowrap;
}
.vid-scrub-wrap:hover .vid-hover-time.ready { opacity: 1; }
.vid-time {
  font: 600 11px/1 var(--font-mono);
  color: var(--text);
  font-variant-numeric: tabular-nums;
  min-width: 112px;
  text-align: center;
}
.vid-player:fullscreen, .vid-player:-webkit-full-screen {
  width: 100vw;
  height: 100vh;
  gap: 0;
  padding: 0;
  background: #020202;
  justify-content: space-between;
}
.vid-player:fullscreen .vid-stage, .vid-player:-webkit-full-screen .vid-stage {
  flex: 1;
  min-height: 0;
  border: 0;
  border-radius: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.vid-player:fullscreen video, .vid-player:-webkit-full-screen video {
  max-height: 100%;
  width: 100%;
  height: 100%;
}
.vid-player:fullscreen .vid-controls, .vid-player:-webkit-full-screen .vid-controls {
  border: 0;
  border-top: 1px solid var(--border-strong);
  border-radius: 0;
  padding: 12px 20px;
  background: var(--surface);
}
.vid-player.fs-idle .vid-stage { cursor: none; }
.vid-player.fs-idle .vid-controls { opacity: 0; pointer-events: none; }
[data-wv="true"] #v-dl, [data-wv="true"] #v-slate-dl { display: none; }
[data-rendering="true"] .vid-controls, [data-rendering="true"] .vid-overlay, [data-rendering="true"] #v-slate-dl { display: none !important; }
</style>
</head>
<body>
<div class="wb-shell">
  <header class="wb-band" data-wb-id="header">
    <div class="wb-band-left">
      <span class="wb-rotor">${FACTORY_ROTOR_INLINE_SVG}</span>
      <span class="wb-eyebrow"><span class="wb-idx">01</span> VIDEO ARTIFACT</span>
    </div>
    <span id="vid-meta" class="wb-badge accent">${escapeHtml(metaLabel)}</span>
  </header>
  <main>
    <div class="vid-head" data-wb-id="title">
      <h1>${escapeHtml(opts.title)}</h1>
    </div>
    ${captionHtml}
    <div id="vid-player" class="vid-player">
      <div class="vid-stage" data-wb-id="video">
        <video id="wb-video" tabindex="0"${posterAttr} playsinline preload="metadata"></video>
        <div id="vid-overlay" class="vid-overlay" aria-hidden="true">
          <span class="vid-overlay-pill">${PLAY_ICON_SVG}<span id="vid-overlay-label">PLAY</span></span>
        </div>
        <div id="wb-slate" class="vid-slate">
          <span class="wb-rotor">${FACTORY_ROTOR_INLINE_SVG}</span>
          <div class="wb-eyebrow"><span class="wb-idx">VIDEO</span> ${escapeHtml(metaLabel)}</div>
          <div>${escapeHtml(opts.title)}</div>
          <div id="vid-slate-note" class="vid-slate-note"></div>
          <a id="v-slate-dl" class="wb-btn sm primary" href="${escapeHtml(opts.videoSrc)}" download="${escapeHtml(dlName)}" data-wb-ignore>DOWNLOAD VIDEO →</a>
        </div>
      </div>
      <div class="vid-controls" data-wb-id="controls">
        <button type="button" id="v-play" class="wb-btn sm primary" title="Play or pause (Space or K)" data-wb-ignore>PLAY →</button>
        <button type="button" id="v-prev" class="wb-btn sm" title="Previous frame (,)" data-wb-ignore>-1F</button>
        <button type="button" id="v-next" class="wb-btn sm" title="Next frame (.)" data-wb-ignore>+1F</button>
        <div id="v-scrub-wrap" class="vid-scrub-wrap">
          <input type="range" id="v-scrub" class="vid-scrub" min="0" max="1000" value="0" step="0.1" aria-label="Seek timeline" data-wb-ignore>
          <span id="v-hover-time" class="vid-hover-time" aria-hidden="true">00:00.0</span>
        </div>
        <span id="v-time" class="vid-time">00:00.0 / 00:00.0</span>
        <button type="button" id="v-rate" class="wb-btn sm" title="Playback speed" data-wb-ignore>1×</button>
        <button type="button" id="v-loop" class="wb-btn sm" aria-pressed="false" title="Toggle loop" data-wb-ignore>LOOP</button>
        <button type="button" id="v-mute" class="wb-btn sm" aria-pressed="false" title="Toggle mute" data-wb-ignore>SOUND</button>
        <button type="button" id="v-pin" class="wb-btn sm" title="Copy current @timecode for a comment and save it to card state" data-wb-ignore>PIN @TIME</button>
        <a id="v-dl" class="wb-btn sm" href="${escapeHtml(opts.videoSrc)}" download="${escapeHtml(dlName)}" title="Download video file" aria-label="Download video" data-wb-ignore>${DOWNLOAD_ICON_SVG}</a>
        <button type="button" id="v-fs" class="wb-btn sm" aria-pressed="false" aria-label="Full screen video" title="Full screen video (double-click video)" data-wb-ignore>${EXPAND_ICON_SVG}<span>FULL</span></button>
      </div>
    </div>
  </main>
</div>
<script>
(function () {
  var SRC = ${JSON.stringify(opts.videoSrc)};
  var POSTER = ${JSON.stringify(opts.posterSrc ?? '')};
  var BASE_META = ${JSON.stringify(metaLabel)};
  var EXPAND_SVG = ${JSON.stringify(EXPAND_ICON_SVG)};
  var COLLAPSE_SVG = ${JSON.stringify(COLLAPSE_ICON_SVG)};
  if (/\\bwv\\b/i.test(navigator.userAgent || '')) document.documentElement.setAttribute('data-wv', 'true');

  var player = document.getElementById('vid-player');
  var video = document.getElementById('wb-video');
  var overlay = document.getElementById('vid-overlay');
  var overlayLabel = document.getElementById('vid-overlay-label');
  var slate = document.getElementById('wb-slate');
  var slateNote = document.getElementById('vid-slate-note');
  var metaBadge = document.getElementById('vid-meta');
  var controlsEl = player && player.querySelector('.vid-controls');
  var playBtn = document.getElementById('v-play');
  var prevBtn = document.getElementById('v-prev');
  var nextBtn = document.getElementById('v-next');
  var scrubWrap = document.getElementById('v-scrub-wrap');
  var scrub = document.getElementById('v-scrub');
  var hoverTime = document.getElementById('v-hover-time');
  var timeEl = document.getElementById('v-time');
  var rateBtn = document.getElementById('v-rate');
  var loopBtn = document.getElementById('v-loop');
  var muteBtn = document.getElementById('v-mute');
  var pinBtn = document.getElementById('v-pin');
  var fsBtn = document.getElementById('v-fs');
  var rates = [0.5, 1, 1.25, 1.5, 2];
  var rateIdx = 1;
  var scrubbing = false;
  var booted = false;
  var fsIdleTimer = 0;
  var hoveringControls = false;

  function fmt(sec) {
    var totalTenths = isFinite(sec) && sec > 0 ? Math.round(sec * 10) : 0;
    var tenth = totalTenths % 10;
    var totalSec = Math.floor(totalTenths / 10);
    var h = Math.floor(totalSec / 3600);
    var m = Math.floor((totalSec % 3600) / 60);
    var s = totalSec % 60;
    var mm = m < 10 ? '0' + m : String(m);
    var ss = s < 10 ? '0' + s : String(s);
    return (h > 0 ? h + ':' : '') + mm + ':' + ss + '.' + tenth;
  }

  function isFs() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function wakeFs() {
    clearTimeout(fsIdleTimer);
    if (!player) return;
    player.classList.remove('fs-idle');
    if (isFs() && !video.paused && !video.ended && !hoveringControls && !scrubbing) {
      fsIdleTimer = setTimeout(function () {
        if (isFs() && !video.paused && !video.ended && !hoveringControls && !scrubbing) player.classList.add('fs-idle');
      }, 2500);
    }
  }

  function syncFs() {
    var on = isFs();
    if (hoverTime) hoverTime.classList.remove('ready');
    if (fsBtn) {
      fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      fsBtn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen video');
      fsBtn.title = on ? 'Exit full screen (F or Esc)' : 'Full screen video (double-click video)';
      fsBtn.innerHTML = (on ? COLLAPSE_SVG : EXPAND_SVG) + '<span>' + (on ? 'EXIT' : 'FULL') + '</span>';
    }
    wakeFs();
  }

  function callFs(fn, onFail) {
    try {
      var p = fn();
      if (p && typeof p.catch === 'function') p.catch(onFail || function () {});
    } catch (err) {
      if (onFail) onFail();
    }
  }

  function toggleFs() {
    if (isFs()) {
      if (document.exitFullscreen) callFs(function () { return document.exitFullscreen(); });
      else if (document.webkitExitFullscreen) callFs(function () { return document.webkitExitFullscreen(); });
      return;
    }
    var enterVideoFallback = function () {
      if (video.requestFullscreen) callFs(function () { return video.requestFullscreen(); });
      else if (video.webkitEnterFullscreen) callFs(function () { return video.webkitEnterFullscreen(); });
    };
    if (player && player.requestFullscreen) {
      callFs(function () { return player.requestFullscreen({ navigationUI: 'hide' }); }, function () {
        callFs(function () { return player.requestFullscreen(); }, enterVideoFallback);
      });
    } else if (player && player.webkitRequestFullscreen) {
      callFs(function () { return player.webkitRequestFullscreen(); }, enterVideoFallback);
    } else {
      enterVideoFallback();
    }
  }

  function syncUi() {
    var cur = video.currentTime || 0;
    var dur = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    timeEl.textContent = fmt(cur) + ' / ' + fmt(dur);
    if (!scrubbing && dur > 0) scrub.value = String(Math.round((cur / dur) * 10000) / 10);
    playBtn.textContent = video.paused ? (video.ended ? 'REPLAY →' : 'PLAY →') : 'PAUSE';
    loopBtn.setAttribute('aria-pressed', video.loop ? 'true' : 'false');
    muteBtn.setAttribute('aria-pressed', video.muted ? 'true' : 'false');
    muteBtn.textContent = video.muted ? 'MUTED' : 'SOUND';
    if (overlay) {
      var showOverlay = video.paused && (cur < 0.05 || video.ended) && slate.style.display !== 'flex';
      overlay.classList.toggle('hidden', !showOverlay);
      if (overlayLabel) overlayLabel.textContent = video.ended ? 'REPLAY' : 'PLAY';
    }
    if (metaBadge && video.videoWidth > 0 && video.videoHeight > 0) {
      var parts = [video.videoWidth + '×' + video.videoHeight];
      if (dur > 0) parts.push(fmt(dur));
      if (BASE_META) parts.push(BASE_META);
      metaBadge.textContent = parts.join(' · ');
    }
    wakeFs();
  }

  function togglePlay() {
    if (video.paused) video.play().catch(function () {});
    else video.pause();
  }

  function stepFrame(dir) {
    video.pause();
    var dur = isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
    video.currentTime = Math.max(0, Math.min(dur, (video.currentTime || 0) + dir * (1 / 30)));
    syncUi();
  }

  function seekBy(delta) {
    var dur = isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
    video.currentTime = Math.max(0, Math.min(dur, (video.currentTime || 0) + delta));
    syncUi();
  }

  function bootLive() {
    if (booted) return;
    booted = true;
    video.src = SRC;
    video.controls = false;
    video.addEventListener('error', function () {
      video.style.display = 'none';
      if (overlay) overlay.classList.add('hidden');
      if (slateNote) slateNote.textContent = 'This browser could not decode this video format directly. Download the file to play it locally.';
      slate.style.display = 'flex';
    }, { once: true });
    if (fsBtn && !document.fullscreenEnabled && !document.webkitFullscreenEnabled && !video.webkitSupportsFullscreen) {
      fsBtn.disabled = true;
      fsBtn.title = 'Full screen is not available in this view';
    }
  }

  function bootRender() {
    if (booted) return;
    booted = true;
    document.documentElement.setAttribute('data-rendering', 'true');
    if (POSTER) {
      var img = document.createElement('img');
      img.className = 'vid-poster-only';
      img.src = POSTER;
      img.alt = '';
      video.replaceWith(img);
      return;
    }
    video.muted = true;
    video.src = SRC;
    var fallback = setTimeout(function () {
      if (video.readyState < 2) {
        video.removeAttribute('src');
        video.load();
        video.style.display = 'none';
        slate.style.display = 'flex';
      }
    }, 1500);
    video.addEventListener('loadeddata', function () {
      clearTimeout(fallback);
      try { video.currentTime = Math.min(0.05, (video.duration || 0) * 0.1); } catch (e) {}
    }, { once: true });
    video.addEventListener('error', function () {
      clearTimeout(fallback);
      video.style.display = 'none';
      slate.style.display = 'flex';
    }, { once: true });
  }

  video.addEventListener('click', function () {
    if (document.documentElement.getAttribute('data-wb-mode') === 'markup') return;
    togglePlay();
  });
  video.addEventListener('dblclick', function (e) {
    if (document.documentElement.getAttribute('data-wb-mode') === 'markup') return;
    e.preventDefault();
    toggleFs();
  });
  playBtn.addEventListener('click', togglePlay);
  prevBtn.addEventListener('click', function () { stepFrame(-1); });
  nextBtn.addEventListener('click', function () { stepFrame(1); });

  scrub.addEventListener('input', function () {
    scrubbing = true;
    var dur = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (dur > 0) video.currentTime = (Number(scrub.value) / 1000) * dur;
    syncUi();
  });
  var endScrub = function () { scrubbing = false; wakeFs(); };
  ['change', 'pointerup', 'pointercancel', 'blur'].forEach(function (ev) {
    scrub.addEventListener(ev, endScrub);
  });
  if (scrubWrap && hoverTime) {
    scrubWrap.addEventListener('pointermove', function (e) {
      var dur = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (!dur) {
        hoverTime.classList.remove('ready');
        return;
      }
      var r = scrub.getBoundingClientRect();
      if (r.width <= 0) return;
      var ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      hoverTime.textContent = fmt(ratio * dur);
      hoverTime.style.left = (ratio * 100) + '%';
      hoverTime.classList.add('ready');
    });
    scrubWrap.addEventListener('pointerleave', function () {
      hoverTime.classList.remove('ready');
    });
  }

  rateBtn.addEventListener('click', function () {
    rateIdx = (rateIdx + 1) % rates.length;
    video.playbackRate = rates[rateIdx];
    rateBtn.textContent = rates[rateIdx] + '×';
    rateBtn.setAttribute('aria-pressed', rates[rateIdx] !== 1 ? 'true' : 'false');
  });
  loopBtn.addEventListener('click', function () {
    video.loop = !video.loop;
    syncUi();
  });
  muteBtn.addEventListener('click', function () {
    video.muted = !video.muted;
    syncUi();
  });
  pinBtn.addEventListener('click', function () {
    video.pause();
    var sec = Math.round((video.currentTime || 0) * 10) / 10;
    var stamp = '@' + fmt(sec);
    if (window.whiteboard && !window.whiteboard.rendering) {
      window.whiteboard.state.set('selectedTime', { seconds: sec, timecode: stamp });
    }
    if (navigator.clipboard) navigator.clipboard.writeText(stamp).catch(function () {});
    pinBtn.textContent = 'COPIED ' + stamp;
    setTimeout(function () { pinBtn.textContent = 'PIN @TIME'; }, 1400);
  });
  if (fsBtn) fsBtn.addEventListener('click', toggleFs);

  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  if (player) {
    ['pointermove', 'pointerdown'].forEach(function (ev) { player.addEventListener(ev, wakeFs); });
  }
  if (controlsEl) {
    controlsEl.addEventListener('pointerenter', function () { hoveringControls = true; wakeFs(); });
    controlsEl.addEventListener('pointerleave', function () { hoveringControls = false; wakeFs(); });
  }

  window.addEventListener('keydown', function (e) {
    if (document.documentElement.getAttribute('data-rendering') === 'true') return;
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && t.closest && t.closest('input:not([type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    var fs = isFs();
    var onRange = t === scrub;
    var onControl = t && t.closest && t.closest('button, a');
    var k = e.key;
    if (e.code === 'Space' && (fs || t === video) && !onControl && !onRange) {
      e.preventDefault();
      togglePlay();
    } else if (k === 'k' || k === 'K') {
      e.preventDefault();
      togglePlay();
    } else if ((k === 'Escape' || k === 'f' || k === 'F') && !e.repeat && fs) {
      e.preventDefault();
      e.stopPropagation();
      toggleFs();
    } else if ((k === 'm' || k === 'M') && !e.repeat && fs) {
      e.preventDefault();
      e.stopPropagation();
      video.muted = !video.muted;
      syncUi();
    } else if (k === ',') {
      e.preventDefault();
      stepFrame(-1);
    } else if (k === '.') {
      e.preventDefault();
      stepFrame(1);
    } else if (k === 'j' || k === 'J' || (k === 'ArrowLeft' && !onRange)) {
      e.preventDefault();
      seekBy(-5);
    } else if (k === 'l' || k === 'L' || (k === 'ArrowRight' && !onRange)) {
      e.preventDefault();
      seekBy(5);
    }
    if (fs) wakeFs();
  });

  ['loadedmetadata', 'timeupdate', 'play', 'pause', 'ended', 'volumechange'].forEach(function (ev) {
    video.addEventListener(ev, syncUi);
  });

  if (window.whiteboard) {
    window.whiteboard.on('ready', function (wb) {
      if (wb.rendering) bootRender();
      else bootLive();
    });
    window.whiteboard.on('seek', function () {
      syncUi();
    });
    setTimeout(function () { if (!booted) bootLive(); }, 300);
  } else {
    bootLive();
  }
})();
</script>
</body>
</html>
`;
}
