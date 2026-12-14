import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACTORY_ARTIFACT_CSS } from '../src/shared/whiteboard/artifact-css.js';
import { renderImageArtifact } from '../src/shared/whiteboard/image-artifact.js';
import { renderMarkdownArtifact } from '../src/shared/whiteboard/markdown-artifact.js';
import { renderVideoArtifact } from '../src/shared/whiteboard/video-artifact.js';
test('Factory artifact kit makes dark pages transparent with dark color-scheme and keeps light pages opaque', () => {
  assert.match(FACTORY_ARTIFACT_CSS, /html,\s*body\s*\{[^}]*background:\s*transparent;[^}]*color-scheme:\s*dark;/s);
  assert.match(FACTORY_ARTIFACT_CSS, /\[data-theme="light"\],\s*\[data-theme="light"\]\s*body\s*\{[^}]*background:\s*var\(--bg\);[^}]*color-scheme:\s*light;/s);
});
test('Markdown artifact renders dark text-only by default and honors frontmatter background: solid and theme: light', () => {
  const darkHtml = renderMarkdownArtifact('# Spec\n\n- [ ] open\n- [x] done\n\n> quote\n\n```ts\nconst x = 1;\n```\n', { title: 'Spec', actions: [{ action: 'approve', label: 'APPROVE', primary: true }] });
  void (assert.match(darkHtml, /<html lang="en" data-theme="dark">/), assert.match(darkHtml, /html,\s*body\s*\{[^}]*background:\s*transparent;[^}]*color-scheme:\s*dark;/s));
  void (assert.doesNotMatch(darkHtml, /<html[^>]*data-background="solid"/), assert.match(darkHtml, /\[data-theme="dark"\]:not\(\[data-background="solid"\]\)\s*:is\(/));
  void (assert.match(darkHtml, /\.md-task-label input\[type="checkbox"\]:not\(:checked\)/), assert.match(darkHtml, /\.md-task-label input\[type="checkbox"\]:checked\s*\{\s*background:\s*var\(--accent\);/));
  const solidHtml = renderMarkdownArtifact('---\nbackground: solid\nowner: Pixel\n---\n# Solid Spec\n', { title: 'Solid Spec' });
  assert.match(solidHtml, /<html lang="en" data-theme="dark" data-background="solid">/);
  void (assert.match(solidHtml, /\[data-background="solid"\],\s*\[data-background="solid"\]\s*body\s*\{\s*background:\s*var\(--bg\);/), assert.match(solidHtml, /owner: Pixel/));
  assert.doesNotMatch(solidHtml, /background: solid<\/span>/);
  const lightHtml = renderMarkdownArtifact('---\ntheme: light\n---\n# Light Spec\n', { title: 'Light Spec' });
  void (assert.match(lightHtml, /<html lang="en" data-theme="light">/), assert.match(lightHtml, /\[data-theme="light"\],\s*\[data-theme="light"\]\s*body\s*\{[^}]*background:\s*var\(--bg\);[^}]*color-scheme:\s*light;/s));
});
test('Image artifact defaults to transparent stage with None, Dark, Light and Grid backdrop options', () => {
  const html = renderImageArtifact({ title: 'Logo', imageSrc: './logo.png', imageMime: 'image/png', sizeBytes: 1024 });
  void (assert.match(html, /<html lang="en" data-theme="dark">/), assert.match(html, /html,\s*body\s*\{[^}]*background:\s*transparent;[^}]*color-scheme:\s*dark;/s));
  void (assert.match(html, /<div id="img-stage" class="img-stage" data-bg="none">/), assert.match(html, /\.img-stage\s*\{[^}]*background:\s*transparent;/s));
  for (const opt of ['none', 'dark', 'light', 'grid']) assert.match(html, new RegExp(`data-bg-opt="${opt}"`));
  assert.match(html, /data-bg-opt="none" aria-pressed="true"/);
  const lightHtml = renderImageArtifact({ title: 'Logo', imageSrc: './logo.png', imageMime: 'image/png', sizeBytes: 1024, theme: 'light' });
  assert.match(lightHtml, /<html lang="en" data-theme="light">/);
});
test('Video artifact uses a transparent stage while keeping the video element opaque', () => {
  const html = renderVideoArtifact({ title: 'Demo', videoSrc: './demo.mp4', videoMime: 'video/mp4', sizeBytes: 2048 });
  void (assert.match(html, /<html lang="en" data-theme="dark">/), assert.match(html, /html,\s*body\s*\{[^}]*background:\s*transparent;[^}]*color-scheme:\s*dark;/s));
  void (assert.match(html, /\.vid-stage\s*\{[^}]*background:\s*transparent;/s), assert.match(html, /video,\s*\.vid-poster-only\s*\{[^}]*background:\s*#020202;/s));
  const lightHtml = renderVideoArtifact({ title: 'Demo', videoSrc: './demo.mp4', videoMime: 'video/mp4', sizeBytes: 2048, theme: 'light' });
  assert.match(lightHtml, /<html lang="en" data-theme="light">/);
});
