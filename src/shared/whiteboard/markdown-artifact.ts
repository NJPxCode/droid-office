import { FACTORY_ROTOR_INLINE_SVG } from '../svg/factory-rotor.js';
import type { DesignTheme } from '../whiteboard-design.js';
import { FACTORY_ARTIFACT_CSS } from './artifact-css.js';
import { escapeHtml, type MarkdownArtifactOptions, renderActionButtons } from './artifact-shared.js';
import { renderMarkdownBlocks, stripFrontmatter } from './markdown-parser.js';

/**
 * Renders GitHub-Flavored Markdown into a complete 1280px Factory-designed HTML artifact.
 * Headings, tables, tasks, callouts, images, and code blocks carry deterministic `data-wb-id` anchors.
 */
export function renderMarkdownArtifact(markdown: string, opts: MarkdownArtifactOptions): string {
  const theme: DesignTheme = opts.theme === 'light' ? 'light' : 'dark';
  const { meta, body } = stripFrontmatter(markdown);
  const effectiveTheme: DesignTheme = meta.theme === 'light' ? 'light' : meta.theme === 'dark' ? 'dark' : theme;
  const solidBackground = meta.background?.trim().toLowerCase() === 'solid';
  const { html, toc, taskSeq, taskChecked } = renderMarkdownBlocks(body);
  const blocks = [html];
  if (opts.actions?.length) blocks.push(renderActionButtons(opts.actions, 'actions-card'));

  const hasToc = toc.length >= 3;
  const navHtml = hasToc
    ? `<aside class="md-rail" data-wb-id="outline"><div class="wb-eyebrow"><span class="wb-idx">00</span> INDEX</div><nav>${toc
        .map((t) => `<a href="#${escapeHtml(t.id)}" data-target="${escapeHtml(t.id)}" class="md-toc-link"><span class="wb-idx">${t.num}</span><span>${escapeHtml(t.label)}</span></a>`)
        .join('')}</nav></aside>`
    : '';

  const hasH1 = /<h1\b/.test(html);
  const titleHeader = hasH1 ? '' : `<h1 class="md-auto-title" data-wb-id="title">${escapeHtml(opts.title)}</h1>`;
  const metaBadges = Object.entries(meta)
    .filter(([k]) => k !== 'theme' && k !== 'background')
    .slice(0, 4)
    .map(([k, v]) => `<span class="wb-badge">${escapeHtml(k)}: ${escapeHtml(v)}</span>`)
    .join('');
  const taskBadge = taskSeq > 0 ? `<span id="wb-task-progress" class="wb-badge${taskChecked === taskSeq ? ' accent' : ''}">${taskChecked}/${taskSeq} DONE</span>` : '';
  const embeddedMd = markdown.length <= 131_072 ? `<script type="text/plain" id="wb-md-src">${markdown.replace(/<\/script/gi, '<\\/script')}</script>` : '';
  const bgAttr = solidBackground ? ' data-background="solid"' : '';

  return `<!doctype html>
<html lang="en" data-theme="${effectiveTheme}"${bgAttr}>
<head>
<meta charset="utf-8">
<title>${escapeHtml(opts.title)}</title>
<style>
${FACTORY_ARTIFACT_CSS}
.md-layout { width: 100%; padding: 24px 12px 64px; }
.md-rail nav { display: flex; flex-direction: column; gap: 4px; margin-top: 12px; }
.md-toc-link {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 4px 6px;
  margin: 0 -6px;
  border: 0;
  border-left: 2px solid transparent;
  border-radius: 2px;
  color: var(--text-secondary);
  font: 500 12px/1.35 var(--font-sans);
  transition: color var(--dur) var(--ease), background-color var(--dur) var(--ease), border-color var(--dur) var(--ease);
}
.md-toc-link .wb-idx { font: 600 10px/1 var(--font-mono); color: var(--accent); flex: none; }
.md-toc-link:hover { color: var(--text); }
.md-toc-link.active { color: var(--text); border-left-color: var(--accent); background: var(--surface-raised); }
.md-doc { min-width: 0; }
.md-doc > :first-child { margin-top: 0; }
.md-doc h1 { margin: 0 0 16px; font-size: 30px; font-weight: 500; line-height: 1.2; letter-spacing: -0.02em; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
.md-h2-block { margin: 34px 0 14px; padding-top: 20px; border-top: 1px solid var(--border); scroll-margin-top: 24px; }
.md-doc > .md-h2-block:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
.md-h2-block h2 { margin: 6px 0 0; font-size: 20px; font-weight: 500; line-height: 1.3; letter-spacing: -0.01em; }
.md-doc h3 { margin: 24px 0 8px; font-size: 16px; font-weight: 600; color: var(--text); scroll-margin-top: 24px; }
.md-doc h4, .md-doc h5, .md-doc h6 { margin: 18px 0 6px; font: 600 11px/1.4 var(--font-mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--text-secondary); scroll-margin-top: 24px; }
.md-doc p { margin: 0 0 14px; color: var(--text); }
.md-doc ul, .md-doc ol { margin: 0 0 16px; padding-left: 22px; }
.md-doc li { margin: 5px 0; }
.md-doc li > ul, .md-doc li > ol { margin: 6px 0 4px; }
.md-doc code {
  padding: 2px 5px;
  border: 1px solid var(--border);
  border-radius: 2px;
  background: var(--surface-raised);
  font: 400 13px/1.4 var(--font-mono);
}
.md-code {
  margin: 16px 0;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-sunken);
  overflow: hidden;
}
.md-code-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.md-code-lang { font: 600 10px/1 var(--font-mono); text-transform: uppercase; letter-spacing: 0.1em; color: var(--text-secondary); }
.md-code pre { margin: 0; padding: 14px 16px; overflow-x: auto; font: 400 13px/1.55 var(--font-mono); color: var(--text); }
.md-code pre code { padding: 0; border: 0; background: none; font: inherit; }
.md-table-wrap { margin: 16px 0; border: 1px solid var(--border-strong); border-radius: var(--radius); overflow: hidden; background: var(--surface); }
.md-table-wrap .wb-table tr:last-child td { border-bottom: 0; }
.md-quote { margin: 16px 0; padding: 10px 16px; border-left: 2px solid var(--accent); background: var(--surface); color: var(--text-secondary); }
.md-quote p:last-child, .md-callout-body p:last-child { margin-bottom: 0; }
.md-doc img { display: block; max-width: 100%; height: auto; margin: 16px 0; border: 1px solid var(--border-strong); border-radius: var(--radius); }
.md-doc :not(a) > img { cursor: zoom-in; }
[data-wb-mode="markup"] .md-doc :not(a) > img { cursor: inherit; }
.md-task-list { list-style: none; padding-left: 0 !important; }
.md-task-item { margin: 8px 0 !important; }
.md-task-label { display: inline-flex; align-items: flex-start; gap: 10px; cursor: pointer; }
.md-task-label input[type="checkbox"] {
  appearance: none;
  width: 15px;
  height: 15px;
  margin: 4px 0 0;
  flex: none;
  border: 1px solid var(--border-strong);
  border-radius: 2px;
  background: var(--surface);
  cursor: pointer;
  position: relative;
}
.md-task-label input[type="checkbox"]:checked { background: var(--accent); border-color: var(--accent); }
.md-task-label input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 4px;
  top: 1px;
  width: 4px;
  height: 8px;
  border: solid #020202;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.md-task-label input[type="checkbox"]:checked + span { color: var(--text-secondary); text-decoration: line-through; }
.md-actions { margin-top: 28px; padding: 20px 24px; border: 1px solid var(--border-strong); border-radius: var(--radius); background: var(--surface); display: flex; flex-direction: column; gap: 12px; }
.md-actions-row { display: flex; flex-wrap: wrap; gap: 10px; }
.md-band-end { display: flex; align-items: center; gap: 8px; }
.md-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px;
  background: rgba(2, 2, 2, 0.94);
  cursor: zoom-out;
}
.md-lightbox.open { display: flex; }
.md-lightbox img { max-width: 100%; max-height: calc(100vh - 96px); object-fit: contain; border: 1px solid rgba(255, 255, 255, 0.18); border-radius: var(--radius); background: #0a0a0a; cursor: default; }
.md-lightbox-bar { display: flex; align-items: center; gap: 12px; color: #eeeeee; font: 500 13px/1.3 var(--font-sans); }
[data-background="solid"], [data-background="solid"] body { background: var(--bg); }
[data-theme="dark"]:not([data-background="solid"]) :is(
  .wb-shell,
  .wb-band,
  .md-rail,
  .md-toc-link.active,
  .md-doc code,
  .md-code,
  .md-code-bar,
  .md-table-wrap,
  .wb-table th,
  .md-quote,
  .wb-callout,
  .md-task-label input[type="checkbox"]:not(:checked),
  .md-actions
) { background: transparent; }
[data-rendering="true"] .md-copy, [data-rendering="true"] #wb-copy-md, [data-rendering="true"] #wb-theme-toggle, [data-rendering="true"] .md-lightbox { display: none; }
</style>
</head>
<body>
<div class="wb-shell">
  <header class="wb-band" data-wb-id="header">
    <div class="wb-band-left">
      <span class="wb-rotor">${FACTORY_ROTOR_INLINE_SVG}</span>
      <span class="wb-eyebrow"><span class="wb-idx">MD</span> DOCUMENT</span>
      ${metaBadges}${taskBadge}
    </div>
    <div class="md-band-end">
      <button type="button" id="wb-copy-md" class="wb-btn sm" title="Copy raw Markdown source" data-wb-ignore>COPY MD</button>
      <button type="button" id="wb-theme-toggle" class="wb-btn sm" data-wb-ignore>${effectiveTheme === 'dark' ? 'LIGHT MODE' : 'DARK MODE'}</button>
    </div>
  </header>
  <div class="md-layout">
    ${navHtml}
    <article class="md-doc" data-wb-id="document">
      ${titleHeader}
      ${blocks.join('\n')}
    </article>
  </div>
</div>
<div id="wb-lightbox" class="md-lightbox" role="dialog" aria-modal="true" aria-label="Image preview" data-wb-ignore>
  <img id="wb-lightbox-img" alt="">
  <div class="md-lightbox-bar">
    <span id="wb-lightbox-cap"></span>
    <button type="button" id="wb-lightbox-close" class="wb-btn sm" data-wb-ignore>CLOSE · ESC</button>
  </div>
</div>
${embeddedMd}
<script>
(function () {
  var root = document.documentElement;
  var btn = document.getElementById('wb-theme-toggle');
  var copyMdBtn = document.getElementById('wb-copy-md');
  var taskBadgeEl = document.getElementById('wb-task-progress');
  var lightbox = document.getElementById('wb-lightbox');
  var lightboxImg = document.getElementById('wb-lightbox-img');
  var lightboxCap = document.getElementById('wb-lightbox-cap');
  var lightboxClose = document.getElementById('wb-lightbox-close');

  function applyTheme(t) {
    if (t !== 'dark' && t !== 'light') return;
    root.setAttribute('data-theme', t);
    if (btn) btn.textContent = t === 'dark' ? 'LIGHT MODE' : 'DARK MODE';
  }
  function syncTasks() {
    if (!taskBadgeEl) return;
    var boxes = document.querySelectorAll('.md-task-label input[type="checkbox"]');
    if (!boxes.length) return;
    var done = 0;
    for (var i = 0; i < boxes.length; i++) if (boxes[i].checked) done++;
    taskBadgeEl.textContent = done + '/' + boxes.length + ' DONE';
    taskBadgeEl.classList.toggle('accent', done === boxes.length);
  }
  if (btn) {
    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      applyTheme(next);
      if (window.whiteboard && !window.whiteboard.rendering) window.whiteboard.state.set('theme', next);
    });
  }
  if (copyMdBtn) {
    copyMdBtn.addEventListener('click', function () {
      if (!navigator.clipboard) return;
      var embedded = document.getElementById('wb-md-src');
      var getMd = embedded ? Promise.resolve(embedded.textContent || '') : fetch('./document.md').then(function (r) { return r.ok ? r.text() : Promise.reject(); });
      getMd.then(function (text) {
        return navigator.clipboard.writeText(text);
      }).then(function () {
        copyMdBtn.textContent = 'COPIED';
        setTimeout(function () { copyMdBtn.textContent = 'COPY MD'; }, 1200);
      }).catch(function () {});
    });
  }
  document.addEventListener('change', function (e) {
    if (e.target && e.target.type === 'checkbox') syncTasks();
  });
  Array.prototype.forEach.call(document.querySelectorAll('.md-copy'), function (b) {
    b.addEventListener('click', function () {
      var pre = b.closest('.md-code') && b.closest('.md-code').querySelector('pre');
      if (!pre || !navigator.clipboard) return;
      navigator.clipboard.writeText(pre.textContent || '').then(function () {
        b.textContent = 'COPIED';
        setTimeout(function () { b.textContent = 'COPY'; }, 1200);
      }).catch(function () {});
    });
  });

  var tocLinks = Array.prototype.slice.call(document.querySelectorAll('.md-toc-link'));
  if (tocLinks.length) {
    tocLinks.forEach(function (link) {
      link.addEventListener('click', function (e) {
        var id = link.getAttribute('data-target');
        var sec = id && document.getElementById(id);
        if (!sec) return;
        e.preventDefault();
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    var syncToc = function () {
      var best = tocLinks[0];
      var threshold = 96;
      for (var i = 0; i < tocLinks.length; i++) {
        var id = tocLinks[i].getAttribute('data-target');
        var sec = id && document.getElementById(id);
        if (sec && sec.getBoundingClientRect().top <= threshold) best = tocLinks[i];
      }
      tocLinks.forEach(function (l) { l.classList.toggle('active', l === best); });
    };
    window.addEventListener('scroll', syncToc, { passive: true });
    syncToc();
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.classList.remove('open');
    if (lightboxImg) lightboxImg.removeAttribute('src');
  }
  document.addEventListener('click', function (e) {
    if (root.getAttribute('data-wb-mode') === 'markup') return;
    var img = e.target && e.target.tagName === 'IMG' && e.target.closest('.md-doc') ? e.target : null;
    if (!img || img.closest('a') || !lightbox || !lightboxImg) return;
    lightboxImg.src = img.currentSrc || img.src;
    lightboxImg.alt = img.alt || '';
    if (lightboxCap) lightboxCap.textContent = img.getAttribute('title') || img.alt || '';
    lightbox.classList.add('open');
  });
  if (lightbox) {
    lightbox.addEventListener('click', function (e) {
      if (e.target === lightbox || e.target === lightboxClose) closeLightbox();
    });
  }
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && lightbox && lightbox.classList.contains('open')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeLightbox();
    }
  }, true);

  if (window.whiteboard) {
    window.whiteboard.on('ready', function (wb) {
      if (wb.rendering) root.setAttribute('data-rendering', 'true');
      var saved = wb.state.get('theme');
      if (saved === 'dark' || saved === 'light') applyTheme(saved);
      syncTasks();
    });
    window.whiteboard.on('state', function (st) {
      if (st && (st.theme === 'dark' || st.theme === 'light')) applyTheme(st.theme);
      syncTasks();
    });
  }
})();
</script>
</body>
</html>
`;
}
