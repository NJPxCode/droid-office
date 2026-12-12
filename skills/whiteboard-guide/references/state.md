# Card state and buttons

Use card JSON state for shared, durable values. Keep transient UI local. During a PNG render (`window.whiteboard.rendering` or the app's `rendering()`), skip side effects, autoplay and heavy media loads.

- **Forms:** inputs, selects and textareas with `name` or `id` save to `state.fields` and restore automatically. Mark transient controls such as a scrubber or filter with `data-wb-ignore`.
- **React apps:** use `useCardState<number>("score")` from `src/whiteboard.ts` for a `[value, setValue]` pair. Default a missing value when displaying it. `setState`, `mergeState`, `action`, `card` and `useCard` are also available. Live state survives rebuilds and is shared between viewers.
- **HTML:** await `window.whiteboard.ready`. Use `window.whiteboard.state.get(path?)`, `.set(path, value)`, `.merge(obj)` or `.del(path)`. Subscribe via `window.whiteboard.on(event, fn)` for `state`, `ready`, `mode` or `seek`.
- **Worker:** `whiteboard_read { cards: [id] }` includes state. `whiteboard_state` takes `card`, `op` (`set`, `merge`, `del`), a dotted `path` and, except for `del`, `value`.

`window.whiteboard.action(name, data)` or `data-wb-action` records the last press in `state.actions[name]` for the next read. To also reach the worker whose file drives the card, include a short instruction:

```html
<button type="button" class="wb-btn primary" data-wb-action="choose-a"
  data-wb-ping="Option A selected. Read state.fields.notes before continuing.">Choose A →</button>
```

Style `data-wb-ping-state` values `ready`, `sent` and `unavailable` (included in the [starter stylesheet](../starter/factory.css)). A sent button stays disabled until re-armed: `whiteboard_state { card: id, op: "del", path: "pinged.choose-a" }`. For a recipient without a worker terminal, use plain actions and read state.
