# Whiteboard app card

Edit `src/App.tsx` and `src/app.css`. The office installs dependencies and rebuilds on save. Add packages here with `npm install <pkg>`. Keep `build` ending in `vite build`: the office appends its own output directory and ignores `dist/`.

- Keep the transparent `src/factory.css` page unless a solid background is essential. Wrap controls, stack columns and scale canvases to the pane. A 1280px PNG isn't the live pane width.
- Give comment targets stable `data-wb-id` values. Use `src/whiteboard.ts` for shared card state. Skip side effects when `rendering()` is true. Keep secrets out.
- For keyboard controls, make the play area focusable, show a click-to-focus hint and handle keys only while focused.

Before handoff:

1. Run `npm run check` here. Confirm the latest save shows `App build: ok` in `whiteboard_read { cards: [id], peek: true }`. Fix errors from its log and save again. A failed build leaves the previous version visible.
2. Call `whiteboard_card { action: "preview", card: id }`. Open the private local `previewUrl` (10 minutes), not a dev server or stored blobs. Reload resets isolated state. No real Whiteboard actions or pings are sent, but app network calls still run.
3. Playtest at 1280, 640 and 360 px. Click inside before using keys. Check the main flow, reset and clipping. Read again with `peek: true` for preview bridge status, stale builds and runtime errors. Fix and repeat before presenting. Share the card, not the preview URL.
