# Client world

The three.js scene (`../ui` owns DOM windows; `../AGENTS.md` covers Node importability and `shader-warmup.ts`).

- **Coordinates & layout**: Units are metres, `+y` up, floor at `y = 0` inside `FLOOR` (`src/shared/layout.ts`). A desk at `rotY = 0` seats its worker on `+z` facing `-z`. Define walls, desks, seats, storeys and solid bounds once in `layout.ts` (or the prop manifest) and build both meshes and colliders from that single record.
- **Facing & GLB orientation**: Three.js forward is `-z` (`Object3D.lookAt` aims `+z` at the target, flipping `-z`-fronted meshes); `player.ts` looks along `(-sin(camYaw), 0, -cos(camYaw))`. Measure a loaded GLB's exported forward axis from manifest bounds before mounting (`gun.ts` and `wand.ts` point `+z` from their origin while holders rotate the prop).
- **Materials & props**: Use `toon()` / `toonUnique()` (`toon.ts`) for lit solids and `MeshBasicMaterial` for screens, sprites, glass and decals; convert loaded GLB `MeshStandardMaterial`s at load (`factory-props.ts`, `laptop.ts`). Regenerate `public/props/*.glb` and `manifest.json` via `tools/props/generate.py` followed by `node tools/props/verify.mjs` (see [tools/AGENTS.md](../../../tools/AGENTS.md)).
- **Hands & weapons**: Visually verify hand poses in the running office (`office-clone`) whenever changing `magnum.glb` or `wand.glb` grips, `SHAPES` / `WAND_GRIP_*` in `glove.ts`, `WAND_HOLD` or gun mounts in `hands.ts`, `gun-motion.ts` or `wand-motion.ts`, or a `FIDGETS` entry in `hand-life.ts` (the hands touch in `knuckles`, `stretch` and `tug`, so a glove or base-pose change can open a gap).
- **Dismissal ascent**: Charged gunshot and wand departure sequences in `casualties.ts` follow [docs/heavenly-ascent.md](../../../docs/heavenly-ascent.md).
