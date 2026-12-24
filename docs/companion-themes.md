# Companion themes

**Settings → Look & sound → Appearance** styles `/dashboard` in a browser or the Mac companion. Android has its own native look; the 3D office is not themed by this registry. Android's **Appearance** sheet ports the eight artworks and the Glass levels (the same `glassAlpha`, `chromeAlpha` and `pictureShade` math in `core/Appearance.kt`), Wallpaper (artwork or none, with Dim and Blur) and Motion; it has no custom picture, and its glass changes opacity only, without a backdrop blur.

The iOS companion compiles this same Compose sheet and backdrop, bundles the Android WebPs and Geist fonts, and honors iOS Reduce Motion. The wallpaper sits beneath the native terminal: on a themed phone it shows through Raw TTY with the worker pane’s glass tint. Original keeps the black terminal, and explicit terminal program backgrounds stay opaque.

Share links start with **OG** (OLED black), not the owner's theme or wallpaper. The same web
Appearance controls under **Shared view settings** save guest choices separately from owner
preferences, even in the same browser.

## Signature themes

The eight `family: 'artwork'` entries in [`companion-themes.ts`](../src/shared/companion-themes.ts) are the wallpaper signatures. Each owns its full-size JPEG and crop, gradient fallback, veil, animated overlay, two accents, text, lines, glass tint and opacity, and terminal foreground, cursor, background and selection. The stage also owns its colors, blend, speed and opacity.

[![The same empty workspace card in each of the eight integrated themes, with Frosted glass and reduced motion.](assets/companion-themes/signature-cards.webp)](assets/companion-themes/signature-cards.webp)

| Theme (registry ID) | Artwork and signature surfaces | Running companion: comparison and detail |
| --- | --- | --- |
| Carbon’s Copy (`carbons-copy`) | Woven carbon and embers; graphite floor plate and a copper maker’s mark | [Shipped](assets/companion-themes/carbon-shipped.webp) · [Restrained](assets/companion-themes/carbon-restrained.webp) |
| Nightly Orbit (`nightly-orbit`) | Planetary dawn and stars; orbital charts and a night-pass station plate | [Before](assets/companion-themes/nightly-orbit/before.webp) · [After](assets/companion-themes/nightly-orbit/after.webp) · [Station](assets/companion-themes/nightly-orbit/station.webp) · [Layout](assets/companion-themes/nightly-orbit/layout.webp) |
| Neo Tokyo (`neo-tokyo`) | Neon river and rain; pink and cyan reflections on Shibaura glass | [Before](assets/companion-themes/neo-tokyo/before.webp) · [After](assets/companion-themes/neo-tokyo/after.webp) · [Nameplate](assets/companion-themes/neo-tokyo/nameplate.webp) · [Directory](assets/companion-themes/neo-tokyo/directory.webp) |
| Kyoto Firefly (`kyoto-firefly`) | Garden fireflies; backlit shoji, pond lacquer and lantern-gold edges | [Before](assets/companion-themes/kyoto-firefly/before.webp) · [After](assets/companion-themes/kyoto-firefly/after.webp) · [Card](assets/companion-themes/kyoto-firefly/card.webp) · [Layout](assets/companion-themes/kyoto-firefly/sheet.webp) |
| Orbital Foundry (`orbital-foundry`) | Ring forge and embers; a heat-blued floor plate stamped **ORBITAL FOUNDRY**, with a faint straw-to-blue temper sheen and a 3 px temper-color bottom edge. Headings and badges use the standard kit. | [Before](assets/companion-themes/orbital-foundry/before.webp) · [After](assets/companion-themes/orbital-foundry/after.webp) |
| Abyssal (`abyssal-biolume`) | Trench caustics; depth soundings and a luminous survey plate | [Before](assets/companion-themes/abyssal-biolume/before.webp) · [After](assets/companion-themes/abyssal-biolume/after.webp) · [Focus](assets/companion-themes/abyssal-biolume/focus.webp) · [Layout](assets/companion-themes/abyssal-biolume/layout.webp) |
| Astral Cathedral (`astral-cathedral`) | Floating monoliths and nebula; vaulted chapel arches in plum and gold | [Before](assets/companion-themes/astral-cathedral/before.webp) · [After](assets/companion-themes/astral-cathedral/after.webp) · [Card](assets/companion-themes/astral-cathedral/detail.webp) · [Directory](assets/companion-themes/astral-cathedral/directory.webp) |
| Sakura Mist (`sakura-mist`) | Drifting petals; blossom sprigs, silk panels and a Hanami nameplate | [Before](assets/companion-themes/sakura-mist/before.webp) · [After](assets/companion-themes/sakura-mist/after.webp) · [Card](assets/companion-themes/sakura-mist/blossom-card.webp) · [Layout](assets/companion-themes/sakura-mist/layout-sheet.webp) |

