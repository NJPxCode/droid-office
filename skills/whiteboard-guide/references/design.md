# Factory design for Whiteboard cards

Use [tokens.json](tokens.json) for exact colors, type and motion. App cards already include `src/factory.css`, Geist and Geist Mono. For static HTML, copy [index.html](../starter/index.html) with [factory.css](../starter/factory.css). Its fixed 1280px page is for the static viewer, not responsive apps.

## Page and controls

- **Dark product default:** transparent page, `color-scheme: dark`. The host supplies the companion backdrop or `#020202` in renders and on the wall. Keep panels opaque, flat and distinct with 1px hairlines, small surface steps and 3px corners.
- **Light document:** set `data-theme="light"` on `<html>` for an opaque pale page with dark ink. For Markdown use `theme: light` in frontmatter.
- **Type:** sentence-case Geist headings and prose. Use uppercase Geist Mono, 0.08–0.12em tracking and tabular numbers on labels, buttons and table headers. Keep keyboard symbols outside transformed text. Lead sections with a 10px semibold label and orange two-digit index (`01 ARCHITECTURE`).
- **Color:** reserve Factory orange for indices, focus, hover, live indicators and one key chart series or diagram node. Invert the primary button against its surface and end its label with `→`. Use a raised, outlined secondary button with an orange hover border.
- **Icons and motion:** thin monochrome strokes and short mechanical transitions. Use hairlines instead of shadows, glows or gradients for depth.

## Official marks

Use only on Factory or Droid Office materials. Copy the appropriate SVG into the card folder or inline it verbatim. Preserve aspect ratio and colors, with clear space at least the height of the mark. Never redraw or generate the mark.

| Mark | On dark | On light |
| --- | --- | --- |
| Rotor | [white](../assets/rotor-white.svg) | [black](../assets/rotor-black.svg) |
| Rotor and FACTORY | [white](../assets/factory-lockup-white.svg) | [black](../assets/factory-lockup-black.svg) |
| factory.ai with orange dot | [dark page](../assets/dot-logo-dark.svg) | [light page](../assets/dot-logo-light.svg) |
