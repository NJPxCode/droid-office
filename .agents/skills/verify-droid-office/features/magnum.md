# Magnum

The optional Magnum has five local finishes, six interruptible tricks, and a repeatable cosmetic reload that yields to desk and Orchestrator actions.

## Sub-features

- `magnum-finish`: Space Gray default, live swatches, saved choice and wand visibility.
- `magnum-motion`: Draw, holster, six tricks, wheel, reload, sound and interruptions.
- `magnum-controls`: Contextual R priority and charge cancellation.

## How to get to it (user POV)

- Settings → Look & sound → Character & controls → What 7 puts in your hand → .44 Magnum → Magnum finish.
- Press 7, then 1–6 or G for tricks. Press R to reload or perform the action in the hint. Press H for controls.

## Driving it with office-run.mjs

Preconditions: an isolated clone with the first-person view active, no dialogs and a free desk.

- Finish: `await open('settings'); await page.getByRole('button', { name: 'Look & sound' }).click(); await page.locator('#settings-tab-you').click(); await page.getByRole('radio', { name: /Magnum/ }).click()`; check the five buttons in `[aria-label="Magnum finish"]` and the selected `aria-pressed`. Click a finish, close and draw with `await page.keyboard.press('7')`. Change finishes while drawn, then `await reload()` and verify the saved choice. The wand hides the picker. Repeat at 1440×900 and 1024×700.
- Motion: `await page.keyboard.press('2')` shows the finish close up. Assert `window.office.state().player.gunMove` for 1–6 (`pendulum`, `showroom`, `jackpot`, `quickstep`, `halo`, `meteor`), and check the six `[role=menu][aria-label=Tricks] button` names after G. Capture mid-move and after returning to rest.
- Reload: `await page.keyboard.press('r')` at an empty desk shows `reload` and a lit dial. Press repeatedly, interrupt with a trick, click, or holster. Check that R during a held charge hides `.shot-charge` and releasing does not fire. Check `window.__sound.played` for timed cues.
- Priority: `freeShellDesk`, `hireShell` and `openShellRun` in `scripts/steps/shell-journey.mjs` create a disposable shell. Submit `exit`, face its desk, and check that R changes the shell from asleep to awake without `reload`. Remove it with `sendShellHome`. A sleeping agent shows Resume. At a started Orchestrator, R should show its restart confirmation; cancel it.

## Gotchas

- Camera presets can turn away from a desk. Use `window.office.goTo(desk)` immediately before checking the contextual hint.
- Check charged effects in an empty office before hiring. A charged shot can dismiss a worker and remove its worktree.
