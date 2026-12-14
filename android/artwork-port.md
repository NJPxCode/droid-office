# Port one Android artwork

Android ships all eight themes from the [web artwork registry](../src/shared/companion-themes.ts). See the [complete picker](../docs/android-themes/screenshots/picker.png) or the applied themes: [Carbon’s Copy](../docs/android-themes/screenshots/carbons-copy.png), [Nightly Orbit](../docs/android-themes/screenshots/nightly-orbit.png), [Neo Tokyo](../docs/android-themes/screenshots/neo-tokyo.png), [Kyoto Firefly](../docs/android-themes/screenshots/kyoto-firefly.png), [Orbital Foundry](../docs/android-themes/screenshots/orbital-foundry.png), [Abyssal](../docs/android-themes/screenshots/abyssal-biolume.png), [Astral Cathedral](../docs/android-themes/screenshots/astral-cathedral.png) and [Sakura Mist](../docs/android-themes/screenshots/sakura-mist.png). There are no shader-only or gradient-only entries. With no selected ID the app uses the [original Android palette](../docs/android-themes/screenshots/original.png) and does not allocate a backdrop.

The native app is the Kotlin/Compose Material 3 `android/:app` module (min SDK 28, compile/target 37). It receives office state via `OfficeConnection` and keeps device choices in the `offices` Preferences DataStore via `OfficeStore`; paired-office credentials stay in `TokenVault`. Appearance is a device preference (`artwork_theme`), not a server setting or shared browser preference. Missing or unknown IDs resolve to Original. There is no wire protocol change.

1. **Stay in the theme’s file.** The eight ports mirror `src/shared/companion-themes.ts` at `4da17552`. Each has one `Artwork` definition under `app/src/main/java/ai/factory/droidoffice/ui/theme/artwork/`; [Carbon’s Copy](app/src/main/java/ai/factory/droidoffice/ui/theme/artwork/CarbonsCopy.kt) is the reference. All eight slots are populated and `Artworks.all` lists them in web order. Updating a theme needs **no registry edit**. For a new artwork, add its own file and register its symbol once in the gallery order.
2. **Encode both sizes.** From the repository root, set `id` below to the web ID. Use its full-resolution source, never a screenshot, a pre-cropped portrait or the gallery preview. The `drawable-nodpi` resources preserve pixel dimensions on phones and tablets; only the chosen theme decodes the 2048px wallpaper. The picker decodes only 480px previews.

   ```bash
   id=nightly-orbit
   name=${id//-/_}
   src="src/client/public/themes/$id.jpg"
   res=android/app/src/main/res/drawable-nodpi
   cwebp -quiet -mt -resize 2048 0 -q 85 "$src" -o "$res/art_$name.webp"
   cwebp -quiet -resize 480 0 -q 82 "$src" -o "$res/preview_$name.webp"
   ```

