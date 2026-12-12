# Atomic batch operations (`whiteboard_apply`)

Use the focused tools (`whiteboard_card`, `whiteboard_state`, `whiteboard_marks`) for ordinary work. When you need an all-or-nothing batch, pass an ordered `ops` array to `whiteboard_apply`; any invalid op rejects the whole batch and names the failed operation. New ids are yours to choose (1–64 letters, digits, `_`, or `-`). For example:

```json
{"ops":[{"op":"card.create","card":"ideas","kind":"canvas","title":"Ideas"},{"op":"show","selection":{"kind":"card","id":"ideas"}}]}
```

- **Cards:** `card.create {card, kind: "html"|"canvas", title, content?}`; `card.title {card, title}`; `card.content {card, content}`; `card.rm {card}`; `card.linkTo {card, path, dir?, entry?, caption?, poster?, theme?, takeover?}`; `card.unlink {card}` (SSH workers only, like `card.content`); `card.view {card, view: {x, y, w, h} | null}`.
- **State:** `state.set|merge {card, path: [keys], value}`; `state.del {card, path}`; `state.action {card, name, data?}`.
- **Comments:** `comment.add {card, thread, message, anchor, text}`; `comment.reply|edit {card, thread, message, text}`; `comment.resolve|reopen {card, thread}`; `comment.reattach {card, thread, anchor}`; `comment.rm {card, thread, message?}`.
- **Stickies:** `sticky.add {card, id, anchor, box?, text?, color?}`; `sticky.edit {card, id, text?, color?}`; `sticky.move {card, id, box}`; `sticky.reattach {card, id, anchor}`; `sticky.rm {card, id}`.
- **Pictures:** `picture.add {card, id, file, anchor, box?}`; `picture.file {card, id, file}`; `picture.move {card, id, box}`; `picture.reattach {card, id, anchor}`; `picture.rm {card, id}`.
- **Board:** `show {selection: {kind: "grid"} | {kind: "card", id}}`; `read {cards: [ids], rev}`.
- **Content & files:** `card.create` takes `kind: "canvas"` with no content, or `content: {load: {path, entry?, caption?, poster?, theme?}}`, which links the file live (SSH workers send `{load: {html}}` or `{load: {markdown, theme?, actions?}}` instead). Picture `file` is `{load: "path"}`. Disk inputs resolve against your working folder; package entries stay inside their folder.
- **Batch anchors:** Use the stored form `{kind: "point", point: {x, y}}` or `{kind: "element", wbId?, selector?, quote?, offset?: {x, y}, point: {x, y}}`, not `whiteboard_marks` shorthand.
