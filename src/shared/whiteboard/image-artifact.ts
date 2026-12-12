import { FACTORY_ROTOR_INLINE_SVG } from '../svg/factory-rotor.js';
import { COLLAPSE_ICON_SVG, DOWNLOAD_ICON_SVG, EXPAND_ICON_SVG } from '../svg/whiteboard-icons.js';
import type { DesignTheme } from '../whiteboard-design.js';
import { FACTORY_ARTIFACT_CSS } from './artifact-css.js';
import { escapeHtml, humanBytes, type ImageArtifactOptions, safeDownloadName } from './artifact-shared.js';

/**
 * Renders a 1280px Factory Image artifact supporting PNG, JPEG, WebP, GIF, and SVG with interactive
 * transparency checkerboard & light/dark backdrop toggles, full-screen inspection, and exact image anchor preservation (`data-wb-id="image"`).
 */
export function renderImageArtifact(opts: ImageArtifactOptions): string {
  const theme: DesignTheme = opts.theme === 'light' ? 'light' : 'dark';
  const fmt = opts.imageMime.replace('image/', '').replace('+xml', '').toUpperCase();
  const fileExt = opts.imageSrc.split('.').pop()?.toLowerCase() || fmt.toLowerCase();
  const dlName = safeDownloadName(opts.title, 'image', fileExt);
  const dims = opts.width && opts.height ? `${opts.width} × ${opts.height}` : '';
  const baseMeta = [fmt, humanBytes(opts.sizeBytes)].filter(Boolean).join(' · ');
  const meta = [dims, baseMeta].filter(Boolean).join(' · ');
  const sizeAttrs = opts.width && opts.height ? ` width="${opts.width}" height="${opts.height}"` : '';
  const hasChrome = Boolean(opts.caption?.trim());

  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(opts.title)}</title>
