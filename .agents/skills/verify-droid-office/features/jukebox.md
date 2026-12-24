# Jukebox concert

BLISS (WINDOWS XP) takes over the selecting window for a single track. Other windows, workers and the shared jukebox keep running.

## Sub-features

- `bliss-source` loads the bundled recording when Play show is selected.
- `bliss-stage` follows the recording through pauses, seeks, the live office shots and the finale.
- `bliss-return` restores the controls and local music after Escape, Exit or the end of the recording.

## How to get to it (user POV)

Approach the lounge jukebox, press **E** and select **Play show**. Set **Reduced motion** before starting for a steadier view.

## Driving it with office-run.mjs

Preconditions: Use a clone with no dialogs open. The recording comes with the office build.

- **Open.** Run `await js(async () => { await office.camera('first'); await office.goTo('jukebox'); await office.interact('E') })` and look for the Office concert region above the ordinary player.
- **Start.** Check the network panel for zero MP3 requests before playback. Run `await page.getByRole('button', { name: 'Play show' }).click()` and expect the stage to load and play. The track runs for 181.28 seconds.
- **Seek.** After the show starts, run `await page.keyboard.press('Space')` to pause. Use `await page.getByRole('slider', { name: 'Seek' }).fill('20.17')` to see the rocket carrying the editor. Repeat at 22 seconds for Grok Build, 61 for the desks, 124 for the spring and 164 for the giant lead. ArrowLeft and ArrowRight step five seconds in each direction.
- **Return.** Press Escape. Check `office.state().player.controls` and that the show dialog is gone. Open it again with Reduced motion, verify the fixed stage camera, seek to 181 seconds and resume. Check for the same return to the lounge. Repeat with the Exit button.
- **Keyboard.** Use Tab to focus Exit and press Space. The show should close. Repeat during stage preparation and check that the concert never takes over after the dialog closes.

## Gotchas

- The browser may cache the fingerprinted MP3 on replay. Use a new browser session to verify the first request.
- Editing tags changes the digest. The timing test identifies the exact recording used to choreograph the show.