**OG** is the Classic theme and the default for new or unrecognized saved theme IDs. It paints no overrides. For artwork themes, **Glass** offers six optical levels from sharpest to opaque (`Crystal`, `Clear`, `Tinted`, `Frosted`, `Smoked`, `Solid`; default `Frosted`) and **Motion** controls whether ambient light moves (Live) or holds one frame (Still).

Floor chat uses the same glass tint and blur as the floor sidebar, including when chat sits below the workspace on narrow screens.

### Motion in the artwork

The stage maps the window back into the bundled painting's crop. A 512 × 286 lighting texture lets glass bend the city's neon and metal pick up the color of the forge without keeping another full-size wallpaper on the GPU. Scene-specific actors disappear on a custom wallpaper or no wallpaper; ambient weather and particles remain. Still and system reduced motion hold the opening composition. OG has no stage.

- **Orbital Foundry:** sparks drift across the painting and the corona flickers behind the ring’s dark framework.
- **Neo Tokyo:** rain falls beyond the mullions and sill, tinted by the city neon and leaving the desk dry.
- **Nightly Orbit:** a rotating, cratered moon sets behind the planet. Two auroral curtains fold at different depths above the horizon.
- **Kyoto Firefly:** koi flex and turn beneath the pond surface; wakes disturb the lantern reflections while fireflies hover above the water.
- **Abyssal:** two jellyfish pulse at different depths. The bells refract the light behind them, tentacles trail each stroke, and caustics move across rock ledges.
- **Astral Cathedral:** faceted fragments orbit the suspended monoliths. The nearest surfaces catch amber light, mist drifts between arches, and the moving light reflects off the flagstones.
- **Sakura Mist:** curved petals fall from the painted bough and turn edge-on to the sunrise. The foreground blossoms screen smaller petals; haze stays between the distant ridges.
- **Carbon’s Copy:** a highlight travels along the metal fold and throws off curling copper flakes. Reflected light follows the raised weave on the adjacent face.

Live keeps the full device-pixel buffer and follows the display's refresh rate without a frame cap. The stage updates only the clock on steady frames, folds `plus-lighter` and `screen` overlays into premultiplied normal compositing, skips drawing when opaque `Solid` panels cover the full viewport, and stops on macOS whenever the companion window is occluded or on an inactive Space (`OcclusionWatcher` + `CompanionOcclusion`). When workspace panels cover the viewport (or on `Crystal`), glass blur and saturation are applied once to the static backdrop layer rather than via per-frame `backdrop-filter` passes, and the fragment shaders skip particle work outside exact silhouettes or where the light is far below one 8-bit color step. Compare matched frames at the same shader times and measure the running companion at the same resolution, glass level and actual drawn frame rate.

## Restraint Budget

The wallpaper and the floor nameplate identify the theme. The work controls identify what you can do. Start by **deleting** overrides, not by replacing one button skin with another.

Orbital Foundry omits `heading-font`, `badge-face` and `badge-ink` and uses the kit defaults for those surfaces; the other seven artwork themes use the treatments below.

