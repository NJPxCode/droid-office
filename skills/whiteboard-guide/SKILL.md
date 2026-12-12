---
name: whiteboard-guide
description: Designing or styling any Droid Office Whiteboard card (HTML, Markdown, canvas, themes, brand marks, or atomic batch ops). Load before writing card markup, CSS, or interactive Whiteboard artifacts.
---

# Droid Office Whiteboard & Factory Design Guide

## Choosing the Right Whiteboard Artifact Type

Write the card's content to a file in your card folder (`office_whoami` prints it as `Card folder`; git ignores it), then create the card with `whiteboard_card` `source: { path }`. The card follows the file live: to change it, edit the file (a few lines is a small diff) and the card, its marks and the owner's open views update in place. Pass `present: true` on `create` or `init` (or `action: "present"` later) when the owner should look now; it opens the card beside them in the web companion. Don't present routine edits. Prefer the generated kinds before hand-writing boilerplate HTML:
- **Markdown (`source: { path: "<card folder>/plan.md" }`):** Rendered automatically in Factory dark industrial typography at 1280px, with numbered `01` eyebrows on `##` headings, a sticky section index rail, stable `data-wb-id` anchors on every section and table row, copyable code blocks, `COPY MD`, GitHub `[!NOTE]`/`[!WARNING]` callouts, interactive task-list checkboxes (`- [ ]` saved to `state.fields` with a live completion badge), click-to-zoom embedded images, and relative local images collected automatically. Settings live in the file: frontmatter `theme: light` for the light mood, and a ```wb-actions``` JSON block (`[{ "action": "approve", "label": "Approve", "ping": "Approved", "primary": true }]`) for buttons. Dark Markdown is text-only with a transparent canvas so companion themes show through; add `background: solid` in frontmatter to opt into an opaque `#020202` page.
- **Video (`source: { path: "demo.mp4", poster?: "poster.jpg", caption?: "..." }`):** Dedicated 1280px Factory cinema player with a transparent stage (keeping `<video>` opaque), play/pause, hover-preview scrub timeline, frame-step (`-1F` / `+1F`, `,` / `.`), speed (`0.5×–2×`), loop, mute, `PIN @TIME` timecode helper, direct download, built-in full-screen player mode (`FULL` button or double-click), clickable timestamp seek from comments, and safe headless PNG rendering without decoding huge video streams. A `demo.poster.jpg` next to the video is picked up by itself.
- **Image (`source: { path: "proof.png", caption?: "...", theme?: "light" }`):** Supports PNG, JPEG, WebP, GIF, and SVG on a clean Factory frame with a transparent default stage (`NONE` alongside `DARK`, `LIGHT`, and `GRID` backdrop toggles), pixel dimensions, direct download, and full-screen inspection, anchored at `data-wb-id="image"`.
- **Kinds by path:** `.md`/`.markdown`, `.html`/`.htm`, images (`.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`/`.svg`), videos (`.mp4`/`.m4v`/`.webm`/`.mov`/`.ogv`), or a folder package (`entry?: "index.html"`). Other extensions are refused. Use `action: "checkout"` to get an editable file for a card that has none (unlinked, a broken link, or another worker's).
- **App card (`whiteboard_card { action: "init", template: "app", title }`):** Use for an interactive tool a document can't hold: a planner, a board you drag things around in, a dashboard or a configurator. The office copies a Vite, React and TypeScript app into your card folder and rebuilds the card after every save; see [Starting from a template](#starting-from-a-template-init). Pick it over a hand-written HTML page whenever the owner asks for something they will use rather than read.
- **Custom HTML (`source: { path: "page.html" }`, or a folder `{ path: "site", entry?: "index.html" }`):** Use for bespoke static layouts: charts, side-by-side diffs, decision pages or short forms. Start from the Base Stylesheet and 1280px Starter Page below. Pass `show: true` on `create` or `update` to put the card on the 3D office wall in the same call.

## Factory Design Language (Whiteboard Standard)

Factory has two moods:
- **Dark product mood (default for apps, dashboards, proofs, tools, video, diagrams):** transparent page canvas with `color-scheme: dark` (the host supplies pane glass + wallpaper in themed companion views and `#020202` in OG, wallpaper off, the 3D office and renders), `#0A0A0A` panel, `#101010` raised, `#EEEEEE` primary ink, `#8C8C8C` secondary ink, light-filled primary CTAs (`#EEEEEE` fill, `#020202` ink). Keep this default transparent canvas unless the design specifically needs a solid page (custom HTML can paint its own page background; Markdown takes frontmatter `background: solid`).
- **Light document mood (opt-in for print-style specs or marketing copy):** `#F5F5F5` page, `#FFFFFF` raised, `#EBEBEB` sunken, `#020202` ink, black-filled primary CTAs.

Core rules, in priority order:
1. **Flat industrial surfaces only.** Never use gradients, ambient glows, blur halos, glassmorphism, or drop shadows for depth. Separate layers with 1px hairlines and subtle surface steps.
2. **1px hairlines everywhere.** Dark: `rgba(255,255,255,0.09)` default, `rgba(255,255,255,0.18)` interactive/strong. Light: `rgba(0,0,0,0.06)` default, `rgba(0,0,0,0.15)` strong.
3. **Near-square corners (~3px, range 2–6px).** Never use pill buttons (`999px`) or generic `10–14px` SaaS card radii.
4. **Typography.** Body copy and headings in Geist (fallback `system-ui, sans-serif`) in sentence case. All chrome — buttons, badges, table headers, status tags, eyebrows — in **UPPERCASE Geist Mono** with `0.08em–0.12em` letter spacing and `tabular-nums`. Keep keyboard symbols (`⌘↩`) outside `text-transform: uppercase` spans.
5. **Numbered eyebrows.** Section headers lead with a Factory-orange two-digit index + tracked uppercase mono label (`01 ARCHITECTURE`, `02 BENCHMARKS`), 10px semibold.
6. **Factory orange (`#EE6018`), used sparingly.** Use `#EE6018` (hover `#EF6F2E`, pressed `#D15010`) for eyebrow numbers, focus rings, hover border/text shifts, live indicators, and the single highlighted series in a chart or critical node in a diagram. Never flood large backgrounds with orange or use purple/indigo/cyan accents.
7. **Buttons invert against their surface.** Primary CTA on dark is `#EEEEEE` fill with `#020202` uppercase mono text and a trailing `→` (`APPROVE PLAN →`). Secondary buttons use `#101010` with a 1px hairline border shifting to orange on hover.
8. **Motion & iconography.** Quick mechanical transitions (`150ms cubic-bezier(0.4, 0, 0.2, 1)`), never springs, bounces, or shimmer. Use thin monochrome strokes or the official Factory rotor mark — never sparkles or magic-wand icons.

## Factory Design Tokens (JSON)

```json
{
  "dark": {
    "background": "#020202",
    "surface": "#0A0A0A",
    "surfaceRaised": "#101010",
    "border": "rgba(255, 255, 255, 0.09)",
    "borderHex": "#191919",
    "borderStrong": "rgba(255, 255, 255, 0.18)",
    "borderStrongHex": "#303030",
    "gridLine": "#b4b3b014",
    "textPrimary": "#EEEEEE",
    "textSecondary": "#8C8C8C",
    "textTertiary": "rgba(255, 255, 255, 0.32)",
    "accent": "#EE6018",
    "accentBright": "#EF6F2E",
    "accentDeep": "#D15010",
    "danger": "#EF4444",
    "success": "#22C55E",
    "warning": "#F59E0B",
    "primaryButton": {
      "fill": "#EEEEEE",
      "label": "#020202"
    }
  },
  "light": {
    "background": "#F5F5F5",
    "surface": "#FAFAFA",
    "surfaceRaised": "#FFFFFF",
    "surfaceSunken": "#EBEBEB",
    "border": "rgba(0, 0, 0, 0.06)",
    "borderStrong": "rgba(0, 0, 0, 0.14)",
    "gridLine": "#0000000f",
    "textPrimary": "#020202",
    "textSecondary": "#575757",
    "textTertiary": "rgba(0, 0, 0, 0.40)",
    "accent": "#EE6018",
    "accentBright": "#EF6F2E",
    "accentDeep": "#D15010",
    "danger": "#DC2626",
    "success": "#16A34A",
    "warning": "#D97706",
    "primaryButton": {
      "fill": "#020202",
      "label": "#EEEEEE"
    }
  },
  "typography": {
    "body": "Geist, -apple-system, BlinkMacSystemFont, \"Segoe UI\", system-ui, sans-serif",
    "mono": "\"Geist Mono\", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    "chromeCase": "uppercase",
    "trackingPx": [
      0.5,
      1.6
    ],
    "eyebrowSizePx": 10,
    "eyebrowWeight": 600
  },
  "radius": {
    "default": "3px",
    "range": [
      "2px",
      "6px"
    ]
  },
  "borderWidth": "1px",
  "canonicalWidthPx": 1280,
  "motion": {
    "duration": "150ms",
    "easing": "cubic-bezier(0.4, 0, 0.2, 1)",
    "forbid": [
      "spring",
      "bounce",
      "shimmer"
    ]
  },
  "forbidden": [
    "gradients",
    "glows",
    "blur halos",
    "drop shadows for depth",
    "pill radii",
    "purple or indigo accents",
    "sparkle icons"
  ]
}
```

## Anchors, State & Action/Ping Buttons

1. **Stable comment anchors:** Put `data-wb-id="unique-slug"` on every section, option card, diagram node, and table row the owner might comment on so marks stay attached when you revise the card.
2. **Canonical width:** Lay out pages at `1280px` wide (any height). Both the window, Android, the 3D wall, and `whiteboard_read({ png: true })` share this 1280px coordinate space.
3. **Zero-JS forms & `window.whiteboard`:**
   - Inputs, selects, and textareas with `name` or `id` auto-save to `state.fields.<name>` (use `data-wb-ignore` on transient UI controls like scrubbers or filter boxes).
   - Rich apps read/write `window.whiteboard.state.get(path?)`, `.set(path, val)`, `.merge(obj)`, `.del(path)`, and listen via `window.whiteboard.on('state' | 'ready' | 'mode' | 'seek', fn)`.
   - Check `window.whiteboard.rendering`: when `true`, headless Chromium is capturing a PNG snapshot — skip network side effects, autoplay audio, or heavy media buffering.
4. **Buttons that wake/steer you (`data-wb-ping`):**
   - Plain `data-wb-action="save"` only records `state.actions.save` for your next read.
   - Any button asking you to act MUST carry `data-wb-ping`:
     `<button class="wb-btn primary" data-wb-action="ship" data-wb-ping="Owner approved shipping. Merge and deploy.">APPROVE & SHIP →</button>`
   - Style `[data-wb-ping-state="ready"]`, `[data-wb-ping-state="sent"]`, and `[data-wb-ping-state="unavailable"]` (`FACTORY_ARTIFACT_CSS` styles all three automatically). Re-arm a spent button with `whiteboard_state` `op: "del"`, `path: "pinged.<action>"`.
5. **Fast feedback checks:** Use `whiteboard_read({ onlyChanged: true })` to inspect only cards with new owner feedback since your last read, or `peek: true` to read card state without advancing your read point.

## Official Factory Brand Assets

Never redraw, recolor, stretch, or ask an image model to generate the Factory logo or rotor mark. The 6 official SVG files ship bundled alongside this skill in `assets/` (synced to `~/.factory/skills/whiteboard-guide/assets/`):
- `assets/rotor-white.svg` / `assets/rotor-black.svg` (`viewBox="0 0 613 650"`): Factory pinwheel droid mark for dark / light backgrounds.
- `assets/factory-lockup-white.svg` / `assets/factory-lockup-black.svg` (`viewBox="0 0 1459 218"`): Rotor + FACTORY wordmark for dark / light backgrounds.
- `assets/dot-logo-dark.svg` / `assets/dot-logo-light.svg` (`viewBox="0 0 847 159"`): `factory.ai` wordmark with `#EF6F2E` dot for dark / light backgrounds.

Copy them into your artifact folder or inline their SVG verbatim. Keep clear space around any mark of at least the height of the mark. Use Factory logos only on Factory / Droid Office materials.

## Factory Whiteboard CSS & Starter HTML

### Base Stylesheet (`FACTORY_ARTIFACT_CSS`)

```css
:root {
  --bg: #020202;
  --surface: #0a0a0a;
  --surface-raised: #101010;
  --surface-sunken: #060606;
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.18);
  --grid-line: rgba(180, 179, 176, 0.08);
  --text: #eeeeee;
  --text-secondary: #8c8c8c;
  --text-tertiary: rgba(255, 255, 255, 0.32);
  --accent: #ee6018;
  --accent-bright: #ef6f2e;
  --accent-deep: #d15010;
  --danger: #ef4444;
  --success: #22c55e;
  --warning: #f59e0b;
  --cta-fill: #eeeeee;
  --cta-ink: #020202;
  --font-sans: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --radius: 3px;
  --ease: cubic-bezier(0.4, 0, 0.2, 1);
  --dur: 150ms;
}
[data-theme="light"] {
  --bg: #f5f5f5;
  --surface: #fafafa;
  --surface-raised: #ffffff;
  --surface-sunken: #ebebeb;
  --border: rgba(0, 0, 0, 0.06);
  --border-strong: rgba(0, 0, 0, 0.15);
  --grid-line: rgba(0, 0, 0, 0.06);
  --text: #020202;
  --text-secondary: #575757;
  --text-tertiary: rgba(0, 0, 0, 0.40);
  --cta-fill: #020202;
  --cta-ink: #eeeeee;
  --danger: #dc2626;
  --success: #16a34a;
  --warning: #d97706;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 1280px;
  background: transparent;
  color-scheme: dark;
  color: var(--text);
  font: 400 15px/1.6 var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
[data-theme="light"], [data-theme="light"] body {
  background: var(--bg);
  color-scheme: light;
}
a { color: var(--accent-bright); text-decoration: none; border-bottom: 1px solid rgba(238, 96, 24, 0.35); transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
a:hover { color: var(--accent); border-bottom-color: var(--accent); }
.wb-shell { width: 1280px; min-height: 100vh; display: flex; flex-direction: column; }
.wb-band {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 40px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.wb-band-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.wb-rotor { width: 15px; height: 15px; color: var(--accent); flex: none; }
.wb-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 600 10px/1.2 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--text-secondary);
}
.wb-eyebrow .wb-idx { color: var(--accent); font-variant-numeric: tabular-nums; }
.wb-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: 600 10px/1 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.1em;
}
.wb-badge.accent { border-color: rgba(238, 96, 24, 0.45); color: var(--accent); }
.wb-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px 24px;
}
.wb-panel.raised { background: var(--surface-raised); }
.wb-rule { border: 0; border-top: 1px solid var(--border); margin: 28px 0; }
.wb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text);
  font: 600 11px/1 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.09em;
  text-decoration: none;
  cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background-color var(--dur) var(--ease), opacity var(--dur) var(--ease);
}
.wb-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-bright); }
.wb-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }
.wb-btn.primary { background: var(--cta-fill); border-color: var(--cta-fill); color: var(--cta-ink); }
.wb-btn.primary:hover:not(:disabled) { background: var(--accent-bright); border-color: var(--accent-bright); color: #020202; }
.wb-btn.sm { height: 26px; padding: 0 9px; font-size: 10px; gap: 6px; }
.wb-btn.active, .wb-btn[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
.wb-btn:disabled, .wb-btn[aria-disabled="true"] { opacity: 0.48; cursor: not-allowed; }
.wb-btn[data-wb-ping-state="sent"] { border-color: var(--accent); color: var(--accent); opacity: 0.85; }
.wb-btn[data-wb-ping-state="sent"]::after { content: " · SENT"; font-weight: 600; }
.wb-btn[data-wb-ping-state="unavailable"] { opacity: 0.38; border-style: dashed; }
.wb-input, .wb-textarea, .wb-select {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: 400 14px/1.45 var(--font-sans);
  transition: border-color var(--dur) var(--ease);
}
.wb-input:focus, .wb-textarea:focus, .wb-select:focus { border-color: var(--accent); outline: none; }
.wb-table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
.wb-table th, .wb-table td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
.wb-table th {
  font: 600 10px/1.2 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--text-secondary);
  background: var(--surface);
  border-bottom-color: var(--border-strong);
}
.wb-callout {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  margin: 16px 0;
  border: 1px solid var(--border-strong);
  border-left: 2px solid var(--text-secondary);
  border-radius: var(--radius);
  background: var(--surface);
}
.wb-callout.note, .wb-callout.tip { border-left-color: var(--accent); }
.wb-callout.important { border-left-color: var(--text); }
.wb-callout.warning { border-left-color: var(--warning); }
.wb-callout.caution { border-left-color: var(--danger); }
.wb-callout-tag { font: 600 10px/1 var(--font-mono); text-transform: uppercase; letter-spacing: 0.12em; color: var(--text-secondary); }
.wb-callout.note .wb-callout-tag, .wb-callout.tip .wb-callout-tag { color: var(--accent); }
.wb-callout.warning .wb-callout-tag { color: var(--warning); }
.wb-callout.caution .wb-callout-tag { color: var(--danger); }
```

### 1280px Starter Page

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Proposal</title>
<style>
:root {
  --bg: #020202;
  --surface: #0a0a0a;
  --surface-raised: #101010;
  --surface-sunken: #060606;
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.18);
  --grid-line: rgba(180, 179, 176, 0.08);
  --text: #eeeeee;
  --text-secondary: #8c8c8c;
  --text-tertiary: rgba(255, 255, 255, 0.32);
  --accent: #ee6018;
  --accent-bright: #ef6f2e;
  --accent-deep: #d15010;
  --danger: #ef4444;
  --success: #22c55e;
  --warning: #f59e0b;
  --cta-fill: #eeeeee;
  --cta-ink: #020202;
  --font-sans: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --radius: 3px;
  --ease: cubic-bezier(0.4, 0, 0.2, 1);
  --dur: 150ms;
}
[data-theme="light"] {
  --bg: #f5f5f5;
  --surface: #fafafa;
  --surface-raised: #ffffff;
  --surface-sunken: #ebebeb;
  --border: rgba(0, 0, 0, 0.06);
  --border-strong: rgba(0, 0, 0, 0.15);
  --grid-line: rgba(0, 0, 0, 0.06);
  --text: #020202;
  --text-secondary: #575757;
  --text-tertiary: rgba(0, 0, 0, 0.40);
  --cta-fill: #020202;
  --cta-ink: #eeeeee;
  --danger: #dc2626;
  --success: #16a34a;
  --warning: #d97706;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 1280px;
  background: transparent;
  color-scheme: dark;
  color: var(--text);
  font: 400 15px/1.6 var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
[data-theme="light"], [data-theme="light"] body {
  background: var(--bg);
  color-scheme: light;
}
a { color: var(--accent-bright); text-decoration: none; border-bottom: 1px solid rgba(238, 96, 24, 0.35); transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
a:hover { color: var(--accent); border-bottom-color: var(--accent); }
.wb-shell { width: 1280px; min-height: 100vh; display: flex; flex-direction: column; }
.wb-band {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 40px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.wb-band-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.wb-rotor { width: 15px; height: 15px; color: var(--accent); flex: none; }
.wb-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 600 10px/1.2 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--text-secondary);
}
.wb-eyebrow .wb-idx { color: var(--accent); font-variant-numeric: tabular-nums; }
.wb-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: 600 10px/1 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.1em;
}
.wb-badge.accent { border-color: rgba(238, 96, 24, 0.45); color: var(--accent); }
.wb-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px 24px;
}
.wb-panel.raised { background: var(--surface-raised); }
.wb-rule { border: 0; border-top: 1px solid var(--border); margin: 28px 0; }
.wb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text);
  font: 600 11px/1 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.09em;
  text-decoration: none;
  cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background-color var(--dur) var(--ease), opacity var(--dur) var(--ease);
}
.wb-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-bright); }
.wb-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }
.wb-btn.primary { background: var(--cta-fill); border-color: var(--cta-fill); color: var(--cta-ink); }
.wb-btn.primary:hover:not(:disabled) { background: var(--accent-bright); border-color: var(--accent-bright); color: #020202; }
.wb-btn.sm { height: 26px; padding: 0 9px; font-size: 10px; gap: 6px; }
.wb-btn.active, .wb-btn[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
.wb-btn:disabled, .wb-btn[aria-disabled="true"] { opacity: 0.48; cursor: not-allowed; }
.wb-btn[data-wb-ping-state="sent"] { border-color: var(--accent); color: var(--accent); opacity: 0.85; }
.wb-btn[data-wb-ping-state="sent"]::after { content: " · SENT"; font-weight: 600; }
.wb-btn[data-wb-ping-state="unavailable"] { opacity: 0.38; border-style: dashed; }
.wb-input, .wb-textarea, .wb-select {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: 400 14px/1.45 var(--font-sans);
  transition: border-color var(--dur) var(--ease);
}
.wb-input:focus, .wb-textarea:focus, .wb-select:focus { border-color: var(--accent); outline: none; }
.wb-table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
.wb-table th, .wb-table td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
.wb-table th {
  font: 600 10px/1.2 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--text-secondary);
  background: var(--surface);
  border-bottom-color: var(--border-strong);
}
.wb-callout {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  margin: 16px 0;
  border: 1px solid var(--border-strong);
  border-left: 2px solid var(--text-secondary);
  border-radius: var(--radius);
  background: var(--surface);
}
.wb-callout.note, .wb-callout.tip { border-left-color: var(--accent); }
.wb-callout.important { border-left-color: var(--text); }
.wb-callout.warning { border-left-color: var(--warning); }
.wb-callout.caution { border-left-color: var(--danger); }
.wb-callout-tag { font: 600 10px/1 var(--font-mono); text-transform: uppercase; letter-spacing: 0.12em; color: var(--text-secondary); }
.wb-callout.note .wb-callout-tag, .wb-callout.tip .wb-callout-tag { color: var(--accent); }
.wb-callout.warning .wb-callout-tag { color: var(--warning); }
.wb-callout.caution .wb-callout-tag { color: var(--danger); }
main { max-width: 1120px; margin: 0 auto; padding: 36px 40px 64px; display: flex; flex-direction: column; gap: 28px; }
h1 { margin: 6px 0 0; font-size: 28px; font-weight: 500; letter-spacing: -0.02em; line-height: 1.2; }
.lead { margin: 8px 0 0; color: var(--text-secondary); max-width: 72ch; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
h2 { margin: 6px 0 10px; font-size: 17px; font-weight: 500; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; padding-top: 8px; }
</style>
</head>
<body>
<div class="wb-shell">
  <header class="wb-band" data-wb-id="header">
    <div class="wb-band-left">
      <span class="wb-eyebrow"><span class="wb-idx">00</span> ARTIFACT</span>
    </div>
    <span class="wb-badge">1280PX · FACTORY</span>
  </header>
  <main>
    <section data-wb-id="overview">
      <div class="wb-eyebrow"><span class="wb-idx">01</span> OVERVIEW</div>
      <h1>Proposal title</h1>
      <p class="lead">Summarize the architecture, trade-offs, and verification gates so the owner can mark up specific sections or trigger the build directly.</p>
    </section>
    <section class="grid-2" data-wb-id="options">
      <div class="wb-panel raised" data-wb-id="option-a">
        <div class="wb-eyebrow"><span class="wb-idx">02</span> OPTION A</div>
        <h2>Recommended path</h2>
        <p class="lead">Flat industrial surfaces, 1px hairlines, 3px corners, zero gradients or glows.</p>
      </div>
      <div class="wb-panel" data-wb-id="option-b">
        <div class="wb-eyebrow"><span class="wb-idx">03</span> OPTION B</div>
        <h2>Minimal fallback</h2>
        <p class="lead">Smaller change footprint when full migration should wait for a follow-up.</p>
      </div>
    </section>
    <section class="wb-panel" data-wb-id="decision">
      <div class="wb-eyebrow"><span class="wb-idx">04</span> DECISION</div>
      <label class="wb-eyebrow" for="notes" style="margin: 12px 0 6px; display: block;">NOTES FOR AGENT</label>
      <textarea id="notes" name="notes" class="wb-textarea" rows="2" placeholder="Optional constraints…"></textarea>
      <div class="actions">
        <button type="button" class="wb-btn primary" data-wb-action="approve-a" data-wb-ping="Approved Option A. Proceed with implementation and read state.fields.notes.">BUILD OPTION A →</button>
        <button type="button" class="wb-btn" data-wb-action="approve-b" data-wb-ping="Approved Option B. Proceed with minimal fallback and read state.fields.notes.">BUILD OPTION B</button>
      </div>
    </section>
  </main>
</div>
</body>
</html>
```

## Starting from a template (`init`)

- `whiteboard_card { action: "init", template: "markdown", title }` writes `<card folder>/<slug>.md` with `theme:` frontmatter, an H1, a hidden note and a `wb-actions` fence with one **Approve** button, and links it (`present: true` presents it at once). Edit the file; the card follows.
- `whiteboard_card { action: "init", template: "app", title, present?: true }` starts an **app card** for interactive tools a document can't hold (planners, boards, configurators). The result names the app folder and the files to edit (`src/App.tsx`, `src/app.css`, `src/whiteboard.ts`, `index.html`, `AGENTS.md`). Read the folder's `AGENTS.md` first.
  - It's Vite, React and TypeScript with the Factory tokens (`src/factory.css`), Geist and Geist Mono bundled, and a transparent dark page. Keep the page transparent and the layout 1280px wide.
  - Save files and the office rebuilds the card by itself (`npm run build`, never `dist/`). Don't run a dev server or a watcher.
  - Keep state with the hooks in `src/whiteboard.ts`: `useCardState()`, `setState`, `mergeState`, `action(name, data)`, `card` and `rendering`. State survives rebuilds.
  - Add packages with `npm install <pkg>` in the folder; the office notices and builds without reinstalling.
  - A broken build keeps the last good one and shows **Build failed**; you're told once. Read the log with `whiteboard_read { cards: [id] }`, fix, and save.
  - Refused for SSH workers, when the owner turned off **Build app cards automatically**, or when `node`/`npm` are missing. Use Markdown or HTML then.

## Atomic Batch Operations (`whiteboard_apply`)

Use the focused tools (`whiteboard_card`, `whiteboard_state`, `whiteboard_marks`) for ordinary work. When you need an all-or-nothing batch, pass an ordered `ops` array to `whiteboard_apply`; any invalid op rejects the whole batch and names the failed operation. New ids are yours to choose (1–64 letters, digits, `_`, or `-`).

- **Cards:** `card.create {card, kind: "html"|"canvas", title, content?}`; `card.title {card, title}`; `card.content {card, content}`; `card.rm {card}`; `card.linkTo {card, path, dir?, entry?, caption?, poster?, theme?, takeover?}`; `card.unlink {card}` (SSH workers only, like `card.content`); `card.view {card, view: {x, y, w, h} | null}`.
- **State:** `state.set|merge {card, path: [keys], value}`; `state.del {card, path}`; `state.action {card, name, data?}`.
- **Comments:** `comment.add {card, thread, message, anchor, text}`; `comment.reply|edit {card, thread, message, text}`; `comment.resolve|reopen {card, thread}`; `comment.reattach {card, thread, anchor}`; `comment.rm {card, thread, message?}`.
- **Stickies:** `sticky.add {card, id, anchor, box?, text?, color?}`; `sticky.edit {card, id, text?, color?}`; `sticky.move {card, id, box}`; `sticky.reattach {card, id, anchor}`; `sticky.rm {card, id}`.
- **Pictures:** `picture.add {card, id, file, anchor, box?}`; `picture.file {card, id, file}`; `picture.move {card, id, box}`; `picture.reattach {card, id, anchor}`; `picture.rm {card, id}`.
- **Board:** `show {selection: {kind: "grid"} | {kind: "card", id}}`; `read {cards: [ids], rev}`.
- **Content & files:** `card.create` takes `kind: "canvas"` with no content, or `content: {load: {path, entry?, caption?, poster?, theme?}}`, which links the file live (SSH workers send `{load: {html}}` or `{load: {markdown, theme?, actions?}}` instead). Picture `file` is `{load: "path"}`. Disk inputs resolve against your working folder; package entries stay inside their folder.
- **Batch anchors:** Use the stored form `{kind: "point", point: {x, y}}` or `{kind: "element", wbId?, selector?, quote?, offset?: {x, y}, point: {x, y}}`, not `whiteboard_marks` shorthand.