3. **Map the appearance.** Copy the ID, display name, blurb, palette, glass fraction, four terminal colors and CSS cover anchor (as fractions). Use opaque ARGB for Compose colors. The bundled opaque image covers the fallback gradient; the solid page color shows while loading. `ArtworkBackdrop` applies the cover crop, your `stage`, optional black `shade`, the shared elliptical vignette and readable glass in order. Carbon’s chrome is 64% tint and its default panes are 74%. Popup surfaces stay opaque. Use Sakura’s own veil instead of the default. Match `pictureShade(theme, 'frosted', brightGray(pixels))` using a 96px-wide thumbnail of the source when it needs dimming.
4. **Draw your overlay.** Match the scene in `src/client/ui/theme-shaders/` and supply `speed` from the registry. `ArtworkBackdrop` calls your `DrawScope` helper once per `ArtEdge` with scaled seconds (zero for Still). Draw from 0 to 100 inward and from 0 to `edge.height` downward. The shared clip and fade keep the middle 75% clear. Use `edge.right` to vary the two sides and `edge.picture` to omit scenery when Wallpaper is None. Precompute particles once; do not allocate images, launch effects or update layout every frame. Keep system status, error and diff colors meaningful.
5. **Test and capture.** Add `app/src/test/java/ai/factory/droidoffice/artwork/<Name>Test.kt` covering your theme’s values and crop. The shared registry test picks up all populated slots automatically. Run from `android/` with JDK 21, Android SDK 37 and the [Android CLI](https://developer.android.com/tools/agents/android-cli) (`android update` first), then open the debug build in a DroidSim window:

   ```bash
   ./gradlew testDebugUnitTest lintDebug assembleRelease assembleDebug
   export ANDROID_CLI_APKSIM=1
   android apksim -- app/build/outputs/apk/debug/app-debug.apk --instance artwork --window
   ```

   Open Appearance (no pairing required), choose your entry, verify its selected state, tap Done, and confirm the colors and cover crop. Close the window and run the same command again (it keeps the app's data); the selection must survive. Choose Original, confirm the wallpaper disappears, then reselect your theme. Compare portrait and landscape with `android apksim -- rotate artwork`. Capture from the repository root in portrait, scaled to the gallery's 720×1600:

   ```bash
   ANDROID_CLI_APKSIM=1 android apksim -- screenshot artwork "docs/android-themes/screenshots/$id.png"
   sips -Z 1600 "docs/android-themes/screenshots/$id.png"
   ```

   Each port owns its slot, two WebPs, test and screenshot. Update the shared picker screenshot once after integrating gallery changes.

At repository root, the normal gates are `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test:coverage` in that order. `npm test` also exercises Android WebView JavaScript. `assembleRelease` above is a **local R8 check**, not a publication; do not bump a version, tag, push or run a release workflow to port artwork.

## Add a portrait phone wallpaper

Use one newly composed **9:20** wallpaper per theme, not a crop or extension of the desktop JPG. Portrait phones (smallest width below 600 dp) use this resource; tablets, landscape windows and themes without a portrait keep their existing image and crop. The preview, scrims, overlay and reduced-motion still frame are unchanged.

1. Use the `gpt-image` skill's **edit** helper with `src/client/public/themes/<id>.jpg` as reference image 1. Set `model: gpt-image-2.6-sunburst`, `size: 1152x2560` (9:20), `output_format: png`. Substitute the theme's actual motifs and palette in this prompt:

   > Reference 1 is the visual identity, not the layout. Paint a new full-bleed 9:20 portrait phone wallpaper. Preserve [motifs, palette, lighting and mood]. Compose interest from top to bottom, with recognizable detail at mid-height. Keep the middle and lower-middle calm and low contrast for lists, not empty black. Keep essential forms inside the central 80% of height and 90% of width for 9:16 to 9:21 cover crops. No text, glyphs, logos, watermarks, people, UI, frames or distracting highlights. Do not stretch, crop or extend the landscape reference.

2. Inspect the actual output dimensions and composition: the generator can return a different size. Only resize a genuinely portrait, near-9:20 result; do not reshape an unsuitable composition. From the repository root encode the approved portrait at **1080×2400**, opaque WebP, target below **250 KB**:

   ```bash
   id=carbons-copy
   name=${id//-/_}
   cwebp -quiet -m 6 -q 80 -resize 1080 2400 generated.png \
     -o "android/app/src/main/res/drawable-nodpi/art_${name}_portrait.webp"
   ```

3. Add **one line** to the `Artwork(...)` in the theme's own Kotlin file. Use `.5f` for a centered crop; adjust only if the composition needs it. Fractions place the crop within the excess image (`0` left/top, `1` right/bottom); at exactly 9:20 there is no excess.

   ```kotlin
   portrait = PortraitArt(R.drawable.art_carbons_copy_portrait, focalX = .5f, focalY = .5f),
   ```

   Check the Office tab, Workers list and worker detail on a tall phone. Rotate and check a portrait tablet to confirm they still show the existing image. With Android animations off the new wallpaper and its overlay should remain still.