<style>
${FACTORY_ARTIFACT_CSS}
body { display: flex; flex-direction: column; min-height: 100%; }
.img-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 24px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.img-title { font: 500 14px/1.3 var(--font-sans); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.img-end { display: flex; align-items: center; gap: 8px; flex: none; }
.img-bg-group { display: inline-flex; align-items: center; }
.img-bg-group .wb-btn { border-radius: 0; margin-left: -1px; }
.img-bg-group .wb-btn:first-child { margin-left: 0; border-radius: var(--radius) 0 0 var(--radius); }
.img-bg-group .wb-btn:last-child { border-radius: 0 var(--radius) var(--radius) 0; }
.img-bg-group .wb-btn[aria-pressed="true"] { position: relative; z-index: 1; }
.img-stage {
  position: relative;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: ${hasChrome ? '24px' : '0'};
  background: transparent;
}
.img-stage[data-bg="none"] { background: transparent; }
.img-stage[data-bg="light"] { background: #f5f5f5; }
.img-stage[data-bg="dark"] { background: #020202; }
.img-stage[data-bg="grid"] {
  background-color: #0e0e0e;
  background-image: linear-gradient(45deg, #181818 25%, transparent 25%), linear-gradient(-45deg, #181818 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #181818 75%), linear-gradient(-45deg, transparent 75%, #181818 75%);
  background-size: 20px 20px;
  background-position: 0 0, 0 10px, 10px -10px, -10px 0;
}
[data-theme="light"] .img-stage[data-bg="grid"] {
  background-color: #ffffff;
  background-image: linear-gradient(45deg, #e5e5e5 25%, transparent 25%), linear-gradient(-45deg, #e5e5e5 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e5e5 75%), linear-gradient(-45deg, transparent 75%, #e5e5e5 75%);
}
.img-stage img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
.img-fs-exit { display: none; position: fixed; top: 16px; right: 16px; z-index: 5; }
.img-stage:fullscreen, .img-stage:-webkit-full-screen {
  width: 100vw;
  height: 100vh;
  padding: 24px;
  align-items: center;
  justify-content: center;
  overflow: auto;
}
.img-stage:fullscreen img, .img-stage:-webkit-full-screen img {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
}
.img-stage:fullscreen .img-fs-exit, .img-stage:-webkit-full-screen .img-fs-exit { display: inline-flex; }
.img-caption { padding: 14px 24px 20px; border-top: 1px solid var(--border); background: var(--surface); color: var(--text-secondary); font-size: 14px; white-space: pre-wrap; }
[data-wv="true"] #img-dl { display: none; }
[data-rendering="true"] #img-bg-group, [data-rendering="true"] #img-dl, [data-rendering="true"] #img-fs, [data-rendering="true"] #img-fs-exit { display: none; }
</style>
</head>
<body>
<header class="img-bar">
  <div class="wb-band-left">
    <span class="wb-rotor">${FACTORY_ROTOR_INLINE_SVG}</span>
    <span class="img-title">${escapeHtml(opts.title)}</span>
  </div>
  <div class="img-end">
    <span id="img-meta" class="wb-badge">${escapeHtml(meta)}</span>
    <div id="img-bg-group" class="img-bg-group" role="group" aria-label="Stage backdrop" data-wb-ignore>
      <button type="button" class="wb-btn sm" data-bg-opt="none" aria-pressed="true" title="Transparent stage backdrop" data-wb-ignore>NONE</button>
      <button type="button" class="wb-btn sm" data-bg-opt="dark" aria-pressed="false" title="Dark stage backdrop" data-wb-ignore>DARK</button>
      <button type="button" class="wb-btn sm" data-bg-opt="light" aria-pressed="false" title="Light stage backdrop" data-wb-ignore>LIGHT</button>
      <button type="button" class="wb-btn sm" data-bg-opt="grid" aria-pressed="false" title="Transparency checkerboard backdrop" data-wb-ignore>GRID</button>
    </div>
    <a id="img-dl" class="wb-btn sm" href="${escapeHtml(opts.imageSrc)}" download="${escapeHtml(dlName)}" title="Download image" aria-label="Download image" data-wb-ignore>${DOWNLOAD_ICON_SVG}</a>
    <button type="button" id="img-fs" class="wb-btn sm" aria-pressed="false" aria-label="Full screen image" title="Full screen image (double-click image)" data-wb-ignore>${EXPAND_ICON_SVG}<span>FULL</span></button>
  </div>
</header>
<div id="img-stage" class="img-stage" data-bg="none">
  <img id="wb-image" data-wb-id="image" src="${escapeHtml(opts.imageSrc)}" alt="${escapeHtml(opts.title)}"${sizeAttrs}>
  <button type="button" id="img-fs-exit" class="wb-btn sm img-fs-exit" title="Exit full screen (F or Esc)" data-wb-ignore>${COLLAPSE_ICON_SVG}<span>EXIT</span></button>
</div>
${hasChrome ? `<div class="img-caption" data-wb-id="caption">${escapeHtml(opts.caption!.trim())}</div>` : ''}
<script>
(function () {
  var HAS_DIMS = ${JSON.stringify(Boolean(dims))};
  var BASE_META = ${JSON.stringify(baseMeta)};
  var EXPAND_SVG = ${JSON.stringify(EXPAND_ICON_SVG)};
  var COLLAPSE_SVG = ${JSON.stringify(COLLAPSE_ICON_SVG)};
  if (/\\bwv\\b/i.test(navigator.userAgent || '')) document.documentElement.setAttribute('data-wv', 'true');

  var stage = document.getElementById('img-stage');
  var img = document.getElementById('wb-image');
  var metaEl = document.getElementById('img-meta');
  var bgBtns = Array.prototype.slice.call(document.querySelectorAll('#img-bg-group [data-bg-opt]'));
  var fsBtn = document.getElementById('img-fs');
  var fsExitBtn = document.getElementById('img-fs-exit');

  if (bgBtns.length && stage) {
    bgBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var next = btn.getAttribute('data-bg-opt') || 'none';
        stage.setAttribute('data-bg', next);
        bgBtns.forEach(function (other) {
          other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
        });
      });
    });
  }
  if (!HAS_DIMS && img && metaEl) {
    var updateDims = function () {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        metaEl.textContent = img.naturalWidth + ' × ' + img.naturalHeight + (BASE_META ? ' · ' + BASE_META : '');
      }
    };
    if (img.complete) updateDims();
    else img.addEventListener('load', updateDims, { once: true });
  }

  function isFs() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }
  function syncFs() {
    var on = isFs();
    if (fsBtn) {
      fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      fsBtn.innerHTML = (on ? COLLAPSE_SVG : EXPAND_SVG) + '<span>' + (on ? 'EXIT' : 'FULL') + '</span>';
    }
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
    if (!stage) return;
    if (isFs()) {
      if (document.exitFullscreen) callFs(function () { return document.exitFullscreen(); });
      else if (document.webkitExitFullscreen) callFs(function () { return document.webkitExitFullscreen(); });
    } else if (stage.requestFullscreen) {
      callFs(function () { return stage.requestFullscreen({ navigationUI: 'hide' }); }, function () {
        callFs(function () { return stage.requestFullscreen(); });
      });
    } else if (stage.webkitRequestFullscreen) {
      callFs(function () { return stage.webkitRequestFullscreen(); });
    }
  }
  if (fsBtn) {
    if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) fsBtn.disabled = true;
    fsBtn.addEventListener('click', toggleFs);
  }
  if (fsExitBtn) fsExitBtn.addEventListener('click', toggleFs);
  if (img) {
    img.addEventListener('dblclick', function (e) {
      if (document.documentElement.getAttribute('data-wb-mode') === 'markup') return;
      e.preventDefault();
      toggleFs();
    });
  }
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  window.addEventListener('keydown', function (e) {
    if ((e.key === 'Escape' || e.key === 'f' || e.key === 'F') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && isFs()) {
      e.preventDefault();
      e.stopPropagation();
      toggleFs();
    }
  });

  if (window.whiteboard) {
    window.whiteboard.on('ready', function (wb) {
      if (wb.rendering) document.documentElement.setAttribute('data-rendering', 'true');
    });
  }
})();
</script>
</body>
</html>
`;
}