| Surface | Budget for all eight artwork themes |
| --- | --- |
| Sidebar floor / branch / theme card | `.dash-side-head` uses `chrome-finish` for the base material, `panel-edge` for its 3 px bottom edge, `imprint` on `::before` and `heading-font` on `.dash-side-title`. Each animated theme pairs that nameplate with a bespoke, GPU-composited inline SVG scene and bottom-edge shimmer (`src/client/ui/side-card.ts`, gated on `.themed[data-theme="<id>"]`), plus per-theme imprint badge framing. All card motion pauses on a composed still frame when **Motion** is **Still** (`data-motion="still"`) or system reduced motion is enabled. The branch in `.dash-side-sub` keeps its original mono type. Do not reuse the face, edge, imprint or animated card layer on other panels. |
| Wallpaper and small badges | Keep the artwork, crop and backdrop. Preserve `badge-face` on `.dash-mission-mark` and `.dash-empty-icon`, and `badge-ink` on the empty icon. These are separate from the floor nameplate. |
| Headings and section rules | Use `heading-font` on titles only. Prefer kit captions; if `caption-font` is needed use 10–12 px and at most weight 600. At most one optional `section-rule` image per separator, drawn at 1 px and 28% opacity. No textures on body copy. |
| Buttons, segments, filters and rows | **No** `control-finish`, `control-radius`, `control-motion`, `row-hover` or `row-active`. Keep the kit radius and semantic states. Zero added shadows, bevels, images, textures, glows or travel. Use the existing hover/active wash (6% / 9% text in transparent for themed chrome); do not increase saturation on hover. |
| Focus, selection and scrollbars | Keep the component keyboard indicator; no `focus-outline` or double ring. Omit `selection` and `scrollbar-thumb` unless one flat color is needed. Verify selected text at ≥4.5:1. No custom scrollbar width or always-visible thumb. Never recolor terminal selection through these keys. |
| Sheets, panels and edges | No `sheet-finish`, `panel-radius` or decorative edge outside the nameplate. Use existing glass and a single kit hairline. No gradient, shadow stack or ornamental corners. |
| Effort slider card | The Hire Droid / model effort slider card (`src/client/ui/effort-picker.ts`) adapts to each artwork theme's card glass, hairline, dual-accent pill fill, dot contrast ink, and glow (`OG` and the 3D office keep the stock dark + Factory orange look). |
| ThreadView composer | On `.themed` companion surfaces—web (`src/client/ui/worker-thread/composer.ts`, `src/client/styles/thread-composer-luminous.css`, `src/shared/luminous-themes/`, `src/client/styles/luminous-themes/`) and Android/shared iOS Compose (`android/app/.../ui/worker/LuminousComposer.kt`, `Composer.kt`, `LuminousComposerPalette` on each `Artwork`)—the ThreadView composer wraps the near-void high-contrast draft well in a hue-shifted luminous perimeter rim and soft outer bloom driven by conversation cadence (`idle`, focused, `thinking`, `ready`). The inline model and effort slot stays borderless, **Motion: Still** and `prefers-reduced-motion` hold a static rim, and `OG`/`Original` remains untouched. |
| Whiteboard cards | With an artwork theme and wallpaper on (`body.companion-artwork` in the web companion Board pane and Whiteboard window, and `Palette.Pane` over `ArtworkBackdrop` with transparent WebViews on Android and iOS), dark artifacts (text-only dark Markdown, transparent image/video stages, and pages reporting `color-scheme: dark` via the Whiteboard SDK) sit directly on the pane's glass so the wallpaper shows through. **OG**, wallpaper off, the 3D office and the headless renderer paint `#020202` behind dark pages; light and undeclared pages keep a white backdrop everywhere, and canvas cards stay unchanged. |

**Carbon’s Copy is the reference:** woven carbon and copper stay on the wallpaper and the maker’s plate. Buttons, filter states, panels, menus, focus, selection and scrollbars use their component defaults.

## Surface contract

Add an optional entry under `CompanionTheme.immersive`, not a theme-ID selector. [`IMMERSIVE_KEYS`](../src/shared/companion-themes.ts) lists the supported keys. Both the body’s `data-immersive` list and its `--th-<key>` variables use this list. The [client CSS manifest](../src/client/style.css) imports the stylesheets under `src/client/styles/` in cascade order. Every [CSS treatment](../src/client/styles/companion-theme-immersive.css) requires its own `.themed[data-immersive~="<key>"]` gate. Omitted and retired keys run no rule. Switching clears old variables and gates; OG has neither.

The previous [field guide](assets/companion-themes/capability-sheet.webp) and gallery comparisons above show the original immersive designs, **not** targets for new controls. Use `backdrop.stage` for ambient motion and `terminal` for terminal cursor and selection. Appearance doesn’t control sound, ANSI colors or status colors.

## Checklist for a new signature

1. Capture the existing theme on the same real floor, viewport and glass setting. Choose one motif from its artwork and two or three surfaces where that motif helps.
2. Set only the keys needed. Keep chrome readable over the brightest custom wallpaper. Add a typed key only for a real consumer. Gate every selector for that behavior on its own key, including pseudo-elements and rules with no variable read.
3. Check the sidebar, empty workspace, occupied pane, All workers and Settings. Try narrow panes, keyboard focus, all glass levels, Still/reduced motion, wallpaper off and a custom picture. Keep controls, status dots and terminal output legible.
4. Try a single-key profile; compare screenshots outside the intended surface. Switch to another artwork theme, then OG. Check Still and system reduced motion independently. Keep the existing theme ID and appearance preferences unchanged.
5. Update this inventory; run `node --import tsx --test tests/companion-themes.test.ts`, typecheck, build and the full suite. Include matched before/after screenshots.
